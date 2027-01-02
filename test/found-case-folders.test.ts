import { expect, it } from "vitest";
import { moveFile, moveTree, put } from "./fuzz-lib";
import { devices, paths, settle } from "./found-helpers";

it("a subfolder is emptied and its parent changes letter case: no empty shell stays", async () => {
  const { d: [a, b] } = devices();
  put(a, "Project/Part/1.md", "1\n");
  put(a, "Project/2.md", "2\n");
  await settle([a, b], 2);
  moveFile(a, "Project/Part/1.md", "Else/1.md");
  a.vault.folders.delete("Project/Part");
  moveTree(a, "Project", "project");
  expect(await settle([a, b])).toEqual([]);
  expect([...b.vault.folders].sort()).toEqual([...a.vault.folders].sort());
});

// Known: cosmetic, and only where the storage tells letter case apart.
it.fails("case-sensitive storage: a new note in Work/ while another device renames it to work/", async () => {
  const { d: [a, b] } = devices();
  put(a, "Work/1.md", "1\n");
  await settle([a, b], 2);
  put(a, "Work/2.md", "2\n");
  moveTree(b, "Work", "work");
  expect(await settle([a, b])).toEqual([]);
  expect(paths(a)).toEqual(paths(b));
});
