import { Notice, Platform, Plugin, TFile, debounce } from "obsidian";
import { ApiClient, ApiError, vaultLabel } from "./api";
import { StateBackup } from "./backup";
import { AdapterBaseStore } from "./basestore";
import { AdapterConfigStore } from "./configstore";
import { Codec, PlainCodec } from "./codec";
import { CryptoCodec, WrongPassphraseError, unlock } from "./crypto";
import { DEFAULT_SETTINGS, ObsyncSettings, locationFromUrl, ObsyncSettingTab, SECOND_SYNC_TEXT, SECOND_SYNC_TITLE, clampSyncInterval, deviceNameOf, installIdOf, stateWrittenElsewhere, syncExcludes } from "./settings";
import { redactPaths } from "./util";
import { PassphraseGate } from "./passphrase";
import { summarize, type ProblemSummary } from "./diagnose";
import { errorText, t, tn } from "./i18n";
import { ChangeSignal, LocalChanges } from "./signal";
import { hostOf, noteConnectivity } from "./connectivity";
import { FOLDER_MADE, SyncEngine, SyncReport, SyncState, adoptVaultState, emptySyncState } from "./sync";
import { HeldDeletionsModal, SyncHistoryModal, heldNotice } from "./historyview";
import { AcceptLinkModal, CONNECT_ACTION, isLinkToken } from "./devicelink";
import { SyncJournal } from "./journal";
import { VaultEncryption } from "./encrypt";
import { FileVersions } from "./versions";
import { VersionsModal } from "./versionsview";
import { ObsyncStatusView, VIEW_TYPE_OBSYNC } from "./view";
import { PUBLISH_ICON, PublishPanelView, VIEW_TYPE_PUBLISH } from "./publishpanel";
import { registerWhiteboardPaste } from "./whiteboardpaste";
import { WhatsNewModal, compareVersions, notesFor, notesSince } from "./whatsnew";

interface PersistedData {
  settings: ObsyncSettings;
  syncState: SyncState;
  // Manifest version the release-notes popup was last shown for. Undefined
  // until the first run that carries this feature — see maybeShowWhatsNew.
  lastNotesVersion?: string;
  // Install id of whoever wrote this file last — see stateWrittenElsewhere.
  stateOwner?: string;
}

// Backoff for pendingSync's chained re-run when the previous cycle(s) errored
// — without this, a persistently-failing sync (e.g. a file stuck over a plan
// limit) re-triggers itself with zero delay, forever. Doubles per
// consecutive error up to the cap; a single clean cycle resets it.
const PENDING_BACKOFF_BASE_MS = 2_000;
const PENDING_BACKOFF_MAX_MS = 60_000;
const WAKE_SYNC_AFTER_MS = 60_000;
const PLAN_CHECK_EVERY_MS = 15 * 60_000;
const UPDATE_CHECK_EVERY_MS = 6 * 3_600_000;
const UPDATE_GRACE_MS = 24 * 3_600_000;
const LAST_SYNC_SAVE_EVERY_MS = 10 * 60_000;

// Thrown when the vault is encrypted and no passphrase is stored on this device.
class PassphraseMissingError extends Error {
  constructor() {
    super("This vault is encrypted — enter its passphrase in Settings → Syncian.");
  }
}

export default class ObsyncPlugin extends Plugin {
  settings!: ObsyncSettings;
  syncState!: SyncState;
  api!: ApiClient;
  engine!: SyncEngine;
  statusBarEl!: HTMLElement;
  lastReport: SyncReport | null = null;
  lastReportAt: number | null = null;
  baseStore!: AdapterBaseStore;
  configStore!: AdapterConfigStore;
  private lastNotesVersion?: string;
  private pendingSync = false;
  // Consecutive cycles (chained via pendingSync) that ended in error — resets
  // to 0 on any clean cycle. Drives the backoff below; a healthy chain (new
  // edits arriving while a sync is in flight) still re-runs instantly.
  private pendingSyncErrorStreak = 0;
  // Held-deletion count the user was last told about, so the 5-minute timer
  // doesn't repeat the same notice every cycle while they decide.
  private heldDeletionsNotified = 0;
  private heldNotice: Notice | null = null;
  journal!: SyncJournal;
  versions!: FileVersions;
  private backup!: StateBackup<PersistedData>;
  private pluginDir = "";
  private frozenNotified = false;
  private signal!: ChangeSignal;
  // Highest revision the server has announced that we haven't acted on.
  private signalledRevision = 0;
  // data.json was last written by another computer's install: a second sync
  // tool is copying it around. Shown in the sidebar until Obsidian restarts.
  secondSyncDetected = false;
  private lastProblemSig = "";
  private lastProblemSentAt = 0;
  // What savePersisted last wrote, to skip rewriting an unchanged data.json.
  private lastSaved = "";
  private lastSavedSyncAt = 0;

  async onload() {
    this.pluginDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    this.backup = new StateBackup(this.app.vault.adapter, this.pluginDir);
    await this.loadPersisted();

    this.api = new ApiClient(
      () => this.settings.serverUrl,
      () => this.settings.apiToken,
      (url) => {
        if (this.settings.serverUrl === url) return;
        this.settings.serverUrl = url;
        void this.savePersisted();
        new Notice(`Syncian: ${t("obsyncian.com isn't reachable from this network, so this device now uses {url}.", { url })}`);
      },
      () => `${this.manifest.version}; ${platformString()}`,
      () => this.settings.serverLocation === "auto"
    );
    void this.reportInstallOnce();
    const configDir = this.app.vault.configDir;
    const { pluginDir } = this;
    this.baseStore = new AdapterBaseStore(this.app.vault.adapter, `${pluginDir}/base`);
    // Never sync: the plugin's own folder (its data.json holds THIS device's
    // apiToken/passphrase, and each device has a distinct token — syncing it
    // would leak secrets and clobber device identity) and the device-specific
    // window layout files.
    const configExcludes = [
      pluginDir,
      `${configDir}/workspace.json`,
      `${configDir}/workspace-mobile.json`,
    ];
    this.journal = new SyncJournal(this.app.vault.adapter, `${pluginDir}/history.json`);
    await this.journal.load();
    this.configStore = new AdapterConfigStore(this.app.vault.adapter, configDir, configExcludes);
    this.engine = new SyncEngine(
      this.app,
      this.api,
      () => this.resolveCodec(),
      () => this.settings.vaultId,
      this.syncState,
      this.baseStore,
      this.configStore,
      {
        onStatus: (text) => this.setStatus(text),
        saveState: () => this.savePersisted(),
        recordChanges: (changes) => this.journal.record(Date.now(), changes),
        excludes: () => syncExcludes(this.settings),
        syncConfig: () => this.settings.syncPlugins,
        hiddenFolders: () => this.settings.hiddenFolders,
        conflictMode: () => this.settings.conflictResolution,
      }
    );

    this.versions = new FileVersions({
      app: this.app,
      api: this.api,
      configStore: this.configStore,
      vaultId: () => this.settings.vaultId,
      state: () => this.syncState,
      codec: () => this.resolveCodec(),
      sync: () => this.syncNow(true),
    });

    // Server-pushed "the vault changed": pull now rather than at the next
    // interval tick. Wait a moment first — a device pushing a batch commits
    // several times in a row — and never start from inside a running sync.
    const actOnSignal: () => unknown = debounce(() => {
      if (this.engine.busy) {
        actOnSignal();
        return;
      }
      const revision = this.signalledRevision;
      this.signalledRevision = 0;
      // Our own commits echoed back, or something a pull has already covered.
      if (this.engine.onlyOwnSince(revision)) return;
      void this.syncNow(true);
    }, 1_000, true);
    this.signal = new ChangeSignal({
      serverUrl: () => this.settings.serverUrl,
      token: () => this.settings.apiToken,
      vaultId: () => this.settings.vaultId,
      onRevision: (revision) => {
        this.signalledRevision = Math.max(this.signalledRevision, revision);
        actOnSignal();
      },
      onReconnect: () => void this.syncNow(true),
    });
    this.register(() => this.signal.stop());

    this.encryption = new VaultEncryption({
      app: this.app,
      api: this.api,
      engine: this.engine,
      configStore: this.configStore,
      settings: () => this.settings,
      syncState: () => this.syncState,
      resolveCodec: () => this.resolveCodec(),
      invalidateCodec: () => this.invalidateCodec(),
      save: () => this.savePersisted(),
      status: (text) => this.setStatus(text),
      notice: (text, ms) => new Notice(text, ms),
      reportError: (context, message) => this.reportError(context, message),
      changed: () => this.refreshViews(),
      syncAfter: () => void this.syncNow(true),
    });

    this.register(() => this.hideHeldNotice());

    this.statusBarEl = this.addStatusBarItem();
    this.setStatus(this.settings.paused ? t("paused") : t("idle"));

    this.addSettingTab(new ObsyncSettingTab(this.app, this));

    this.registerView(VIEW_TYPE_OBSYNC, (leaf) => new ObsyncStatusView(leaf, this));
    this.addRibbonIcon("refresh-cw", t("Syncian sync status"), () => this.activateView());
    this.addCommand({ id: "open-settings", name: t("Open settings"), callback: () => this.openSettings() });
    this.addCommand({ id: "open-status", name: t("Open sync status"), callback: () => this.activateView() });

    // Publish gets its own ribbon button and side panel. Hidden until the
    // server confirms Publish is open to this account (private beta).
    this.registerView(VIEW_TYPE_PUBLISH, (leaf) => new PublishPanelView(leaf, this));
    this.publishRibbonEl = this.addRibbonIcon(PUBLISH_ICON, "Syncian Publish", () => void this.activatePublishView());
    this.publishRibbonEl.hide();
    this.addCommand({
      id: "open-publish",
      name: t("Open Publish"),
      checkCallback: (checking) => {
        if (!this.publishAvailable) return false;
        if (!checking) void this.activatePublishView();
        return true;
      },
    });

    registerWhiteboardPaste(this);

    this.addCommand({ id: "sync-now", name: t("Sync now"), callback: () => this.syncNow() });
    this.addCommand({ id: "sync-history", name: t("Open sync history"), callback: () => new SyncHistoryModal(this).open() });
    // Both need the vault readable: a passphrase still missing has its own place.
    const canRestore = () => this.connected && !this.settings.needsPassphrase && !this.settings.encryption;
    this.addCommand({
      id: "file-versions",
      name: t("Show earlier versions of this file"),
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !canRestore() || !this.versions.fileId(file.path)) return false;
        if (!checking) new VersionsModal(this, file.path).open();
        return true;
      },
    });
    this.addCommand({
      id: "deleted-files",
      name: t("Open deleted files"),
      checkCallback: (checking) => {
        if (!canRestore()) return false;
        if (!checking) new VersionsModal(this, null).open();
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFile) || !canRestore() || !this.versions.fileId(file.path)) return;
      menu.addItem((item) => item.setTitle(t("Earlier versions")).setIcon("history").onClick(() => new VersionsModal(this, file.path).open()));
    }));
    this.registerObsidianProtocolHandler(CONNECT_ACTION, ({ token }) => this.openLink(token));
    this.addCommand({ id: "held-deletions", name: t("Show held deletions"), callback: () => new HeldDeletionsModal(this).open() });
    this.addCommand({ id: "confirm-deletions", name: t("Confirm held deletions"), callback: () => this.resolveHeldDeletions("delete") });
    this.addCommand({ id: "restore-missing", name: t("Restore missing files from the server"), callback: () => this.resolveHeldDeletions("restore") });
    this.addCommand({ id: "toggle-pause", name: t("Pause/resume sync"), callback: () => this.togglePause() });
    this.addCommand({ id: "whats-new", name: t("What's new"), callback: () => new WhatsNewModal(this, notesFor(this.manifest.version)).open() });

    // onLayoutReady fires exactly once per Obsidian session — it used to bail
    // out here if not yet connected, which meant a device that installs the
    // plugin and connects *within the same session* (the normal first-time
    // flow: install → log in → link a vault, no restart in between) never
    // got its file-watch listeners or the fallback timer registered at all,
    // silently, until the next full Obsidian restart. syncNow() already
    // no-ops quietly when not connected, so there's nothing unsafe about
    // always registering — it just does nothing useful until you actually
    // connect, then works immediately without needing a restart.
    //
    // The sync engine's own writes fire these events too. They're collected
    // and, when the debounce fires, checked against what the engine says it
    // did — only a change it didn't make is worth a sync.
    const changes = new LocalChanges();
    const scheduleSync = debounce(() => {
      if (changes.takeReal((path, mtime) => this.engine.isOwnChange(path, mtime))) void this.syncNow(true);
    }, 5_000, true);
    this.app.workspace.onLayoutReady(() => {
      void this.maybeShowWhatsNew();
      void this.checkPublishAvailable();
      void this.gcBaseStore();
      if (this.settings.encryption) void this.resumeEncryption();
      else void this.syncNow(true);
      this.registerEvent(this.app.vault.on("create", (file) => {
        changes.note(file.path, file instanceof TFile ? file.stat.mtime : FOLDER_MADE);
        scheduleSync();
      }));
      this.registerEvent(this.app.vault.on("modify", (file) => {
        if (file instanceof TFile) changes.note(file.path, file.stat.mtime);
        scheduleSync();
      }));
      this.registerEvent(this.app.vault.on("delete", (file) => {
        changes.note(file.path, null); // a folder too: sync removes emptied ones itself
        scheduleSync();
      }));
      this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) {
          changes.note(oldPath, null);
          changes.note(file.path, file.stat.mtime);
        } else {
          changes.note(oldPath, null);
          changes.note(file.path, FOLDER_MADE);
        }
        scheduleSync();
      }));
      this.registerInterval(
        window.setInterval(() => void this.syncNow(true), this.settings.syncIntervalSeconds * 1000)
      );
      // Back online, or back from sleep / the background: finish what a lost
      // connection interrupted right away instead of at the next timer tick.
      // Coming back to the window alone only syncs if it's been a while.
      this.registerDomEvent(window, "online", () => void this.syncNow(true));
      // Paused for lack of a plan: look every so often whether one has been
      // bought, and carry on by itself — not only after "Sync now".
      this.registerInterval(window.setInterval(() => void this.resumeIfPaid(), PLAN_CHECK_EVERY_MS));
      void this.checkForUpdate();
      this.registerInterval(window.setInterval(() => void this.checkForUpdate(), UPDATE_CHECK_EVERY_MS));
      this.registerDomEvent(document, "visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        const unfinished = this.lastReport?.interrupted || this.lastReport?.offline;
        const stale = Date.now() - (this.lastReportAt ?? 0) > WAKE_SYNC_AFTER_MS;
        if (unfinished || stale) void this.syncNow(true);
      });
    });
  }

  // obsidian://syncian-connect, from the page behind another device's QR code.
  private openLink(token: unknown): void {
    if (this.connected) {
      new Notice(`Syncian: ${t("this device already syncs \"{name}\". To connect it to another vault, unlink it first in Settings → Syncian.", { name: this.settings.vaultName })}`, 10_000);
    } else if (isLinkToken(token)) {
      new AcceptLinkModal(this, token).open();
    } else {
      new Notice(`Syncian: ${t("this link is incomplete. Scan the code again.")}`);
    }
  }

  // Called once the person agreed (AcceptLinkModal), with the passphrase
  // already checked against the vault, or null for one without encryption.
  async connectByLink(token: string, passphrase: string | null): Promise<void> {
    const s = this.settings;
    const { token: apiToken, email, identity, vault } = await this.api.redeemDeviceLink(token, deviceNameOf(this.app));
    s.apiToken = apiToken;
    s.identity = identity;
    if (email) s.email = email;
    s.vaultId = String(vault.id);
    s.vaultName = vaultLabel(vault);
    s.vaultKeyCheck = vault.key_check ?? "";
    if (passphrase !== null) s.passphrase = passphrase;
    s.needsPassphrase = false;
    s.paymentBlocked = false;
    await this.adoptVault(s.vaultId);
    this.invalidateCodec();
    await this.savePersisted();
    new Notice(`Syncian: ${t("connected to \"{name}\" — syncing.", { name: s.vaultName })}`);
    this.refreshViews();
    await this.activateView();
    void this.checkPublishAvailable();
    void this.syncNow(true);
  }

  get connected(): boolean {
    return Boolean(this.settings.apiToken && this.settings.vaultId);
  }

  private codecCache: Codec | null = null;

  invalidateCodec() {
    this.codecCache = null;
    this.passphraseGate.reset();
  }

  // A passphrase the vault turned down (or none at all): shown, not retried
  // and not reported on every cycle.
  passphraseGate = new PassphraseGate();

  // Plain vaults sync as-is; encrypted vaults (key_check set on the server)
  // require the passphrase to derive the key — otherwise the sync aborts.
  async resolveCodec(): Promise<Codec> {
    if (this.codecCache) return this.codecCache;
    if (!this.settings.vaultKeyCheck) {
      this.codecCache = new PlainCodec();
    } else {
      if (!this.settings.passphrase) {
        throw new PassphraseMissingError();
      }
      const key = await unlock(this.settings.passphrase, this.settings.vaultKeyCheck);
      this.codecCache = new CryptoCodec(key);
    }
    return this.codecCache;
  }

  // Auto-syncs (quiet=true) are suppressed while paused; a manual "Sync now"
  // still works — pressing the button is explicit enough intent.
  async syncNow(quiet = false) {
    if (!this.connected) {
      this.signal.stop();
      if (!quiet) new Notice(`Syncian: ${t("connect your account first (Settings → Syncian).")}`);
      return;
    }
    this.signal.refresh();
    // An encryption on this device runs its own sync cycles; a vault that
    // became encrypted elsewhere waits for its passphrase. Neither is helped
    // by a sync started from outside.
    if (this.settings.encryption) {
      if (!quiet) new Notice(`Syncian: ${t("this vault is being encrypted — see Settings → Syncian.")}`);
      return;
    }
    if (quiet && this.passphraseGate.blocks(this.settings.passphrase ?? "")) {
      this.setStatus(t("passphrase needed"));
      return;
    }
    if (this.settings.needsPassphrase) {
      if (!quiet) new Notice(`Syncian: ${t("this vault is now end-to-end encrypted — enter its passphrase in Settings → Syncian.")}`);
      this.setStatus(t("passphrase needed"));
      return;
    }
    // Auto-sync is held when the user paused, when we're waiting on a storage
    // payment (quota_exceeded), and when the account has no active plan
    // (payment_required). Either way, only an explicit "Sync now" gets past
    // this — see below, where a manual run clears the billing hold. Without
    // the billing holds, every timer tick would re-hit the same rejection and
    // report it again: the 1.0.14 quota storm.
    if (quiet && (this.settings.paused || this.settings.quotaBlocked || this.settings.paymentBlocked)) return;
    if (this.engine.busy) {
      // Don't just drop this — a file changed (or the periodic timer fired)
      // while a sync was already running, and nothing else guarantees that
      // change gets picked up soon. Run once more right after the current
      // cycle finishes instead of waiting for the next file event or the
      // next interval tick, which could be minutes away.
      this.pendingSync = true;
      if (!quiet) new Notice(`Syncian: ${t("a sync is already running.")}`);
      return;
    }
    // An explicit "Sync now" is a good moment to retry anything that hit a
    // permanent plan limit last time — e.g. right after upgrading — without
    // waiting for the file to change or Obsidian to restart. It's also the
    // "I've paid, resume" action: drop the storage hold so the cycle actually
    // runs (it re-sets below if we're still over quota).
    if (!quiet) {
      this.engine.clearBlocked();
      this.settings.quotaBlocked = false;
      this.settings.paymentBlocked = false;
    }
    try {
      this.setStatus(t("starting…"));
      const report = await this.engine.sync();
      if (report) {
        this.lastReport = report;
        this.lastReportAt = Date.now();
      }
      // A lost connection isn't a failure to back off from: the next attempt
      // comes when the device is back online (see the "online" listener).
      this.pendingSyncErrorStreak = report?.errors.length ? this.pendingSyncErrorStreak + 1 : 0;
      if (!quiet && report) {
        if (report.offline) new Notice(`Syncian: ${t("no connection — will sync as soon as it's back.")}`);
        else new Notice(`Syncian: ${[
          `↓${report.pulled} ↑${report.pushed}`,
          report.renamed ? t("{n} renamed", { n: report.renamed }) : "",
          report.merged ? t("{n} merged", { n: report.merged }) : "",
          report.conflicts ? tn("{n} conflict|{n} conflicts", report.conflicts) : "",
          report.interrupted ? t("{n} to finish when the connection is back", { n: report.interrupted }) : "",
          report.errors.length ? tn("{n} error — see console|{n} errors — see console", report.errors.length) : "",
        ].filter(Boolean).join(", ")}`);
      }
      if (report?.signedOut) {
        await this.signedOut();
        return;
      }
      if (report?.vaultGone) {
        await this.vaultGone();
        return;
      }
      if (report) {
        const due = noteConnectivity(this.settings, report, Date.now(), hostOf(this.settings.serverUrl));
        if (due) this.reportError("connectivity", due);
        await this.savePersisted();
      }
      if (report?.configApplied) {
        new Notice(
          `Syncian: ${tn("{n} plugin or settings file was updated from another device.|{n} plugin or settings files were updated from another device.", report.configApplied)} ` +
          t("Obsidian doesn't load changed plugins or themes on its own: restart it (or reload the plugin) to use them."),
          15_000
        );
      }
      if (report?.errors.length) console.warn("[obsync] sync errors:", report.errors);
      if (report?.errors.length || report?.problems.length) {
        this.reportError("sync", report.reportable.slice(0, 5).join("\n") || `${report.problems.length} file(s) skipped on this device`, summarize(report.problems));
      }
      // Out of storage: hold auto-sync and tell the user, once. We deliberately
      // don't reportError() this — it's a billing state, not a bug, and it's
      // what used to spam the ops channel every cycle. The server has already
      // pinged the user's Telegram to pay; here we just stop syncing until they
      // do and press Sync now again.
      // No active plan. Same treatment as running out of storage: pause,
      // say so once, and never reportError() it — it's a billing state, not
      // a bug, and the server has already nudged them in the bot.
      if (report?.paymentRequired) {
        if (!this.settings.paymentBlocked) {
          this.settings.paymentBlocked = true;
          await this.savePersisted();
        }
        new Notice(
          `Syncian: ${t("sync needs an active plan — paused. Choose one at {url}, then press “Sync now”. Your notes stay on this device.", { url: `${hostOf(this.settings.serverUrl)}/account` })}`,
          10_000
        );
      }
      if (report?.vaultReplaced) {
        await this.encryption.follow(report.vaultReplaced);
        return;
      }
      if (report?.vaultFrozen) {
        if (!quiet || !this.frozenNotified) {
          new Notice(`Syncian: ${t("this vault is being encrypted on another device. Your changes here will sync once that's done.")}`, 10_000);
        }
        this.frozenNotified = true;
        this.setStatus(t("waiting — vault being encrypted elsewhere"));
      } else if (report) {
        this.frozenNotified = false;
      }
      const held = this.engine.held.length;
      if (!held || !quiet || held !== this.heldDeletionsNotified) {
        this.hideHeldNotice();
        if (held) this.heldNotice = heldNotice(this);
      }
      this.reportHeld(held);
      if (held && held !== this.heldDeletionsNotified && report?.heldDiagnostic) this.reportError("sync", report.heldDiagnostic);
      this.heldDeletionsNotified = held;
      if (report?.quotaBlocked) {
        if (!this.settings.quotaBlocked) {
          this.settings.quotaBlocked = true;
          await this.savePersisted();
        }
        new Notice(
          `Syncian: ${t("storage full — sync paused. Free up space or upgrade, then press “Sync now” to resume.")}`,
          10_000
        );
      }
    } catch (e) {
      if (e instanceof WrongPassphraseError || e instanceof PassphraseMissingError) {
        // Not a failure to retry every cycle: the person has to act.
        const first = !this.passphraseGate.active;
        this.passphraseGate.reject(this.settings.passphrase ?? "");
        this.setStatus(t("passphrase needed"));
        if (!quiet || first) {
          new Notice(
            e instanceof WrongPassphraseError
              ? `Syncian: ${t("that passphrase doesn't open this vault. Check it in Settings → Syncian.")}`
              : `Syncian: ${t("this vault is encrypted — enter its passphrase in Settings → Syncian.")}`,
            10_000
          );
        }
        return;
      }
      this.pendingSyncErrorStreak++;
      console.error("[obsync] sync failed:", e);
      this.lastReport = { pulled: 0, pushed: 0, deletedLocal: 0, deletedRemote: 0, conflicts: 0, merged: 0, renamed: 0, changes: [], errors: [String(e)], reportable: [String(e)], problems: [], configApplied: 0, deferred: [], unwritablePaths: [], caseClashes: [], quotaBlocked: false, paymentRequired: false, vaultGone: false, heldDeletions: 0, interrupted: 0, offline: false, signedOut: false, vaultFrozen: false, vaultReplaced: null };
      this.lastReportAt = Date.now();
      // The first frames say where an unexpected failure (a TypeError, not
      // a refusal from the server) came from; file names never appear in them.
      const where = e instanceof Error && !(e instanceof ApiError) ? `\n${(e.stack ?? "").split("\n").slice(1, 7).join("\n")}` : "";
      this.reportError("sync failed", String(e) + where);
      if (!quiet) new Notice(`Syncian: ${t("sync failed — {error}", { error: errorText(e) })}`);
    } finally {
      if (this.settings.paused) this.setStatus(t("paused"));
      else if (this.settings.paymentBlocked) this.setStatus(t("plan required — paused"));
      else if (this.settings.quotaBlocked) this.setStatus(t("storage full — paused"));
      if (this.pendingSync) {
        this.pendingSync = false;
        if (this.pendingSyncErrorStreak > 0) {
          const delay = Math.min(PENDING_BACKOFF_MAX_MS, PENDING_BACKOFF_BASE_MS * 2 ** (this.pendingSyncErrorStreak - 1));
          window.setTimeout(() => void this.syncNow(true), delay);
        } else {
          void this.syncNow(true);
        }
      }
    }
  }

  // ---- encrypting a vault / changing its passphrase ----------------------
  //
  // Both copy the vault into a new one under a new key (see encrypt.ts and
  // the server's StartVaultEncryption): start → catch up → copy → switch this
  // device over → finish (the server deletes the old vault and redirects the
  // other devices). Every step is recorded in settings.encryption, so a
  // restart resumes rather than starting over.

  encryption!: VaultEncryption;

  encryptVault(passphrase: string): Promise<void> {
    return this.encryption.encrypt(passphrase);
  }

  resumeEncryption(): Promise<void> {
    new Notice(`Syncian: ${t("resuming the vault encryption.")}`);
    return this.encryption.resume();
  }

  cancelEncryption(): Promise<void> {
    return this.encryption.cancel();
  }

  get encryptionRunningNow(): boolean {
    return this.encryption.running;
  }

  enterPassphrase(passphrase: string): Promise<void> {
    return this.encryption.enterPassphrase(passphrase);
  }

  // The user's answer to a held mass deletion — see SyncEngine.push.
  resolveHeldDeletions(decision: "delete" | "restore") {
    this.engine.resolveHeldDeletions(decision);
    void this.syncNow();
  }

  // A newer release, once it has been out for a day (the directory takes a
  // while to offer it). Obsidian never updates plugins by itself, and fixes
  // only help those who have them.
  newerVersion: string | null = null;

  private async checkForUpdate(): Promise<void> {
    const key = "syncian-update-seen";
    try {
      const latest = (await this.api.config()).plugin_version;
      if (!latest || compareVersions(latest, this.manifest.version) <= 0) {
        this.newerVersion = null;
        return;
      }
      const seen = this.app.loadLocalStorage(key) as { version: string; at: number; told?: boolean } | null;
      if (seen?.version !== latest) {
        this.app.saveLocalStorage(key, { version: latest, at: Date.now() });
        return;
      }
      if (Date.now() - seen.at < UPDATE_GRACE_MS) return;
      this.newerVersion = latest;
      this.refreshViews();
      if (seen.told) return;
      this.app.saveLocalStorage(key, { ...seen, told: true });
      new Notice(`Syncian: ${t("version {version} is out. Open the Syncian panel to update, on your other devices too.", { version: latest })}`, 15_000);
    } catch {
      // Offline: the next check will do.
    }
  }

  hideHeldNotice(): void {
    this.heldNotice?.hide();
    this.heldNotice = null;
  }

  // Tells the server when the number of held deletions changes. Remembered
  // across restarts and only once it got through, so that an answer given
  // while offline still calls off the message in Telegram.
  private reportHeld(count: number): void {
    const key = "syncian-held-reported";
    if (!this.connected || Number(this.app.loadLocalStorage(key) ?? 0) === count) return;
    this.api.reportHeldDeletions(count).then(
      () => this.app.saveLocalStorage(key, String(count)),
      () => undefined // offline, or a server from before this existed
    );
  }

  async resumeIfPaid(): Promise<void> {
    if (!this.connected || !this.settings.paymentBlocked) return;
    try {
      const me = await this.api.me();
      // Servers before sync_entitled existed: any paid plan.
      const entitled = me.sync_entitled ?? me.plan !== "free";
      if (!entitled) return;
    } catch {
      return; // offline, or the server's busy: the next check will do
    }
    this.settings.paymentBlocked = false;
    await this.savePersisted();
    new Notice(`Syncian: ${t("your plan is active — sync resumed.")}`);
    void this.syncNow(true);
  }

  // The vault this device syncs no longer exists on the server. Unlink it —
  // the same thing the Unlink button does, and nothing more: every note stays
  // on this device. Settings then shows the link screen, where creating a
  // vault uploads the notes from here. Said once, not on every cycle.
  private async vaultGone(): Promise<void> {
    await this.forgetDeletedVault();
    new Notice(
      `Syncian: ${t("the cloud copy of this vault no longer exists — it was deleted, or removed after the plan ended. Your notes on this device are untouched. To sync again, open Settings → Syncian and create the vault again: your notes upload from here.")}`,
      0
    );
  }

  // Unlinks a vault whose cloud copy is gone — deleted here from settings,
  // or elsewhere (see vaultGone). Notes on this device are never touched.
  async forgetDeletedVault(): Promise<void> {
    this.signal.stop();
    this.settings.needsPassphrase = false;
    this.settings.vaultId = "";
    this.settings.vaultName = "";
    this.settings.vaultKeyCheck = "";
    this.invalidateCodec();
    await this.savePersisted();
    this.setStatus(t("cloud copy removed — your notes are safe here"));
    this.refreshViews();
  }

  // The server stopped accepting this device's login. Log out the same way
  // the Log out button does — the index stays, so logging back in and
  // linking the same vault picks up where it left off — and say so once,
  // instead of failing (and reporting the failure) every few minutes.
  private async signedOut(): Promise<void> {
    this.signal.stop();
    this.settings.apiToken = "";
    this.settings.identity = "";
    this.settings.vaultId = "";
    this.settings.vaultName = "";
    this.settings.vaultKeyCheck = "";
    this.invalidateCodec();
    await this.savePersisted();
    this.setStatus(t("signed out — log in again"));
    this.refreshViews();
    new Notice(
      `Syncian: ${t("this device was signed out of your Obsyncian account. Log in again in Settings → Syncian and pick your vault — sync carries on where it left off.")}`,
      0
    );
  }

  // Opt-out, on by default. Fire-and-forget: never awaited by a caller,
  // never throws — a failure to report an error must never itself become
  // an error. Only technical detail goes over the wire (error text, plugin
  // version, coarse OS), never note content or file names.
  // Tells the server once that the plugin was installed on this device and
  // vault, before anyone logs in: the only way to see whether people who got
  // a login code and never logged in installed the plugin at all. Anonymous:
  // the install id (which also ends this device's name once it logs in), the
  // version, desktop or mobile, and Obsidian's language. Skipped for anyone
  // already logged in, and tried again on the next start if it didn't go out.
  private async reportInstallOnce(): Promise<void> {
    const key = "syncian-install-reported";
    if (this.settings.apiToken || this.app.loadLocalStorage(key)) return;
    try {
      await this.api.reportInstall({
        install_id: installIdOf(this.app),
        version: this.manifest.version,
        platform: Platform.isMobile ? "mobile" : "desktop",
        lang: window.localStorage.getItem("language") || "en",
      });
      this.app.saveLocalStorage(key, "1");
    } catch {
      // Offline or blocked: the next start tries again.
    }
  }

  reportError(context: string, message: string, problems?: ProblemSummary[]) {
    if (!this.settings.reportErrors || !this.connected) return;
    // The same problems again and again: once is news, the rest is noise. The
    // server counts how many devices have them; one in a while is enough.
    if (problems?.length) {
      const sig = JSON.stringify(problems.map((p) => [p.stage, p.code, p.count]));
      const now = Date.now();
      if (sig === this.lastProblemSig && now - this.lastProblemSentAt < 6 * 3_600_000) return;
      this.lastProblemSig = sig;
      this.lastProblemSentAt = now;
    }
    this.api
      .reportError({
        context, message: redactPaths(message), plugin_version: this.manifest.version, platform: platformString(),
        ...(problems?.length ? { problems: problems.map((p) => ({ ...p, config_dir_custom: this.app.vault.configDir !== ".obsidian" })) } : {}),
      })
      .catch((e) => console.warn("[obsync] failed to report error:", e));
  }

  async togglePause() {
    this.settings.paused = !this.settings.paused;
    await this.savePersisted();
    if (this.engine.busy) {
      this.refreshViews(); // pick up the new button label; status keeps streaming
    } else {
      this.setStatus(this.settings.paused ? t("paused") : t("idle"));
    }
    new Notice(this.settings.paused
      ? `Syncian: ${t("sync paused — auto-sync is off until you resume.")}`
      : `Syncian: ${t("sync resumed.")}`);
    if (!this.settings.paused) void this.syncNow(true);
  }

  setStatus(text: string) {
    this.statusBarEl.setText(`Syncian: ${text}`);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_OBSYNC)) {
      if (leaf.view instanceof ObsyncStatusView) leaf.view.setStatus(text);
    }
  }

  refreshViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_OBSYNC)) {
      if (leaf.view instanceof ObsyncStatusView) leaf.view.render();
    }
  }

  publishRibbonEl: HTMLElement | null = null;
  publishAvailable = false;

  // One cheap call per session: Publish is a private beta, and the server
  // answers publish_not_available to accounts it isn't open to. Also re-run
  // after logging in or switching vaults.
  async checkPublishAvailable(): Promise<void> {
    if (!this.settings.apiToken) return this.setPublishAvailable(false);
    try {
      await this.api.listPublishSites();
      this.setPublishAvailable(true);
    } catch (e) {
      if (e instanceof ApiError && (e.code === "publish_not_available" || e.status === 401)) this.setPublishAvailable(false);
    }
  }

  setPublishAvailable(available: boolean): void {
    if (available === this.publishAvailable && this.publishRibbonEl?.isShown() === available) return;
    this.publishAvailable = available;
    this.publishRibbonEl?.toggle(available);
    if (!available) this.app.workspace.detachLeavesOfType(VIEW_TYPE_PUBLISH);
  }

  async activatePublishView() {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_PUBLISH);
    if (existing.length) {
      const view = existing[0].view;
      if (view instanceof PublishPanelView) view.refresh();
      await this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getRightLeaf(false);
    await leaf?.setViewState({ type: VIEW_TYPE_PUBLISH, active: true });
    if (leaf) await this.app.workspace.revealLeaf(leaf);
  }

  // app.setting isn't in Obsidian's published types, so don't count on it.
  private openSettings(): void {
    const { setting } = this.app as unknown as { setting?: { open?(): void; openTabById?(id: string): unknown } };
    setting?.open?.();
    setting?.openTabById?.(this.manifest.id);
  }

  async activateView() {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_OBSYNC);
    if (existing.length) {
      await this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getRightLeaf(false);
    await leaf?.setViewState({ type: VIEW_TYPE_OBSYNC, active: true });
    if (leaf) await this.app.workspace.revealLeaf(leaf);
  }

  // Wipe all shadow bases — must accompany every syncState reset (logout,
  // unlink, relink): bases are keyed by file_id and a different vault's ids
  // must never be able to collide with fresh ones.
  async clearBaseStore() {
    for (const id of await this.baseStore.list()) await this.baseStore.remove(id);
  }

  // Point the index at `vaultId`, clearing it only when that's a different
  // vault than the one it was built against. Every link/create/unlink path
  // goes through here so the decision lives in exactly one place.
  //
  // Clearing costs more than it looks: the next pull replays from cursor 0
  // with an empty index while every file is still on disk, and sync.ts's
  // 3-way merge is skipped entirely when there's no index entry (and the
  // shadow bases are gone too) — so every file that isn't byte-identical to
  // the server lands as a "(conflict …)" copy, ignoring the user's
  // "Automatically merge" setting. Re-linking the same vault must therefore
  // resume, not replay.
  async adoptVault(vaultId: string) {
    if (adoptVaultState(this.syncState, vaultId)) return;
    await this.clearBaseStore();
  }

  // One-shot at startup: drop bases whose file is no longer in the index
  // (deleted while the plugin was off, or left behind by an old bug).
  private async gcBaseStore() {
    for (const id of await this.baseStore.list()) {
      if (!this.syncState.files[id] && !id.startsWith("_")) await this.baseStore.remove(id);
    }
  }

  // Show the release-notes popup once per upgrade. On the very first run that
  // carries this feature `lastNotesVersion` is undefined — we set the baseline
  // silently so existing users don't get a retroactive popup for changes
  // they've already been using; the popup only fires on the *next* upgrade.
  private async maybeShowWhatsNew() {
    const current = this.manifest.version;
    if (this.lastNotesVersion && this.settings.showReleaseNotes && compareVersions(current, this.lastNotesVersion) > 0) {
      const entries = notesSince(this.lastNotesVersion, current);
      if (entries.length) new WhatsNewModal(this, entries).open();
    }
    if (this.lastNotesVersion !== current) {
      this.lastNotesVersion = current;
      await this.savePersisted();
    }
  }

  // data.json, or the spare copy when that one is there but unreadable: cut
  // off mid-write by a killed app or a full disk. One that isn't there at all
  // was removed, and starts afresh as it always did.
  private async readPersisted(): Promise<Partial<PersistedData> | null> {
    const stored: unknown = await this.loadData().catch((e: unknown) => {
      console.warn("[obsync] data.json is unreadable:", e);
      return null;
    });
    if (stored && typeof stored === "object") return stored;
    if (!(await this.app.vault.adapter.exists(`${this.pluginDir}/data.json`).catch(() => false))) return null;
    const spare = await this.backup.newest(installIdOf(this.app));
    if (spare) new Notice(`Syncian: ${t("the plugin's saved state was damaged, so the last good copy is in use. Nothing to do.")}`, 10_000);
    return spare;
  }

  async loadPersisted() {
    const data = await this.readPersisted();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data?.settings);
    // Saved before the choice existed: read it off the address.
    if (!data?.settings?.serverLocation) this.settings.serverLocation = locationFromUrl(this.settings.serverUrl);
    // A copy, not DEFAULT_SETTINGS' own object, which every load would share.
    this.settings.publishSites = { ...(this.settings.publishSites ?? {}) };
    this.lastNotesVersion = data?.lastNotesVersion;
    // Another install's mark found at startup is NOT taken as a second sync
    // tool: a vault copied or restored once, a re-added vault or cleared app
    // storage (a new install id) all look the same, and are harmless. Only
    // the file changing under a running plugin counts — see
    // onExternalSettingsChange. The next save puts this install's mark on it.
    // Older builds stored the interval in minutes; carry the value over once.
    const stored = data?.settings as { syncIntervalMinutes?: number; syncIntervalSeconds?: number } | undefined;
    if (stored?.syncIntervalMinutes && !stored.syncIntervalSeconds) {
      this.settings.syncIntervalSeconds = clampSyncInterval(stored.syncIntervalMinutes * 60);
    }
    this.syncState = data?.syncState ?? emptySyncState();
    // Indexes written before syncState carried a vaultId: adopt the vault
    // that's currently linked, so the first re-link after upgrading resumes
    // instead of replaying (which is the whole point of adoptVault).
    if (!this.syncState.vaultId && this.settings.vaultId) {
      this.syncState.vaultId = this.settings.vaultId;
    }
    this.backup.started({ settings: this.settings });
  }

  // Obsidian calls this when data.json changes on disk and it wasn't us. The
  // file is not reloaded — what's in memory is this device's truth — only
  // checked for another install's mark: one arriving while this plugin runs
  // means some other tool is copying the file here from another computer.
  async onExternalSettingsChange() {
    const data = (await this.loadData().catch(() => null)) as Partial<PersistedData> | null;
    if (!stateWrittenElsewhere(data?.stateOwner, installIdOf(this.app))) return;
    const first = !this.secondSyncDetected;
    this.secondSyncDetected = true;
    if (first) this.warnSecondSync();
  }

  // Once per session: a notice, the sidebar box (see view.ts), and one line
  // to the error channel so support sees it without asking.
  private warnSecondSync() {
    new Notice(`Syncian: ${t(SECOND_SYNC_TITLE)}. ${t(SECOND_SYNC_TEXT)}`, 30_000);
    this.reportError("sync", "data.json was last written by another install: a second sync tool is copying the plugin's state between devices");
    this.refreshViews();
  }

  // The sync engine calls this several times a cycle, and most cycles change
  // nothing — so don't rewrite data.json (the whole index, megabytes on a big
  // vault) unless something in it actually differs. lastSyncAt moves every
  // cycle by design; on its own it's only worth a write once in a while.
  async savePersisted() {
    const data = {
      settings: this.settings, syncState: this.syncState, lastNotesVersion: this.lastNotesVersion,
      stateOwner: installIdOf(this.app),
    } satisfies PersistedData;
    const { lastSyncAt, ...index } = this.syncState;
    let snapshot: string;
    try {
      snapshot = JSON.stringify({ ...data, syncState: index });
    } catch (e) {
      // Something that isn't plain data got into the settings or the index.
      // Name the field, so the report says where instead of just "circular".
      const where = findUnserializable(data, "data");
      throw new Error(`can't save Syncian's settings: ${where ?? "unknown field"} is not plain data (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`);
    }
    const syncedAt = lastSyncAt ?? 0;
    if (snapshot === this.lastSaved && syncedAt - this.lastSavedSyncAt < LAST_SYNC_SAVE_EVERY_MS) return;
    await this.saveData(data);
    this.lastSaved = snapshot;
    this.lastSavedSyncAt = syncedAt;
    await this.backup.saved(data);
  }

  // Kept for settings-tab convenience.
  async saveSettings() {
    await this.savePersisted();
  }
}

function platformString(): string {
  if (Platform.isIosApp) return "ios";
  if (Platform.isAndroidApp) return "android";
  if (Platform.isMacOS) return "macos";
  if (Platform.isWin) return "windows";
  if (Platform.isLinux) return "linux";
  return Platform.isMobile ? "mobile-other" : "desktop-other";
}

// The path to the first value JSON can't hold (a DOM node, a window, an
// event, a cycle), or null when there's none.
function findUnserializable(value: unknown, path: string, seen = new Set<object>()): string | null {
  if (value === null || typeof value !== "object") return typeof value === "function" ? null : null;
  if (typeof window !== "undefined" && (value === window || value instanceof Node || value instanceof Event)) return path;
  if (seen.has(value)) return `${path} (cycle)`;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    const found = findUnserializable(child, `${path}.${key}`, seen);
    if (found) return found;
  }
  seen.delete(value);
  return null;
}
