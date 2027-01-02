import { describe, expect, it } from "vitest";
import { parseWhiteboard } from "../src/publishdiagrams";
import { boardNote, copiedBoard, freeBoardPath } from "../src/whiteboardpaste";

const clip = (data: unknown, kind = "whiteboard-elements") =>
  `<meta charset='utf-8'><img data-appifact-object="${Buffer.from(JSON.stringify({ appifact: 1, kind, data })).toString("base64")}" src="data:image/png;base64,AAEC">`;

describe("pasting a canvas from Claude", () => {
  const items = [
    { id: "e1", type: "text", x: 0, y: 0, text: "**Путь** заметки: как/что?\nвторая строка", size: "title" },
    { id: "e2", type: "shape", kind: "rounded", x: 0, y: 90, w: 9, h: 9, color: "white", text: "A", page: "p2" },
    { id: "e3", type: "table", x: 0, y: 0, cols: {}, rows: {}, fills: { r1: { c1: "peach", c2: "blue" } } },
    { id: "e4", type: "image", x: 0, y: 0, w: 9, h: 9, src: "data:image/svg+xml;base64," + Buffer.from("<svg width='50%'>\n<path fill='#fff'/></svg>").toString("base64") },
    { id: "e5", type: "image", x: 0, y: 0, w: 9, h: 9, src: "_blob/abc" },
  ];

  it("becomes a note that publishes as a whiteboard", () => {
    const board = copiedBoard(clip(items))!;
    expect(board.name).toBe("Путь заметки как что");
    expect(board.lostImages).toBe(1);

    const source = parseWhiteboard(boardNote(board, "A canvas."))!;
    expect(source.order).toEqual(["e1", "e2", "e3", "e4", "e5"]);
    expect(source.elements.e2).toEqual({ type: "shape", kind: "rounded", x: 0, y: 90, w: 9, h: 9, color: "gray", text: "A" });
    expect(source.elements.e3.fills).toEqual({ r1: { c1: "orange", c2: "blue" } });
    expect(source.elements.e4.src).toBe("data:image/svg+xml,<svg width='50%25'> <path fill='%23fff'/></svg>");
    expect(source.elements.e5.src).toBeUndefined();
  });

  it("leaves every other paste alone", () => {
    expect(copiedBoard("<p>Hello</p>")).toBeNull();
    expect(copiedBoard(clip(items.slice(0, 1)))).toBeNull(); // one block, copied for its words
    expect(copiedBoard(clip(items, "slides"))).toBeNull();
    expect(copiedBoard('<b data-appifact-object="bm90IGpzb24=">x</b>')).toBeNull();
    expect(copiedBoard('<b data-appifact-object="a">x</b>')).toBeNull();
  });

  it("numbers a second canvas of the same name before the extension", () => {
    const taken = new Set(["att/Plan.whiteboard.md", "att/Plan 1.whiteboard.md"]);
    expect(freeBoardPath("att", "Plan", (p) => taken.has(p))).toBe("att/Plan 2.whiteboard.md");
    expect(freeBoardPath("", "Plan", (p) => taken.has(p))).toBe("Plan.whiteboard.md");
  });
});
