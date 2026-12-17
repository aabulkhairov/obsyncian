import { describe, expect, it } from "vitest";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";
import { CryptoCodec, makeKeyCheck } from "../src/crypto";
import { PassphraseGate } from "../src/passphrase";

describe("one record that can't be read", () => {
  it("does not stop the rest of the sync, pushing included", async () => {
    const { key } = await makeKeyCheck("a long enough passphrase");
    const server = new FakeApi();
    const a = makeClient(server, new CryptoCodec(key));
    a.vault.write("Good.md", "fine");
    await a.engine.sync();

    // A record whose path does not decrypt (damaged, or made under another key).
    server.entries.set("poison", {
      file_id: "poison", encrypted_path: "not-a-valid-ciphertext", size: 4, version: 1,
      revision: server.latestRevision + 1, ciphertext_hash: "00", deleted: false, blob_key: "k", path_token: null,
    });
    server.latestRevision += 1;

    const b = makeClient(server, new CryptoCodec(key));
    b.vault.write("Mine.md", "written on B");
    const report = await b.engine.sync();

    expect(report).not.toBeNull();
    expect(b.vault.read("Good.md")).toBe("fine");
    expect(report?.pushed).toBe(1);
    expect((await a.engine.sync())?.errors.every((e) => !e.includes("Mine"))).toBe(true);
    expect(a.vault.read("Mine.md")).toBe("written on B");
  });
});

describe("a file that arrives other than as uploaded", () => {
  it("is not written into the note, and arrives right once the real one is served", async () => {
    const server = new FakeApi();
    const a = makeClient(server);
    const b = makeClient(server);
    a.vault.write("Note.md", "the real text");
    await a.engine.sync();

    // A captive portal or filter answers with a page of its own.
    const entry = [...server.entries.values()][0];
    const real = server.blobs.get(entry.blob_key!)!;
    server.blobs.set(entry.blob_key!, new TextEncoder().encode("<html>sign in to the wifi</html>").buffer as ArrayBuffer);

    const report = await b.engine.sync();
    expect(b.vault.read("Note.md")).toBeNull();
    expect(report?.errors.join()).toContain("checksum differs");

    server.blobs.set(entry.blob_key!, real);
    for (let i = 0; i < 3; i++) await b.engine.sync();
    expect(b.vault.read("Note.md")).toBe("the real text");
  });
});

describe("a passphrase the vault turned down", () => {
  it("holds automatic syncs until it changes", () => {
    const gate = new PassphraseGate();
    expect(gate.blocks("oops")).toBe(false);
    gate.reject("oops");
    expect(gate.blocks("oops")).toBe(true);
    expect(gate.blocks("fixed")).toBe(false);
    expect(gate.active).toBe(true);
    gate.reset();
    expect(gate.blocks("oops")).toBe(false);
    expect(gate.active).toBe(false);
  });
});
