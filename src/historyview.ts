import { Modal, Notice, TFile } from "obsidian";
import { t, tn, uiLocale } from "./i18n";
import { CHANGE_KINDS, type ChangeKind, type SyncChange } from "./journal";
import type ObsyncPlugin from "./main";

const MAX_ROWS = 300; // drawn at once; searching narrows it down

function kindName(kind: ChangeKind): string {
  switch (kind) {
    case "pulled": return t("Downloaded");
    case "pushed": return t("Uploaded");
    case "renamed": return t("Renamed");
    case "merged": return t("Merged");
    case "conflicts": return t("Conflict");
    case "deletedLocal": return t("Deleted on this device");
    case "deletedRemote": return t("Deleted on the server");
  }
}

// What sync did on this device: which files went where, and when.
export class SyncHistoryModal extends Modal {
  private text = "";
  private kind: ChangeKind | "" = "";

  constructor(private plugin: ObsyncPlugin) {
    super(plugin.app);
  }

  onOpen(): void {
    this.titleEl.setText(t("Sync history"));
    const { contentEl } = this;
    contentEl.createEl("p", {
      cls: "obsync-muted",
      text: t("What sync did on this device. The list stays here and is never sent to the server."),
    });
    const filters = contentEl.createDiv({ cls: "obsync-history-filters" });
    const search = filters.createEl("input", { type: "search", placeholder: t("File name…") });
    const select = filters.createEl("select", { cls: "dropdown" });
    select.createEl("option", { value: "", text: t("All changes") });
    for (const kind of CHANGE_KINDS) {
      select.createEl("option", { value: kind, text: kindName(kind) });
    }
    const list = contentEl.createDiv({ cls: "obsync-history-list" });
    search.oninput = () => { this.text = search.value; this.renderList(list); };
    select.onchange = () => { this.kind = select.value as ChangeKind | ""; this.renderList(list); };
    this.renderList(list);
  }

  private renderList(list: HTMLElement): void {
    list.empty();
    const entries = this.plugin.journal.search(this.text, this.kind);
    if (!entries.length) {
      list.createEl("p", {
        cls: "obsync-muted",
        text: this.plugin.journal.entries.length ? t("Nothing found.") : t("Nothing yet: changes show up here from the next sync on."),
      });
      return;
    }
    const time = new Intl.DateTimeFormat(uiLocale(), { dateStyle: "medium", timeStyle: "short" });
    let room = MAX_ROWS;
    let left = 0;
    for (const entry of entries) {
      const shown = entry.changes.slice(0, room);
      room -= shown.length;
      left += entry.changes.length - shown.length;
      if (!shown.length) continue;
      list.createDiv({ cls: "obsync-history-time", text: time.format(entry.at) });
      for (const change of shown) this.renderChange(list, change);
      if (entry.more) list.createDiv({ cls: "obsync-muted", text: t("…and {n} more", { n: entry.more }) });
    }
    if (left) list.createDiv({ cls: "obsync-muted", text: t("…and {n} more", { n: left }) });
  }

  private renderChange(list: HTMLElement, change: SyncChange): void {
    const row = list.createDiv({ cls: "obsync-history-row" });
    const kind = row.createSpan({ cls: "obsync-history-kind", text: kindName(change.kind) });
    if (change.kind === "deletedLocal" || change.kind === "deletedRemote") kind.addClass("is-deleted");
    const text = change.from ? `${change.from} → ${change.path}` : change.path;
    const file = this.app.vault.getAbstractFileByPath(change.path);
    if (!(file instanceof TFile)) {
      row.createSpan({ cls: "obsync-history-path", text });
      return;
    }
    row.createEl("a", { cls: "obsync-history-path", text, href: "#" }).onclick = (e) => {
      e.preventDefault();
      this.close();
      void this.app.workspace.getLeaf(false).openFile(file);
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

// The two answers to held deletions, wherever the question is asked.
export function addAnswers(parent: HTMLElement, plugin: ObsyncPlugin, done: () => void = () => {}): void {
  parent.createEl("button", { text: t("Restore them"), cls: "mod-cta" }).onclick = () => {
    done();
    plugin.resolveHeldDeletions("restore");
  };
  parent.createEl("button", { text: t("Delete everywhere"), cls: "mod-warning" }).onclick = () => {
    done();
    plugin.resolveHeldDeletions("delete");
  };
}

export function heldTitle(n: number): string {
  return tn("{n} synced file is missing from this device|{n} synced files are missing from this device", n);
}

// Every file whose deletion is on hold, and what to do about them.
export class HeldDeletionsModal extends Modal {
  constructor(private plugin: ObsyncPlugin) {
    super(plugin.app);
  }

  onOpen(): void {
    this.plugin.hideHeldNotice(); // it asks the same, on top of this window
    const held = this.plugin.engine.held;
    this.titleEl.setText(held.length ? heldTitle(held.length) : t("No deletions on hold"));
    if (!held.length) return;
    const { contentEl } = this;
    contentEl.createEl("p", { text: t("Nothing was deleted on the server. Delete them everywhere only if you removed them on purpose.") });
    const list = contentEl.createDiv({ cls: "obsync-history-list" });
    for (const path of held.map((f) => f.path).sort((a, b) => a.localeCompare(b, uiLocale(), { numeric: true })).slice(0, MAX_ROWS)) list.createDiv({ cls: "obsync-history-row", text: path });
    if (held.length > MAX_ROWS) list.createDiv({ cls: "obsync-muted", text: t("…and {n} more", { n: held.length - MAX_ROWS }) });
    addAnswers(contentEl.createDiv({ cls: "obsync-buttons obsync-held-answers" }), this.plugin, () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

// Stays on screen until answered or dismissed: one that fades by itself is
// easy to miss, and nobody would know that deletions are waiting.
export function heldNotice(plugin: ObsyncPlugin): Notice {
  const body = createFragment();
  body.createDiv({ text: `Syncian: ${heldTitle(plugin.engine.held.length)}` });
  body.createDiv({ text: t("Nothing was deleted on the server. Delete them everywhere only if you removed them on purpose.") });
  const actions = body.createDiv({ cls: "obsync-buttons" });
  const notice = new Notice(body, 0);
  actions.createEl("button", { text: t("Show files") }).onclick = () => new HeldDeletionsModal(plugin).open();
  addAnswers(actions, plugin, () => notice.hide());
  return notice;
}
