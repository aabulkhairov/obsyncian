// Model-based random testing of SyncEngine: see fuzz.test.ts.
import { createHash } from "crypto";
import { vi } from "vitest";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";
import { TFile, TFolder } from "./obsidian-mock";

export type Client = ReturnType<typeof makeClient>;
export const dirOf = (p: string) => p.split("/").slice(0, -1).join("/");
export const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const join = (d: string, n: string) => (d ? `${d}/${n}` : n);
const fold = (p: string) => p.normalize("NFC").toLowerCase();

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The mock, made to behave like the app where it is too lenient: folders are
// explicit and persist, a folder rename takes nested folders along, writing
// into a folder that isn't there fails, and a moved TFile changes its path.
export function strict(c: Client) {
  const v = c.vault;
  const origCreate = v.createBinary.bind(v), origRename = v.rename.bind(v), origFolder = v.createFolder.bind(v);
  const hasDir = (d: string) => !d || v.folders.has(d) || (v.caseInsensitive && [...v.folders].some((f) => f.toLowerCase() === d.toLowerCase()));
  v.createBinary = async (path, data) => {
    if (!hasDir(dirOf(path))) throw new Error(`ENOENT: no such folder for ${path}`);
    return origCreate(path, data);
  };
  v.createFolder = async (path) => {
    if (v.folders.has(path)) throw new Error("Folder already exists.");
    await origFolder(path);
  };
  v.rename = async (file, to) => {
    const same = (x: string) => v.caseInsensitive && x.toLowerCase() === file.path.toLowerCase();
    if (file.path !== to && !same(to)) {
      const clash = v.caseInsensitive
        ? [...v.files.keys(), ...v.folders].some((p) => p.toLowerCase() === to.toLowerCase())
        : v.files.has(to) || v.folders.has(to);
      if (clash) throw new Error("Destination file already exists!");
    }
    if (!hasDir(dirOf(to))) throw new Error(`ENOENT: no such folder for ${to}`);
    if (file instanceof TFolder) {
      moveTree(c, file.path, to);
      file.path = to;
      return;
    }
    const m = v.files.get(file.path)!.mtime;
    await origRename(file, to);
    v.files.get(to)!.mtime = m;
    file.path = to;
  };
  return c;
}

export function mkdirs(c: Client, dir: string) {
  const parts = dir ? dir.split("/") : [];
  for (let i = 1; i <= parts.length; i++) c.vault.folders.add(parts.slice(0, i).join("/"));
}
export function put(c: Client, path: string, text: string) {
  mkdirs(c, dirOf(path));
  c.vault.write(path, text);
}
export function moveFile(c: Client, from: string, to: string) {
  mkdirs(c, dirOf(to));
  c.vault._rename(from, to, true);
}
export function moveTree(c: Client, from: string, to: string) {
  const v = c.vault;
  for (const d of [...v.folders]) if (d === from || d.startsWith(from + "/")) { v.folders.delete(d); v.folders.add(to + d.slice(from.length)); }
  for (const p of [...v.files.keys()]) if (p.startsWith(from + "/")) v._rename(p, to + p.slice(from.length), true);
}
export function rmTree(c: Client, dir: string) {
  for (const p of [...c.vault.files.keys()]) if (p.startsWith(dir + "/")) c.vault.delete(p);
  for (const d of [...c.vault.folders]) if (d === dir || d.startsWith(dir + "/")) c.vault.folders.delete(d);
}
export const emptyDirs = (c: Client) =>
  [...c.vault.folders].filter((d) => ![...c.vault.files.keys(), ...c.vault.unindexed].some((p) => p.startsWith(d + "/")));

// ---------------------------------------------------------------------------

export interface Cfg {
 folders?: boolean;
  seed: number;
  clients: number;
  mode: "single" | "disjoint" | "chaos"; // who may change what; decides the oracle
  ci: boolean; // storage ignores letter case
  conflictFile: boolean;
  inPlace: boolean;
  pageSize: number;
  initial: number;
  links: boolean;
  unicode: boolean;
  parallel: boolean;
  during: boolean;
  lost: boolean; // replies to uploads may be lost
  steps: Step[];
}
export interface Step { kind: string; dev: number; r: number[] }

const KINDS: [string, number][] = [
  ["sync", 30], ["syncAll", 4], ["create", 8], ["dup", 5], ["append", 8], ["rewrite", 4], ["delete", 5], ["rename", 6], ["move", 7],
  ["renameEdit", 4], ["swap", 2], ["case", 2], ["nfd", 1], ["moveBack", 4], ["replace", 2], ["folderRename", 6], ["folderMove", 6],
  ["folderDelete", 3], ["folderSwap", 2], ["folderCase", 1], ["emptyFolder", 1], ["shift", 2], ["offline", 4], ["lost", 2], ["during", 4],
];
const DIRS = ["A", "B", "C", "Проект", "Йод", "A/Sub", "B/Sub", "A/Sub/Deep", "Проект/Глава", "Архив"];
const NAMES = ["n1.md", "n2.md", "n3.md", "Йога.md", "Note.md", "pic.png", "board.canvas", "index.md"];
const DNAMES = ["A", "B", "C", "Sub", "Deep", "Проект", "Глава", "Йод", "New"];

export function makeCfg(seed: number, mode?: Cfg["mode"]): Cfg {
  const r = rng(seed);
  const m = mode ?? (["single", "disjoint", "chaos"] as const)[seed % 3];
  const total = KINDS.reduce((a, [, w]) => a + w, 0);
  const steps: Step[] = [];
  const n = 5 + Math.floor(r() * 30);
  const cfg = {
    seed, mode: m, clients: r() < 0.5 ? 2 : 3, ci: r() < 0.25, conflictFile: r() < 0.3, inPlace: r() > 0.15,
    pageSize: r() < 0.2 ? 3 : Infinity, initial: r() < 0.3 ? 14 + Math.floor(r() * 12) : Math.floor(r() * 9),
    links: r() < 0.4, unicode: r() < 0.2, parallel: r() < 0.25, during: r() < 0.2, lost: r() < 0.3, steps, folders: seed % 4 !== 0,
  };
  let writer = 0;
  for (let i = 0; i < n; i++) {
    let w = r() * total, kind = "sync";
    for (const [k, x] of KINDS) { if ((w -= x) < 0) { kind = k; break; } }
    const r4 = [r(), r(), r(), r()];
    const sync = ["sync", "syncAll", "offline", "lost"].includes(kind);
    steps.push({ kind, dev: m === "single" && !sync ? writer : Math.floor(r() * cfg.clients), r: r4 });
  }
  return cfg;
}

export interface Result { failures: string[]; trace: string[]; ops: number; syncs: number; snaps: Record<string, string>[] }

export async function run(cfg: Cfg): Promise<Result> {
  const failures = new Set<string>();
  const trace: string[] = [];
  let ops = 0, syncs = 0;
  let now = Date.UTC(2027, 0, 1, 10, 0, 0);
  vi.setSystemTime(now);
  let uid = 0;
  const uuid = vi.spyOn(crypto, "randomUUID").mockImplementation((() => createHash("md5").update(`${cfg.seed}-${uid++}`).digest("hex")) as never);
  const server = new FakeApi();
  server.pageSize = cfg.pageSize;
  server.inPlaceRenames = cfg.inPlace;
  server.protocol = cfg.folders === false ? 2 : 3;
  const devs = Array.from({ length: cfg.clients }, () => strict(makeClient(server)));
  devs.forEach((d) => { d.vault.caseInsensitive = cfg.ci; d.flags.conflictMode = cfg.conflictFile ? "conflictFile" : "merge"; });
  const released = new Set<string>(); // texts a person knowingly removed
  const live = new Set<string>();
  const ownEmpty = devs.map(() => new Set<string>());
  const lastMove: ([string, string, boolean] | undefined)[] = devs.map(() => undefined);
  let tok = 0;
  const token = () => { const t = `tok${++tok}z`; live.add(t); return t; };
  const tokensIn = (text: string) => text.match(/tok\d+z/g) ?? [];
  const release = (text: string | null) => { if (text) for (const t of tokensIn(text)) released.add(t); };
  const body = (short: boolean, link: string) => {
    const t = token();
    return short ? `${t}\n` : `# ${t}\n\nalpha ${t}\nbeta ${t}\nsee [[${link}]]\ngamma ${t}\ndelta ${t}\n`;
  };
  const mine = (d: number, p: string) => cfg.mode !== "disjoint" || p.startsWith(`D${d}/`) ;
  const root = (d: number) => (cfg.mode === "disjoint" ? `D${d}` : "");

  const api = server as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const netDown = () => new Error("net::ERR_INTERNET_DISCONNECTED");
  // How a sync goes wrong: no connection at all, or the reply to a commit lost.
  const broken = async (i: number, how: string) => {
    const method = how === "offline" ? "changes" : "commitBatch";
    const real = Object.getPrototypeOf(server)[method];
    api[method] = async (...a) => { if (how === "lost") await real.apply(server, a); throw netDown(); };
    trace.push(how === "offline" ? "(no connection)" : "(reply to the upload lost)");
    try { await doSync(i); } finally { delete (server as unknown as Record<string, unknown>)[method]; }
  };
  const doSync = async (i: number) => {
    syncs++;
    now += 7000;
    vi.setSystemTime(now);
    const c = devs[i];
    if (c.engine.held.length) { trace.push(`  ${"abc"[i]}: answers "delete" to ${c.engine.held.length} held`); c.engine.resolveHeldDeletions("delete"); }
    try {
      const rep = await c.engine.sync();
      const bits = (rep?.changes ?? []).map((x) => `${x.kind} ${x.from ? x.from + " -> " : ""}${x.path}`);
      trace.push(`${"abc"[i]}: SYNC ${bits.join("; ")}${rep?.deferred.length ? ` DEFERRED ${rep.deferred}` : ""}${rep?.errors.length ? ` ERRORS ${rep.errors}` : ""}${rep?.heldDeletions ? ` HELD ${rep.heldDeletions}` : ""}`);
      return rep;
    } catch (e) {
      failures.add("sync threw");
      trace.push(`${"abc"[i]}: SYNC THREW ${e}`);
      return null;
    }
  };

  const act = (s: Step) => {
    const c = devs[s.dev], v = c.vault, [x, y, z, w] = s.r, me = "abc"[s.dev];
    const pick = <T,>(l: T[], q: number): T | undefined => l[Math.floor(q * l.length)];
    const files = [...v.files.keys()].filter((p) => mine(s.dev, p)).sort();
    const folders = [...v.folders].filter((p) => mine(s.dev, p)).sort();
    const taken = (p: string, except?: string) => [...v.files.keys(), ...v.folders].some((q) => q !== except && (cfg.ci ? fold(q) === fold(p) : q.normalize("NFC") === p.normalize("NFC")));
    // A new folder spelled like one that exists goes into that one.
    const spell = (d: string) => {
      if (!cfg.ci) return d;
      let out = "";
      for (const part of d.split("/")) { const cand = join(out, part); out = [...v.folders].find((f) => fold(f) === fold(cand)) ?? cand; }
      return out;
    };
    const dir = (q: number, q2: number) => spell(q < 0.15 ? root(s.dev) : q < 0.55 && folders.length ? pick(folders, q2)! : join(root(s.dev), pick(DIRS, q2)!));
    const f = pick(files, x), d = pick(folders, x);
    const say = (t: string) => { ops++; trace.push(`${me}: ${t}`); };
    const mv = (from: string, to: string) => { const t = v.read(from)!; void t; moveFile(c, from, to); relink(from, to); lastMove[s.dev] = [from, to, false]; };
    const relink = (from: string, to: string) => {
      if (!cfg.links) return;
      for (const p of files.map((q) => q)) for (const q of [p, p.startsWith(from) ? to + p.slice(from.length) : p]) {
        const t = v.read(q);
        if (t?.includes(`[[${from}`)) { v.write(q, t.split(`[[${from}`).join(`[[${to}`)); trace.push(`${me}:   (links rewritten in ${q})`); }
      }
    };
    const mvDir = (from: string, to: string) => { moveTree(c, from, to); relink(from, to); lastMove[s.dev] = [from, to, true]; };
    switch (s.kind) {
      case "create": case "dup": {
        const p = join(dir(x, y), pick(NAMES, z)!);
        if (taken(p) || v.files.has(dirOf(p))) return;
        const src = s.kind === "dup" ? pick(files, w) : undefined;
        if (s.kind === "dup" && !src) return;
        put(c, p, src ? v.read(src)! : body(w < 0.3, pick(files, w) ?? "x"));
        say(src ? `copy ${src} -> ${p}` : `create ${p}${w < 0.3 ? " (one line)" : ""}`);
        break;
      }
      case "append": if (!f) return; v.write(f, v.read(f)! + `${token()}\n`); say(`append ${f}`); break;
      case "rewrite": if (!f) return; release(v.read(f)); v.write(f, body(y < 0.3, pick(files, z)!)); say(`rewrite ${f}`); break;
      case "delete": if (!f) return; release(v.read(f)); v.delete(f); say(`delete ${f}`); break;
      case "rename": case "move": case "renameEdit": {
        if (!f) return;
        const p = s.kind === "move" ? join(dir(y, z), baseOf(f)) : join(dirOf(f), pick(NAMES, y)!);
        if (taken(p) || !p.endsWith(f.slice(f.lastIndexOf(".")))) return;
        mv(f, p);
        if (s.kind === "renameEdit") v.write(p, v.read(p)! + `${token()}\n`);
        say(`${s.kind} ${f} -> ${p}`);
        break;
      }
      case "case": case "nfd": {
        if (!f || (s.kind === "nfd" && !cfg.unicode) || !cfg.inPlace) return;
        const n = baseOf(f);
        const alt = s.kind === "nfd" ? (n.normalize("NFD") === n ? n.normalize("NFC") : n.normalize("NFD")) : n[0] === n[0].toUpperCase() ? n[0].toLowerCase() + n.slice(1) : n[0].toUpperCase() + n.slice(1);
        const p = join(dirOf(f), alt);
        if (p === f || taken(p, f)) return;
        mv(f, p); say(`${s.kind} ${f} -> ${p}`);
        break;
      }
      case "swap": {
        const g = pick(files, y);
        if (!f || !g || f === g || dirOf(f).startsWith(g)) return;
        moveFile(c, f, "__t"); moveFile(c, g, f); moveFile(c, "__t", g); say(`swap ${f} <-> ${g}`);
        break;
      }
      case "shift": { // f takes g's name, g gets a new one
        const g = pick(files, y);
        const p = g && join(dirOf(g), "old " + baseOf(g));
        if (!f || !g || f === g || taken(p!)) return;
        moveFile(c, g, p!); moveFile(c, f, g); say(`${g} -> ${p}, then ${f} -> ${g}`);
        break;
      }
      case "replace": { // delete g, then f takes its name
        const g = pick(files, y);
        if (!f || !g || f === g) return;
        release(v.read(g)); v.delete(g); moveFile(c, f, g); say(`delete ${g}, then ${f} -> ${g}`);
        break;
      }
      case "moveBack": {
        const m = lastMove[s.dev];
        if (!m) return;
        const [from, to, isDir] = m;
        if (taken(from) || !(isDir ? v.folders.has(to) : v.files.has(to)) || from.startsWith(to + "/")) return;
        if (isDir) { mkdirs(c, dirOf(from)); mvDir(to, from); } else mv(to, from);
        say(`move back ${to} -> ${from}`);
        break;
      }
      case "folderRename": case "folderMove": case "folderCase": {
        if (!d || d === root(s.dev) || (s.kind === "folderCase" && !cfg.inPlace)) return;
        const n = baseOf(d);
        const p = s.kind === "folderRename" ? join(dirOf(d), pick(DNAMES, y)!)
          : s.kind === "folderCase" ? join(dirOf(d), n[0] === n[0].toUpperCase() ? n[0].toLowerCase() + n.slice(1) : n[0].toUpperCase() + n.slice(1))
          : join(y < 0.25 ? root(s.dev) : pick(folders, z)!, n);
        if (p === d || p.startsWith(d + "/") || taken(p, s.kind === "folderCase" ? d : undefined)) return;
        mvDir(d, p); say(`${s.kind} ${d}/ -> ${p}/`);
        break;
      }
      case "folderSwap": {
        const g = pick(folders, y);
        if (!d || !g || d === g || [d, g].includes(root(s.dev)) || d.startsWith(g + "/") || g.startsWith(d + "/")) return;
        moveTree(c, d, "__t"); moveTree(c, g, d); moveTree(c, "__t", g); say(`swap folders ${d} <-> ${g}`);
        break;
      }
      case "folderDelete":
        if (!d || d === root(s.dev)) return;
        for (const p of files) if (p.startsWith(d + "/")) release(v.read(p));
        rmTree(c, d); say(`delete folder ${d}/`);
        break;
      case "emptyFolder": { const p = dir(0.9, y); if (taken(p) || v.files.has(dirOf(p))) return; mkdirs(c, p); say(`make folder ${p}/`); break; }
    }
    for (const e of emptyDirs(c)) ownEmpty[s.dev].add(e);
  };

  try {
    const r = rng(cfg.seed ^ 0x5bd1e995);
    for (let i = 0; i < cfg.initial; i++) act({ kind: "create", dev: cfg.mode === "disjoint" ? i % cfg.clients : 0, r: [r(), r(), r(), r()] });
    for (let i = 0; i < 2; i++) for (let j = 0; j < devs.length; j++) await doSync(j);
    for (const s of cfg.steps) {
      if (s.kind === "sync") await doSync(s.dev);
      else if (s.kind === "lost" && !cfg.lost) continue;
      else if (s.kind === "offline" || s.kind === "lost") await broken(s.dev, s.kind);
      else if (s.kind === "during") { // something is done in the app while it syncs
        if (!cfg.during) continue;
        const kinds = ["append", "rename", "move", "delete", "folderRename", "create", "append", "folderMove"];
        const at = Math.floor(s.r[2] * 6), c = devs[s.dev];
        let n = 0;
        const hit = () => { if (n++ === at) { trace.push("  (while syncing:)"); act({ kind: kinds[Math.floor(s.r[3] * kinds.length)], dev: s.dev, r: [s.r[0], s.r[1], s.r[3], s.r[0]] }); } };
        const undo: (() => void)[] = [];
        for (const m of ["changes", "presignDownloads", "getBlob", "putBlob", "commitBatch", "presignUploads"]) {
          const real = Object.getPrototypeOf(server)[m];
          api[m] = async (...a) => { const out = await real.apply(server, a); hit(); return out; };
          undo.push(() => { delete (server as unknown as Record<string, unknown>)[m]; });
        }
        void c;
        await doSync(s.dev);
        undo.forEach((u) => u());
      }
      else if (s.kind === "syncAll") {
        if (cfg.parallel) { trace.push("(all at once)"); await Promise.all(devs.map((_, i) => doSync(i))); }
        else for (let i = 0; i < devs.length; i++) await doSync(i);
      } else act(s);
    }
    const wanted = cfg.mode === "single" ? [devs[0]] : cfg.mode === "disjoint" ? devs : [];
    const expected = wanted.length ? Object.assign({}, ...wanted.map((c, i) => Object.fromEntries(Object.entries(c.vault.snapshot()).filter(([p]) => mine(i, p))))) : null;
    const foldersWanted = cfg.mode === "single" ? [...new Set([...devs[0].vault.folders].map((f) => f.normalize("NFC").toLowerCase()))].sort().join() : null;
    trace.push("--- settle");
    let stable = 0, rounds = 0, lastErrors: string[] = [];
    while (stable < 2 && rounds < 14) {
      const before = JSON.stringify(devs.map((c) => c.vault.snapshot())) + server.latestRevision;
      lastErrors = [];
      let waiting = false;
      for (let i = 0; i < devs.length; i++) {
        const rep = await doSync(i);
        lastErrors.push(...(rep?.errors ?? []));
        if (rep?.heldDeletions || rep?.deferred.length) waiting = true;
      }
      if (rounds >= 2) now += 3_700_000; // past every backoff
      rounds++;
      if (before === JSON.stringify(devs.map((c) => c.vault.snapshot())) + server.latestRevision && !waiting && rounds > 3) stable++;
      else stable = 0;
    }
    if (stable < 2) failures.add("never settles");
    if (lastErrors.length) failures.add("standing errors");
    const told = devs.some((c) => c.engine.problems().length || c.engine.held.length) || lastErrors.length;
    const snaps = devs.map((c) => c.vault.snapshot());
    const canon = (s: Record<string, string>) => JSON.stringify(Object.entries(s).map(([p, t]) => [p.toLowerCase(), t]).sort((a, b) => (a.join() < b.join() ? -1 : 1)));
    if (snaps.some((s) => canon(s) !== canon(snaps[0]))) failures.add(told ? "divergence (told)" : "divergence (silent)");
    else if (snaps.some((s) => Object.keys(s).sort().join() !== Object.keys(snaps[0]).sort().join())) failures.add("spelling differs");
    const all = snaps.map((s) => Object.values(s).join("\n"));
    for (const t of live) if (!released.has(t) && all.some((a) => !tokensIn(a).includes(t))) failures.add(all.some((a) => tokensIn(a).includes(t)) ? "text missing on a device" : "TEXT LOST");
    if (expected && canon(snaps[0]) !== canon(expected)) failures.add("not what the only writer left");
    if (server.protocol >= 3 && cfg.inPlace && server.latestRevision > 0) {
      // "A" beside "a", possible only where the storage tells them apart, counts once.
      const tree = (c: typeof devs[number]) => [...new Set([...c.vault.folders].map((f) => f.normalize("NFC").toLowerCase()))].sort().join();
      if (devs.some((c) => tree(c) !== tree(devs[0]))) { failures.add("folders differ"); devs.forEach((c, i) => trace.push(`folders ${"abc"[i]}: ${[...c.vault.folders].sort()} | list ${JSON.stringify(c.state.folders)} vacated ${c.state.vacated}`)); }
      if (foldersWanted !== null && tree(devs[0]) !== foldersWanted) { failures.add("folders aren't what the only writer left"); trace.push(`wanted ${foldersWanted}; a ${tree(devs[0])}`); }
    }
    else devs.forEach((c, i) => { const left = emptyDirs(c).filter((d) => ![...ownEmpty[i]].some((e) => e === d || e.startsWith(d + "/"))); if (left.length) { failures.add("leftover folder"); trace.push(`leftover on ${"abc"[i]}: ${left}`); } });
    const files = [...server.entries.values()].filter((e) => !e.deleted && e.encrypted_path !== ".syncian/folders.json").length;
    if (files !== Object.keys(snaps[0]).length) failures.add("server file count differs");
    return { failures: [...failures], trace, ops, syncs, snaps };
  } finally {
    uuid.mockRestore();
  }
}

// Drops whatever isn't needed for the same failure.
export async function shrink(cfg: Cfg, failure: string): Promise<Cfg> {
  let best = cfg;
  const still = async (c: Cfg) => (await run(c)).failures.includes(failure);
  for (const patch of [{ clients: 2 }, { conflictFile: false }, { pageSize: Infinity }, { ci: false }, { inPlace: true }, { links: false }, { parallel: false }, { during: false }, { lost: false }, { unicode: false }] as Partial<Cfg>[]) {
    const c = { ...best, ...patch, steps: best.steps.map((s) => ({ ...s, dev: patch.clients ? s.dev % patch.clients : s.dev })) };
    if (await still(c)) best = c;
  }
  for (let size = Math.ceil(best.steps.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
    for (let at = 0; at < best.steps.length; ) {
      const c = { ...best, steps: [...best.steps.slice(0, at), ...best.steps.slice(at + size)] };
      if (await still(c)) best = c; else at += size;
    }
  }
  while (best.initial > 0 && (await still({ ...best, initial: best.initial - 1 }))) best = { ...best, initial: best.initial - 1 };
  for (let at = 0; at < best.steps.length; ) {
    const c = { ...best, steps: [...best.steps.slice(0, at), ...best.steps.slice(at + 1)] };
    if (await still(c)) best = c; else at++;
  }
  return best;
}
void TFile;
