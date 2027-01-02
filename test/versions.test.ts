import type { App } from "obsidian";
import { describe, expect, it } from "vitest";
import type { ApiClient } from "../src/api";
import { CryptoCodec, makeKeyCheck } from "../src/crypto";
import { FileVersions } from "../src/versions";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

const text = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

async function setup() {
  const server = new FakeApi();
  const codec = new CryptoCodec((await makeKeyCheck("river lamp otter cloud")).key);
  const a = makeClient(server, codec), b = makeClient(server, codec);
  const online = { yes: true };
  const versions = new FileVersions({
    app: a.app as unknown as App,
    api: server as unknown as ApiClient,
    configStore: a.config,
    vaultId: () => "1",
    state: () => a.state,
    codec: async () => codec,
    sync: async () => { if (online.yes) await a.engine.sync(); },
  });
  return { server, a, b, versions, online };
}

describe("earlier versions", () => {
  it("lists them newest first, and restoring one is an edit that reaches the other device", async () => {
    const { a, b, versions } = await setup();
    for (const body of ["one", "two", "three"]) { a.vault.write("Plans/note.md", body); await a.engine.sync(); }
    const id = versions.fileId("Plans/note.md")!;
    const { versions: list } = await versions.of(id);
    expect(await Promise.all(list.map(async (v) => text(await versions.content(v))))).toEqual(["two", "one"]);

    expect(await versions.restore("Plans/note.md", await versions.content(list[1]), list[1])).toBe("Plans/note.md");
    await a.engine.sync();
    await b.engine.sync();
    expect(b.vault.snapshot()).toEqual({ "Plans/note.md": "one" });
    expect(text(await versions.content((await versions.of(id)).versions[0]))).toBe("three");
  });

  it("sends an edit that isn't on the server yet first, and never overwrites one that can't go", async () => {
    const { a, versions, online } = await setup();
    for (const body of ["one", "two"]) { a.vault.write("note.md", body); await a.engine.sync(); }
    const id = versions.fileId("note.md")!;
    const [old] = (await versions.of(id)).versions;
    a.vault.write("note.md", "typed just now");
    online.yes = false;
    const copy = await versions.restore("note.md", await versions.content(old), old);
    expect(copy).toMatch(/^note \(version 2027-01-02 \d{4}\)\.md$/);
    expect(a.vault.read("note.md")).toBe("typed just now");
    expect(a.vault.read(copy)).toBe("one");
    expect(await versions.saveCopy("note.md", await versions.content(old), old)).not.toBe(copy);

    online.yes = true;
    expect(await versions.restore("note.md", await versions.content(old), old)).toBe("note.md");
    await a.engine.sync();
    expect(text(await versions.content((await versions.of(id)).versions[0]))).toBe("typed just now");
  });

  it("brings a deleted file back into its folder, and leaves settings out of the list", async () => {
    const { a, b, versions } = await setup();
    a.flags.syncConfig = true;
    a.vault.write("Trips/Rome/plan.md", "day one");
    a.config.put(".obsidian/app.json", "{}");
    await a.engine.sync();
    await b.engine.sync();
    b.vault.delete("Trips/Rome/plan.md");
    await b.engine.sync();
    await a.engine.sync();
    await a.config.remove(".obsidian/app.json");
    await a.engine.sync();

    const { files } = await versions.deleted();
    expect(files.map((f) => f.path)).toEqual(["Trips/Rome/plan.md"]);
    await versions.restore(files[0].path, await versions.content(files[0].version), files[0].version);
    await a.engine.sync();
    await b.engine.sync();
    expect(b.vault.read("Trips/Rome/plan.md")).toBe("day one");
  });

  it("refuses a download that isn't what was stored", async () => {
    const { server, a, versions } = await setup();
    for (const body of ["one", "two"]) { a.vault.write("note.md", body); await a.engine.sync(); }
    const [old] = (await versions.of(versions.fileId("note.md")!)).versions;
    server.blobs.set(server.retired[0].blob_key, new TextEncoder().encode("<html>log in</html>").buffer as ArrayBuffer);
    await expect(versions.content(old)).rejects.toThrow("damaged");
  });
});
