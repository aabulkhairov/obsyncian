import { expect, it } from "vitest";
import { moveFile, put } from "./fuzz-lib";
import { devices, settle, syncLosingReply } from "./found-helpers";

// Another device isn't even needed: A's own move comes back as somebody else's.
it.each([["moved on", "C/note.md"], ["moved back", "A/note.md"]])("a move whose reply was lost, then %s: the last move stands", async (_l, last) => {
  const { server, d: [a, b] } = devices();
  put(a, "A/note.md", "text\n");
  await settle([a, b], 2);
  moveFile(a, "A/note.md", "B/note.md");
  await syncLosingReply(server, a);
  moveFile(a, "B/note.md", last);
  await settle([a, b]);
  for (const c of [a, b]) expect(Object.keys(c.vault.snapshot())).toEqual([last]);
});
