import { expect, it } from "vitest";
import { moveFile, put } from "./fuzz-lib";
import { devices, settle } from "./found-helpers";

const TEXT = "# Note\n\none\ntwo\nthree\nfour\nfive\n";

// The edit stays on B for good, and B says "synced".
it("a note renamed and edited here, moved on another device first: the edit reaches the other device", async () => {
  const { d: [a, b] } = devices();
  put(a, "Inbox/note.md", TEXT);
  await settle([a, b], 2);
  moveFile(a, "Inbox/note.md", "Archive/note.md");
  moveFile(b, "Inbox/note.md", "Inbox/renamed.md");
  b.vault.write("Inbox/renamed.md", TEXT + "written on B\n");
  expect(await settle([a, b])).toEqual([]);
  expect(b.engine.problems()).toEqual([]);
  expect(a.vault.snapshot()).toEqual(b.vault.snapshot());
});

it("renamed offline, edited, renamed back: the edit is uploaded (one device is enough)", async () => {
  const { server, d: [a, b] } = devices();
  put(a, "note.md", TEXT);
  await settle([a, b], 2);
  const real = server.changes.bind(server);
  server.changes = async () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); };
  moveFile(a, "note.md", "other.md");
  await a.engine.sync();
  a.vault.write("other.md", TEXT + "written on A\n");
  moveFile(a, "other.md", "note.md");
  server.changes = real;
  expect(await settle([a, b])).toEqual([]);
  expect(b.vault.read("note.md")).toContain("written on A");
});
