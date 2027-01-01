import type { DataAdapter } from "obsidian";

// What sync did to one file. Each kind is also a counter of SyncReport.
export const CHANGE_KINDS = ["pulled", "pushed", "renamed", "merged", "conflicts", "deletedLocal", "deletedRemote"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export interface SyncChange {
  kind: ChangeKind;
  path: string;
  from?: string; // where a moved file was before
}

// One sync that changed something.
export interface JournalEntry {
  at: number;
  changes: SyncChange[];
  more?: number; // changes left out because there were too many
}

const MAX_CHANGES = 1000; // in the whole journal
const MAX_PER_SYNC = 500; // so that a first sync doesn't push everything else out

// The history of what sync did on this device, by file name. Lives in the
// plugin's own folder, which is never synced, and never leaves the device.
// Best-effort: failing to read or write it must never get in sync's way.
export class SyncJournal {
  entries: JournalEntry[] = []; // newest first

  constructor(private adapter: DataAdapter, private path: string) {}

  async load(): Promise<void> {
    try {
      if (!(await this.adapter.exists(this.path))) return;
      const stored: unknown = JSON.parse(await this.adapter.read(this.path));
      if (Array.isArray(stored)) this.entries = stored.filter(isEntry);
    } catch (e) {
      console.warn("[obsync] sync history unreadable, starting a new one:", e);
    }
  }

  async record(at: number, changes: SyncChange[]): Promise<void> {
    if (!changes.length) return;
    const entry: JournalEntry = { at, changes: changes.slice(0, MAX_PER_SYNC) };
    if (changes.length > MAX_PER_SYNC) entry.more = changes.length - MAX_PER_SYNC;
    let room = MAX_CHANGES;
    this.entries = [entry, ...this.entries].filter((e) => (room -= e.changes.length) >= 0);
    try {
      await this.adapter.write(this.path, JSON.stringify(this.entries));
    } catch (e) {
      console.warn("[obsync] couldn't save the sync history:", e);
    }
  }

  // Entries whose files match, each cut down to the matching ones.
  search(text: string, kind: ChangeKind | ""): JournalEntry[] {
    const wanted = text.trim().normalize("NFC").toLowerCase();
    if (!wanted && !kind) return this.entries;
    const has = (path: string | undefined) => path?.normalize("NFC").toLowerCase().includes(wanted) ?? false;
    return this.entries
      .map((e) => ({ at: e.at, changes: e.changes.filter((c) => (!kind || c.kind === kind) && (has(c.path) || has(c.from))) }))
      .filter((e) => e.changes.length);
  }
}

function isEntry(value: unknown): value is JournalEntry {
  const e = value as JournalEntry | null;
  return typeof e?.at === "number" && Array.isArray(e.changes) &&
    e.changes.every((c) => CHANGE_KINDS.includes(c?.kind) && typeof c.path === "string");
}
