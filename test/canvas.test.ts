import { describe, expect, it } from "vitest";
import { mergeCanvas } from "../src/merge";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

const card = (id: string, text: string, x = 0) => ({ id, type: "text", text, x, y: 0, width: 200, height: 60 });
const arrow = (id: string, fromNode: string, toNode: string) => ({ id, fromNode, fromSide: "right", toNode, toSide: "left" });
const board = (nodes: object[], edges: object[] = [], rest: object = {}) => JSON.stringify({ nodes, edges, ...rest });
const parse = (text: string) => JSON.parse(text) as { nodes: { id: string; text: string; x: number }[]; edges: { id: string }[]; metadata?: object };
const merge = (base: string | null, a: string, b: string) => {
  const m = mergeCanvas(base, a, b);
  return m && { ...parse(m.text), conflict: m.conflict, raw: m.text };
};

describe("merging a canvas", () => {
  const base = board([card("a", "one"), card("b", "two")], [arrow("e", "a", "b")]);

  it("keeps cards added on both devices, one moved and one edited", () => {
    const m = merge(base,
      board([card("a", "one", 500), card("b", "two"), card("c", "mine")], [arrow("e", "a", "b"), arrow("f", "a", "c")]),
      board([card("a", "one, edited"), card("b", "two"), card("d", "theirs")], [arrow("e", "a", "b")], { metadata: { version: "1" } }))!;
    expect(m.nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c", "d"]);
    expect(m.nodes.find((n) => n.id === "a")).toMatchObject({ text: "one, edited", x: 500 });
    expect(m.edges.map((e) => e.id)).toEqual(["e", "f"]);
    expect(m.metadata).toEqual({ version: "1" });
    expect(m.conflict).toBe(false);
    expect(m.raw).toContain('{\n\t"nodes":[\n\t\t{"id":"a"');
  });

  it("removes a card with the arrows drawn to it meanwhile, but keeps one edited since", () => {
    const withoutB = board([card("a", "one")]);
    const m = merge(base, withoutB, board([card("a", "one"), card("b", "two"), card("c", "new")], [arrow("e", "a", "b"), arrow("g", "c", "b")]))!;
    expect(m.nodes.map((n) => n.id)).toEqual(["a", "c"]);
    expect(m.edges).toEqual([]);
    expect(merge(base, withoutB, board([card("a", "one"), card("b", "two, edited")]))!.nodes.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("merges a card's text like a note's, and marks a real clash", () => {
    const text = "First sentence here. Second sentence here.";
    const from = (s: string) => board([card("a", s)]);
    expect(merge(from(text), from("First phrase here. Second sentence here."), from("First sentence here. Second line here."))!.nodes[0].text)
      .toBe("First phrase here. Second line here.");
    const clash = merge(from("red"), from("green"), from("blue"))!;
    expect(clash.conflict).toBe(true);
    expect(clash.nodes[0].text).toMatch(/green[\s\S]*blue/);
  });

  it("gives up rather than lose a label, a broken file or unrelated boards", () => {
    const group = (label: string) => board([{ id: "g", type: "group", label, x: 0, y: 0, width: 9, height: 9 }]);
    expect(merge(group("a"), group("b"), group("c"))).toBeNull();
    expect(merge(base, "{", base)).toBeNull();
    expect(merge(null, board([card("a", "x")]), board([card("b", "y")]))).toBeNull();
    expect(merge(null, board([card("a", "x")]), board([card("a", "y")]))).toBeNull();
  });

  it("returns the other device's file untouched when nothing differs here", () => {
    const remote = JSON.stringify(JSON.parse(board([card("a", "new")])), null, 3);
    expect(mergeCanvas(base, base, remote)!.text).toBe(remote);
  });

  it("two devices editing one board end up with one file and every card", async () => {
    const server = new FakeApi();
    const a = makeClient(server), b = makeClient(server);
    a.vault.write("board.canvas", base);
    await a.engine.sync();
    await b.engine.sync();
    a.vault.write("board.canvas", board([card("a", "one"), card("b", "two"), card("c", "from a")], [arrow("e", "a", "b")]));
    b.vault.write("board.canvas", board([card("a", "one"), card("b", "two"), card("d", "from b")], [arrow("e", "a", "b")]));
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();
    expect(Object.keys(a.vault.snapshot())).toEqual(["board.canvas"]);
    expect(a.vault.snapshot()).toEqual(b.vault.snapshot());
    expect(parse(a.vault.snapshot()["board.canvas"]).nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c", "d"]);
  });
});
