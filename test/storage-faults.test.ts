// Each test states what should happen; all but those marked failed on 1.0.72.
// Behaviour of the storage was checked against Obsidian 1.16.2's own code.
import { beforeEach, describe, expect, it } from "vitest";
import { TFile, TFolder } from "./obsidian-mock";
import { FakeApi } from "./fake-api";
import { Device, later, serverFiles, settle, startClock } from "./chaos-harness";
beforeEach(startClock);
const BODY = "one\ntwo\nthree\nfour\nfive\nsix\n";
async function pair(files: Record<string, string>) {
  const server = new FakeApi(), a = new Device(server), b = new Device(server);
  for (const [p, t] of Object.entries(files)) a.write(p, t);
  await settle([a, b], 2);
  return { server, a, b };
}
// On disk, but missing from Obsidian's index; returns what puts it back.
function unlist(d: Device, path: string): () => void {
  const text = d.vault.read(path)!;
  d.vault.delete(path);
  d.vault.unindexed.add(path);
  return () => { d.vault.unindexed.delete(path); d.vault.write(path, text); };
}

describe("files on disk that Obsidian's index doesn't list yet", () => {
  it("S1: a note renamed elsewhere isn't deleted from the server", async () => {
    const { server, a, b } = await pair({ "x.md": BODY, "keep.md": "k" });
    a.vault._rename("x.md", "y.md", true);
    await a.sync();
    unlist(b, "x.md");
    await b.sync();
    expect(serverFiles(server)["y.md"]).toBe(BODY);
  });
  it("S2: a note deleted elsewhere doesn't come back once it's listed", async () => {
    const { server, a, b } = await pair({ "x.md": BODY, "keep.md": "k" });
    a.vault.delete("x.md");
    await a.sync();
    const list = unlist(b, "x.md");
    await b.sync();
    list();
    await settle([b, a]);
    expect(serverFiles(server)).toEqual({ "keep.md": "k" });
  });
});

describe("the place a file goes to is held by one Obsidian doesn't list", () => {
  const hold = (d: Device, path: string, text: string) => { d.vault.unindexed.add(path); d.vault.unindexedText.set(path, text); };
  const others = (d: Device) => Object.entries(d.vault.snapshot()).filter(([p]) => p.includes("(conflict ")).map(([, text]) => text);

  it.each([["pure move", BODY], ["moved and edited", BODY + "seven\n"]])("%s: a different file there is kept under another name", async (_l, text) => {
    const { a, b } = await pair({ "x.md": BODY, "keep.md": "k" });
    hold(b, "y.md", "other text");
    a.vault._rename("x.md", "y.md", true);
    if (text !== BODY) a.write("y.md", text);
    const { errors } = await settle([a, b]);
    expect(errors).toEqual([]); // "Destination file already exists!" on every sync
    expect(b.vault.read("y.md")).toBe(text);
    expect(b.vault.read("x.md")).toBeNull();
    expect(others(b)).toEqual(["other text"]);
    expect(a.vault.snapshot()).toEqual(b.vault.snapshot());
  });
  it("the same content there: one copy is left", async () => {
    const { a, b } = await pair({ "x.md": BODY, "keep.md": "k" });
    hold(b, "y.md", BODY);
    a.vault._rename("x.md", "y.md", true);
    expect((await settle([a, b])).errors).toEqual([]);
    expect(b.vault.snapshot()).toEqual({ "y.md": BODY, "keep.md": "k" });
    expect([...b.vault.unindexed]).toEqual([]);
  });
  it("a new note arrives there", async () => {
    const { a, b } = await pair({ "keep.md": "k" });
    hold(b, "y.md", "other text");
    a.write("y.md", BODY);
    expect((await settle([a, b])).errors).toEqual([]); // "File already exists."
    expect(b.vault.read("y.md")).toBe(BODY);
    expect(others(b)).toEqual(["other text"]);
  });
});

describe("the trash refuses", () => {
  // Real fileManager.trashFile: when the system trash fails it shows a notice
  // and returns false. It does not throw.
  it("S3: a note that couldn't be trashed isn't uploaded again as a new one", async () => {
    const { server, a, b } = await pair({ "x.md": BODY, "keep.md": "k" });
    a.vault.delete("x.md");
    await a.sync();
    b.app.fileManager.trashFile = (async () => false) as never;
    b.boot();
    await settle([b, a]);
    expect(serverFiles(server)).toEqual({ "keep.md": "k" });
  });
  it("S4: an emptied folder that couldn't be trashed once is taken away later", async () => {
    const { a, b } = await pair({ "Old/1.md": BODY, "keep.md": "k" });
    a.deleteFolder("Old");
    await a.sync();
    const trash = b.app.fileManager.trashFile;
    let failed = 0;
    b.app.fileManager.trashFile = async (f) => { if (f instanceof TFolder && !failed++) throw new Error("EBUSY"); return trash(f); };
    b.boot();
    await settle([b, a]);
    expect(failed).toBeGreaterThan(0);
    expect([...b.vault.folders]).toEqual([]);
  });
});

describe("emptied folders", () => {
  it("S5: a note made while the folder is being looked at isn't trashed with it", async () => {
    const { a, b } = await pair({ "Old/1.md": BODY, "keep.md": "k" });
    a.deleteFolder("Old");
    await a.sync();
    b.gate.fault = (name, when) => { if (name === "adapter.list" && when === "post") b.vault.write("Old/new.md", "typed just now"); };
    await b.sync();
    expect(b.vault.read("Old/new.md")).toBe("typed just now");
  });
  it("S6: Finder's .DS_Store doesn't keep an emptied folder", async () => {
    const { a, b } = await pair({ "Old/1.md": BODY, "keep.md": "k" });
    b.vault.unindexed.add("Old/.DS_Store");
    a.moveFolder("Old", "New");
    await settle([a, b]);
    expect([...b.vault.folders]).toEqual(["New"]);
  });
});

describe("names and space", () => {
  const bytes = (s: string) => new TextEncoder().encode(s).length;
  it("S7: a conflict on a file with a long name settles", async () => {
    const name = "я".repeat(118) + ".png"; // 240 bytes: fine itself, its conflict copy isn't
    const { server, a, b } = await pair({ [name]: "base" });
    for (const d of [a, b]) {
      const create = d.vault.createBinary.bind(d.vault);
      d.vault.createBinary = async (p, data) => { if (bytes(p) > 255) throw new Error("ENAMETOOLONG: name too long"); return create(p, data); };
      d.boot();
    }
    a.write(name, "from a"); b.write(name, "from b!");
    const { errors } = await settle([a, b], 8);
    expect(a.vault.read(name)).toBe(b.vault.read(name));
    expect(Object.values(serverFiles(server)).sort()).toEqual(["from a", "from b!"]);
    expect(errors.length).toBeLessThan(3);
  });
  it("S8: a note cut short by a full disk isn't spread as the person's own edit", async () => {
    const { server, a, b } = await pair({ "n.md": BODY });
    a.write("n.md", "zero\n" + BODY);
    await a.sync();
    const modify = b.vault.modifyBinary.bind(b.vault);
    let full = true;
    b.vault.modifyBinary = async (f: TFile, data) => {
      if (!full) return modify(f, data);
      await modify(f, data.slice(0, 12));
      throw new Error("ENOSPC: no space left on device, write");
    };
    b.boot();
    await b.sync();
    full = false; later();
    await settle([b, a]);
    expect(serverFiles(server)["n.md"]).toBe("zero\n" + BODY);
  });
});

describe("a settings file that is rewritten all the time", () => {
  it("stops being uploaded in every cycle, and still gets through", async () => {
    const server = new FakeApi();
    const { makeClient } = await import("./helpers");
    const a = makeClient(server);
    a.flags.syncConfig = true;
    let sent = 0;
    for (let i = 0; i < 24 * 12; i++) { // a day, every five minutes
      a.config.put(".obsidian/plugins/x/data.json", `{"at":${i}}`);
      later(300_000);
      sent += (await a.engine.sync())?.pushed ?? 0;
    }
    expect(sent).toBeGreaterThanOrEqual(12);
    expect(sent).toBeLessThan(26);
  });
});
