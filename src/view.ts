import { ItemView, Notice, Platform, WorkspaceLeaf } from "obsidian";
import { problemHint, problemReport, problemTitle, type Problem, type ProblemCode } from "./diagnose";
import { t, tn, uiLocale } from "./i18n";
import type ObsyncPlugin from "./main";
import { HeldDeletionsModal, SyncHistoryModal, addAnswers, heldTitle } from "./historyview";
import { formatBytes } from "./util";
import { SECOND_SYNC_TEXT, SECOND_SYNC_TITLE } from "./settings";
import { VersionsModal } from "./versionsview";

export const VIEW_TYPE_OBSYNC = "obsync-status-view";

export class ObsyncStatusView extends ItemView {
  private statusText = t("idle") as string;

  constructor(leaf: WorkspaceLeaf, private plugin: ObsyncPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_OBSYNC;
  }

  getDisplayText(): string {
    return "Syncian";
  }

  getIcon(): string {
    return "refresh-cw";
  }

  async onOpen(): Promise<void> {
    this.render();
    // "Last sync — Xm ago" is only recomputed when render() runs, which
    // otherwise only happens on an actual status change — left open with
    // nothing happening, it visibly freezes on a stale value (e.g. stuck
    // on "3m ago" long after it's really been 10). Keep it honest.
    this.registerInterval(window.setInterval(() => this.render(), 30_000));
  }

  setStatus(text: string): void {
    this.statusText = text;
    this.render();
  }

  render(): void {
    const el = this.contentEl;
    el.empty();
    el.addClass("obsync-status-view");

    el.createEl("h4", { text: "Syncian" });

    if (!this.plugin.connected) {
      el.createEl("p", {
        text: t("Not connected — open Settings → Syncian to log in and link a vault."),
        cls: "obsync-muted",
      });
      return;
    }

    const s = this.plugin.settings;
    const ss = this.plugin.syncState;
    const busy = this.plugin.engine.busy;
    const paused = s.paused;
    const quotaBlocked = s.quotaBlocked && !paused;
    const fileCount = Object.keys(ss.files).length;
    const totalBytes = Object.values(ss.files).reduce((sum, f) => sum + (f.size > 0 ? f.size : 0), 0);

    // Status line: what the engine is doing right now.
    const statusLine = el.createDiv({ cls: "obsync-status-line" });
    const dot = statusLine.createSpan({ cls: "obsync-status-dot" });
    dot.addClass(busy ? "is-busy" : (paused || quotaBlocked) ? "is-paused" : "is-idle");
    statusLine.createSpan({
      text: !busy && quotaBlocked ? t("storage full — auto-sync off")
        : paused && !busy ? t("paused — auto-sync off")
        : this.statusText,
    });

    // Out of storage: auto-sync is held until the owner frees space / upgrades.
    // Spell out the resume path — the "Sync now" button below is the resume.
    if (quotaBlocked && !busy) {
      const banner = el.createDiv({ cls: "obsync-errors" });
      banner.createDiv({ cls: "obsync-errors-title", text: t("Storage full — sync paused") });
      banner.createDiv({
        cls: "obsync-error-line",
        text: t("Your vault is out of storage, so changes aren't uploading. Free up space or upgrade your plan, then press “Sync now” to resume."),
      });
    }

    if (s.needsPassphrase && !busy) {
      const banner = el.createDiv({ cls: "obsync-errors" });
      banner.createDiv({ cls: "obsync-errors-title", text: t("Passphrase needed") });
      banner.createDiv({
        cls: "obsync-error-line",
        text: t("This vault is now end-to-end encrypted. Enter its passphrase in Settings → Syncian to keep syncing."),
      });
    }
    if (this.plugin.passphraseGate.active && !busy) {
      const banner = el.createDiv({ cls: "obsync-errors" });
      banner.createDiv({ cls: "obsync-errors-title", text: t("Passphrase needed") });
      banner.createDiv({
        cls: "obsync-error-line",
        text: t("This vault's passphrase is missing or doesn't match. Enter it in Settings → Syncian; syncing resumes once it does."),
      });
    }
    if (s.encryption) {
      const job = s.encryption;
      const banner = el.createDiv({ cls: "obsync-errors" });
      banner.createDiv({ cls: "obsync-errors-title", text: t("Encrypting this vault") });
      banner.createDiv({
        cls: "obsync-error-line",
        text: (job.total ? `${t("{done} of {total} files copied.", { done: job.done, total: job.total })} ` : "") +
          (job.error ? t("Paused: {error} Resume it in Settings → Syncian.", { error: job.error }) : t("Keep Obsidian open until it's done.")),
      });
    }

    this.renderHeld(el);

    if (this.plugin.newerVersion) {
      const line = el.createDiv({ cls: "obsync-update" });
      line.createSpan({ text: `${t("Version {version} is out.", { version: this.plugin.newerVersion })} ` });
      line.createEl("a", { text: t("Update"), href: "obsidian://show-plugin?id=obsyncian" });
    }
    if (ss.foldersOk === false) {
      el.createDiv({ cls: "obsync-muted obsync-update", text: t("Empty folders sync once all your devices have the latest Syncian.") });
    }

    const stats = el.createDiv({ cls: "obsync-stats" });
    addRow(stats, t("Vault"), s.vaultName || "—");
    addRow(stats, t("Last sync"), ss.lastSyncAt ? relativeTime(ss.lastSyncAt) : t("never"));
    addRow(stats, t("Files"), fileCount.toLocaleString(uiLocale()));
    addRow(stats, t("Size"), formatBytes(totalBytes));

    const buttons = el.createDiv({ cls: "obsync-buttons" });
    const syncBtn = buttons.createEl("button", {
      text: busy ? t("Syncing…") : t("Sync now"),
      cls: "mod-cta obsync-sync-btn",
    });
    syncBtn.disabled = busy;
    syncBtn.onclick = () => this.plugin.syncNow();

    const pauseBtn = buttons.createEl("button", {
      text: paused ? t("Resume sync") : t("Pause sync"),
      cls: "obsync-pause-btn",
    });
    pauseBtn.onclick = () => this.plugin.togglePause();

    const historyBtn = buttons.createEl("button", { text: t("History") });
    historyBtn.onclick = () => new SyncHistoryModal(this.plugin).open();
    if (this.plugin.connected) buttons.createEl("button", { text: t("Deleted files") }).onclick = () => new VersionsModal(this.plugin, null).open();

    this.renderProblems(el);
    this.renderLastReport(el);
  }

  // Deletions waiting for an answer: above everything else, as the only
  // thing here that needs a decision.
  private renderHeld(el: HTMLElement): void {
    const held = this.plugin.engine.held;
    if (!held.length) return;
    const box = el.createDiv({ cls: "obsync-errors" });
    box.createDiv({ cls: "obsync-errors-title", text: heldTitle(held.length) });
    box.createDiv({
      cls: "obsync-error-line",
      text: t("Nothing was deleted on the server. Delete them everywhere only if you removed them on purpose."),
    });
    const actions = box.createDiv({ cls: "obsync-buttons" });
    actions.createEl("button", { text: t("Show files") }).onclick = () => new HeldDeletionsModal(this.plugin).open();
    addAnswers(actions, this.plugin);
  }

  // What this device can't sync right now and why. Stays until it's fixed,
  // unlike the last cycle's report, which a retry that isn't due yet empties.
  private renderProblems(el: HTMLElement): void {
    const problems = this.plugin.engine?.problems() ?? [];
    const clashes = this.plugin.lastReport?.caseClashes ?? [];
    if (!problems.length && !clashes.length) return;
    const byCode = new Map<ProblemCode, Problem[]>();
    for (const p of problems) byCode.set(p.code, [...(byCode.get(p.code) ?? []), p]);

    const box = el.createDiv({ cls: "obsync-errors" });
    box.createDiv({ cls: "obsync-errors-title", text: tn("{n} file not synced|{n} files not synced", problems.length) });
    for (const [code, list] of byCode) {
      box.createDiv({ cls: "obsync-error-line", text: `${problemTitle(code)}: ${list.length}` });
      box.createDiv({ cls: "obsync-error-line obsync-muted", text: problemHint(code) });
      for (const p of list.slice(0, 3)) {
        if (p.path) box.createDiv({ cls: "obsync-error-line obsync-muted", text: p.path });
      }
      if (list.length > 3) box.createDiv({ cls: "obsync-error-line obsync-muted", text: t("…and {n} more", { n: list.length - 3 }) });
    }
    const actions = box.createDiv({ cls: "obsync-buttons" });
    actions.createEl("button", { text: t("Copy report for support") }).onclick = () => {
      const text = problemReport(problems, {
        version: this.plugin.manifest.version,
        platform: platformName(),
        configDir: this.app.vault.configDir,
      });
      void window.navigator.clipboard.writeText(text).then(
        () => new Notice(`Syncian: ${t("report copied. It lists file names, so send it only to support.")}`),
        () => new Notice(`Syncian: ${t("couldn't copy the report.")}`)
      );
    };
  }

  // What actually happened last time: moved counts, conflicts, and the
  // errors themselves — not just "errors (3)" with the details buried in
  // the developer console.
  private renderLastReport(el: HTMLElement): void {
    if (this.plugin.secondSyncDetected) {
      const box = el.createDiv({ cls: "obsync-errors" });
      box.createDiv({ cls: "obsync-errors-title", text: t(SECOND_SYNC_TITLE) });
      box.createDiv({ cls: "obsync-error-line", text: t(SECOND_SYNC_TEXT) });
    }

    const report = this.plugin.lastReport;
    const at = this.plugin.lastReportAt;
    if (!report || !at) return;

    const section = el.createDiv({ cls: "obsync-report" });
    section.createDiv({ cls: "obsync-report-title", text: t("Last sync — {when}", { when: relativeTime(at) }) });

    const parts: string[] = [];
    if (report.pulled) parts.push(`↓ ${t("{n} downloaded", { n: report.pulled })}`);
    if (report.pushed) parts.push(`↑ ${t("{n} uploaded", { n: report.pushed })}`);
    if (report.deletedLocal) parts.push(t("{n} deleted locally", { n: report.deletedLocal }));
    if (report.deletedRemote) parts.push(t("{n} deleted remotely", { n: report.deletedRemote }));
    if (report.renamed) parts.push(t("{n} renamed", { n: report.renamed }));
    if (report.merged) parts.push(`⇄ ${t("{n} auto-merged", { n: report.merged })}`);
    if (report.offline) parts.push(t("no connection — will sync when it's back"));
    if (report.interrupted) parts.push(tn("{n} file will finish when the connection is back|{n} files will finish when the connection is back", report.interrupted));
    if (report.deferred.length) parts.push(t("{n} waiting for the next sync (changed on another device too)", { n: report.deferred.length }));
    if (report.conflicts) parts.push(`⚠ ${tn("{n} conflict|{n} conflicts", report.conflicts)}`);
    if (!parts.length && !report.errors.length && !report.heldDeletions && !report.caseClashes.length) parts.push(t("everything already in sync"));
    for (const part of parts) section.createDiv({ cls: "obsync-report-line", text: part });

    if (report.caseClashes.length) {
      const box = section.createDiv({ cls: "obsync-errors" });
      box.createDiv({
        cls: "obsync-errors-title",
        text: tn("{n} file exists twice, differing only in capital letters.|{n} files exist twice, differing only in capital letters.", report.caseClashes.length) + " " +
          t("This device can hold just one of each pair — keep one and delete or rename the other on the device where both are:"),
      });
      for (const path of report.caseClashes.slice(0, 5)) {
        box.createDiv({ cls: "obsync-error-line", text: path });
      }
      if (report.caseClashes.length > 5) {
        box.createDiv({ cls: "obsync-error-line obsync-muted", text: t("…and {n} more", { n: report.caseClashes.length - 5 }) });
      }
    }

    if (report.errors.length) {
      const errBox = section.createDiv({ cls: "obsync-errors" });
      errBox.createDiv({ cls: "obsync-errors-title", text: tn("{n} error:|{n} errors:", report.errors.length) });
      for (const err of report.errors.slice(0, 5)) {
        errBox.createDiv({ cls: "obsync-error-line", text: err });
      }
      if (report.errors.length > 5) {
        errBox.createDiv({ cls: "obsync-error-line obsync-muted", text: t("…and {n} more (see console)", { n: report.errors.length - 5 }) });
      }
    }
  }
}

function addRow(container: HTMLElement, label: string, value: string): void {
  const row = container.createDiv({ cls: "obsync-stat-row" });
  row.createSpan({ text: label, cls: "obsync-stat-label" });
  row.createSpan({ text: value, cls: "obsync-stat-value" });
}

function relativeTime(ts: number): string {
  const sec = Math.round((Date.now() - ts) / 1000);
  if (sec < 60) return t("just now");
  const min = Math.round(sec / 60);
  if (min < 60) return t("{n}m ago", { n: min });
  const hr = Math.round(min / 60);
  if (hr < 24) return t("{n}h ago", { n: hr });
  const day = Math.round(hr / 24);
  return t("{n}d ago", { n: day });
}

// Which OS the report came from, by Obsidian's Platform API: the community
// review rejects reading it from navigator.
function platformName(): string {
  if (Platform.isIosApp) return "ios";
  if (Platform.isAndroidApp) return "android";
  if (Platform.isMacOS) return "macos";
  if (Platform.isWin) return "windows";
  if (Platform.isLinux) return "linux";
  return Platform.isMobile ? "mobile-other" : "desktop-other";
}
