import { describe, expect, it } from "vitest";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

// Windows and Android storage ignore letter case, Obsidian's file index does
// not. Devices holding the same files spelled differently used to fail with
// "File already exists" and upload a second copy each.
function devices() {
  const server = new FakeApi();
  const pc = makeClient(server);
  const phone = makeClient(server);
  pc.vault.caseInsensitive = true;
  phone.vault.caseInsensitive = true;
  return { server, pc, phone };
}

async function settle(...clients: ReturnType<typeof makeClient>[]) {
  const errors: string[] = [];
  for (let i = 0; i < 2; i++) for (const c of clients) errors.push(...((await c.engine.sync())?.errors ?? []));
  return errors;
}

const liveFiles = (client: ReturnType<typeof makeClient>) => Object.values(client.state.files).map((e) => e.path).sort();

describe("the same files spelled in different letter case", () => {
  it.each([
    ["file name", "Note.md", "note.md"],
    ["folder", "Photo/note.md", "photo/note.md"],
  ])("are one file, not two (%s)", async (_label, onPc, onPhone) => {
    const { pc, phone } = devices();
    pc.vault.write(onPc, "same");
    await pc.engine.sync();
    phone.vault.write(onPhone, "same");

    const first = await phone.engine.sync();
    expect(first?.errors).toEqual([]);
    expect(first?.pushed).toBe(0);
    expect(await settle(pc, phone)).toEqual([]);
    expect(pc.vault.snapshot()).toEqual({ [onPc]: "same" });
    expect(phone.vault.snapshot()).toEqual({ [onPhone]: "same" });
    expect(liveFiles(phone)).toEqual([onPhone]);
  });

  it("carry edits both ways while each device keeps its own spelling", async () => {
    const { pc, phone } = devices();
    pc.vault.write("Photo/note.md", "one\n");
    await pc.engine.sync();
    phone.vault.write("photo/note.md", "one\n");
    await phone.engine.sync();

    phone.vault.write("photo/note.md", "one\ntwo\n");
    expect(await settle(phone, pc)).toEqual([]);
    expect(pc.vault.snapshot()).toEqual({ "Photo/note.md": "one\ntwo\n" });

    pc.vault.write("Photo/note.md", "one\ntwo\nthree\n");
    expect(await settle(pc, phone)).toEqual([]);
    expect(phone.vault.snapshot()).toEqual({ "photo/note.md": "one\ntwo\nthree\n" });
  });

  it("put a new file into the folder this device already has", async () => {
    const { pc, phone } = devices();
    phone.vault.write("photo/mine.md", "mine");
    pc.vault.write("Photo/theirs.md", "theirs");
    await pc.engine.sync();

    expect(await settle(phone, pc)).toEqual([]);
    expect(phone.vault.snapshot()).toEqual({ "photo/mine.md": "mine", "photo/theirs.md": "theirs" });
    expect(pc.vault.snapshot()).toEqual({ "Photo/theirs.md": "theirs", "Photo/mine.md": "mine" });
  });

  it("delete the copy here when deleted on the other device", async () => {
    const { pc, phone } = devices();
    pc.vault.write("Note.md", "same");
    await pc.engine.sync();
    phone.vault.write("note.md", "same");
    await phone.engine.sync();

    pc.vault.delete("Note.md");
    expect(await settle(pc, phone)).toEqual([]);
    expect(phone.vault.snapshot()).toEqual({});
  });

  it("follow a rename made here, keeping one file", async () => {
    const { pc, phone } = devices();
    pc.vault.write("Note.md", "same");
    await pc.engine.sync();
    phone.vault.write("note.md", "same");
    await settle(phone);

    phone.vault._rename("note.md", "Renamed.md");
    expect(await settle(phone, pc)).toEqual([]);
    expect(pc.vault.snapshot()).toEqual({ "Renamed.md": "same" });
  });

  it("are listed, not failed, when the server already holds both copies", async () => {
    const { pc, phone } = devices();
    // Uploaded from a device whose storage tells the two apart.
    pc.vault.caseInsensitive = false;
    pc.vault.write("Note.md", "one");
    pc.vault.write("note.md", "another");
    await pc.engine.sync();

    const report = await phone.engine.sync();
    expect(report?.errors).toEqual([]);
    expect(report?.caseClashes).toHaveLength(1);
    expect(Object.keys(phone.vault.snapshot())).toHaveLength(1);
    expect((await phone.engine.sync())?.pushed).toBe(0);
    expect(pc.vault.snapshot()).toEqual({ "Note.md": "one", "note.md": "another" });
  });

  // 1.0.50 on Android still reported "File already exists" for these: the
  // storage said no file by the server's spelling, Obsidian refused to create
  // it anyway because the index had the other spelling.
  describe("when only Obsidian, not the storage, folds letter case", () => {
    function exactStoragePhone() {
      const { server, pc, phone } = devices();
      phone.vault.caseInsensitive = false;
      phone.vault.createFoldsCase = true;
      return { server, pc, phone };
    }

    it.each([
      ["file name", "Note.md", "note.md"],
      ["folder", "Photo/note.md", "photo/note.md"],
    ])("are still one file (%s)", async (_label, onPc, onPhone) => {
      const { pc, phone } = exactStoragePhone();
      pc.vault.write(onPc, "same");
      await pc.engine.sync();
      phone.vault.write(onPhone, "same");

      const first = await phone.engine.sync();
      expect(first?.errors).toEqual([]);
      expect(first?.pushed).toBe(0);
      expect(await settle(pc, phone)).toEqual([]);
      expect(phone.vault.snapshot()).toEqual({ [onPhone]: "same" });
      expect(pc.vault.snapshot()).toEqual({ [onPc]: "same" });
    });

    it("carry an edit from the other device into the copy here", async () => {
      const { pc, phone } = exactStoragePhone();
      pc.vault.write("Note.md", "one\n");
      await pc.engine.sync();
      phone.vault.write("note.md", "one\n");
      expect(await settle(phone, pc)).toEqual([]);

      pc.vault.write("Note.md", "one\ntwo\n");
      expect(await settle(pc, phone)).toEqual([]);
      expect(phone.vault.snapshot()).toEqual({ "note.md": "one\ntwo\n" });
    });

    it("list, not fail, a twin that is another synced file", async () => {
      const { pc, phone } = exactStoragePhone();
      pc.vault.caseInsensitive = false;
      pc.vault.write("Note.md", "one");
      pc.vault.write("note.md", "another");
      await pc.engine.sync();

      const report = await phone.engine.sync();
      expect(report?.errors).toEqual([]);
      expect(report?.caseClashes).toHaveLength(1);
      expect(Object.keys(phone.vault.snapshot())).toHaveLength(1);
    });
  });
});

describe("changing only the letter case of a folder's name", () => {
  const rename = (client: ReturnType<typeof makeClient>, from: string, to: string) => client.vault.rename(client.vault.getAbstractFileByPath(from)!, to);

  it.each([[true, true], [true, false], [false, true], [false, false]])("reaches the other computer, edits included (storage ignores case: %s, renames sent: %s)", async (ignoresCase, renames) => {
    const { server, pc, phone: laptop } = devices();
    server.inPlaceRenames = renames;
    pc.vault.caseInsensitive = laptop.vault.caseInsensitive = ignoresCase;
    pc.vault.write("Photo/short.md", "a");
    pc.vault.write("Photo/Deep/b.md", "b");
    pc.vault.write("x.md", "x");
    await settle(pc, laptop);

    await rename(pc, "Photo", "photo");
    pc.vault.write("photo/short.md", "edited");
    laptop.vault.write("Photo/Deep/b.md", "b\nfrom the laptop\n");
    expect(await settle(pc, laptop, pc, laptop)).toEqual([]);

    const folder = renames ? "photo" : "Photo";
    const files = (dir: string) => ({ [`${dir}/short.md`]: "edited", [`${dir}/Deep/b.md`]: "b\nfrom the laptop\n", "x.md": "x" });
    expect(pc.vault.snapshot()).toEqual(files("photo"));
    expect(laptop.vault.snapshot()).toEqual(files(folder));
    expect(Object.keys(laptop.state.files)).toHaveLength(3);

    // And back, with an edit from the other side afterwards.
    await rename(pc, "photo", "Photo");
    expect(await settle(pc, laptop)).toEqual([]);
    laptop.vault.write("Photo/short.md", "edited twice");
    expect(await settle(laptop, pc)).toEqual([]);
    expect(pc.vault.snapshot()).toEqual({ ...files("Photo"), "Photo/short.md": "edited twice" });
    expect(laptop.vault.snapshot()).toEqual(pc.vault.snapshot());
  });

  it("carries along files the change doesn't mention, without sending them anywhere", async () => {
    const { pc, phone: laptop } = devices();
    pc.vault.caseInsensitive = false; // two folders are possible here
    pc.vault.write("Photo/a.md", "a");
    pc.vault.write("Photo/b.md", "b");
    await settle(pc, laptop);

    pc.vault._rename("Photo/a.md", "photo/a.md");
    expect(await settle(pc, laptop)).toEqual([]);
    expect(laptop.vault.snapshot()).toEqual({ "photo/a.md": "a", "photo/b.md": "b" });
    expect(pc.vault.snapshot()).toEqual({ "Photo/b.md": "b", "photo/a.md": "a" });

    laptop.vault.write("photo/b.md", "b2");
    expect(await settle(laptop, pc)).toEqual([]);
    expect(pc.vault.snapshot()).toEqual({ "Photo/b.md": "b2", "photo/a.md": "a" });
  });
});

describe("a folder whose name changes only in letter case", () => {
  it("is not an error on a phone that refuses such a rename, and the server keeps the new spelling", async () => {
    const { Platform } = await import("obsidian");
    const { pc, phone } = devices();
    phone.vault.renameRefusesCaseChange = true;
    const as = async (isMobile: boolean, client: ReturnType<typeof makeClient>) => {
      Platform.isMobile = isMobile;
      try { return await settle(client); } finally { Platform.isMobile = false; }
    };
    const folder = (from: string, to: string) => pc.vault.rename(pc.vault.getAbstractFileByPath(from)!, to);

    pc.vault.write("библиотека/a.md", "a");
    pc.vault.write("библиотека/b.md", "b");
    await as(false, pc);
    expect(await as(true, phone)).toEqual([]);

    await folder("библиотека", "Библиотека");
    expect(await as(false, pc)).toEqual([]);
    expect(await as(true, phone)).toEqual([]);
    expect(phone.vault.snapshot()).toEqual({ "библиотека/a.md": "a", "библиотека/b.md": "b" });

    // An edit on the phone must not send the old spelling back to the server.
    phone.vault.write("библиотека/a.md", "a2");
    expect(await as(true, phone)).toEqual([]);
    expect(await as(false, pc)).toEqual([]);
    expect(pc.vault.snapshot()).toEqual({ "Библиотека/a.md": "a2", "Библиотека/b.md": "b" });

    // Renamed back: nothing to do on the phone, and nothing to complain about.
    await folder("Библиотека", "библиотека");
    expect(await as(false, pc)).toEqual([]);
    expect(await as(true, phone)).toEqual([]);
    expect(phone.vault.snapshot()).toEqual(pc.vault.snapshot());
  });

  it("is not an error on a phone that already holds the files under the other spelling", async () => {
    const { Platform } = await import("obsidian");
    const { pc, phone } = devices();
    pc.vault.write("Библиотека/a.md", "a");
    await settle(pc, phone);
    phone.vault.renameRefusesCaseChange = true;
    await pc.vault.rename(pc.vault.getAbstractFileByPath("Библиотека")!, "библиотека");
    await settle(pc);
    Platform.isMobile = true;
    try {
      expect(await settle(phone)).toEqual([]);
    } finally {
      Platform.isMobile = false;
    }
    expect(phone.vault.snapshot()).toEqual({ "Библиотека/a.md": "a" });
  });
});

// Up to 1.0.68 a computer that renamed a folder in letter case paired files of
// equal content at random, so copies traded ids, and the other device could
// move neither: each one's place was taken by the other.
describe("identical files that traded names on the server", () => {
  async function traded() {
    const { server, pc, phone } = devices();
    const names = ["a", "b", "c", "d"].map((n) => `lib/${n}.md`);
    for (const n of names) pc.vault.write(n, "same");
    pc.vault.write("lib/own.md", "own");
    await settle(pc, phone);
    // What the old plugin sent: the folder renamed and back, the same names in
    // the end, each on another file's id.
    const ids = names.map((n) => Object.entries(pc.state.files).find(([, e]) => e.path === n)![0]);
    const move = async (to: (i: number) => string) => {
      const from = ids.map((id) => pc.state.files[id].path);
      for (const n of from) pc.vault._rename(n, n.startsWith("lib/") ? n.replace("lib/", "Lib/") : n.replace("Lib/", "lib/"));
      ids.forEach((id, i) => {
        const { stat } = pc.vault.getAbstractFileByPath(to(i)) as unknown as { stat: { mtime: number; size: number } };
        pc.state.files[id] = { ...pc.state.files[id], path: to(i), mtime: stat.mtime, size: stat.size, serverPath: from[i] };
      });
      expect((await pc.engine.sync())?.errors).toEqual([]);
    };
    await move((i) => names[(i + 1) % 4].replace("lib/", "Lib/"));
    await move((i) => names[(i + 1) % 4]);
    expect(ids.map((id) => pc.state.files[id].path)).toEqual(names.map((_, i) => names[(i + 1) % 4]));
    return { server, pc, phone, names, ids };
  }

  it("settle on the other device without touching a file", async () => {
    const { pc, phone, names, ids } = await traded();
    const before = phone.vault.snapshot();
    expect(await settle(pc, phone)).toEqual([]);
    expect(phone.vault.snapshot()).toEqual(before);
    expect(ids.map((id) => phone.state.files[id].path)).toEqual(ids.map((id) => pc.state.files[id].path));
    expect(new Set(ids.map((id) => phone.state.files[id].path))).toEqual(new Set(names));

    // From then on an edit lands in the file of the same name, both ways.
    phone.vault.write("lib/a.md", "from the phone");
    expect(await settle(phone, pc)).toEqual([]);
    pc.vault.write("lib/b.md", "from the computer");
    expect(await settle(pc, phone)).toEqual([]);
    const after = { ...before, "lib/a.md": "from the phone", "lib/b.md": "from the computer" };
    expect(pc.vault.snapshot()).toEqual(after);
    expect(phone.vault.snapshot()).toEqual(after);
  });

  it("keep an edit made here before the names arrive", async () => {
    const { pc, phone } = await traded();
    await pc.engine.sync();
    phone.vault.write("lib/c.md", "edited here, offline");
    expect(await settle(phone, pc)).toEqual([]);
    expect(phone.vault.snapshot()["lib/c.md"]).toBe("edited here, offline");
    expect(pc.vault.snapshot()).toEqual(phone.vault.snapshot());
    expect(Object.keys(pc.vault.snapshot())).toHaveLength(5);
  });
});
