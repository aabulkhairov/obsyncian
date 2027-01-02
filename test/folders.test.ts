import { describe, expect, it } from "vitest";
import { FOLDERS_PATH, decodeFolders, encodeFolders, nextFolders } from "../src/folders";
import { FakeApi } from "./fake-api";
import { moveFile, moveTree, put, rmTree } from "./fuzz-lib";
import { makeClient } from "./helpers";

type Client = ReturnType<typeof makeClient>;
const tree = (c: Client) => [...c.vault.folders].sort();
const make = (c: Client, path: string) => path.split("/").forEach((_, i, all) => c.vault.folders.add(all.slice(0, i + 1).join("/")));

async function pair(...paths: string[]) {
  const server = new FakeApi();
  server.protocol = 3;
  const a = makeClient(server), b = makeClient(server);
  put(a, "start.md", "s\n");
  for (const p of paths) put(a, p, `${p}\n`);
  const sync = async (...order: Client[]) => { for (const c of order) expect((await c.engine.sync())?.errors).toEqual([]); };
  await sync(a, b, a, b);
  return { server, a, b, sync };
}

describe("folders travel between devices", () => {
  it("an empty folder appears, is renamed and is deleted everywhere", async () => {
    const { a, b, sync } = await pair();
    make(a, "Идеи/Черновики");
    await sync(a, b);
    expect(tree(b)).toEqual(["Идеи", "Идеи/Черновики"]);
    moveTree(b, "Идеи", "Мысли");
    await sync(b, a);
    expect(tree(a)).toEqual(["Мысли", "Мысли/Черновики"]);
    rmTree(a, "Мысли");
    await sync(a, b);
    expect(tree(b)).toEqual([]);
  });

  it("a folder kept after its notes moved out stays on the other device", async () => {
    const { a, b, sync } = await pair("Inbox/1.md");
    moveFile(a, "Inbox/1.md", "Done/1.md");
    await sync(a, b, a, b);
    expect(tree(b)).toEqual(["Done", "Inbox"]);
    moveFile(a, "Done/1.md", "Inbox/1.md");
    a.vault.folders.delete("Done");
    await sync(a, b, a, b);
    expect(tree(b)).toEqual(["Inbox"]);
  });

  it("a folder kept after its last note was deleted stays, too", async () => {
    const { a, b, sync } = await pair("Inbox/1.md");
    a.vault.delete("Inbox/1.md");
    await sync(a, b);
    expect(tree(b)).toEqual(["Inbox"]);
  });

  it("empty folders that differ when the feature starts end up on both, none deleted", async () => {
    const { server, a, b, sync } = await pair();
    server.protocol = 2;
    make(a, "Only A"); make(b, "Only B");
    await sync(a, b, a, b);
    expect(tree(a)).toEqual(["Only A"]);
    server.protocol = 3;
    await sync(a, b, a, b, a, b);
    expect(tree(a)).toEqual(["Only A", "Only B"]);
    expect(tree(b)).toEqual(["Only A", "Only B"]);
  });

  it("a device set up later gets them", async () => {
    const { server, a, sync } = await pair();
    make(a, "Empty");
    await sync(a);
    const c = makeClient(server);
    await sync(c, c);
    expect(tree(c)).toEqual(["Empty"]);
  });
});

describe("when devices disagree, nothing anyone made is lost", () => {
  it("deleted here, a note added there: note and folder stay", async () => {
    const { a, b, sync } = await pair();
    make(a, "F");
    await sync(a, b);
    a.vault.folders.delete("F");
    put(b, "F/new.md", "new\n");
    await sync(a, b, a, b);
    for (const c of [a, b]) {
      expect(c.vault.read("F/new.md")).toBe("new\n");
      expect(tree(c)).toEqual(["F"]);
    }
  });

  it("both make folders at once: both lists are put together", async () => {
    const { a, b, sync } = await pair();
    make(a, "From A"); make(b, "From B");
    await Promise.all([a.engine.sync(), b.engine.sync()]);
    await sync(a, b, a, b);
    expect(tree(a)).toEqual(["From A", "From B"]);
    expect(tree(b)).toEqual(["From A", "From B"]);
  });

  it("a folder holding something Obsidian doesn't show isn't removed", async () => {
    const { a, b, sync } = await pair();
    make(a, "F");
    await sync(a, b);
    b.vault.unindexed.add("F/.secret");
    a.vault.folders.delete("F");
    await sync(a, b);
    expect(tree(b)).toEqual(["F"]);
  });
});

describe("caution", () => {
  it("a list that can't be read changes no folder and isn't overwritten", async () => {
    for (const text of ["{oops", '{"v":2,"folders":[]}']) {
      const { server, a, b, sync } = await pair();
      make(a, "F");
      await sync(a, b);
      const entry = [...server.entries.values()].find((e) => e.encrypted_path === FOLDERS_PATH)!;
      const blob_key = `odd-${text.length}`;
      server.blobs.set(blob_key, new TextEncoder().encode(text).buffer as ArrayBuffer);
      await server.commit("1", { file_id: entry.file_id, base_version: entry.version, encrypted_path: FOLDERS_PATH, ciphertext_hash: blob_key, blob_key, size: 1 } as never);
      const version = server.entries.get(entry.file_id)!.version;
      make(b, "G");
      // The fake hash doesn't match the content, which the engine would rightly refuse.
      entry.ciphertext_hash = null; server.entries.get(entry.file_id)!.ciphertext_hash = null;
      await a.engine.sync(); await b.engine.sync(); await a.engine.sync();
      expect(tree(a)).toEqual(["F"]);
      expect(server.entries.get(entry.file_id)!.version).toBe(version);
    }
  });

  it("while deletions are held, the folders that vanished with the files aren't deleted elsewhere", async () => {
    const { server, a, b, sync } = await pair(...Array.from({ length: 20 }, (_, i) => `Big/${i}.md`));
    make(a, "Big/Empty");
    await sync(a, b);
    rmTree(a, "Big");
    expect((await a.engine.sync())?.heldDeletions).toBe(20);
    await sync(b);
    expect(tree(b)).toEqual(["Big", "Big/Empty"]);
    a.engine.resolveHeldDeletions("restore");
    await sync(a, a);
    expect(tree(a)).toEqual(["Big", "Big/Empty"]);
    expect([...server.entries.values()].filter((e) => e.deleted)).toEqual([]);
  });

  it("excluded folders neither leave nor arrive nor count as deleted", async () => {
    const { a, b, sync } = await pair();
    b.excluded.push("Private", "**/node_modules");
    make(b, "Private/Empty"); make(a, "Private/Mine"); make(a, "Code/node_modules"); make(a, "Ok");
    await sync(a, b, a, b);
    expect(tree(b)).toEqual(["Ok", "Private", "Private/Empty"].concat("Code").sort().filter((f) => f !== "Code"));
    expect(tree(a)).toEqual(["Code", "Code/node_modules", "Ok", "Private", "Private/Mine"]);
  });

  it("a plugin from before this sees no new file and no error", async () => {
    const { server, a } = await pair();
    make(a, "Empty");
    await a.engine.sync();
    expect([...server.entries.values()].some((e) => e.encrypted_path === FOLDERS_PATH)).toBe(true);
    const files = a.app.vault.getFiles().map((f) => f.path);
    expect(files).toEqual(["start.md"]);
    expect(Object.keys(a.state.files)).toHaveLength(1);
  });

  it("nothing is sent while a device on the vault can't take part", async () => {
    const { server, a, sync } = await pair();
    server.protocol = 2;
    await sync(a);
    make(a, "Empty");
    await sync(a, a);
    expect(server.entries.size).toBe(1);
  });

  it("an idle vault stays idle", async () => {
    const { server, a, b, sync } = await pair("Inbox/1.md");
    make(a, "Empty");
    await sync(a, b, a, b);
    const before = server.latestRevision;
    await sync(a, b, a, b, a, b);
    expect(server.latestRevision).toBe(before);
  });
});

describe("the list itself", () => {
  it("round-trips, sorted and without doubles, and refuses anything odd", () => {
    expect(decodeFolders(encodeFolders(["b", "a/c", "B"]))).toEqual(["B", "a/c"]);
    for (const bad of ["", "[]", '{"v":1}', '{"v":9,"folders":["a"]}']) expect(decodeFolders(new TextEncoder().encode(bad).buffer as ArrayBuffer)).toBeNull();
    const nasty = '{"v":1,"folders":["ok","../up","/abs",".hidden","a//b",7]}';
    expect(decodeFolders(new TextEncoder().encode(nasty).buffer as ArrayBuffer)).toEqual(["ok"]);
  });

  it("only what has been here can have been deleted here", () => {
    const state = { version: 1, listed: ["Seen", "Never arrived"], here: ["Seen"] };
    expect(nextFolders(state, new Map(), [], false)).toEqual(["Never arrived"]);
    expect(nextFolders(state, new Map(), [], true)).toEqual(["Seen", "Never arrived"]);
  });
});

it("reading the feed again for the list doesn't miss the deletion of a file still waiting", async () => {
  const server = new FakeApi();
  server.protocol = 3;
  const a = makeClient(server), b = makeClient(server);
  put(a, "Note.md", "v1\n");
  await a.engine.sync();
  const real = server.getBlob.bind(server);
  server.getBlob = async () => { throw new Error("HTTP 500"); };
  await b.engine.sync();
  server.getBlob = real;
  a.vault.delete("Note.md");
  await a.engine.sync();
  await b.engine.sync();
  expect(b.state.pending).toEqual({});
  expect(b.vault.read("Note.md")).toBeNull();
});

it("a commit of ours on top doesn't hide another device's before it", async () => {
  const server = new FakeApi();
  const a = makeClient(server), b = makeClient(server);
  put(a, "start.md", "s\n");
  await a.engine.sync(); await b.engine.sync();
  const real = server.changes.bind(server);
  let once = true;
  server.changes = async (...args) => { // B commits right after A has pulled
    const page = await real(...args);
    if (once) { once = false; put(b, "from B.md", "b\n"); await b.engine.sync(); }
    return page;
  };
  put(a, "from A.md", "a\n");
  await a.engine.sync();
  expect(a.engine.isOwnRevision(server.latestRevision)).toBe(true);
  expect(a.engine.onlyOwnSince(server.latestRevision)).toBe(false);
  await a.engine.sync();
  expect(a.engine.onlyOwnSince(server.latestRevision)).toBe(true);
});
