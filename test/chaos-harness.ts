// Fault injection for the sync engine. A Device owns what outlives the app
// (disk, shadow bases, the last data.json written); boot() starts a new engine
// from it. Every async call the engine makes outside itself passes a gate,
// where the app can be killed: from then on nothing it awaits ever returns.
import { App } from "obsidian";
import { vi } from "vitest";
import { FakeApp, TFile } from "./obsidian-mock";
import { FakeApi } from "./fake-api";
import { ApiClient } from "../src/api";
import { MemoryBaseStore, MemoryConfigStore } from "./helpers";
import { PlainCodec } from "../src/codec";
import { SyncEngine, emptySyncState, type SyncReport, type SyncState, type ConflictMode } from "../src/sync";

export class Gate {
  count = 0;
  dead = false;
  at = Infinity;
  torn = false; // a write that is killed leaves half the bytes
  label = "";
  died: Promise<void>;
  private die!: () => void;
  // Called at each call; may throw instead of / after doing it.
  fault: ((name: string, when: "pre" | "post", args: unknown[]) => void | Promise<void>) | null = null;
  constructor() { this.died = new Promise((r) => (this.die = r)); }
  hang(): Promise<never> { return new Promise<never>(() => {}); }
  kill(label: string) { this.dead = true; this.label = label; this.die(); }
  async pass(name: string, when: "pre" | "post", args: unknown[]): Promise<void> {
    if (this.dead) return this.hang();
    if (++this.count === this.at) { this.kill(`${when} ${name}(${args.filter((a) => typeof a === "string").join(",")})`); return this.hang(); }
    await this.fault?.(name, when, args);
  }
}

type Fn = (...a: unknown[]) => Promise<unknown>;
export function gated<T extends object>(target: T, names: string[], gate: () => Gate, prefix: string, torn?: (name: string, args: unknown[]) => void): T {
  return new Proxy(target, {
    get(t, key) {
      const v = (t as Record<string | symbol, unknown>)[key];
      if (typeof v !== "function") return v;
      if (!names.includes(String(key))) return (v as Fn).bind(t);
      return async (...args: unknown[]) => {
        const g = gate(), name = `${prefix}.${String(key)}`;
        await g.pass(name, "pre", args);
        if (torn && g.torn && /^(create|modify)Binary$/.test(String(key)) && g.count + 1 === g.at) torn(String(key), args);
        else {
          const r = await (v as Fn).apply(t, args);
          await g.pass(name, "post", args.map((a) => (a instanceof TFile ? a.path : a)));
          return r;
        }
        await g.pass(`${name} torn`, "post", args);
        return undefined;
      };
    },
    set(t, k, v) { (t as Record<string | symbol, unknown>)[k] = v; return true; },
  });
}

const API = ["changes", "presignUploads", "commitBatch", "presignUpload", "commit", "putBlob", "getBlob", "presignDownloads"];

export class Device {
  app = new FakeApp();
  base = new MemoryBaseStore();
  config = new MemoryConfigStore(".obsidian", [".obsidian/plugins/obsyncian", ".obsidian/workspace.json"]);
  saved = JSON.stringify(emptySyncState());
  gate = new Gate();
  engine!: SyncEngine;
  state!: SyncState;
  conflictMode: ConflictMode = "merge";
  constructor(public server: FakeApi) { this.boot(); }
  get vault() { return this.app.vault; }
  boot(): this {
    const gate = (this.gate = new Gate());
    const g = () => gate;
    this.state = JSON.parse(this.saved) as SyncState;
    const vault = gated(this.app.vault, ["readBinary", "createBinary", "modifyBinary", "rename", "createFolder"], g, "vault", (name, args) => {
      const path = typeof args[0] === "string" ? args[0] : (args[0] as TFile).path;
      const all = new Uint8Array(args[1] as ArrayBuffer);
      this.app.vault.write(path, new TextDecoder().decode(all.slice(0, Math.floor(all.length / 2))));
    });
    const adapter = gated(this.app.vault.adapter, ["exists", "list"], g, "adapter");
    const files = gated(this.app.fileManager, ["trashFile"], g, "fm");
    const app = { vault: new Proxy(vault, { get: (t, k) => (k === "adapter" ? adapter : (t as unknown as Record<string | symbol, unknown>)[k]) }), fileManager: files };
    this.engine = new SyncEngine(
      app as unknown as App,
      gated(this.server, API, g, "api") as unknown as ApiClient,
      async () => new PlainCodec(), () => "1", this.state,
      gated(this.base, ["read", "write", "remove"], g, "base"), this.config,
      {
        onStatus: () => {},
        saveState: async () => {
          const text = JSON.stringify(this.state);
          await gate.pass("saveState", "pre", []);
          this.saved = text;
          await gate.pass("saveState", "post", []);
        },
        excludes: () => [], syncConfig: () => false, hiddenFolders: () => [], conflictMode: () => this.conflictMode,
      }
    );
    return this;
  }
  sync(): Promise<SyncReport | null> { return this.engine.sync(); }
  // Runs one cycle that is killed at gate `at`. False: it finished before.
  async killedSync(at: number, torn = false): Promise<boolean> {
    this.gate.at = at; this.gate.count = 0; this.gate.torn = torn;
    const run = this.engine.sync().catch(() => null);
    await Promise.race([run, this.gate.died]);
    const died = this.gate.dead;
    if (died) { this.label = this.gate.label; this.boot(); }
    else { this.gate.at = Infinity; }
    return died;
  }
  label = "";
  // A person's own operations, as Obsidian does them (a folder moves whole).
  moveFolder(from: string, to: string) {
    const v = this.vault;
    for (const p of [...v.files.keys()]) if (p.startsWith(from + "/")) v._rename(p, to + p.slice(from.length), true);
    for (const f of [...v.folders]) if (f === from || f.startsWith(from + "/")) { v.folders.delete(f); v.folders.add(to + f.slice(from.length)); }
    to.split("/").forEach((_, i, a) => v.folders.add(a.slice(0, i + 1).join("/")));
  }
  deleteFolder(path: string) {
    const v = this.vault;
    for (const p of [...v.files.keys()]) if (p.startsWith(path + "/")) v.delete(p);
    for (const f of [...v.folders]) if (f === path || f.startsWith(path + "/")) v.folders.delete(f);
  }
  write(path: string, text: string) {
    path.split("/").slice(0, -1).forEach((_, i, a) => this.vault.folders.add(a.slice(0, i + 1).join("/")));
    this.vault.write(path, text);
  }
}

export function serverFiles(s: FakeApi): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of s.entries.values()) if (!e.deleted) {
    const path = e.encrypted_path;
    out[out[path] === undefined ? path : `${path} [second id]`] = new TextDecoder().decode(s.blobs.get(e.blob_key!)!);
  }
  return out;
}
export const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

let now = Date.UTC(2027, 0, 1);
export function startClock() { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); }
export function later(ms = 2 * 3_600_000) { now += ms; vi.setSystemTime(now); }

// Everyone syncs, hours apart (so every backoff is over), until settled.
export async function settle(devices: Device[], rounds = 5): Promise<{ errors: string[]; busyAtEnd: number }> {
  const errors: string[] = [];
  let before = 0;
  const s = devices[0].server;
  for (let i = 0; i < rounds; i++) {
    if (i === rounds - 1) before = s.latestRevision + s.uploadAttempts + s.blobDownloads;
    for (const d of devices) {
      later();
      const r = await d.sync().catch((e) => { errors.push(`threw ${e}`); return null; });
      errors.push(...(r?.errors ?? []).map((e) => `round ${i}: ${e}`));
    }
  }
  return { errors, busyAtEnd: s.latestRevision + s.uploadAttempts + s.blobDownloads - before };
}
