import LZString from "lz-string";
import { describe, expect, it } from "vitest";
import {
  boardScene, dataUrlBytes, diagramFence, mermaidWithTheme, mermaidSources, mermaidType, parseBoard, parseWhiteboard, whiteboardScene, whiteboardText,
  publishableElements, replaceMermaid, standaloneSvg, withReaderLineColors, type MermaidMarker, mermaidRenderId } from "../src/publishdiagrams";

const FLOW = "flowchart LR\n  A[Лид] --> B{Ответил?}";

describe("mermaid blocks", () => {
  it("finds each block's source, leaving other code alone", () => {
    const md = "Intro\n\n```mermaid\n" + FLOW + "\n```\n\n```js\nmermaid()\n```\n\n~~~ mermaid\nsequenceDiagram\n  A->>B: hi\n~~~\n";
    expect(mermaidSources(md)).toEqual([FLOW, "sequenceDiagram\n  A->>B: hi"]);
  });

  it("replaces drawn blocks with a marker and keeps the rest as written", () => {
    const marker: MermaidMarker = { kind: "mermaid", light: "a".repeat(64), dark: "b".repeat(64), width: 300, height: 100, type: "flowchart" };
    const md = "```mermaid\n" + FLOW + "\n```\n\n```mermaid\ngraph TD\n  broken[\n```";
    const out = replaceMermaid(md, new Map([[FLOW, marker]]));
    expect(out).toBe(diagramFence(marker) + "\n\n```mermaid\ngraph TD\n  broken[\n```");
    expect(out).toContain("```obsyncian-diagram\n{\"kind\":\"mermaid\"");
  });

  it("names the diagram type past directives and front matter", () => {
    expect(mermaidType(FLOW)).toBe("flowchart");
    expect(mermaidType("%%{init: {}}%%\nsequenceDiagram\n  A->>B: x")).toBe("sequenceDiagram");
    expect(mermaidType("---\ntitle: X\n---\ngantt\n  title Y")).toBe("gantt");
  });

  it("themes each diagram through front matter, with SVG labels", () => {
    const dark = mermaidWithTheme(FLOW, "dark");
    expect(dark.startsWith("---\nconfig: {")).toBe(true);
    expect(dark.endsWith("\n---\n" + FLOW)).toBe(true);
    const config = JSON.parse(/^---\nconfig: (.*)\n---\n/.exec(dark)![1]);
    expect(config).toMatchObject({ theme: "base", htmlLabels: false, flowchart: { htmlLabels: false }, themeVariables: { darkMode: true } });
  });

  it("merges into the author's own front matter, and leaves their own config alone", () => {
    const titled = "---\ntitle: Funnel\n---\n" + FLOW;
    const merged = mermaidWithTheme(titled, "light");
    expect(merged).toMatch(/^---\nconfig: \{.*\}\ntitle: Funnel\n---\nflowchart LR/);
    const own = "---\nconfig:\n  theme: forest\n---\n" + FLOW;
    expect(mermaidWithTheme(own, "light")).toMatch(/^---\nconfig:\n  theme: forest\n---\n%%\{init: \{.*\}\}%%\nflowchart LR/);
  });

  it("turns Mermaid's page-sized SVG into a standalone image with real dimensions", () => {
    const raw = '<svg id="m1" width="100%" style="max-width: 640.5px;" viewBox="-8 -8 640.5 220.25" role="graphics-document"><g/></svg>';
    const out = standaloneSvg(raw)!;
    expect(out.width).toBe(641);
    expect(out.height).toBe(221);
    expect(out.svg).toBe('<svg xmlns="http://www.w3.org/2000/svg" font-family="system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif" id="m1" viewBox="-8 -8 640.5 220.25" role="graphics-document" width="641" height="221"><g/></svg>');
    expect(standaloneSvg('<svg font-family="serif" viewBox="0 0 10 10"/>')!.svg).not.toContain("system-ui");
    expect(standaloneSvg("<div/>")).toBeNull();
  });

  it("colours lines and edge labels in the reader's palette, whatever Mermaid drew them with", () => {
    const raw = '<svg id="obsyncian-publish-dark-x1" viewBox="0 0 10 10"><style>#obsyncian-publish-dark-x1 .flowchart-link{stroke:#333333;}</style><g/></svg>';
    const out = withReaderLineColors(raw, "dark");
    expect(out.startsWith(raw.slice(0, raw.length - "</svg>".length))).toBe(true);
    expect(out).toMatch(/<style>[^<]*#obsyncian-publish-dark-x1 \.flowchart-link:not\(\[style\*='stroke:'\]\)[^<]*stroke: #8d8e97 !important;[^<]*<\/style><\/svg>$/);
    expect(out).toContain("#obsyncian-publish-dark-x1 .edgeLabels rect");
    expect(withReaderLineColors(raw, "light")).toContain("stroke: #6c6d76 !important");
    expect(withReaderLineColors("<div/>", "dark")).toBe("<div/>");
  });

  it("themes a diagram drawn by Obsidian's own renderer, whose colours are custom properties with fallbacks", () => {
    // What Obsidian drew for a published flowchart: edges, arrowheads and node
    // fills take var(--pele-*, fallback), the fallbacks being near black / white.
    const raw = '<svg class="pele pele-flowchart" id="obsyncian-publish-dark-ybk" viewBox="0 0 10 10" fill="var(--_fg)">' +
      '<g style=";--_bg:var(--pele-bg,#fff);--_l:var(--pele-line,#1f1f1f);--_s:var(--pele-surface,#f3f3f3);--_b:var(--pele-border,#8a8a8a)">' +
      '<g class="pele-edges" stroke="var(--_l)"><path d="M0,0L9,9"/></g>' +
      '<g class="pele-node"><rect fill="var(--_s)" stroke="var(--_b)"/></g></g></svg>';
    const dark = withReaderLineColors(raw, "dark");
    expect(dark).toContain("#obsyncian-publish-dark-ybk { --pele-bg: #141418; --pele-fg: #c8c8d1; --pele-muted: #8d8e97; --pele-line: #8d8e97;");
    expect(dark).toContain("--pele-surface: #1b1b21;");
    // The variables sit on the svg itself, above the group that reads them, so they are inherited.
    expect(dark.indexOf("<style>")).toBeGreaterThan(dark.indexOf("<g style="));
    expect(dark.indexOf("<g style=")).toBeGreaterThan(dark.indexOf("<svg"));
    expect(withReaderLineColors(raw, "light")).toContain("--pele-line: #6c6d76;");
  });
});

describe("excalidraw boards", () => {
  const scene = {
    type: "excalidraw", version: 2,
    elements: [
      { id: "r1", type: "rectangle", x: 0, y: 0, width: 10, height: 10, link: "https://example.com" },
      { id: "t1", type: "text", text: "Hi", link: "[[Secret note]]", customData: { mine: 1 } },
      { id: "i1", type: "image", fileId: "f1" },
      { id: "i2", type: "image", fileId: "f-gone" },
      { id: "e1", type: "embeddable", link: "https://youtube.com/x" },
      { id: "d1", type: "rectangle", isDeleted: true },
    ],
    appState: { viewBackgroundColor: "#fffce8", zoom: { value: 3 } },
    files: { f2: { id: "f2", mimeType: "image/png", dataURL: "data:image/png;base64,iVBORw0KGgo=" } },
  };
  const note = (body: string) =>
    `---\nexcalidraw-plugin: parsed\n---\n# Excalidraw Data\n\n## Text Elements\nHi ^t1\n\n## Embedded Files\nf1: [[Pictures/shot.png]]\n\nf3: Pictures/other.jpg\n\n%%\n## Drawing\n${body}\n%%\n`;

  it("reads the plugin's compressed format and its embedded files list", () => {
    const compressed = LZString.compressToBase64(JSON.stringify(scene)).replace(/(.{64})/g, "$1\n\n");
    const board = parseBoard(note("```compressed-json\n" + compressed + "\n```"), "Boards/Путь.excalidraw.md")!;
    expect(board.elements).toHaveLength(6);
    expect(board.viewBackgroundColor).toBe("#fffce8");
    expect(board.images.get("f1")).toEqual({ linkpath: "Pictures/shot.png" });
    expect(board.images.get("f3")).toEqual({ linkpath: "Pictures/other.jpg" });
    expect(board.images.get("f2")).toEqual({ dataURL: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/png" });
  });

  it("reads an uncompressed board, and a bare .excalidraw file", () => {
    expect(parseBoard(note("```json\n" + JSON.stringify(scene) + "\n```"), "B.excalidraw.md")?.elements).toHaveLength(6);
    expect(parseBoard(JSON.stringify(scene), "B.excalidraw")?.elements).toHaveLength(6);
    expect(parseBoard("# just a note", "B.excalidraw.md")).toBeNull();
    expect(parseBoard(note("```compressed-json\nnot base64!!\n```"), "B.excalidraw.md")).toBeNull();
  });

  it("publishes only what's safe to: no deleted elements, no web embeds, only web links", () => {
    const out = publishableElements(scene.elements);
    expect(out.map((e) => e.id)).toEqual(["r1", "t1", "i1", "i2"]);
    expect(out[0].link).toBe("https://example.com");
    expect(out[1].link).toBeNull();
    expect(out[1].customData).toBeUndefined();
  });

  it("points each image at its uploaded attachment, and drops images that didn't make it", () => {
    const board = parseBoard(JSON.stringify(scene), "B.excalidraw")!;
    const out = JSON.parse(boardScene(board, new Map([["f1", { digest: "c".repeat(64), mimeType: "image/webp" }]])));
    expect(out.elements.map((e: { id: string }) => e.id)).toEqual(["r1", "t1", "i1"]);
    expect(out.files).toEqual({ f1: { id: "f1", mimeType: "image/webp", asset: "c".repeat(64) } });
    expect(out.appState).toEqual({ viewBackgroundColor: "#fffce8" });
  });

  it("decodes data URLs", () => {
    expect(new Uint8Array(dataUrlBytes("data:image/png;base64,AAEC")!)).toEqual(new Uint8Array([0, 1, 2]));
    expect(new TextDecoder().decode(dataUrlBytes("data:image/svg+xml,%3Csvg%2F%3E")!)).toBe("<svg/>");
    expect(dataUrlBytes("https://x")).toBeNull();
  });
});

describe("whiteboards", () => {
  const board = {
    type: "whiteboard", version: 1,
    order: ["s", "a", "b", "arrow", "gone"],
    pages: { p1: { at: 0, name: "Main", parent: null } },
    elements: {
      t: { type: "table", x: 0, y: 0, cols: { c2: { at: 2 }, c1: { at: 1 } }, rows: { r1: { at: 1, c1: "Plan", c2: "Price" } } },
      a: { type: "shape", kind: "rounded", x: 0, y: 0, w: 10, h: 10, text: "**Vault**\nnotes", by: "user-1", groups: ["g"] },
      b: { type: "text", x: 0, y: 0, text: "See [the site](https://example.com)" },
      s: { type: "container", x: 0, y: 0, w: 10, h: 10, text: "At home" },
      arrow: { type: "arrow", from: "a", to: "b", label: "sync" },
      lost: { type: "arrow", from: "a", to: "doc" },
      free: { type: "arrow", from: "a", to: [5, 5] },
      doc: { type: "link", href: "https://claude.ai/artifact/secret", x: 0, y: 0 },
      app: { type: "html", x: 0, y: 0, w: 5, h: 5, title: "Counter", html: "<script>1</script>", state: { n: 1 } },
      svg: { type: "image", x: 0, y: 0, w: 5, h: 5, src: "data:image/svg+xml,<svg/>", href: "javascript:alert(1)" },
      png: { type: "image", x: 0, y: 0, w: 5, h: 5, src: "data:image/png;base64,AAEC" },
      pic: { type: "image", x: 0, y: 0, w: 5, h: 5, src: "[[Pictures/shot.png|300]]", href: "https://example.com" },
      blob: { type: "image", x: 0, y: 0, w: 5, h: 5, src: "/_blob/abc" },
      proto: { type: "constructor" },
    },
  };
  const note = "A whiteboard.\n\n```json\n" + JSON.stringify(board, null, 1) + "\n```\n";

  it("takes only what the viewer draws, and finds the pictures", () => {
    const source = parseWhiteboard(note)!;
    expect(Object.keys(source.elements).sort()).toEqual(["a", "app", "arrow", "b", "blob", "free", "pic", "png", "s", "svg", "t"]);
    expect([...source.images]).toEqual([
      ["png", { dataURL: "data:image/png;base64,AAEC", mimeType: "image/png" }],
      ["pic", { linkpath: "Pictures/shot.png" }],
    ]);

    const out = JSON.parse(whiteboardScene(source, new Map([["pic", { digest: "c".repeat(64), mimeType: "image/png" }]])));
    expect(out.order).toEqual(["s", "a", "b", "arrow"]);
    expect(out.pages).toEqual({ p1: { at: 0, name: "Main" } });
    expect(out.elements.a).toEqual({ type: "shape", kind: "rounded", x: 0, y: 0, w: 10, h: 10, text: "**Vault**\nnotes" });
    expect(out.elements.app).toEqual({ type: "html", x: 0, y: 0, w: 5, h: 5, title: "Counter" });
    expect(out.elements.svg).toEqual({ type: "image", x: 0, y: 0, w: 5, h: 5, src: "data:image/svg+xml,<svg/>" });
    expect(out.elements.pic).toEqual({ type: "image", x: 0, y: 0, w: 5, h: 5, href: "https://example.com", asset: "c".repeat(64) });
    expect(JSON.stringify(out)).not.toMatch(/claude\.ai|_blob|script|user-1/);
  });

  it("gives the board's words in drawing order, tables by row and column", () => {
    expect(whiteboardText(parseWhiteboard(note)!)).toBe("At home · Vault notes · See the site · Plan · Price");
  });

  it("is null without a board in the note", () => {
    expect(parseWhiteboard("# just a note")).toBeNull();
    expect(parseWhiteboard("```json\n{oops\n```")).toBeNull();
    expect(parseWhiteboard('```json\n{"elements":[]}\n```')).toBeNull();
  });
});

describe("mermaidRenderId", () => {
  it("is the same for the same diagram and theme, so a redraw gives the same bytes", () => {
    expect(mermaidRenderId("graph TD; A-->B", "light")).toBe(mermaidRenderId("graph TD; A-->B", "light"));
  });

  it("differs between diagrams and between themes", () => {
    const ids = new Set([
      mermaidRenderId("graph TD; A-->B", "light"),
      mermaidRenderId("graph TD; A-->B", "dark"),
      mermaidRenderId("graph TD; A-->C", "light"),
    ]);
    expect(ids.size).toBe(3);
  });

  it("is a valid element id", () => {
    expect(mermaidRenderId("sequenceDiagram\n A->>B: hi", "dark")).toMatch(/^[a-z][a-z0-9-]*$/);
  });
});
