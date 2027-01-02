import { expect, it } from "vitest";
import { put } from "./fuzz-lib";
import { devices, settle } from "./found-helpers";

// Same size and modification time (files unpacked from one archive, a copy
// tool that keeps times), contents exchanged: taken for unchanged.
// Known: telling them apart would mean reading every file in every sync.
it.fails("two files of equal size and time swapped are noticed", async () => {
  const { d: [a, b] } = devices();
  put(a, "1.png", "AAAA"); put(a, "2.png", "BBBB");
  a.vault.files.get("2.png")!.mtime = a.vault.files.get("1.png")!.mtime;
  await settle([a, b], 2);
  const one = a.vault.files.get("1.png")!, two = a.vault.files.get("2.png")!;
  a.vault.files.set("1.png", two); a.vault.files.set("2.png", one);
  expect(await settle([a, b])).toEqual([]);
  expect(b.vault.snapshot()).toEqual(a.vault.snapshot());
});
