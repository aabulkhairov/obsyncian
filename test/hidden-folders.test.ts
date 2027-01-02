import { DataAdapter } from "obsidian";
import { describe, expect, it } from "vitest";
import { AdapterConfigStore, hiddenFolderName } from "../src/configstore";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

// Hidden top-level folders other than the settings folder (".beresta", where
// the Beresta reader keeps its highlights) sync only when picked.
function devices() {
  const server = new FakeApi();
  const a = makeClient(server);
  const b = makeClient(server);
  a.vault.hiddenFilesRefuse = b.vault.hiddenFilesRefuse = true;
  return { a, b };
}
type Client = ReturnType<typeof makeClient>;
const sync = async (...clients: Client[]) => {
  for (const c of clients) expect((await c.engine.sync())?.errors).toEqual([]);
};

describe("a picked hidden folder", () => {
  it("syncs new, changed and deleted files, and isn't counted as settings", async () => {
    const { a, b } = devices();
    a.flags.hidden = b.flags.hidden = [".beresta"];
    a.config.put(".beresta/index.json", "{}");
    a.config.put(".beresta/books/1.jsonld", "one");
    a.config.put(".other/x.json", "{}");
    await sync(a);
    const report = await b.engine.sync();
    expect(report?.errors).toEqual([]);
    expect(report?.configApplied).toBe(0);
    expect([...b.config.map.keys()].sort()).toEqual([".beresta/books/1.jsonld", ".beresta/index.json"]);

    b.config.put(".beresta/books/1.jsonld", "one, edited");
    await sync(b, a);
    expect(a.config.readText(".beresta/books/1.jsonld")).toBe("one, edited");

    await a.config.remove(".beresta/books/1.jsonld");
    await sync(a, b);
    expect(b.config.readText(".beresta/books/1.jsonld")).toBeNull();
    expect(b.config.readText(".beresta/index.json")).toBe("{}");
  });

  it("arrives in full on a device that picks it later, even in the middle of a sync", async () => {
    const { a, b } = devices();
    a.flags.hidden = [".beresta"];
    a.config.put(".beresta/index.json", "{}");
    a.vault.write("Note.md", "hi");
    await sync(a, b);
    expect(b.vault.snapshot()).toEqual({ "Note.md": "hi" });
    expect(b.config.map.size).toBe(0);

    const running = b.engine.sync();
    b.flags.hidden = [".beresta"];
    await running;
    await sync(b);
    expect(b.config.readText(".beresta/index.json")).toBe("{}");
  });

  it("is left alone everywhere once turned off", async () => {
    const { a, b } = devices();
    a.flags.hidden = b.flags.hidden = [".beresta"];
    a.config.put(".beresta/1", "1");
    a.config.put(".beresta/2", "2");
    await sync(a, b);
    b.flags.hidden = [];
    await b.config.remove(".beresta/1");
    await sync(b);
    await a.config.remove(".beresta/2");
    await sync(a, b);
    expect(a.config.readText(".beresta/1")).toBe("1");
    expect(b.config.readText(".beresta/2")).toBe("2");
  });

  it("isn't deleted elsewhere when it vanishes whole or can't be read, and comes back when picked again", async () => {
    const { a, b } = devices();
    a.flags.hidden = b.flags.hidden = [".beresta"];
    a.config.put(".beresta/1", "1");
    await sync(a, b);

    b.config.listError = new Error("EACCES");
    expect((await b.engine.sync())?.errors).toHaveLength(1);
    b.config.listError = null;
    b.config.map.clear();
    await sync(b, a);
    expect(a.config.readText(".beresta/1")).toBe("1");

    b.flags.hidden = [];
    await sync(b);
    b.flags.hidden = [".beresta"];
    await sync(b);
    expect(b.config.readText(".beresta/1")).toBe("1");
  });

  it("matches equal files both devices already had, and keeps both versions of different ones", async () => {
    const { a, b } = devices();
    a.flags.hidden = b.flags.hidden = [".beresta"];
    for (const c of [a, b]) c.config.put(".beresta/same.jsonld", "same");
    a.config.put(".beresta/diff.jsonld", "from a");
    b.config.put(".beresta/diff.jsonld", "from b");
    await sync(a, b, a);
    const texts = [...a.config.map.keys()].map((p) => a.config.readText(p)).sort();
    expect(texts).toEqual(["from a", "from b", "same"]);
  });

  it("obeys excluded folders and never takes a device's login or a Git repository", async () => {
    const { a } = devices();
    a.flags.hidden = [".tool"];
    a.excluded.push(".tool/cache");
    for (const p of ["keep.md", "cache/x", "repo/.git/HEAD", ".DS_Store", "plugins/obsyncian/data.json"]) a.config.put(`.tool/${p}`, "x");
    await sync(a);
    expect(Object.values(a.state.files).map((f) => f.path)).toEqual([".tool/keep.md"]);
  });
});

describe("hiddenFolderName", () => {
  it("accepts a folder at the top of the vault, with or without the dot", () => {
    for (const typed of [".beresta", "beresta", " /.beresta/ ", "./.beresta"]) expect(hiddenFolderName(typed, ".obsidian")).toBe(".beresta");
  });

  it("refuses what must not be synced", () => {
    for (const typed of ["", ".", "..", ".git", ".Trash", ".obsidian", ".obsidian_mob", ".a/b", ".a, .b"]) expect(hiddenFolderName(typed, ".obsidian")).toBeNull();
    expect(hiddenFolderName(".config", ".config")).toBeNull();
  });
});

describe("AdapterConfigStore", () => {
  const tree: Record<string, { files: string[]; folders: string[] }> = {
    "/": { files: [".gitignore"], folders: ["Notes", ".obsidian", ".git", ".trash", ".beresta"] },
    ".beresta": { files: [".beresta/index.json", ".beresta/.DS_Store"], folders: [".beresta/books", ".beresta/.git"] },
    ".beresta/books": { files: [".beresta/books/1.jsonld"], folders: [] },
  };
  const adapter = {
    exists: async (p: string) => p in tree,
    list: async (p: string) => tree[p],
    stat: async () => ({ mtime: 1, size: 2 }),
  } as unknown as DataAdapter;
  const store = new AdapterConfigStore(adapter, ".obsidian", []);

  it("finds the folders that can be picked", async () => {
    expect(await store.findHidden("/")).toEqual([".beresta"]);
  });

  it("lists a picked folder, and nothing for one that isn't there", async () => {
    expect((await store.listHidden(".beresta")).map((f) => f.path)).toEqual([".beresta/index.json", ".beresta/books/1.jsonld"]);
    expect(await store.listHidden(".none")).toEqual([]);
  });
});
