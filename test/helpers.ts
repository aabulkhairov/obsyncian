import { App } from "obsidian";
import { FakeApp } from "./obsidian-mock";
import { FakeApi } from "./fake-api";
import { ApiClient } from "../src/api";
import { BaseStore } from "../src/basestore";
import { ConfigFile, ConfigStore, neverSyncedHidden } from "../src/configstore";
import { Codec, PlainCodec } from "../src/codec";
import { SyncEngine, emptySyncState, type ConflictMode } from "../src/sync";

export class MemoryBaseStore implements BaseStore {
  map = new Map<string, ArrayBuffer>();
  async read(fileId: string): Promise<ArrayBuffer | null> {
    return this.map.get(fileId) ?? null;
  }
  async write(fileId: string, data: ArrayBuffer): Promise<void> {
    this.map.set(fileId, data);
  }
  async remove(fileId: string): Promise<void> {
    this.map.delete(fileId);
  }
  async list(): Promise<string[]> {
    return [...this.map.keys()];
  }
}

export class MemoryConfigStore implements ConfigStore {
  map = new Map<string, { data: ArrayBuffer; mtime: number; size: number }>();
  private tick = 1;
  constructor(private root = ".obsidian", private excludes: string[] = []) {}

  foreignConfig(path: string): boolean {
    return path.startsWith(".") && path !== this.root && !path.startsWith(this.root + "/");
  }
  owns(path: string): boolean {
    if (path !== this.root && !path.startsWith(this.root + "/")) return false;
    return !this.excludes.some((e) => path === e || path.startsWith(e + "/"));
  }
  listError: Error | null = null;
  async listHidden(folder: string): Promise<ConfigFile[]> {
    if (this.listError) throw this.listError;
    return [...this.map.entries()]
      .filter(([p]) => p.startsWith(folder + "/") && !neverSyncedHidden(p))
      .map(([path, v]) => ({ path, mtime: v.mtime, size: v.size }));
  }
  async list(): Promise<ConfigFile[]> {
    return [...this.map.entries()]
      .filter(([p]) => this.owns(p))
      .map(([path, v]) => ({ path, mtime: v.mtime, size: v.size }));
  }
  async read(path: string): Promise<ArrayBuffer> {
    const v = this.map.get(path);
    if (!v) throw new Error(`no such config file ${path}`);
    return v.data;
  }
  async write(path: string, data: ArrayBuffer): Promise<void> {
    this.map.set(path, { data, mtime: this.tick++, size: data.byteLength });
  }
  async remove(path: string): Promise<void> {
    this.map.delete(path);
  }
  async stat(path: string): Promise<{ mtime: number; size: number } | null> {
    const v = this.map.get(path);
    return v ? { mtime: v.mtime, size: v.size } : null;
  }
  // Test conveniences.
  put(path: string, text: string): void {
    void this.write(path, new TextEncoder().encode(text).buffer as ArrayBuffer);
  }
  readText(path: string): string | null {
    const v = this.map.get(path);
    return v ? new TextDecoder().decode(v.data) : null;
  }
}

export function makeClient(
  server: FakeApi,
  codec: Codec = new PlainCodec(),
  onStatus: (text: string) => void = () => {},
  configDir = ".obsidian"
) {
  const excluded: string[] = [];
  const app = new FakeApp();
  const base = new MemoryBaseStore();
  const config = new MemoryConfigStore(configDir, [
    `${configDir}/plugins/obsyncian`,
    `${configDir}/workspace.json`,
  ]);
  const flags = { syncConfig: false, conflictMode: "merge" as ConflictMode, saves: 0, hidden: [] as string[] };
  const state = emptySyncState();
  // Which vault this client syncs; tests switch it the way settings would.
  const vaultRef = { id: "1" };
  const engine = new SyncEngine(
    app as unknown as App,
    server as unknown as ApiClient,
    async () => codec,
    () => vaultRef.id,
    state,
    base,
    config,
    {
      onStatus,
      saveState: async () => { flags.saves++; },
      excludes: () => excluded,
      syncConfig: () => flags.syncConfig,
      hiddenFolders: () => flags.hidden,
      conflictMode: () => flags.conflictMode,
    }
  );
  return { app, vault: app.vault, engine, excluded, base, config, flags, state, vaultRef };
}
