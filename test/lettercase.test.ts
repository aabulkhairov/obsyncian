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
