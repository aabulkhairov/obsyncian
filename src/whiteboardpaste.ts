import { MarkdownFileInfo, MarkdownView, Notice, Plugin, type Editor, type TFile } from "obsidian";
import { t, tn } from "./i18n";

// Pasting a whiteboard made in Claude into a note.
//
// Copying on a board (select all, copy) puts more on the clipboard than words
// and a picture: the HTML carries the copied items themselves, base64 JSON in
// a data-appifact-object attribute, so that boards can paste from each other.
// That is all publishing needs. Nobody promises that format, so anything that
// doesn't look exactly like it is left to paste as it always has.

const COPIED = /\bdata-appifact-object="([A-Za-z0-9+/=]+)"/;
type Fields = Record<string, unknown>;
const isRecord = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);

export interface PastedBoard {
  name: string; // from the board's own title; "" if it has none
  json: string;
  lostImages: number; // uploaded pictures, which stay behind in Claude
}

function decode(base64: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
}

// The clipboard names two colours differently from the board itself.
const COLOURS: Record<string, string> = { white: "gray", peach: "orange" };
const colour = (v: unknown) => (typeof v === "string" && Object.prototype.hasOwnProperty.call(COLOURS, v) ? COLOURS[v] : v);
const each = (v: unknown, fn: (v: unknown) => unknown) => (isRecord(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fn(x)])) : v);

function asOnBoard(item: Fields): Fields {
  const { id: _id, page: _page, ...e } = item; // one page is copied at a time
  if (e.color !== undefined) e.color = colour(e.color);
  if (e.fills !== undefined) e.fills = each(e.fills, (row) => each(row, colour));
  if (e.heat !== undefined) e.heat = each(e.heat, (line) => each(line, colour));
  // Drawings as text again, which is how the viewer gives them the ink of the
  // reader's theme.
  const svg = typeof e.src === "string" ? /^data:image\/svg\+xml[^,]*;base64,(.+)$/i.exec(e.src) : null;
  if (svg) e.src = "data:image/svg+xml," + decode(svg[1]).trim().replace(/%/g, "%25").replace(/#/g, "%23").replace(/\s*[\r\n]+\s*/g, " ");
  return e;
}

const SIZES: Record<string, number> = { huge: 96, title: 48, large: 28 };

// The largest heading on the board, as a file name.
function nameOf(items: Fields[]): string {
  let best = "", size = 27;
  for (const e of items) {
    const s = typeof e.size === "number" ? e.size : SIZES[String(e.size)] ?? 0;
    if (e.type === "text" && typeof e.text === "string" && e.text.trim() && s > size) [best, size] = [e.text, s];
  }
  return best
    .trim().split("\n")[0]
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`]/g, "")
    .replace(/[\\/:?"<>|#^[\]]+/g, " ")
    .replace(/\s+/g, " ").trim()
    .slice(0, 80).replace(/^\.+|[. ]+$/g, "");
}

export function copiedBoard(html: string): PastedBoard | null {
  const found = COPIED.exec(html);
  if (!found) return null;
  let data: unknown;
  try {
    data = JSON.parse(decode(found[1]));
  } catch {
    return null;
  }
  if (!isRecord(data) || data.kind !== "whiteboard-elements" || !Array.isArray(data.data)) return null;
  const items = data.data.filter((e): e is Fields => isRecord(e) && typeof e.id === "string" && typeof e.type === "string");
  // One block is copied for its words; a board is several.
  if (items.length < 2) return null;

  const elements = items.map((e) => [e.id as string, asOnBoard(e)] as const);
  // A line for each element: small, and two devices' edits still merge.
  const json = `{"type":"whiteboard","version":1,\n"order":${JSON.stringify(elements.map(([id]) => id))},\n"elements":{\n` +
    elements.map(([id, e]) => `${JSON.stringify(id)}:${JSON.stringify(e)}`).join(",\n") + "\n}}";
  const lostImages = elements.filter(([, e]) => e.type === "image" && !/^data:image\//i.test(String(e.src ?? ""))).length;
  return { name: nameOf(items), json, lostImages };
}

export function boardNote(board: PastedBoard, intro: string): string {
  return `${intro}\n\n\`\`\`whiteboard\n${board.json}\n\`\`\`\n`;
}

// Obsidian's own numbering would go before ".md" and make "Plan.whiteboard 1.md",
// which is no longer a whiteboard.
export function freeBoardPath(folder: string, name: string, taken: (path: string) => boolean): string {
  const base = (folder && folder !== "/" ? `${folder}/` : "") + name;
  for (let n = 0; ; n++) {
    const path = `${base}${n ? ` ${n}` : ""}.whiteboard.md`;
    if (!taken(path)) return path;
  }
}

export function registerWhiteboardPaste(plugin: Plugin): void {
  const { app } = plugin;

  plugin.registerEvent(app.workspace.on("editor-paste", (evt: ClipboardEvent, editor: Editor, info: MarkdownView | MarkdownFileInfo) => {
    if (evt.defaultPrevented) return;
    const board = copiedBoard(evt.clipboardData?.getData("text/html") ?? "");
    if (!board) return;
    const words = evt.clipboardData?.getData("text/plain") ?? "";
    evt.preventDefault(); // before anything async, or the words land too
    void save(board, info.file).then((link) => {
      const cursor = editor.getCursor("from");
      const before = editor.getLine(cursor.line).slice(0, cursor.ch).trim() ? "\n\n" : "";
      editor.replaceSelection(`${before}${link}\n`);
      new Notice(`Syncian: ${t("canvas saved to your vault. It shows in full on your published site.")}` +
        (board.lostImages ? ` ${tn("{n} picture couldn't be copied from Claude.|{n} pictures couldn't be copied from Claude.", board.lostImages)}` : ""), 8000);
    }).catch((e) => {
      console.error("[syncian] couldn't save the pasted canvas", e);
      editor.replaceSelection(words);
      new Notice(`Syncian: ${t("couldn't save the canvas, so only its text was pasted.")}`);
    });
  }));

  async function save(board: PastedBoard, note: TFile | null): Promise<string> {
    const from = note?.path ?? "";
    const name = board.name || t("Canvas");
    // Where this vault keeps attachments; Obsidian makes the folder if needed.
    const near = await app.fileManager.getAvailablePathForAttachment(`${name}.md`, from);
    const path = freeBoardPath(near.slice(0, Math.max(near.lastIndexOf("/"), 0)), name, (p) => !!app.vault.getAbstractFileByPath(p));
    const file = await app.vault.create(path, boardNote(board, t("A canvas from Claude. It is drawn on your published site; keep the block below as it is.")));
    return "!" + app.fileManager.generateMarkdownLink(file, from).replace(/^!/, "");
  }

  // In Obsidian itself: a card in place of a screenful of data.
  plugin.registerMarkdownCodeBlockProcessor("whiteboard", (source, el) => {
    const card = el.createDiv({ cls: "obsync-whiteboard-card" });
    let count = 0;
    try {
      count = Object.keys(JSON.parse(source).elements).length;
    } catch {
      card.setText(t("This canvas can't be read."));
      return;
    }
    card.createDiv({ text: t("Canvas from Claude") });
    card.createDiv({ cls: "obsync-whiteboard-card-sub", text: tn("{n} item, shown on your published site|{n} items, shown on your published site", count) });
  });
}
