import { afterEach, describe, expect, it } from "vitest";
import { Platform } from "obsidian";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";
import { windowsUnsafeName } from "../src/util";

const win = Platform as unknown as { isWin?: boolean };
afterEach(() => { win.isWin = false; });

// Android lets a folder be called "… В." (ending in a dot); Windows drops the
// dot and then can't open the folder. Every file in it failed with ENOENT on
// each sync, with no way to tell why.
function devices() {
  const server = new FakeApi();
  const phone = makeClient(server);
  const pc = makeClient(server);
  phone.vault.write("Notes/Fine.md", "ok");
  phone.vault.write("Цитаты/Встречи. Автор В./Закон.md", "law");
  phone.vault.write("Цитаты/Встречи. Автор В./Об истине.md", "truth");
  phone.vault.write("Misc/CON.md", "reserved");
  return { server, phone, pc };
}

describe("names Windows can't hold", () => {
  it("are recognised", () => {
    expect(windowsUnsafeName("Цитаты/Встречи. Автор В./Закон.md")).toBe(true);
    expect(windowsUnsafeName("Notes/draft .md")).toBe(false); // the dot is inside the name, not last
    expect(windowsUnsafeName("Notes/trailing space /a.md")).toBe(true);
    expect(windowsUnsafeName("Misc/CON.md")).toBe(true);
    expect(windowsUnsafeName("Misc/nul")).toBe(true);
    expect(windowsUnsafeName("Misc/console.md")).toBe(false);
    expect(windowsUnsafeName("Нерешительность симптом неудачи..md")).toBe(false);
    expect(windowsUnsafeName(".obsidian/plugins/x/main.js")).toBe(false);
  });

  it("are skipped on Windows without an error, and listed until they are renamed", async () => {
    win.isWin = true;
    const { phone, pc } = devices();
    await phone.engine.sync();

    const first = await pc.engine.sync();
    expect(first?.errors).toEqual([]);
    expect(first?.problems.map((p) => p.code).sort()).toEqual(["windows_name", "windows_name", "windows_name"]);
    expect(pc.vault.snapshot()).toEqual({ "Notes/Fine.md": "ok" });

    for (let i = 0; i < 3; i++) expect((await pc.engine.sync())?.errors).toEqual([]);
    const listed = pc.engine.problems();
    expect(listed.map((p) => p.code)).toEqual(["windows_name", "windows_name", "windows_name"]);
    expect(listed.every((p) => p.traits?.trailingDotOrSpace || p.traits?.reservedName)).toBe(true);

    // Renamed at the source: the files arrive, and the list empties.
    phone.vault._rename("Цитаты/Встречи. Автор В./Закон.md", "Цитаты/Встречи. Автор В/Закон.md");
    phone.vault._rename("Цитаты/Встречи. Автор В./Об истине.md", "Цитаты/Встречи. Автор В/Об истине.md");
    phone.vault._rename("Misc/CON.md", "Misc/Con note.md");
    await phone.engine.sync();
    expect((await pc.engine.sync())?.errors).toEqual([]);
    expect(pc.vault.read("Цитаты/Встречи. Автор В/Закон.md")).toBe("law");
    expect(pc.vault.read("Misc/Con note.md")).toBe("reserved");
    expect(pc.engine.problems()).toEqual([]);
  });

  it("sync normally where the system allows them", async () => {
    win.isWin = false;
    const { phone, pc } = devices();
    await phone.engine.sync();

    const report = await pc.engine.sync();
    expect(report?.errors).toEqual([]);
    expect(report?.problems).toEqual([]);
    expect(pc.vault.read("Цитаты/Встречи. Автор В./Закон.md")).toBe("law");
    expect(pc.vault.read("Misc/CON.md")).toBe("reserved");
  });

  it("leave the list when the file is deleted", async () => {
    win.isWin = true;
    const { phone, pc } = devices();
    await phone.engine.sync();
    await pc.engine.sync();
    expect(pc.engine.problems()).toHaveLength(3);

    phone.vault.delete("Misc/CON.md");
    await phone.engine.sync();
    await pc.engine.sync();
    expect(pc.engine.problems()).toHaveLength(2);
  });
});
