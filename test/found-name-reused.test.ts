import { expect, it } from "vitest";
import { moveFile, put } from "./fuzz-lib";
import { devices, settle } from "./found-helpers";

const day = (n: number) => `# Daily\n\n## Tasks\n- [ ] water\n- [ ] mail\n\n## Notes\nday ${n}\n`;

// Only A is ever touched; B merely comes online late.
async function scenario(first: string, second: string, edited: string) {
  const { d: [a, b] } = devices();
  put(a, "Today.md", first);
  await settle([a, b], 2);
  moveFile(a, "Today.md", "Old/Yesterday.md");
  await a.engine.sync();
  put(a, "Today.md", second);
  await a.engine.sync();
  a.vault.write("Old/Yesterday.md", edited);
  await a.engine.sync();
  const wanted = a.vault.snapshot();
  expect(await settle([b, a])).toEqual([]);
  expect(b.vault.snapshot()).toEqual(wanted);
  expect(a.vault.snapshot()).toEqual(wanted);
}

it("unrelated texts: no false conflict copy, the new note keeps its name", () =>
  scenario("old text\n", "new text\n", "old text\nmore\n"));
it("texts from one template: the two notes aren't mixed together", () =>
  scenario(day(1), day(2), day(1) + "more\n"));

// True loss, no message: B takes the new file for its own old one, moves it
// away with the old one's rename, then reports it deleted, and A deletes it.
it("the original text put back under the old name survives on every device", () =>
  scenario("original\n", "original\n", "rewritten\n"));
