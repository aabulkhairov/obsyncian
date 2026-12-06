import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, syncExcludes } from "../src/settings";
import { isExcluded } from "../src/sync";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

describe("the node_modules rule", () => {
  const rule = ["**/node_modules"];

  it("matches a node_modules folder at any depth", () => {
    expect(isExcluded("node_modules/react/index.js", rule)).toBe(true);
    expect(isExcluded("Projects/site/node_modules/.bin/tsc", rule)).toBe(true);
    expect(isExcluded("a/node_modules/b/node_modules/c.js", rule)).toBe(true);
  });

  it("leaves alone notes and folders that only mention the name", () => {
    expect(isExcluded("Notes/node_modules.md", rule)).toBe(false);
    expect(isExcluded("Notes/node_modules explained/intro.md", rule)).toBe(false);
    expect(isExcluded("node_modules", rule)).toBe(false); // a file of that name
  });

  it("is on by default, next to the user's own folders, and can be switched off", () => {
    expect(syncExcludes(DEFAULT_SETTINGS)).toEqual(["**/node_modules"]);
    expect(syncExcludes({ excludedFolders: "Private, Scratch", skipNodeModules: true })).toEqual(["Private", "Scratch", "**/node_modules"]);
    expect(syncExcludes({ excludedFolders: "Private", skipNodeModules: false })).toEqual(["Private"]);
  });
});

describe("syncing a vault that holds a code project", () => {
  it("uploads the project's own files but not its node_modules", async () => {
    const server = new FakeApi();
    const a = makeClient(server);
    a.excluded.push("**/node_modules");
    a.vault.write("Tool/src/main.ts", "code");
    a.vault.write("Tool/node_modules/lib/index.js", "library");
    const report = await a.engine.sync();
    expect(report?.pushed).toBe(1);
    expect([...server.entries.values()].length).toBe(1);
  });

  it("switching the rule on later stops syncing them without deleting anything", async () => {
    const server = new FakeApi();
    const a = makeClient(server);
    const b = makeClient(server);
    for (let i = 0; i < 30; i++) a.vault.write(`Tool/node_modules/lib/f${i}.js`, `lib ${i}`);
    a.vault.write("note.md", "hello");
    await a.engine.sync();
    await b.engine.sync();

    // B turns the rule on and loses the folder (a fresh checkout without it).
    b.excluded.push("**/node_modules");
    for (let i = 0; i < 30; i++) b.vault.delete(`Tool/node_modules/lib/f${i}.js`);
    const report = await b.engine.sync();
    expect(report?.heldDeletions).toBe(0);
    expect(report?.deletedRemote).toBe(0);
    expect([...server.entries.values()].filter((e) => e.deleted).length).toBe(0);
  });
});
