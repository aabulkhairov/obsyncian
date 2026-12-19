import { describe, expect, it } from "vitest";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

// Obsidian's "Override config folder": a phone can keep its settings in
// ".obsidian_mob" while the computer uses ".obsidian". The vault API can't
// write into hidden folders, so the other device's settings used to fail
// every sync with "File already exists" (or ENOENT).
function devices(syncConfig: boolean) {
  const server = new FakeApi();
  const phone = makeClient(server, undefined, undefined, ".obsidian_mob");
  const pc = makeClient(server);
  phone.flags.syncConfig = syncConfig;
  pc.flags.syncConfig = syncConfig;
  pc.vault.hiddenFilesRefuse = true;
  phone.vault.hiddenFilesRefuse = true;
  return { server, phone, pc };
}

describe("another device's settings folder", () => {
  it.each([true, false])("is skipped without errors (config sync %s) while notes still sync", async (syncConfig) => {
    const { phone, pc } = devices(syncConfig);
    phone.vault.write("Note.md", "hello");
    phone.config.put(".obsidian_mob/backlink.json", "{}");
    phone.config.put(".obsidian_mob/plugins/x/main.js", "//");
    await phone.engine.sync();

    for (let i = 0; i < 3; i++) expect((await pc.engine.sync())?.errors).toEqual([]);
    expect(pc.vault.read("Note.md")).toBe("hello");
    expect(pc.vault.snapshot()).toEqual({ "Note.md": "hello" });
    expect(Object.keys(pc.state.files)).toEqual([...Object.keys(pc.state.files)].filter((id) => pc.state.files[id].path === "Note.md"));

    // The other way round: the computer's settings do not reach the phone either.
    pc.config.put(".obsidian/appearance.json", "{}");
    await pc.engine.sync();
    expect((await phone.engine.sync())?.errors).toEqual([]);
  });

  it("clears an error that an older version parked for such a file", async () => {
    const { phone, pc } = devices(true);
    phone.config.put(".obsidian_mob/starred.json", "{}");
    await phone.engine.sync();
    const [fileId] = Object.keys(phone.state.files);
    const change = [...(await (pc.engine as unknown as { api: FakeApi }).api.changes("1", 0)).changes][0];
    pc.state.pending = { [fileId]: { change, attempts: 5, nextAt: 0 } };

    const report = await pc.engine.sync();
    expect(report?.errors).toEqual([]);
    expect(pc.state.pending?.[fileId]).toBeUndefined();
  });

  it("leaves the device's own settings folder syncing as before", async () => {
    const server = new FakeApi();
    const a = makeClient(server);
    const b = makeClient(server);
    a.flags.syncConfig = true;
    b.flags.syncConfig = true;
    a.config.put(".obsidian/appearance.json", '{"theme":"dark"}');
    await a.engine.sync();
    expect((await b.engine.sync())?.errors).toEqual([]);
    expect(b.config.readText(".obsidian/appearance.json")).toBe('{"theme":"dark"}');
  });
});

describe("settings arriving from another device", () => {
  it("are counted, so the person is told that Obsidian needs a restart to use them", async () => {
    const server = new FakeApi();
    const a = makeClient(server);
    const b = makeClient(server);
    a.flags.syncConfig = true;
    b.flags.syncConfig = true;
    a.config.put(".obsidian/appearance.json", '{"theme":"dark"}');
    a.config.put(".obsidian/plugins/calendar/main.js", "//");
    await a.engine.sync();

    const first = await b.engine.sync();
    expect(first?.configApplied).toBe(2);
    expect((await b.engine.sync())?.configApplied).toBe(0);

    a.vault.write("Note.md", "notes are not settings");
    await a.engine.sync();
    expect((await b.engine.sync())?.configApplied).toBe(0);
  });
});
