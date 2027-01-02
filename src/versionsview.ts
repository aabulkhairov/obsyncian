import { Modal, Notice, TFile } from "obsidian";
import { ApiError, type FileVersion } from "./api";
import { errorText, t, uiLocale } from "./i18n";
import type ObsyncPlugin from "./main";
import { tryDecodeUtf8 } from "./merge";
import { formatBytes } from "./util";

const PREVIEW_MAX_BYTES = 5 * 1024 * 1024;
const PREVIEW_MAX_CHARS = 200_000;
const PICTURES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };

interface Item {
  path: string;
  version: FileVersion;
}

// Servers from before versions could be asked for don't know the address.
export function newerServerNeeded(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

// A list on one side and what the chosen line holds on the other: the earlier
// versions of one file, or (without a path) every deleted file.
export class VersionsModal extends Modal {
  private items: Item[] = [];
  private before: number | undefined;
  private more = true;
  private chosen: Item | null = null;
  private search = "";
  private list!: HTMLElement;
  private preview!: HTMLElement;
  private pictureUrl: string | null = null;

  constructor(private plugin: ObsyncPlugin, private path: string | null) {
    super(plugin.app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.modalEl.addClass("obsync-versions");
    this.titleEl.setText(this.path ? t("Earlier versions: {name}", { name: this.path.slice(this.path.lastIndexOf("/") + 1) }) : t("Deleted files"));
    contentEl.createEl("p", {
      cls: "obsync-muted",
      text: this.path
        ? t("Each line is the file as it was until that time. Versions are kept for 30 days.")
        : t("Files deleted in the last 30 days, on any device. A restored file syncs to all of them."),
    });
    if (!this.path) {
      const input = contentEl.createDiv({ cls: "obsync-history-filters" }).createEl("input", { type: "search", placeholder: t("File name…") });
      input.oninput = () => { this.search = input.value; this.renderList(); };
    }
    const columns = contentEl.createDiv({ cls: "obsync-versions-columns" });
    this.list = columns.createDiv({ cls: "obsync-versions-list" });
    this.preview = columns.createDiv({ cls: "obsync-versions-preview" });
    void this.load();
  }

  private async load(): Promise<void> {
    const waiting = this.list.createDiv({ cls: "obsync-muted", text: t("Loading…") });
    try {
      if (this.path) {
        const path = this.path;
        const id = this.plugin.versions.fileId(path);
        const page = id ? await this.plugin.versions.of(id, this.before) : { versions: [], has_more: false };
        this.items.push(...page.versions.map((version) => ({ path, version })));
        this.before = page.versions[page.versions.length - 1]?.id;
        this.more = page.has_more;
      } else {
        const page = await this.plugin.versions.deleted(this.before);
        this.items.push(...page.files);
        this.before = page.before;
        this.more = page.before !== undefined;
      }
      this.renderList();
    } catch (e) {
      waiting.setText(newerServerNeeded(e) ? t("not available on this server") : errorText(e));
    }
  }

  private renderList(): void {
    this.list.empty();
    const wanted = this.search.trim().normalize("NFC").toLowerCase();
    const shown = this.items.filter((i) => i.path.normalize("NFC").toLowerCase().includes(wanted));
    if (!shown.length) this.list.createEl("p", { cls: "obsync-muted", text: wanted ? t("Nothing found.") : this.path ? t("No earlier versions: this file hasn't changed in the last 30 days.") : t("No deleted files.") });
    const time = new Intl.DateTimeFormat(uiLocale(), { dateStyle: "medium", timeStyle: "short" });
    for (const item of shown) {
      const row = this.list.createEl("button", { cls: "obsync-versions-row" });
      if (item === this.chosen) row.addClass("is-chosen");
      const when = `${time.format(new Date(item.version.superseded_at))} · ${formatBytes(item.version.size)}`;
      if (!this.path) row.createDiv({ text: item.path });
      row.createDiv({ cls: this.path ? "" : "obsync-muted", text: when });
      row.onclick = () => {
        this.chosen = item;
        this.renderList();
        void this.show(item);
      };
    }
    if (this.more) this.list.createEl("button", { text: t("Show more") }).onclick = () => void this.load();
  }

  private async show(item: Item): Promise<void> {
    this.preview.empty();
    const actions = this.preview.createDiv({ cls: "obsync-buttons" });
    let bytes: Promise<ArrayBuffer> | null = null;
    const content = () => (bytes ??= this.plugin.versions.content(item.version).catch((e: unknown) => { bytes = null; throw e; }));
    const act = async (work: (data: ArrayBuffer) => Promise<string>) => {
      const buttons = actions.findAll("button") as HTMLButtonElement[];
      for (const button of buttons) button.disabled = true;
      try {
        const where = await work(await content());
        new Notice(`Syncian: ${where === item.path ? t("restored {path}.", { path: where }) : t("saved as {path}.", { path: where })}`);
        this.close();
        const file = this.app.vault.getAbstractFileByPath(where);
        if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
      } catch (e) {
        for (const button of buttons) button.disabled = false;
        new Notice(`Syncian: ${t("couldn't restore — {error}", { error: errorText(e) })}`, 10_000);
      }
    };
    actions.createEl("button", { text: t("Restore"), cls: "mod-cta" }).onclick = () => void act((data) => this.plugin.versions.restore(item.path, data, item.version));
    if (this.path) actions.createEl("button", { text: t("Save a copy next to it") }).onclick = () => void act((data) => this.plugin.versions.saveCopy(item.path, data, item.version));

    const body = this.preview.createDiv({ cls: "obsync-versions-text" });
    const picture = PICTURES[item.path.slice(item.path.lastIndexOf(".") + 1).toLowerCase()];
    if (item.version.size > PREVIEW_MAX_BYTES) {
      body.setText(t("No preview for this file."));
      return;
    }
    body.setText(t("Loading…"));
    try {
      const data = await content();
      if (this.chosen !== item) return; // another line was pressed meanwhile
      const text = picture ? null : tryDecodeUtf8(data);
      if (picture) {
        body.empty();
        this.dropPicture();
        this.pictureUrl = URL.createObjectURL(new Blob([data], { type: picture }));
        body.createEl("img", { attr: { src: this.pictureUrl, alt: "" } });
      } else if (text === null || text.includes("\0")) body.setText(t("No preview for this file."));
      else body.setText(text.length > PREVIEW_MAX_CHARS ? `${text.slice(0, PREVIEW_MAX_CHARS)}…` : text || t("The file was empty."));
    } catch (e) {
      if (this.chosen === item) body.setText(errorText(e));
    }
  }

  private dropPicture(): void {
    if (this.pictureUrl) URL.revokeObjectURL(this.pictureUrl);
    this.pictureUrl = null;
  }

  onClose(): void {
    this.chosen = null;
    this.dropPicture();
    this.contentEl.empty();
  }
}
