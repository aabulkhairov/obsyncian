import type { DataAdapter } from "obsidian";
import { describe, expect, it } from "vitest";
import { SyncJournal, type SyncChange } from "../src/journal";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

function pair() {
  const server = new FakeApi();
  return { server, a: makeClient(server), b: makeClient(server) };
}

describe("what a sync reports it changed", () => {
  it("names the files on both sides: up, down, moved, deleted", async () => {
    const { a, b } = pair();
    a.vault.write("one.md", "1");
    a.vault.write("two.md", "2");
    expect((await a.engine.sync())?.changes).toEqual([{ kind: "pushed", path: "one.md" }, { kind: "pushed", path: "two.md" }]);
    expect((await b.engine.sync())?.changes).toEqual(expect.arrayContaining([{ kind: "pulled", path: "one.md" }, { kind: "pulled", path: "two.md" }]));

    a.vault.delete("one.md");
    expect((await a.engine.sync())?.changes).toEqual([{ kind: "deletedRemote", path: "one.md" }]);
    expect((await b.engine.sync())?.changes).toEqual([{ kind: "deletedLocal", path: "one.md" }]);
  });

  it("says where a renamed file was", async () => {
    const { a, b } = pair();
    a.vault.write("old.md", "text");
    await a.engine.sync();
    await b.engine.sync();
    await a.app.vault.rename(a.app.vault.getAbstractFileByPath("old.md") as never, "new.md");
    expect((await a.engine.sync())?.changes).toEqual([{ kind: "renamed", path: "new.md", from: "old.md" }]);
    expect((await b.engine.sync())?.changes).toEqual([{ kind: "pulled", path: "new.md", from: "old.md" }]);
  });
});

describe("answering held deletions", () => {
  it("deletes only the files that were shown, not ones that vanished since", async () => {
    const { server, a } = pair();
    for (let i = 0; i < 60; i++) a.vault.write(`n${i}.md`, `note ${i}`);
    await a.engine.sync();
    for (let i = 0; i < 25; i++) a.vault.delete(`n${i}.md`);
    await a.engine.sync();
    expect(a.engine.held.length).toBe(25);

    a.engine.resolveHeldDeletions("delete");
    for (let i = 25; i < 45; i++) a.vault.delete(`n${i}.md`);
    const report = await a.engine.sync();
    expect(report?.deletedRemote).toBe(25);
    expect(report?.heldDeletions).toBe(20);
    expect(a.engine.held.map((f) => f.path)).toContain("n30.md");
    expect([...server.entries.values()].filter((e) => e.deleted).length).toBe(25);
  });

  it("nothing is held any more once the files are back", async () => {
    const { a } = pair();
    for (let i = 0; i < 30; i++) a.vault.write(`n${i}.md`, `note ${i}`);
    await a.engine.sync();
    for (let i = 0; i < 20; i++) a.vault.delete(`n${i}.md`);
    await a.engine.sync();
    a.engine.resolveHeldDeletions("restore");
    await a.engine.sync();
    expect(a.engine.held).toEqual([]);
  });
});

describe("SyncJournal", () => {
  function disk(initial?: string) {
    const files = new Map<string, string>(initial === undefined ? [] : [["h.json", initial]]);
    const adapter = {
      exists: async (p: string) => files.has(p),
      read: async (p: string) => files.get(p)!,
      write: async (p: string, d: string) => void files.set(p, d),
    } as unknown as DataAdapter;
    return { files, journal: () => new SyncJournal(adapter, "h.json") };
  }
  const many = (n: number): SyncChange[] => Array.from({ length: n }, (_, i) => ({ kind: "pulled", path: `f${i}.md` }));

  it("keeps the newest first and survives a restart", async () => {
    const d = disk();
    const first = d.journal();
    await first.record(1, [{ kind: "pushed", path: "a.md" }]);
    await first.record(2, [{ kind: "renamed", path: "c.md", from: "b.md" }]);
    await first.record(3, []);
    const again = d.journal();
    await again.load();
    expect(again.entries.map((e) => e.at)).toEqual([2, 1]);
  });

  it("stays small: a huge sync is cut, and the oldest go first", async () => {
    const j = disk().journal();
    await j.record(1, many(5));
    await j.record(2, many(5000));
    expect(j.entries[0].changes.length).toBe(500);
    expect(j.entries[0].more).toBe(4500);
    await j.record(3, many(499));
    expect(j.entries.map((e) => e.at)).toEqual([3, 2]);
  });

  it("starts over from a damaged file instead of failing", async () => {
    for (const bad of ["{oops", "{}", '[{"at":"x"},null]']) {
      const j = disk(bad).journal();
      await j.load();
      expect(j.entries).toEqual([]);
    }
  });

  it("searches by either name of a moved file, whatever the case or Unicode form, and by kind", async () => {
    const j = disk().journal();
    await j.record(1, [{ kind: "renamed", path: "Новая.md", from: "Дневник й.md".normalize("NFD") }, { kind: "pulled", path: "other.md" }]);
    expect(j.search("дневник й", "")[0].changes.length).toBe(1);
    expect(j.search("", "pulled")[0].changes.map((c) => c.path)).toEqual(["other.md"]);
    expect(j.search("нет такого", "")).toEqual([]);
  });
});
