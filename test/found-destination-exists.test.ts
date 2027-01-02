import { expect, it } from "vitest";
import { moveFile, put } from "./fuzz-lib";
import { devices, paths, settle } from "./found-helpers";

it("a note is moved to a path where the other device has just created its own", async () => {
  const { d: [a, b] } = devices();
  put(a, "Note.md", "from A\n");
  await settle([a, b], 2);
  moveFile(a, "Note.md", "Work/Note.md");
  put(b, "Work/Note.md", "from B\n");
  expect(await settle([a, b])).toEqual([]); // "Destination file already exists!" on every sync
  expect(a.vault.snapshot()).toEqual(b.vault.snapshot());
  expect(Object.values(a.vault.snapshot()).sort()).toEqual(["from A\n", "from B\n"]);
});

it("two notes are given the same new name on two devices", async () => {
  const { d: [a, b] } = devices();
  put(a, "one.md", "1\n");
  put(a, "two.md", "2\n");
  await settle([a, b], 2);
  moveFile(a, "one.md", "plan.md");
  moveFile(b, "two.md", "plan.md");
  expect(await settle([a, b])).toEqual([]);
  expect(paths(a)).toEqual(paths(b));
});

it("the same content is already at the destination here", async () => {
  const { d: [a, b] } = devices();
  put(a, "Note.md", "same\n");
  await settle([a, b], 2);
  moveFile(a, "Note.md", "Work/Note.md");
  put(b, "Work/Note.md", "same\n"); // copied there by hand
  expect(await settle([a, b])).toEqual([]);
  expect(a.vault.snapshot()).toEqual(b.vault.snapshot());
});

it("moved AND edited there, path taken here: the old copy doesn't stay behind", async () => {
  const { d: [a, b] } = devices();
  const text = "# Note\n\none\ntwo\nthree\nfour\n";
  put(a, "Note.md", text);
  await settle([a, b], 2);
  moveFile(a, "Note.md", "Work/Note.md");
  a.vault.write("Work/Note.md", text + "five\n");
  put(b, "Work/Note.md", "unrelated\n");
  expect(await settle([a, b])).toEqual([]);
  expect(paths(a)).toEqual(paths(b));
  expect(paths(a)).not.toContain("Note.md");
});
