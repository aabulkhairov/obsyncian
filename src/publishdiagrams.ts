import LZString from "lz-string";

// Diagrams in a publication: Mermaid blocks, and embedded boards (Excalidraw
// drawings and whiteboards).
//
// Mermaid is drawn by the author's own Obsidian while publishing (see
// PublishSource.renderMermaid), once per reader theme, and goes up as two SVG
// files. Readers get finished images: no diagram code runs on the site.
//
// An Excalidraw board goes up as its own scene data, read straight from the
// drawing file — no Excalidraw plugin needed — and the site shows it in the
// real Excalidraw viewer, read-only. Images pasted into a board go up as
// ordinary attachments.
//
// A whiteboard (*.whiteboard.md) goes up the same way, and the site shows it
// in a viewer of its own that keeps the look it was drawn in.
//
// Either way the note's markdown gets a marker in place of the block or the
// embed, which the server's PublishRenderer turns into the diagram card:
//
//   ```obsyncian-diagram
//   {"kind":"mermaid","light":"<sha256>","dark":"<sha256>","width":640,"height":220,"type":"flowchart"}
//   ```
//
// A Mermaid block that couldn't be drawn is left as it was; the renderer
// shows its source in a card saying so.

export const DIAGRAM_FENCE = "obsyncian-diagram";

export interface MermaidMarker {
  kind: "mermaid";
  light: string;
  dark: string;
  width: number;
  height: number;
  type: string;
}

export interface BoardMarker {
  kind: "excalidraw" | "whiteboard";
  scene: string | null; // null: the board couldn't be published
  title: string;
  page?: boolean; // the board is the whole page: shown large
}

export function diagramFence(marker: MermaidMarker | BoardMarker): string {
  return "```" + DIAGRAM_FENCE + "\n" + JSON.stringify(marker) + "\n```";
}

// --- Mermaid ------------------------------------------------------------------

const MERMAID_BLOCK = /^([ \t]*)(```+|~~~+)[ \t]*mermaid[ \t]*\r?\n([\s\S]*?)\r?\n\1\2[ \t]*$/gim;

// The source of every Mermaid block in a note, in order.
export function mermaidSources(markdown: string): string[] {
  return [...markdown.matchAll(MERMAID_BLOCK)].map((m) => m[3]);
}

// Replaces each Mermaid block whose source was drawn with its marker; the
// rest stay exactly as written.
export function replaceMermaid(markdown: string, drawn: Map<string, MermaidMarker>): string {
  return markdown.replace(MERMAID_BLOCK, (whole, indent: string, _fence: string, code: string) => {
    const marker = drawn.get(code);
    return marker ? indent + diagramFence(marker) : whole;
  });
}

// The diagram type, for the card's label: the first word that isn't a
// directive, comment or front matter.
export function mermaidType(code: string): string {
  const line = code
    .replace(/^---[\s\S]*?\n---\s*\n/, "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("%%"));
  return (line?.split(/[\s;]/)[0] ?? "diagram").slice(0, 40);
}

// Unquoted: Mermaid drops a font list with quotes in it from its stylesheet.
const DIAGRAM_FONT = "system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif";

// Mermaid's SVG is sized for an HTML page (width="100%", a max-width style).
// Served as a standalone image it needs real dimensions, taken from its
// viewBox, and its namespace.
export function standaloneSvg(svg: string): { svg: string; width: number; height: number } | null {
  const open = /<svg\b[^>]*>/i.exec(svg);
  if (!open) return null;
  const viewBox = /\bviewBox="([-\d.]+)[ ,]+([-\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)"/i.exec(open[0]);
  if (!viewBox) return null;
  const width = Math.ceil(Number(viewBox[3]));
  const height = Math.ceil(Number(viewBox[4]));
  if (!(width > 0 && height > 0)) return null;
  let tag = open[0]
    .replace(/\s(width|height)="[^"]*"/gi, "")
    .replace(/\sstyle="[^"]*"/i, "");
  // A font for the labels even if Mermaid's stylesheet sets none: an <img>
  // otherwise draws SVG text in the browser's serif default.
  if (!/\sfont-family="/i.test(tag)) tag = tag.replace(/^<svg/i, `<svg font-family="${DIAGRAM_FONT}"`);
  if (!/\sxmlns="/i.test(tag)) tag = tag.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  tag = tag.replace(/>$/, ` width="${width}" height="${height}">`);
  return { svg: svg.replace(open[0], tag), width, height };
}

// The reader's two colour schemes (shared/_publish_head on the server),
// applied per diagram. Not via mermaid.initialize(): Obsidian's Mermaid
// instance is shared with its own editor. Labels as SVG text, not HTML: an
// SVG shown through <img> can't be relied on to lay out HTML inside it.
const PALETTES = {
  light: { bg: "#ffffff", ink: "#16161b", body: "#32333a", muted: "#6c6d76", line: "#e2e2e8", accent: "#6542e0", soft: "#efeafe", code: "#f3f3f7" },
  dark: { bg: "#141418", ink: "#ededf2", body: "#c8c8d1", muted: "#8d8e97", line: "#26262d", accent: "#a38bff", soft: "#241f38", code: "#1b1b21" },
};

export function mermaidConfig(theme: "light" | "dark"): Record<string, unknown> {
  const p = PALETTES[theme];
  return {
    theme: "base",
    // Both spellings: newer Mermaid reads the top-level one, older the
    // flowchart one.
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    themeVariables: {
      darkMode: theme === "dark",
      fontFamily: DIAGRAM_FONT,
      background: p.code, primaryColor: p.soft, primaryTextColor: p.ink, primaryBorderColor: p.accent,
      secondaryColor: p.bg, tertiaryColor: p.bg, lineColor: p.muted, textColor: p.body,
      actorBkg: p.soft, actorBorder: p.accent, actorTextColor: p.ink, signalColor: p.muted, signalTextColor: p.body,
      noteBkgColor: p.bg, noteBorderColor: p.line, noteTextColor: p.body, edgeLabelBackground: p.code,
      labelBackground: p.code, clusterBkg: p.bg, clusterBorder: p.line, titleColor: p.ink,
    },
  };
}

// The diagram's colours in the reader's palette, whatever config
// Mermaid ended up drawing with. Obsidian's own Mermaid setup can win over
// ours, and its light-mode lines (near black) vanish on the dark site. Added
// as a stylesheet inside the SVG, scoped to its id; lines the author coloured
// themselves (linkStyle) keep their colour.
export function withReaderLineColors(svg: string, theme: "light" | "dark"): string {
  const open = /<svg\b[^>]*>/i.exec(svg);
  const close = svg.lastIndexOf("</svg>");
  if (!open || close < 0) return svg;
  const id = /\sid="([A-Za-z][\w-]*)"/.exec(open[0])?.[1];
  const scope = id ? `#${id}` : "svg";
  const p = PALETTES[theme];
  const all = (selectors: string[]) => selectors.map((s) => `${scope} ${s}`).join(", ");
  // Newer Obsidian draws diagrams itself (class "pele"): no Mermaid classes to
  // restyle, only custom properties with near-black / near-white fallbacks
  // (line #1f1f1f, node fill #f3f3f3, label background #fff), which the page
  // would normally set. An SVG shown as an <img> has no page around it, so the
  // fallbacks won: the dark variant came out with black arrows on the dark
  // site. Set them on the diagram itself, in the reader's palette.
  const vars =
    `${scope} { --pele-bg: ${p.bg}; --pele-fg: ${p.body}; --pele-muted: ${p.muted}; --pele-line: ${p.muted};` +
    ` --pele-surface: ${p.code}; --pele-surface-alt: ${p.soft}; --pele-border: ${p.muted}; --pele-accent: ${p.accent}; }`;
  const css = vars +
    `${all([".flowchart-link:not([style*='stroke:'])", ".edgePath .path:not([style*='stroke:'])", "path.relation", ".messageLine0", ".messageLine1", ".transition"])}` +
    ` { stroke: ${p.muted} !important; }` +
    `${all([".arrowheadPath", ".arrowMarkerPath", "marker.flowchart-v2 path", "#arrowhead path"])}` +
    ` { fill: ${p.muted} !important; stroke: ${p.muted} !important; }` +
    `${all([".edgeLabels rect", ".edgeLabel rect", ".labelBkg"])} { fill: ${p.code} !important; }` +
    `${all([".edgeLabel text", ".edgeLabel tspan"])} { fill: ${p.body} !important; }` +
    // HTML labels, where the author's Mermaid draws them that way.
    `${all([".edgeLabel p", ".edgeLabel span", ".edgeLabel div"])} { background-color: ${p.code} !important; color: ${p.body} !important; }`;
  return svg.slice(0, close) + `<style>${css}</style>` + svg.slice(close);
}

// The block's source with that config attached, as front matter — the form
// Mermaid applies in full (an %%{init}%% directive leaves flowchart labels as
// HTML in Mermaid 11). Merged into the author's own front matter if the block
// has some; if that already sets a config of its own, theirs stays and ours
// goes in as a directive, which still themes the diagram.
export function mermaidWithTheme(code: string, theme: "light" | "dark"): string {
  const config = JSON.stringify(mermaidConfig(theme));
  const front = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n/.exec(code);
  if (!front) return `---\nconfig: ${config}\n---\n${code}`;
  if (/^config\s*:/m.test(front[1])) return front[0] + `%%{init: ${config}}%%\n` + code.slice(front[0].length);
  return `---\nconfig: ${config}\n${front[1]}\n---\n` + code.slice(front[0].length);
}

// --- Excalidraw ---------------------------------------------------------------

export function isWhiteboardPath(path: string): boolean {
  return /\.whiteboard\.md$/i.test(path);
}

export function isBoardPath(path: string): boolean {
  return /\.excalidraw(\.md)?$/i.test(path) || isWhiteboardPath(path);
}

// Images placed in a board: file id → where its bytes are.
type BoardImages = Map<string, { linkpath: string } | { dataURL: string; mimeType: string }>;
type ImageDigests = Map<string, { digest: string; mimeType: string }>;

// Either kind of board, as publishing needs it: the images to upload first,
// then the scene that points at them, and the words for search.
export interface Board {
  images: BoardImages;
  scene(images: ImageDigests): string;
  text: string;
}

export function boardKind(path: string): BoardMarker["kind"] {
  return isWhiteboardPath(path) ? "whiteboard" : "excalidraw";
}

export function readBoard(text: string, path: string): Board | null {
  if (isWhiteboardPath(path)) {
    const board = parseWhiteboard(text);
    return board && { images: board.images, scene: (images) => whiteboardScene(board, images), text: whiteboardText(board) };
  }
  const board = parseBoard(text, path);
  return board && { images: board.images, scene: (images) => boardScene(board, images), text: boardText(board) };
}

export interface BoardSource {
  elements: Record<string, unknown>[];
  viewBackgroundColor: string;
  images: BoardImages;
}

// Reads a drawing the way the Excalidraw plugin stores it: a `.excalidraw.md`
// note with the scene in a ```compressed-json (or plain ```json) block and
// its images listed under "## Embedded Files", or a bare `.excalidraw` JSON
// file. Null if there's no scene in it.
export function parseBoard(text: string, path: string): BoardSource | null {
  let scene: { elements?: unknown; appState?: { viewBackgroundColor?: unknown }; files?: unknown } | null = null;
  try {
    if (/\.excalidraw$/i.test(path)) {
      scene = JSON.parse(text);
    } else {
      const compressed = /^```compressed-json[ \t]*\r?\n([\s\S]*?)\r?\n```/m.exec(text);
      const plain = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```/m.exec(text);
      if (compressed) scene = JSON.parse(LZString.decompressFromBase64(compressed[1].replace(/\s+/g, "")) ?? "null");
      else if (plain) scene = JSON.parse(plain[1]);
    }
  } catch {
    return null;
  }
  if (!scene || !Array.isArray(scene.elements)) return null;

  const images: BoardSource["images"] = new Map();
  const files = (scene.files && typeof scene.files === "object" ? scene.files : {}) as Record<string, { dataURL?: unknown; mimeType?: unknown }>;
  for (const [id, file] of Object.entries(files)) {
    if (typeof file?.dataURL === "string" && file.dataURL.startsWith("data:")) {
      images.set(id, { dataURL: file.dataURL, mimeType: typeof file.mimeType === "string" ? file.mimeType : "image/png" });
    }
  }
  const embedded = /^#+ Embedded [Ff]iles[ \t]*\r?\n([\s\S]*?)(?=^#|^%%|$(?![\s\S]))/m.exec(text);
  if (embedded) {
    for (const line of embedded[1].split("\n")) {
      const m = /^([\w-]+):\s*(?:\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|(\S.*?))\s*$/i.exec(line.trim());
      if (m && !images.has(m[1])) images.set(m[1], { linkpath: (m[2] ?? m[3]).trim() });
    }
  }

  const bg = scene.appState?.viewBackgroundColor;
  return {
    elements: scene.elements as Record<string, unknown>[],
    viewBackgroundColor: typeof bg === "string" ? bg : "#ffffff",
    images,
  };
}

// What may leave the vault, element by element: no deleted elements, no
// embedded web pages or notes (they'd load third-party content on the site, or
// the inside of other notes), and only plain web links — an Obsidian link
// means nothing to a reader.
const DROPPED_TYPES = new Set(["embeddable", "iframe"]);

export function publishableElements(elements: Record<string, unknown>[]): Record<string, unknown>[] {
  return elements
    .filter((e) => !e.isDeleted && !DROPPED_TYPES.has(String(e.type)))
    .map((e) => {
      const out: Record<string, unknown> = { ...e };
      delete out.customData;
      if (typeof out.link !== "string" || !/^https?:\/\//i.test(out.link)) out.link = null;
      return out;
    });
}

// The scene file that goes up: elements, background, and each image's file
// id → the attachment that holds it (the site loads those as it shows the
// board). Image elements whose file didn't make it are dropped rather than
// left as broken frames.
export function boardScene(board: BoardSource, imageDigests: ImageDigests): string {
  const elements = publishableElements(board.elements).filter(
    (e) => e.type !== "image" || (typeof e.fileId === "string" && imageDigests.has(e.fileId))
  );
  const files: Record<string, { id: string; mimeType: string; asset: string }> = {};
  for (const e of elements) {
    if (e.type !== "image") continue;
    const id = e.fileId as string;
    const image = imageDigests.get(id)!;
    files[id] = { id, mimeType: image.mimeType, asset: image.digest };
  }
  return JSON.stringify({ type: "excalidraw", version: 2, elements, appState: { viewBackgroundColor: board.viewBackgroundColor }, files });
}

// The words on a board, in drawing order: a board page's search text and
// link preview.
export function boardText(board: BoardSource): string {
  return publishableElements(board.elements)
    .filter((e) => e.type === "text" && typeof e.text === "string")
    .map((e) => String(e.text).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}

// --- Whiteboards --------------------------------------------------------------

// A whiteboard made in Claude, saved in the vault as `Name.whiteboard.md`: a
// note whose first ```whiteboard (or ```json) block holds
//
//   { "type": "whiteboard", "version": 1,
//     "order": ["e1", …],                      back to front
//     "pages": { "p1": { "at": 0, "name": "…" } },
//     "elements": { "e1": { "type": "shape", … }, … } }
//
// with the elements exactly as the board keeps them. An image's `src` is a
// data: URL, or a [[link]] to a picture in the vault.
type Fields = Record<string, unknown>;

export interface WhiteboardSource {
  order: string[];
  pages: Record<string, { at: number; name: string }>;
  elements: Record<string, Fields>;
  images: BoardImages; // element id → its picture
}

// What each kind of element may take out of the vault: the fields the viewer
// draws from. Anything else (who edited what, an embed's code and saved
// state) stays home, as do kinds that aren't listed, such as links to other
// documents and stickers.
const PLACE = ["type", "page", "x", "y"];
const WHITEBOARD_FIELDS: Record<string, string[]> = {
  shape: [...PLACE, "w", "h", "kind", "color", "size", "text", "textAlign", "hollow", "stroke"],
  note: [...PLACE, "w", "h", "kind", "color", "size", "text", "textAlign"],
  container: [...PLACE, "w", "h", "color", "text"],
  text: [...PLACE, "wrap", "size", "color", "text", "textAlign", "placeholder"],
  stroke: [...PLACE, "points", "color", "width"],
  table: [...PLACE, "cols", "rows", "size", "fills", "aligns", "heat", "textAlign"],
  image: [...PLACE, "w", "h", "alt", "href", "crop"],
  arrow: ["type", "page", "from", "to", "fromSide", "toSide", "label", "bends", "dash", "color", "head", "heads"],
  html: [...PLACE, "w", "h", "title"],
  artifact: [...PLACE, "w", "h", "title"],
};

const isRecord = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);

export function parseWhiteboard(text: string): WhiteboardSource | null {
  let data: unknown;
  try {
    data = JSON.parse(/^```(?:whiteboard|json)[ \t]*\r?\n([\s\S]*?)\r?\n```/m.exec(text)?.[1] ?? "null");
  } catch {
    return null;
  }
  if (!isRecord(data) || !isRecord(data.elements)) return null;

  const board: WhiteboardSource = { order: [], pages: {}, elements: {}, images: new Map() };
  for (const [id, element] of Object.entries(data.elements)) {
    if (!isRecord(element) || typeof element.type !== "string" || !Object.prototype.hasOwnProperty.call(WHITEBOARD_FIELDS, element.type)) continue;
    const out: Fields = {};
    for (const field of WHITEBOARD_FIELDS[element.type]) if (element[field] !== undefined) out[field] = element[field];
    if (typeof out.href === "string" && !/^https?:\/\//i.test(out.href)) delete out.href;
    board.elements[id] = out;
    if (element.type !== "image" || typeof element.src !== "string") continue;

    const src = element.src.trim();
    const link = /^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(src);
    if (link) board.images.set(id, { linkpath: link[1].trim() });
    // A drawing stays inside the scene: the viewer gives it the ink of the
    // reader's theme. Photos become attachments.
    else if (/^data:image\/svg\+xml[;,]/i.test(src)) out.src = src;
    else if (/^data:image\//i.test(src)) board.images.set(id, { dataURL: src, mimeType: /^data:([^;,]+)/.exec(src)![1].toLowerCase() });
  }
  // An arrow to something that isn't published has nowhere to point.
  const kept = new Set(Object.keys(board.elements));
  for (const [id, e] of Object.entries(board.elements)) {
    const lost = (end: unknown) => typeof end === "string" && !kept.has(end);
    if (e.type === "arrow" && (lost(e.from) || lost(e.to))) delete board.elements[id];
  }
  if (Array.isArray(data.order)) board.order = data.order.filter((id): id is string => typeof id === "string" && kept.has(id));
  for (const [id, page] of Object.entries(isRecord(data.pages) ? data.pages : {})) {
    if (isRecord(page)) board.pages[id] = { at: typeof page.at === "number" ? page.at : 0, name: String(page.name ?? id) };
  }
  return board;
}

// The scene that goes up. A picture that didn't make it keeps its place as an
// empty frame, since arrows may point at it.
export function whiteboardScene(board: WhiteboardSource, imageDigests: ImageDigests): string {
  const elements = Object.fromEntries(Object.entries(board.elements).map(([id, e]) => {
    const image = imageDigests.get(id);
    return [id, image ? { ...e, asset: image.digest } : e];
  }));
  return JSON.stringify({ type: "whiteboard", version: 1, order: board.order, pages: board.pages, elements });
}

// The words on a whiteboard, back to front: section titles, blocks, texts
// and table cells, without their **marks**.
export function whiteboardText(board: WhiteboardSource): string {
  const at = (v: unknown) => (isRecord(v) && typeof v.at === "number" ? v.at : 0);
  const inPlace = (v: unknown) => Object.entries(isRecord(v) ? v : {}).sort((a, b) => at(a[1]) - at(b[1]));
  const ids = [...new Set([...board.order, ...Object.keys(board.elements)])];
  return ids
    .flatMap((id) => {
      const e = board.elements[id];
      if (e.type === "table") return inPlace(e.rows).flatMap(([, row]) => inPlace(e.cols).map(([col]) => (row as Fields)[col]));
      return [e.text];
    })
    .filter((words): words is string => typeof words === "string")
    .map((words) => words.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|~~|`/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}

export function dataUrlBytes(dataURL: string): ArrayBuffer | null {
  const m = /^data:[^;,]*(;base64)?,(.*)$/s.exec(dataURL);
  if (!m) return null;
  if (!m[1]) return new TextEncoder().encode(decodeURIComponent(m[2])).buffer as ArrayBuffer;
  const binary = atob(m[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// The id Mermaid draws a diagram under ends up all over its SVG (the <svg>
// id, every scoped style rule, marker ids). A random one made every publish
// produce new bytes, so every diagram was re-uploaded on every update and
// the previous copies purged. Derived from the code and theme instead: the
// same diagram draws to the same bytes and the server already has it.
export function mermaidRenderId(code: string, theme: "light" | "dark"): string {
  let h = 0x811c9dc5; // FNV-1a, 32-bit
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `obsyncian-publish-${theme}-${h.toString(36)}`;
}
