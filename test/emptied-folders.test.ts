import { describe, expect, it } from "vitest";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

// Two devices that both have the same files, in real (persisting) folders.
async function synced(...paths: string[]) {
  const server = new FakeApi();
  const a = makeClient(server), b = makeClient(server);
  for (const p of paths) a.vault.write(p, `text of ${p}`);
  await a.engine.sync();
  await b.engine.sync();
  return { a, b };
}
const folders = (c: ReturnType<typeof makeClient>) => [...c.vault.folders].sort();
const move = (c: ReturnType<typeof makeClient>, from: string, to: string) => c.vault._rename(from, to, true);

describe("folders emptied by another device", () => {
  it("disappear when a folder with a nested one is moved elsewhere", async () => {
    const { a, b } = await synced("Старая/Проект/Глава/1.md", "Старая/Проект/2.md", "Архив/x.md");
    move(a, "Старая/Проект/Глава/1.md", "Архив/Проект/Глава/1.md");
    move(a, "Старая/Проект/2.md", "Архив/Проект/2.md");
    await a.engine.sync();
    const report = await b.engine.sync();
    expect(report?.errors).toEqual([]);
    expect(folders(b)).toEqual(["Архив", "Архив/Проект", "Архив/Проект/Глава"]);
    expect(Object.keys(b.vault.snapshot()).sort()).toEqual(["Архив/x.md", "Архив/Проект/2.md", "Архив/Проект/Глава/1.md"].sort());
  });

  it("disappear when their notes are deleted", async () => {
    const { a, b } = await synced("Old/Sub/1.md", "keep.md");
    a.vault.delete("Old/Sub/1.md");
    await a.engine.sync();
    await b.engine.sync();
    expect(folders(b)).toEqual([]);
  });

  it("stay while they hold anything: another note, a file Obsidian doesn't list, an edited note", async () => {
    const { a, b } = await synced("One/1.md", "One/2.md", "Two/1.md", "Three/1.md", "keep.md");
    b.vault.unindexed.add("Two/.hidden");
    b.vault.write("Three/1.md", "edited here");
    for (const p of ["One/1.md", "Two/1.md", "Three/1.md"]) a.vault.delete(p);
    await a.engine.sync();
    await b.engine.sync();
    expect(folders(b)).toEqual(["One", "Three", "Two"]);
    expect([...b.vault.unindexed]).toEqual(["Two/.hidden"]);
    expect(b.vault.read("Three/1.md")).toBe("edited here");
  });

  it("are the only ones touched: a folder that was empty already stays", async () => {
    const { a, b } = await synced("Old/1.md", "keep.md");
    b.vault.folders.add("Мои идеи");
    b.vault.folders.add("Old/Черновики");
    a.vault.delete("Old/1.md");
    await a.engine.sync();
    await b.engine.sync();
    expect(folders(b)).toEqual(["Old", "Old/Черновики", "Мои идеи"].sort());
  });
});
