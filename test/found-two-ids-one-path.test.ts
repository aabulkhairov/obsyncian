import { expect, it } from "vitest";
import { moveFile, put, rmTree, moveTree } from "./fuzz-lib";
import { devices, settle } from "./found-helpers";

it("a note deleted here, renamed there onto a path this device has used meanwhile", async () => {
  const { d: [a, b] } = devices();
  put(a, "x.md", "x\n");
  put(a, "pic.md", "picture\n");
  await settle([a, b], 2);
  a.vault.delete("x.md");
  moveFile(a, "pic.md", "new.md");
  moveFile(b, "x.md", "new.md");
  await b.engine.sync();
  expect(await settle([a, b])).toEqual([]);
  expect(a.vault.snapshot()).toEqual(b.vault.snapshot());
});

it("copy a note, the upload's reply is lost, then rename the original's folder", async () => {
  const { server, d: [a, b] } = devices();
  const { syncLosingReply } = await import("./found-helpers");
  put(a, "B/note.md", "text\n");
  await settle([a, b], 2);
  put(a, "Copy/note.md", "text\n");
  await syncLosingReply(server, a);
  moveTree(a, "B", "New");
  const wanted = a.vault.snapshot();
  expect(await settle([a, b])).toEqual([]);
  expect(a.vault.snapshot()).toEqual(wanted);
  expect(b.vault.snapshot()).toEqual(wanted);
});

it("swap two notes, the reply is lost, delete one: the other's text survives", async () => {
  const { server, d: [a, b] } = devices();
  put(a, "index.md", "AAA\n");
  put(a, "Dir/board.canvas", "BBBBBB\n");
  await settle([a, b], 2);
  put(a, "New/board.canvas", "AAA\n");
  a.vault.write("index.md", "BBBBBB\n");
  rmTree(a, "Dir");
  const { syncLosingReply } = await import("./found-helpers");
  await syncLosingReply(server, a);
  a.vault.delete("index.md");
  expect(await settle([a, b])).toEqual([]);
  for (const c of [a, b]) expect(Object.values(c.vault.snapshot())).toContain("AAA\n");
});
