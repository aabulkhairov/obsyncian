import { App, Modal, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import { ConnectDeviceModal } from "./devicelink";
import { hiddenFolderName } from "./configstore";
import { ApiError, DEFAULT_SERVER_URL, MIRROR_SERVER_URL, findVaultByName, vaultLabel, type VaultDeletionPreview, type VaultInfo } from "./api";
import { makeKeyCheck, unlock } from "./crypto";
import { errorText, t, tn, uiLocale, type Key } from "./i18n";
import type ObsyncPlugin from "./main";
import type { PublishSelection } from "./publish";
import { PublishSettingsSection } from "./publishview";
import { type ConflictMode } from "./sync";
import { formatBytes } from "./util";

// Where Syncian connects. The address itself stays in serverUrl; this is what
// the person chose, and whether the plugin may switch on its own.
export type ServerLocation = "auto" | "worldwide" | "russia" | "custom";

// English, as i18n keys: shown through t().
export const SERVER_LOCATION_LABELS = {
  auto: "Automatic",
  worldwide: "Worldwide (obsyncian.com)",
  russia: "Russia (ru.obsyncian.com)",
  custom: "Custom server…",
} as const satisfies Record<ServerLocation, Key>;

// Settings saved before the choice existed carry only an address.
export function locationFromUrl(url: string): ServerLocation {
  const clean = url.trim().replace(/\/+$/, "");
  if (!clean || clean === DEFAULT_SERVER_URL) return "auto";
  if (clean === MIRROR_SERVER_URL) return "russia";
  return "custom";
}

// The address a choice stands for. A custom server keeps whatever was typed.
export function urlForLocation(location: ServerLocation, current: string): string {
  if (location === "russia") return MIRROR_SERVER_URL;
  if (location === "custom") return current;
  return DEFAULT_SERVER_URL;
}

// How the logged-out screen offers to log in: the bot's code or an emailed one.
export type LoginMethod = "telegram" | "email";

export interface ObsyncSettings {
  serverUrl: string;
  serverLocation: ServerLocation;
  // The login tab last chosen on this device; unset picks by whether an email was typed.
  loginMethod?: LoginMethod;
  email: string;
  identity: string;
  apiToken: string;
  vaultId: string;
  vaultName: string;
  vaultKeyCheck: string; // non-empty = E2EE vault; holds salt + key-check JSON
  passphrase: string;
  syncIntervalSeconds: number;
  excludedFolders: string;
  // Leave node_modules folders (a code project's installed libraries, often
  // tens of thousands of files) out of sync, wherever they are in the vault.
  skipNodeModules: boolean;
  conflictResolution: ConflictMode;
  paused: boolean;
  // Set automatically when the server rejects a push for quota_exceeded — the
  // vault owner is out of storage, so auto-sync is held (like `paused`) until
  // the user frees space / upgrades and presses "Sync now". Distinct from
  // `paused` so we can show a billing-specific message and never conflate it
  // with a deliberate user pause. Cleared by any manual sync.
  quotaBlocked: boolean;
  // Same shape as quotaBlocked, for "this account has no active plan".
  // Separate so the message can say what to actually do about it, and so
  // paying doesn't get confused with freeing up space.
  paymentBlocked: boolean;
  reportErrors: boolean;
  syncPlugins: boolean;
  hiddenFolders: string[]; // other hidden top-level folders this device syncs, e.g. ".beresta"
  showReleaseNotes: boolean;
  // Failed attempts to reach the server, summed up into one report a day —
  // see connectivity.ts.
  connectivity: ConnectivityTally | null;
  // Obsyncian Publish, per site id: what the site publishes, and what the
  // author has already agreed to make public. Kept on this device only (the
  // plugin's own folder never syncs), like everything else in here.
  publishSites: Record<string, PublishSiteLocal>;
  // The linked vault became encrypted (from another device, or a passphrase
  // change) and the passphrase on this device doesn't open it. Sync holds
  // until the right one is entered.
  needsPassphrase: boolean;
  // An "Encrypt this vault" / "Change passphrase" in progress on this device,
  // kept so it resumes after a restart. See ObsyncPlugin.encryptVault.
  encryption: EncryptionJob | null;
}

export interface PublishSiteLocal {
  selection: PublishSelection;
  // Vault paths (notes and attachments) covered by the last consent — see
  // newSinceConsent.
  consented: string[];
}

export interface ConnectivityTally {
  since: number; // epoch ms of the first failure in this tally
  failures: number;
  // Cycles that went through fine since the first failure. Optional: tallies
  // saved by 1.0.30 and earlier don't have it.
  successes?: number;
  last: string;
}

export interface EncryptionJob {
  sourceVaultId: string;
  targetVaultId: string;
  targetName: string;
  keyCheck: string;
  passphrase: string;
  // copying: filling the new vault; finishing: copied and switched over,
  // only the server's switch-over is left.
  stage: "copying" | "finishing";
  done: number;
  total: number;
  error?: string;
}

// A new passphrase (for a new vault, or encrypting/changing one). Existing
// passphrases are never re-checked against this — only new ones.
export const MIN_PASSPHRASE_LENGTH = 12;

export function passphraseProblem(passphrase: string): string | null {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return t("Use at least {n} characters. Four random words make a strong passphrase that's easy to type.", { n: MIN_PASSPHRASE_LENGTH });
  }
  return null;
}

export const MIN_SYNC_INTERVAL_S = 15;
export const MAX_SYNC_INTERVAL_S = 3600;

export function clampSyncInterval(value: number): number {
  if (Number.isNaN(value)) return DEFAULT_SETTINGS.syncIntervalSeconds;
  return Math.min(MAX_SYNC_INTERVAL_S, Math.max(MIN_SYNC_INTERVAL_S, Math.round(value)));
}

export const DEFAULT_SETTINGS: ObsyncSettings = {
  serverUrl: "https://obsyncian.com",
  serverLocation: "auto",
  email: "",
  identity: "",
  apiToken: "",
  vaultId: "",
  vaultName: "",
  vaultKeyCheck: "",
  passphrase: "",
  syncIntervalSeconds: 300,
  excludedFolders: "",
  skipNodeModules: true,
  conflictResolution: "merge",
  paused: false,
  quotaBlocked: false,
  paymentBlocked: false,
  reportErrors: true,
  syncPlugins: false,
  hiddenFolders: [],
  showReleaseNotes: true,
  connectivity: null,
  publishSites: {},
  needsPassphrase: false,
  encryption: null,
};

// The bot hands out codes as "<user prefix>-<6 digits>" ("K3-482910"); the
// email field below takes a bare 6-digit code. A value with a prefix therefore
// landed in the wrong box — catch it here rather than posting it with an empty
// email and surfacing the server's "param is missing" 400 as the explanation.
export const TELEGRAM_CODE_RE = /^[0-9A-Z]{1,6}-\d{6}$/i;

// The server treats a login with an existing device name as that device
// logging in again and drops the old session. Named only by platform and
// vault folder, two computers with the same folder name ("Lime Event",
// "Obsidian Vault") kept logging each other out. A short per-install id
// keeps them apart, while a re-login from the same install still replaces
// its own row.
export const INSTALL_ID_RE = /^[0-9A-Z]{4}$/;

// What this device calls itself when it logs in.
export function deviceNameOf(app: App): string {
  return deviceLabel(Platform.isMobile, app.vault.getName(), installIdOf(app));
}

// This install's id: one per device and vault, from Obsidian's local storage
// (app.loadLocalStorage, Obsidian 1.8.7+, hence manifest minAppVersion),
// which no file sync can copy, unlike data.json. Made on first use.
export function installIdOf(app: App): string {
  const key = "syncian-install-id";
  const stored: unknown = app.loadLocalStorage(key);
  if (typeof stored === "string" && INSTALL_ID_RE.test(stored)) return stored;
  const id = newInstallId();
  app.saveLocalStorage(key, id);
  return id;
}

// data.json records which install wrote it last. A different id there means
// something other than Syncian copied this file from another computer:
// iCloud Drive, Dropbox, Syncthing, Git. With it came that computer's login
// and its record of what is synced, and two computers then keep "correcting"
// each other's files: duplicated text, conflict markers, endless re-uploads.
export function stateWrittenElsewhere(owner: unknown, installId: string): boolean {
  return typeof owner === "string" && INSTALL_ID_RE.test(owner) && owner !== installId;
}

// i18n keys, shown through t().
export const SECOND_SYNC_TITLE = "Another sync tool is also syncing this vault";
export const SECOND_SYNC_TEXT =
  "Syncian's own settings file was changed from another computer, which happens when the vault folder is also synced by iCloud Drive (including Desktop & Documents), Dropbox, Syncthing or Git. Two sync tools on one folder fight over every edit: expect duplicated text and conflict markers. Keep the vault in a folder only Syncian syncs. If you just copied this vault here from another computer once, you can ignore this.";

export function newInstallId(): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export function deviceLabel(isMobile: boolean, vaultName: string, installId: string): string {
  return `${isMobile ? "Mobile" : "Desktop"} · ${vaultName} · ${installId}`;
}

// "Create vault" on a second device is the usual way people hit the vault
// limit: they meant to sync a vault they already have. The server's bare
// "Your plan allows 3 synced vault(s)." gave them no way forward.
// Where a plan is chosen: the account page, which every login method reaches
// (the bot's /upgrade is no use to someone who signed up by email).
export function plansUrl(serverUrl: string): string {
  return `${serverUrl.replace(/\/+$/, "")}/account#upgrade`;
}

// The Plan row in settings: only while there is something to say.
export function planNotice(trialUntil: string | null, paymentBlocked: boolean, locale?: string): { name: string; desc: string } | null {
  if (paymentBlocked) {
    return { name: t("Sync is paused"), desc: t("This account has no active plan. Your notes stay on this device.") };
  }
  const end = trialUntil ? new Date(trialUntil) : null;
  if (!end || Number.isNaN(end.getTime())) return null;
  const when = end.toLocaleString(locale ?? uiLocale(), { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  return { name: t("Free trial"), desc: t("Sync is free until {when}. Choose a plan before then to keep it from pausing.", { when }) };
}

export function createVaultErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === "vault_limit_reached") {
    return `Syncian: ${t("you already have the most vaults your plan allows. To sync one of them on this device, pick it under “Sync a vault you already have” instead of creating a new one.")}`;
  }
  return `Syncian: ${errorText(e)}`;
}

export function parseExcludes(excludedFolders: string): string[] {
  return excludedFolders
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Every rule the sync engine skips by: the user's folders plus the built-in
// one for node_modules (see isExcluded for the "**/" form).
export function syncExcludes(settings: Pick<ObsyncSettings, "excludedFolders" | "skipNodeModules">): string[] {
  return [...parseExcludes(settings.excludedFolders), ...(settings.skipNodeModules ? ["**/node_modules"] : [])];
}

type FetchState<T> = null | { error: string } | T;

export class ObsyncSettingTab extends PluginSettingTab {
  plugin: ObsyncPlugin;
  private pendingCode = "";
  private pendingTelegramCode = "";
  // The login tab picked on this screen, before it is saved.
  private loginMethod: LoginMethod | null = null;
  // Whether the folded server section was left open (it re-renders on change).
  private serverOpen = false;
  private pendingVaultName: string | null = null;
  // No section here *blocks* on the network: display() always paints
  // immediately and a fetch re-renders once it lands, so opening Settings
  // never hangs waiting on a server.
  private telegramState: FetchState<{ bot: string }> = null;
  // The Telegram config lookup is the one request we start unprompted — see
  // #displayTelegramLogin for why it can't wait for a button press.
  private telegramFetchStarted = false;
  private vaultsState: FetchState<{ vaults: import("./api").VaultInfo[] }> = null;
  // Also fetched unprompted once logged in: whether the account already has
  // vaults decides which linking path the screen leads with.
  private vaultsFetchStarted = false;
  // When the free trial ends, asked once each time Settings opens.
  private trialUntil: string | null = null;
  private trialFetchedFor = "";
  private publish: PublishSettingsSection;

  constructor(app: App, plugin: ObsyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.publish = new PublishSettingsSection(plugin, () => this.display());
  }

  // Fetched afresh each time Settings opens, so a site created or deleted
  // elsewhere (another device, the web) shows up.
  hide(): void {
    this.publish.reset();
    this.trialUntil = null;
    this.trialFetchedFor = "";
  }

  display(): void {
    const { containerEl } = this;
    const s = this.plugin.settings;
    containerEl.empty();

    if (s.apiToken) this.displayServer(containerEl);

    // The vault list belongs to one link attempt on one account: drop it
    // outside the link screen so coming back (another account, an unlink)
    // fetches a fresh one.
    if (!s.apiToken || s.vaultId) {
      this.vaultsState = null;
      this.vaultsFetchStarted = false;
    }

    if (!s.apiToken || !s.vaultId) this.publish.reset();

    if (!s.apiToken) {
      this.displayLogin(containerEl);
      this.displayServerFolded(containerEl);
      return;
    }

    new Setting(containerEl)
      .setName(t("Account"))
      .setDesc(s.identity || s.email)
      .addButton((btn) =>
        btn.setButtonText(t("Log out")).setWarning().onClick(async () => {
          if (s.encryption) {
            new Notice(`Syncian: ${t("finish or cancel the vault encryption first (below).")}`);
            return;
          }
          // Tell the server too, so the account stops listing this device.
          // Best-effort and not waited for: offline, the login simply lapses
          // after a month without syncing (and frees its slot then).
          if (s.apiToken) void this.plugin.api.logout().catch(() => {});
          s.apiToken = "";
          s.identity = "";
          s.needsPassphrase = false;
          s.vaultId = "";
          s.vaultName = "";
          s.vaultKeyCheck = "";
          // Deliberately keeps syncState and the shadow bases: logging back
          // in and re-linking the same vault then resumes where it left off.
          // Throwing them away is what turned a re-login into a burst of
          // conflict copies — see ObsyncPlugin.adoptVault, which clears them
          // if (and only if) a different vault is linked next. The index
          // holds paths and hashes, no credentials.
          this.plugin.invalidateCodec();
          await this.plugin.saveSettings();
          this.display();
        })
      );

    this.displayPlan(containerEl);

    if (!s.vaultId) {
      this.displayVaultLink(containerEl);
      return;
    }

    new Setting(containerEl)
      .setName(t("Synced vault"))
      .setDesc(
        t("\"{name}\" — all changes in this vault sync automatically.", { name: s.vaultName }) + " " +
        (s.vaultKeyCheck ? t("End-to-end encrypted.") : t("Not encrypted."))
      )
      .addButton((btn) =>
        btn.setButtonText(t("Unlink")).setWarning().onClick(async () => {
          if (s.encryption) {
            new Notice(`Syncian: ${t("finish or cancel the vault encryption first (below).")}`);
            return;
          }
          s.needsPassphrase = false;
          s.vaultId = "";
          s.vaultName = "";
          s.vaultKeyCheck = "";
          // Kept, as on log out: re-linking this same vault resumes, and
          // adoptVault clears the index if a different one is linked.
          this.plugin.invalidateCodec();
          await this.plugin.saveSettings();
          this.display();
          // People unlink expecting to free a device; unlinking only stops
          // syncing this vault.
          new Notice(`Syncian: ${t("vault unlinked. This device is still signed in to your account — use Log out above to free its device slot.")}`, 8000);
        })
      );

    if (!s.encryption && !s.needsPassphrase) {
      new Setting(containerEl)
        .setName(t("Connect another device"))
        .setDesc(t("Shows a QR code that signs your phone or another computer in to this vault."))
        .addButton((btn) => btn.setButtonText(t("Show the code")).onClick(() => new ConnectDeviceModal(this.plugin).open()));
    }

    new Setting(containerEl)
      .setName(t("Delete from the cloud"))
      .setDesc(
        t("Erases this vault from our servers for good: every file, the whole version history and sites published from it. Notes on this device stay as they are. Other devices stop syncing it.")
      )
      .addButton((btn) =>
        btn.setButtonText(t("Delete…")).setWarning().onClick(() => {
          if (s.encryption) {
            new Notice(`Syncian: ${t("finish or cancel the vault encryption first (below).")}`);
            return;
          }
          new DeleteVaultModal(this.app, this.plugin, s.vaultId, s.vaultName, () => this.display()).open();
        })
      );

    this.displayEncryption(containerEl);

    if (s.vaultKeyCheck && !s.needsPassphrase && !s.encryption) {
      new Setting(containerEl)
        .setName(t("Encryption passphrase"))
        .setDesc(t("Needed to decrypt this vault. Stored on this device only."))
        .addText((text) => {
          text.inputEl.type = "password";
          text.setValue(s.passphrase).onChange(async (value) => {
            s.passphrase = value;
            this.plugin.invalidateCodec();
            await this.plugin.saveSettings();
          });
        });
    }

    new Setting(containerEl)
      .setName(t("Sync interval"))
      .setDesc(t("Seconds between automatic syncs: {min}–{max} (default 300 = 5 minutes).", { min: MIN_SYNC_INTERVAL_S, max: MAX_SYNC_INTERVAL_S }))
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = String(MIN_SYNC_INTERVAL_S);
        text.inputEl.max = String(MAX_SYNC_INTERVAL_S);
        text.setValue(String(s.syncIntervalSeconds)).onChange(async (value) => {
          const parsed = parseInt(value, 10);
          if (Number.isNaN(parsed)) return; // mid-typing; keep the last valid value
          s.syncIntervalSeconds = clampSyncInterval(parsed);
          await this.plugin.saveSettings();
        });
        // Snap the visible value to the clamped one when the field loses focus.
        text.inputEl.addEventListener("blur", () => {
          text.setValue(String(s.syncIntervalSeconds));
        });
      });

    new Setting(containerEl)
      .setName(t("Excluded folders"))
      .setDesc(t("Comma-separated folder paths that never sync (e.g. Private, Scratch). Excluding a synced folder does not delete it from other devices."))
      .addTextArea((text) =>
        text.setPlaceholder(t("Private, Scratch")).setValue(s.excludedFolders).onChange(async (value) => {
          s.excludedFolders = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName(t("Skip node_modules folders"))
      .setDesc(t("A code project's node_modules can hold tens of thousands of files that npm install recreates on any computer. On: they stay on this device and aren't synced. Files already synced are not deleted anywhere."))
      .addToggle((toggle) =>
        toggle.setValue(s.skipNodeModules).onChange(async (value) => {
          s.skipNodeModules = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName(t("Conflict resolution"))
      .setDesc(t("Choose how conflicts are resolved when a note is independently modified on multiple devices."))
      .addDropdown((dd) =>
        dd
          .addOption("merge", t("Automatically merge"))
          .addOption("conflictFile", t("Create conflict file"))
          .setValue(s.conflictResolution)
          .onChange(async (value) => {
            s.conflictResolution = value as ConflictMode;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName(t("Send anonymous error reports"))
      .setDesc(t("Helps us fix bugs faster. Never includes note content or file names — only technical details like a file ID, plugin version, and OS. On by default; turn off any time."))
      .addToggle((toggle) =>
        toggle.setValue(s.reportErrors).onChange(async (value) => {
          s.reportErrors = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName(t("Show release notes after updates"))
      .setDesc(t("Pop up a short summary of what changed after Syncian updates. You can always reopen it with the “Syncian: What's new” command."))
      .addToggle((toggle) =>
        toggle.setValue(s.showReleaseNotes).onChange(async (value) => {
          s.showReleaseNotes = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName(t("Synchronize plugins & settings"))
      .setDesc(
        // configDir rather than a hardcoded folder name — the config folder
        // is user-configurable and this string is shown to them.
        t("Syncs your {folder} folder (plugins, themes, snippets, settings) across your devices through the same end-to-end encryption. Only the settings folder this device uses is synced: another device that keeps its settings in a differently named folder (Obsidian's “Override config folder”) is skipped, and other hidden folders are picked separately below. Off by default — desktop-only plugins may not work on mobile, and window layout is not synced. Your Obsyncian login and passphrase are never uploaded. Turn it on across all your devices for best results. It takes effect right away, but Obsidian loads changed plugins and themes only after a restart.", { folder: this.app.vault.configDir })
      )
      .addToggle((toggle) =>
        toggle.setValue(s.syncPlugins).onChange(async (value) => {
          s.syncPlugins = value;
          if (value) {
            // Backfill: while the toggle was off, config changes from other
            // devices were skipped but the cursor still advanced past them —
            // so there'd be nothing above the cursor to pull. Rewind the
            // cursor so this device re-pulls and applies the config already on
            // the server. Notes above the cursor are re-seen too, but skip
            // instantly as self-echo (their versions already match).
            this.plugin.syncState.cursor = 0;
          }
          await this.plugin.saveSettings();
          if (value) void this.plugin.syncNow(true);
        })
      );

    void this.displayHiddenFolders(containerEl.createDiv());

    new Setting(containerEl)
      .setName(t("Sync now"))
      .addButton((btn) =>
        btn.setButtonText(t("Sync")).setCta().onClick(() => this.plugin.syncNow())
      );

    this.publish.display(containerEl);
  }

  // Other hidden folders: one to add by name (a second device may not have it
  // yet), then a switch for each picked or found in the vault.
  private async displayHiddenFolders(el: HTMLElement): Promise<void> {
    const s = this.plugin.settings;
    const configDir = this.app.vault.configDir;
    const set = async (folder: string, on: boolean) => {
      const rest = s.hiddenFolders.filter((f) => f !== folder);
      s.hiddenFolders = on ? [...rest, folder].sort() : rest;
      await this.plugin.saveSettings();
      if (on) void this.plugin.syncNow(true);
    };

    let typed = "";
    new Setting(el)
      .setName(t("Hidden folders"))
      .setDesc(t("Folders whose name starts with a dot, such as .beresta, where some apps and plugins keep their data. Obsidian doesn't show them, so they sync only when picked here. Pick the same ones on every device. Turning one off deletes nothing."))
      .addText((text) => text.setPlaceholder(".beresta").onChange((value) => { typed = value; }))
      .addButton((btn) =>
        btn.setButtonText(t("Add")).onClick(async () => {
          if (!typed.trim()) return;
          const folder = hiddenFolderName(typed, configDir);
          if (!folder) {
            new Notice(`Syncian: ${t("This folder can't be synced. Enter the name of one hidden folder at the top of the vault, other than .git, .trash and Obsidian's settings.")}`);
            return;
          }
          await set(folder, true);
          el.empty();
          await this.displayHiddenFolders(el);
        })
      );

    const found = await this.plugin.configStore.findHidden(this.app.vault.getRoot().path).catch(() => []);
    for (const folder of [...new Set([...s.hiddenFolders, ...found])].sort()) {
      new Setting(el)
        .setName(folder)
        .addToggle((toggle) => toggle.setValue(s.hiddenFolders.includes(folder)).onChange((on) => set(folder, on)));
    }
  }

  // Logged out: one switch between the two ways to log in, then two numbered
  // steps for the chosen one. Only the chosen way's fields are on screen, so a
  // code can't land in the other way's box, and each code is named for where
  // it comes from ("Telegram code", "Email code").
  private displayLogin(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    const method: LoginMethod = this.loginMethod ?? s.loginMethod ?? (s.email ? "email" : "telegram");

    containerEl.createEl("p", {
      cls: "obsync-login-lead",
      text: t("Log in to sync this vault across your devices. The first day is free, no card needed."),
    });
    const tabs = containerEl.createDiv({ cls: "obsync-login-switch" });
    for (const [value, label] of [["telegram", "Telegram"], ["email", t("Email")]] as const) {
      const tab = tabs.createEl("button", { text: label, cls: value === method ? "is-active" : "" });
      tab.setAttr("aria-pressed", String(value === method));
      tab.addEventListener("click", () => void this.switchLoginMethod(value));
    }
    containerEl.createDiv({ cls: "obsync-login-hint setting-item-description", text: t("Use the one you signed up with.") });

    if (method === "telegram") this.displayTelegramLogin(containerEl);
    else this.displayEmailLogin(containerEl);
  }

  private async switchLoginMethod(method: LoginMethod, telegramCode?: string): Promise<void> {
    this.loginMethod = method;
    if (telegramCode !== undefined) this.pendingTelegramCode = telegramCode;
    this.plugin.settings.loginMethod = method;
    await this.plugin.saveSettings();
    this.display();
  }

  // A setting row whose name starts with its step number.
  private step(containerEl: HTMLElement, n: number, name: string, desc: string): Setting {
    const setting = new Setting(containerEl).setName(name).setDesc(desc).setClass("obsync-login-step");
    const num = setting.nameEl.createSpan({ cls: "obsync-step-num", text: String(n) });
    setting.nameEl.prepend(num);
    return setting;
  }

  private displayEmailLogin(containerEl: HTMLElement): void {
    const s = this.plugin.settings;

    this.step(containerEl, 1, t("Your email"), t("We'll send a 6-digit code to this address."))
      .addText((text) =>
        text.setPlaceholder("you@example.com").setValue(s.email).onChange(async (value) => {
          s.email = value.trim();
          await this.plugin.saveSettings();
        })
      )
      .addButton((btn) =>
        btn.setButtonText(t("Email me a code")).onClick(async () => {
          if (!s.email) {
            new Notice(`Syncian: ${t("type your email first.")}`);
            return;
          }
          try {
            await this.plugin.api.requestCode(s.email);
            new Notice(`Syncian: ${t("code sent — check your inbox.")}`);
          } catch (e) {
            new Notice(`Syncian: ${errorText(e)}`);
          }
        })
      );

    this.step(containerEl, 2, t("Email code"), t("Six digits from the email. Works for 10 minutes."))
      .addText((text) =>
        text.setPlaceholder("123456").onChange((v) => {
          this.pendingCode = v.trim();
          // A bot code pasted here belongs to the other tab: take it there.
          if (TELEGRAM_CODE_RE.test(this.pendingCode)) {
            new Notice(`Syncian: ${t("that's a Telegram code — switched to the Telegram tab.")}`);
            void this.switchLoginMethod("telegram", this.pendingCode);
          }
        })
      )
      .addButton((btn) =>
        btn.setButtonText(t("Log in")).setCta().onClick(async () => {
          if (!s.email) {
            new Notice(`Syncian: ${t("type your email in step 1 first.")}`);
            return;
          }
          try {
            const res = await this.plugin.api.verify(s.email, this.pendingCode, this.deviceName());
            await this.completeLogin(res.token, res.identity ?? res.email, res.email);
          } catch (e) {
            new Notice(`Syncian: ${errorText(e)}`);
          }
        })
      );
  }

  // The bot hands out codes like "K3-482910". Its button opens the bot with a
  // "code" start link, so the bot answers with a fresh code straight away. The
  // code field is always on screen: people often arrive already holding one.
  private displayTelegramLogin(containerEl: HTMLElement): void {
    const state = this.telegramState;
    if (state === null) void this.fetchTelegramConfig();

    const get = this.step(containerEl, 1, t("Get a Telegram code"), t("The bot sends a code that looks like K3-482910. It works for 30 minutes."));
    if (state && "bot" in state) {
      get.addButton((btn) =>
        btn.setButtonText(t("Open {name}", { name: `@${state.bot}` })).onClick(() => window.open(`https://t.me/${state.bot}?start=code`))
      );
    } else if (state && "error" in state) {
      get.setDesc(t("Couldn't reach the server: {error}", { error: state.error })).addButton((btn) =>
        btn.setButtonText(t("Retry")).onClick(() => {
          this.telegramState = null;
          this.telegramFetchStarted = false;
          this.display();
        })
      );
    } else {
      get.addButton((btn) => btn.setDisabled(true).setButtonText(t("Checking…")));
    }

    this.step(containerEl, 2, t("Telegram code"), t("Paste the code from the bot."))
      .addText((text) =>
        text.setPlaceholder("K3-482910").setValue(this.pendingTelegramCode).onChange((v) => (this.pendingTelegramCode = v.trim()))
      )
      .addButton((btn) =>
        btn.setButtonText(t("Log in")).setCta().onClick(async () => {
          try {
            const res = await this.plugin.api.verifyTelegram(this.pendingTelegramCode, this.deviceName());
            await this.completeLogin(res.token, res.identity, res.email ?? "");
          } catch (e) {
            new Notice(`Syncian: ${errorText(e)}`);
          }
        })
      );
  }

  // Which server to use, where it rarely matters: folded under the login.
  // Open if someone already set their own server.
  private displayServerFolded(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    const details = containerEl.createEl("details", { cls: "obsync-login-server" });
    details.createEl("summary", { text: `${t("Server")} · ${t(SERVER_LOCATION_LABELS[s.serverLocation])}` });
    details.open = this.serverOpen || s.serverLocation === "custom";
    details.addEventListener("toggle", () => (this.serverOpen = details.open));
    this.displayServer(details);
  }

  private displayServer(el: HTMLElement): void {
    const s = this.plugin.settings;
    new Setting(el)
      .setName(t("Server location"))
      .setDesc(
        t("Where Syncian connects. Automatic switches to the Russia mirror by itself if obsyncian.com can't be reached.") +
        (s.serverLocation === "auto" && s.serverUrl === MIRROR_SERVER_URL ? ` ${t("Right now it is using the Russia mirror.")}` : "")
      )
      .addDropdown((dropdown) => {
        for (const [value, label] of Object.entries(SERVER_LOCATION_LABELS)) dropdown.addOption(value, t(label));
        dropdown.setValue(s.serverLocation).onChange(async (value) => {
          s.serverLocation = value as ServerLocation;
          s.serverUrl = urlForLocation(s.serverLocation, s.serverUrl);
          await this.plugin.saveSettings();
          this.display();
        });
      });

    if (s.serverLocation === "custom") {
      new Setting(el)
        .setName(t("Server URL"))
        .setDesc(t("The address of your own Obsyncian server."))
        .addText((text) =>
          text.setValue(s.serverUrl).onChange(async (value) => {
            s.serverUrl = value.trim();
            await this.plugin.saveSettings();
          })
        );
    }
  }

  // Fire-and-forget: display() has already painted by the time this resolves,
  // and the re-render swaps "Checking…" for the code field (or for Retry).
  private async fetchTelegramConfig(): Promise<void> {
    if (this.telegramFetchStarted) return;
    this.telegramFetchStarted = true;
    try {
      const { telegram_bot, telegram_login } = await this.plugin.api.config();
      this.telegramState =
        telegram_login && telegram_bot ? { bot: telegram_bot } : { error: t("not available on this server") };
    } catch (e) {
      this.telegramState = { error: errorText(e) };
    }
    // They may have logged in (or left) while this was in flight — repainting
    // the login screen over the account view would be worse than doing nothing.
    if (!this.plugin.settings.apiToken) this.display();
  }

  private displayPlan(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    void this.fetchTrial();
    const notice = planNotice(this.trialUntil, s.paymentBlocked);
    if (!notice) return;
    new Setting(containerEl)
      .setName(notice.name)
      .setDesc(notice.desc)
      .addButton((btn) => btn.setButtonText(t("Choose a plan")).setCta().onClick(() => window.open(plansUrl(s.serverUrl))));
  }

  // Repaints only when there is a trial to show, so Settings doesn't redraw
  // under someone typing. Older servers don't send trial_until.
  private async fetchTrial(): Promise<void> {
    const token = this.plugin.settings.apiToken;
    if (this.trialFetchedFor === token) return;
    this.trialFetchedFor = token;
    this.trialUntil = null;
    try {
      const { trial_until } = await this.plugin.api.me();
      // Settings closed, or another account logged in, while this was in flight.
      if (!trial_until || this.trialFetchedFor !== token || this.plugin.settings.apiToken !== token) return;
      this.trialUntil = trial_until;
      this.display();
    } catch {
      // offline: nothing to show, and nothing worth an error
    }
  }

  private deviceName(): string {
    return deviceNameOf(this.app);
  }

  private async completeLogin(token: string, identity: string, email: string): Promise<void> {
    const s = this.plugin.settings;
    s.apiToken = token;
    s.identity = identity;
    if (email) s.email = email;
    await this.plugin.saveSettings();
    new Notice(`Syncian: ${t("logged in.")}`);
    this.display();
  }

  // Encrypting the linked vault (or changing its passphrase), an encryption in
  // progress, or a vault that became encrypted elsewhere and needs its
  // passphrase here.
  private displayEncryption(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    const job = s.encryption;

    if (job) {
      const running = this.plugin.encryptionRunningNow;
      const progress = job.total ? ` ${t("{done} of {total} files copied.", { done: job.done, total: job.total })}` : "";
      const setting = new Setting(containerEl)
        .setName(job.stage === "finishing" ? t("Finishing encryption") : t("Encryption in progress"))
        .setDesc(
          (running ? t("Encrypting this vault — keep Obsidian open.") : t("Paused.")) + progress +
          (job.error ? ` ${t("Last error: {error}", { error: job.error })}` : "") +
          ` ${t("Your notes are safe either way: nothing changes until the encrypted copy is complete.")}`
        );
      if (!running) {
        setting.addButton((btn) =>
          btn.setButtonText(t("Resume")).setCta().onClick(() => {
            void this.plugin.resumeEncryption();
            window.setTimeout(() => this.display(), 300);
          })
        );
        if (job.stage === "copying") {
          setting.addButton((btn) =>
            btn.setButtonText(t("Cancel")).onClick(async () => {
              try {
                await this.plugin.cancelEncryption();
              } catch (e) {
                new Notice(`Syncian: ${t("couldn't cancel — {error}", { error: errorText(e) })}`);
              }
              this.display();
            })
          );
        }
      }
      return;
    }

    if (s.needsPassphrase) {
      let entered = "";
      new Setting(containerEl)
        .setName(t("Passphrase needed"))
        .setDesc(
          t("This vault is now end-to-end encrypted. Enter its passphrase to keep syncing — the one set on the device that encrypted it (for a shared vault, ask its owner).")
        )
        .addText((text) => {
          text.inputEl.type = "password";
          text.setPlaceholder(t("passphrase")).onChange((value) => {
            entered = value;
          });
        })
        .addButton((btn) =>
          btn.setButtonText(t("Unlock")).setCta().onClick(async () => {
            try {
              await this.plugin.enterPassphrase(entered);
              new Notice(`Syncian: ${t("unlocked — syncing.")}`);
              this.display();
            } catch (e) {
              new Notice(`Syncian: ${errorText(e)}`);
            }
          })
        );
      return;
    }

    const encrypted = !!s.vaultKeyCheck;
    new Setting(containerEl)
      .setName(encrypted ? t("Change passphrase") : t("Encrypt this vault"))
      .setDesc(
        encrypted
          ? t("Re-encrypts the whole vault under a new passphrase. Your other devices will ask for the new one.")
          : t("Turns on end-to-end encryption for this vault: after this, nobody but you — not even us — can read your notes or file names in the cloud.")
      )
      .addButton((btn) => {
        if (!encrypted) btn.setCta();
        btn.setButtonText(encrypted ? t("Change passphrase…") : t("Encrypt this vault…")).onClick(() => {
          new EncryptVaultModal(this.app, encrypted ? "change" : "encrypt", async (passphrase) => {
            window.setTimeout(() => this.display(), 300);
            await this.plugin.encryptVault(passphrase);
            this.display();
          }).open();
        });
      });
  }

  private displayVaultLink(containerEl: HTMLElement): void {
    const s = this.plugin.settings;
    if (this.pendingVaultName === null) this.pendingVaultName = this.app.vault.getName();

    new Setting(containerEl)
      .setName(t("Encryption passphrase"))
      .setDesc(
        t("Encrypts everything on this device before upload — we can never read your notes. For a new vault, use at least {n} characters; four random words work well. You'll need it on every device; if you lose it, your synced data is unrecoverable.", { n: MIN_PASSPHRASE_LENGTH })
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder(t("passphrase")).setValue(s.passphrase).onChange(async (value) => {
          s.passphrase = value;
          this.plugin.invalidateCodec();
          await this.plugin.saveSettings();
        });
      });

    // A second device should almost always join an existing vault, so when
    // the account has any, that path comes first and "Create" steps back.
    void this.fetchVaults();
    const state = this.vaultsState;
    const hasExisting = !!state && "vaults" in state && state.vaults.length > 0;
    if (hasExisting) this.displayExistingVaults(containerEl);

    new Setting(containerEl)
      .setName(hasExisting ? t("Or create a new vault") : t("Vault name"))
      .setDesc(
        hasExisting
          ? t("Only for a separate vault that isn't synced anywhere yet. Shown in the vault picker on other devices.")
          : t("Shown in the vault picker on other devices. Defaults to this folder's name.")
      )
      .addText((text) =>
        text.setValue(this.pendingVaultName!).onChange((value) => {
          this.pendingVaultName = value;
        })
      );

    new Setting(containerEl)
      .setName(hasExisting ? "" : t("Link a vault"))
      .setDesc(hasExisting ? "" : t("Create a new synced vault on the server, or pick an existing one to pull it into this vault."))
      .addButton((btn) => {
        if (!hasExisting) btn.setCta();
        btn.setButtonText(t("Create vault")).onClick(async () => {
          const name = this.pendingVaultName?.trim() || this.app.vault.getName();
          const duplicate = await this.findDuplicateVault(name);
          if (duplicate) {
            new DuplicateVaultModal(this.app, duplicate, {
              onLink: () => void this.linkToVault(duplicate),
              onCreateAnyway: () => this.confirmEncryptionAndCreate(),
            }).open();
            return;
          }
          this.confirmEncryptionAndCreate();
        });
      });

    if (!hasExisting) this.displayExistingVaults(containerEl);
  }

  // Fire-and-forget, like fetchTelegramConfig: display() paints first and
  // this re-renders once the list lands.
  private async fetchVaults(): Promise<void> {
    if (this.vaultsFetchStarted) return;
    this.vaultsFetchStarted = true;
    try {
      const { vaults } = await this.plugin.api.listVaults();
      this.vaultsState = { vaults };
    } catch (e) {
      this.vaultsState = { error: errorText(e) };
    }
    // Linked meanwhile (or logged out) — the link screen is gone, leave it.
    const s = this.plugin.settings;
    if (s.apiToken && !s.vaultId) this.display();
  }

  // Best-effort only: a lost/reset local vaultId (reinstall, logout, cleared
  // plugin data) is what leads someone to press "Create vault" when they
  // already have one by this name — see DuplicateVaultModal. If the lookup
  // itself fails, don't let that block creating a vault; just skip the warning.
  private async findDuplicateVault(name: string): Promise<VaultInfo | undefined> {
    try {
      const { vaults } = await this.plugin.api.listVaults();
      return findVaultByName(vaults, name);
    } catch {
      return undefined;
    }
  }

  private confirmEncryptionAndCreate(): void {
    const s = this.plugin.settings;
    // Encryption must be a decision, not an accident of an empty field:
    // with no passphrase, make the user explicitly pick plaintext.
    if (!s.passphrase) {
      new UnencryptedConfirmModal(this.app, (syncPlaintext) => {
        if (syncPlaintext) void this.createVault();
        // "Set a passphrase" → just stay on the tab; field is right above.
      }).open();
      return;
    }
    const problem = passphraseProblem(s.passphrase);
    if (problem) {
      new Notice(`Syncian: ${problem}`, 10_000);
      return;
    }
    void this.createVault();
  }

  private async createVault(): Promise<void> {
    const s = this.plugin.settings;
    const name = this.pendingVaultName?.trim() || this.app.vault.getName();
    try {
      let keyCheck: string | undefined;
      if (s.passphrase) {
        ({ keyCheck } = await makeKeyCheck(s.passphrase));
      }
      const vault = await this.plugin.api.createVault(name, keyCheck);
      s.vaultId = String(vault.id);
      s.vaultName = vault.name;
      s.vaultKeyCheck = keyCheck ?? "";
      // A brand-new vault is empty, but a leftover index would make the push
      // scan skip every file whose mtime/size still matches — nothing would
      // ever upload. adoptVault clears it (the id is always new here).
      await this.plugin.adoptVault(s.vaultId);
      this.plugin.invalidateCodec();
      await this.plugin.saveSettings();
      new Notice(`Syncian: ${keyCheck
        ? t("vault \"{name}\" created and linked (end-to-end encrypted).", { name: vault.name })
        : t("vault \"{name}\" created and linked (unencrypted).", { name: vault.name })}`);
      this.display();
    } catch (e) {
      new Notice(createVaultErrorMessage(e), 10_000);
      if (e instanceof ApiError && e.code === "vault_limit_reached") {
        // Refresh the list so the picker it points to is on screen and current.
        this.vaultsState = null;
        this.vaultsFetchStarted = false;
        this.display();
      }
    }
  }

  // Shared by the "Existing vaults" dropdown and DuplicateVaultModal's
  // "Link to existing vault" choice.
  private async linkToVault(vault: VaultInfo): Promise<void> {
    const s = this.plugin.settings;
    if (vault.key_check) {
      if (!s.passphrase) {
        new Notice(`Syncian: ${t("this vault is encrypted — enter its passphrase above first.")}`);
        return;
      }
      try {
        await unlock(s.passphrase, vault.key_check);
      } catch (e) {
        new Notice(`Syncian: ${errorText(e)}`);
        return;
      }
    }
    s.vaultId = String(vault.id);
    s.vaultName = vaultLabel(vault); // shared vaults show as "@owner — Name" everywhere
    s.vaultKeyCheck = vault.key_check ?? "";
    await this.plugin.adoptVault(s.vaultId);
    this.plugin.invalidateCodec();
    await this.plugin.saveSettings();
    new Notice(`Syncian: ${t("linked \"{name}\" — next sync will merge its contents into this vault.", { name: s.vaultName })}`);
    this.display();
  }

  private displayExistingVaults(containerEl: HTMLElement): void {
    const state = this.vaultsState;
    const name = t("Sync a vault you already have");

    if (state && "vaults" in state) {
      const existing = new Setting(containerEl).setName(name);
      if (!state.vaults.length) {
        existing.setDesc(t("No vaults on this account yet."));
        return;
      }
      existing
        .setDesc(t("Pick the vault you sync on your other devices. Enter its passphrase above first if it's encrypted."))
        .addDropdown((dd) => {
          dd.addOption("", t("Choose a vault…"));
          for (const v of state.vaults) dd.addOption(String(v.id), vaultLabel(v));
          dd.setValue("");
          dd.onChange(async (id) => {
            const vault = state.vaults.find((v) => String(v.id) === id);
            if (!vault) return;
            await this.linkToVault(vault);
          });
        });
      return;
    }

    const setting = new Setting(containerEl).setName(name);
    if (state && "error" in state) {
      setting.setDesc(t("Couldn't load your vaults: {error}", { error: state.error })).addButton((btn) =>
        btn.setButtonText(t("Retry")).onClick(() => {
          this.vaultsState = null;
          this.vaultsFetchStarted = false;
          this.display();
        })
      );
      return;
    }
    setting.setDesc(t("Loading your vaults…"));
  }
}

// Shown when "Create vault" is pressed with an empty passphrase — plaintext
// sync stays available, but it has to be an explicit choice, never a default
// someone stumbles into by skipping a field.
class UnencryptedConfirmModal extends Modal {
  constructor(app: App, private onChoice: (syncPlaintext: boolean) => void) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(t("Sync without encryption?"));
    this.contentEl.createEl("p", {
      text: t("You haven't set an encryption passphrase. Without one, your notes are stored unencrypted on our servers — we could technically read them."),
    });
    this.contentEl.createEl("p", {
      text: t("With a passphrase, notes and file names are end-to-end encrypted on your device. The trade-off: if you lose the passphrase, your synced data is unrecoverable."),
    });

    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const setBtn = buttons.createEl("button", { text: t("Set a passphrase"), cls: "mod-cta" });
    setBtn.onclick = () => {
      this.close();
      this.onChoice(false);
    };
    // Still possible, but no longer a button standing level with the safe
    // choice: unencrypted is the exception you have to go looking for.
    const plain = this.contentEl.createEl("a", {
      text: t("I understand — sync this vault without encryption"),
      cls: "obsync-muted",
      href: "#",
    });
    plain.onclick = (ev) => {
      ev.preventDefault();
      this.close();
      this.onChoice(true);
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

// "Delete from the cloud": the first confirmation is this dialog, which
// says what gets erased (asked from the server, so the numbers are the
// cloud's, not this device's); the second is typing the vault's name. The
// server checks the name too, so a stray request can't erase anything.
class DeleteVaultModal extends Modal {
  constructor(
    app: App,
    private plugin: ObsyncPlugin,
    private vaultId: string,
    private vaultName: string,
    private onDeleted: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(t("Delete \"{name}\" from the cloud?", { name: this.vaultName }));
    const status = this.contentEl.createEl("p", { text: t("Checking what's stored…"), cls: "obsync-muted" });
    this.plugin.api.vaultDeletionPreview(this.vaultId).then(
      (preview) => {
        status.remove();
        this.renderConfirm(preview);
      },
      (e) => {
        status.removeClass("obsync-muted");
        status.setText(
          e instanceof ApiError && e.status === 404
            ? t("Only the vault's owner can delete it. To stop syncing it on this device, use Unlink instead.")
            : t("Couldn't reach the server: {error}", { error: errorText(e) })
        );
        const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
        buttons.createEl("button", { text: t("Close") }).onclick = () => this.close();
      }
    );
  }

  private renderConfirm(preview: VaultDeletionPreview): void {
    const el = this.contentEl;
    const files = `${tn("{n} file|{n} files", preview.files)}, ${formatBytes(preview.size)}`;
    el.createEl("p", { text: t("The cloud copy holds {files}. Deleting erases from our servers, for good:", { files }) });
    const list = el.createEl("ul");
    list.createEl("li", { text: t("every file of this vault and its whole version history") });
    if (preview.published_sites > 0) {
      list.createEl("li", { text: tn("{n} published site — the links stop working|{n} published sites — the links stop working", preview.published_sites) });
    }
    if (preview.collaborators > 0) {
      list.createEl("li", { text: tn("access for {n} collaborator — they are notified|access for {n} collaborators — they are notified", preview.collaborators) });
    }
    el.createEl("p", {
      text: t("Notes on this device are not touched. Your other devices stop syncing this vault. This can't be undone."),
    });

    el.createEl("p", { text: t("Type the vault's name — {name} — to confirm:", { name: preview.name }) });
    const input = el.createEl("input", { type: "text", cls: "obsync-confirm-name", attr: { placeholder: preview.name, autocomplete: "off" } });

    const buttons = el.createDiv({ cls: "modal-button-container" });
    const del = buttons.createEl("button", { text: t("Delete forever"), cls: "mod-warning" });
    del.disabled = true;
    input.oninput = () => {
      del.disabled = input.value.trim() !== preview.name;
    };
    del.onclick = async () => {
      del.disabled = true;
      input.disabled = true;
      try {
        await this.plugin.api.deleteVault(this.vaultId, input.value.trim());
      } catch (e) {
        del.disabled = false;
        input.disabled = false;
        new Notice(`Syncian: ${t("couldn't delete the vault — {error}", { error: errorText(e) })}`, 10_000);
        return;
      }
      await this.plugin.forgetDeletedVault();
      this.close();
      this.onDeleted();
      new Notice(`Syncian: ${t("\"{name}\" was deleted from the cloud. Your notes on this device are untouched.", { name: preview.name })}`, 10_000);
    };
    buttons.createEl("button", { text: t("Cancel") }).onclick = () => this.close();
    input.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

// Shown when "Create vault" would duplicate a name the account already has.
// The server never rejects this (see findVaultByName in api.ts) — a device
// that lost its local vaultId (reinstall, logout, cleared plugin data) would
// otherwise silently end up with two same-named vaults and no way to tell
// which is which.
class DuplicateVaultModal extends Modal {
  constructor(
    app: App,
    private existing: VaultInfo,
    private choices: { onLink: () => void; onCreateAnyway: () => void }
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(t("You already have a vault with this name"));
    this.contentEl.createEl("p", {
      text: t("Your account already has a synced vault called \"{name}\". If this device lost track of it (reinstall, logout, or reset settings), linking to the existing one keeps everything together instead of splitting it across two separate vaults.", { name: this.existing.name }),
    });

    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const linkBtn = buttons.createEl("button", { text: t("Link to existing vault"), cls: "mod-cta" });
    linkBtn.onclick = () => {
      this.close();
      this.choices.onLink();
    };
    const createBtn = buttons.createEl("button", { text: t("Create a separate vault anyway") });
    createBtn.onclick = () => {
      this.close();
      this.choices.onCreateAnyway();
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

// "Encrypt this vault" / "Change passphrase": the new passphrase twice, what
// happens, and what can't be undone. The work itself runs in the plugin
// (ObsyncPlugin.encryptVault) and reports progress in settings.
class EncryptVaultModal extends Modal {
  private passphrase = "";
  private confirmation = "";

  constructor(
    app: App,
    private mode: "encrypt" | "change",
    private onSubmit: (passphrase: string) => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const encrypting = this.mode === "encrypt";
    this.titleEl.setText(encrypting ? t("Encrypt this vault") : t("Change the passphrase"));
    const intro = this.contentEl.createEl("ul");
    for (const line of [
      encrypting
        ? t("Your notes and file names are encrypted on this device before upload. Nobody else — not even us — can read them in the cloud.")
        : t("The whole vault is re-encrypted under the new passphrase. The old one stops working."),
      t("The vault is copied once, encrypted, then the old copy on our servers is deleted. Big vaults take a while — a computer is faster than a phone. It resumes if interrupted."),
      t("Your other devices will ask for the new passphrase. Collaborators on a shared vault need it from you too."),
      t("The vault's 30-day file history isn't carried over."),
      t("If you lose the passphrase, we can't recover the cloud copy. Your notes on your devices are unaffected."),
    ]) intro.createEl("li", { text: line });

    const status = this.contentEl.createEl("p", { cls: "obsync-muted" });
    const go = (): HTMLButtonElement => submit;
    const refresh = () => {
      const problem = passphraseProblem(this.passphrase)
        ?? (this.passphrase !== this.confirmation ? t("The two passphrases don't match yet.") : null);
      status.setText(problem ?? "Ready.");
      go().disabled = problem !== null;
    };

    new Setting(this.contentEl).setName(encrypting ? t("Passphrase") : t("New passphrase")).addText((text) => {
      text.inputEl.type = "password";
      text.onChange((value) => { this.passphrase = value; refresh(); });
    });
    new Setting(this.contentEl).setName(t("Repeat it")).addText((text) => {
      text.inputEl.type = "password";
      text.onChange((value) => { this.confirmation = value; refresh(); });
    });

    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const submit = buttons.createEl("button", { text: encrypting ? t("Encrypt vault") : t("Change passphrase"), cls: "mod-cta" });
    submit.onclick = () => {
      const passphrase = this.passphrase;
      this.close();
      this.onSubmit(passphrase).catch((e: unknown) => {
        new Notice(`Syncian: ${t("couldn't start — {error}", { error: errorText(e) })}`, 10_000);
      });
    };
    const cancel = buttons.createEl("button", { text: t("Cancel") });
    cancel.onclick = () => this.close();
    refresh();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
