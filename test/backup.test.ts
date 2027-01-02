import type { DataAdapter } from "obsidian";
import { describe, expect, it } from "vitest";
import { StateBackup } from "../src/backup";
import { DEFAULT_SETTINGS } from "../src/settings";

const MIN = 60_000;

function setup() {
  const files = new Map<string, string>();
  const adapter = {
    exists: async (p: string) => files.has(p),
    read: async (p: string) => files.get(p)!,
    write: async (p: string, text: string) => void files.set(p, text),
    remove: async (p: string) => void files.delete(p),
  } as unknown as DataAdapter;
  const make = () => new StateBackup<ReturnType<typeof state>>(adapter, "dir");
  return { files, make };
}

const state = (cursor: number, apiToken = "tok", stateOwner = "AAAA") => ({ settings: { ...DEFAULT_SETTINGS, apiToken }, syncState: { cursor, files: {} }, stateOwner });

describe("spare copy of the plugin's state", () => {
  it("writes two slots in turn, and a torn one falls back to the other", async () => {
    const { files, make } = setup();
    const backup = make();
    backup.started(state(0));
    await backup.saved(state(1), 100 * MIN);
    await backup.saved(state(2), 105 * MIN); // too soon for another copy
    await backup.saved(state(3), 111 * MIN);
    expect(files.size).toBe(2);
    expect((await make().newest("AAAA"))?.syncState.cursor).toBe(3);

    const newest = [...files].find(([, text]) => text.includes('"cursor":3'))!;
    files.set(newest[0], newest[1].slice(0, 80));
    expect((await make().newest("AAAA"))?.syncState.cursor).toBe(1);
  });

  it("never overwrites the only whole copy after a restart", async () => {
    const { files, make } = setup();
    const before = make();
    before.started(state(0));
    await before.saved(state(1), 100 * MIN);
    const [slot] = [...files.keys()];
    const after = make();
    after.started(state(1));
    await after.saved(state(2), 200 * MIN);
    expect(files.get(slot)).toContain('"cursor":1');
    expect(files.size).toBe(2);
  });

  it("drops the old login everywhere on logging out", async () => {
    const { files, make } = setup();
    const backup = make();
    backup.started(state(0));
    await backup.saved(state(1), 100 * MIN);
    await backup.saved(state(2), 120 * MIN);
    await backup.saved(state(2, ""), 120 * MIN + 1);
    expect([...files.values()].join()).not.toContain('"tok"');
    expect((await make().newest("AAAA"))?.settings.apiToken).toBe("");
  });

  it("is not for another install", async () => {
    const { make } = setup();
    const backup = make();
    backup.started(state(0));
    await backup.saved(state(1), 100 * MIN);
    expect(await make().newest("BBBB")).toBeNull();
  });
});
