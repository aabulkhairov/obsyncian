import type { DataAdapter } from "obsidian";
import type { ObsyncSettings } from "./settings";

// data.json holds this device's login and its record of what is synced, and is
// rewritten in place many times a day. A phone that kills the app halfway, or
// a full disk, leaves half a file: the device then forgets its vault, and
// linking it again compares every note from scratch. So a second copy is kept
// next to it, in two slots written in turn, so that one of them is always whole.
//
// It lives in the plugin's own folder, which never syncs, and is only used by
// the install that wrote it.
const SLOTS = ["state-1.json", "state-2.json"];
const BACKUP_EVERY_MS = 10 * 60_000;

interface Backed {
  settings: ObsyncSettings;
  stateOwner?: string;
}
interface Slot<T> {
  at: number;
  data: T;
}

// Worth a new copy at once, and the end of the previous one: logging out or
// switching vaults must not leave the old login in a spare file.
function loginOf({ settings: s }: Backed): string {
  return JSON.stringify([s.apiToken, s.vaultId, s.vaultKeyCheck, s.passphrase, s.serverUrl, s.needsPassphrase, s.encryption?.stage, s.encryption?.targetVaultId]);
}

export class StateBackup<T extends Backed> {
  private login: string | null = null;
  private lastAt = 0;
  private next: number | null = null; // the slot to write, known once both were looked at
  private queue: Promise<void> = Promise.resolve();

  constructor(private adapter: DataAdapter, private dir: string) {}

  private async read(slot: number): Promise<Slot<T> | null> {
    try {
      const path = `${this.dir}/${SLOTS[slot]}`;
      if (!(await this.adapter.exists(path))) return null;
      const stored = JSON.parse(await this.adapter.read(path)) as Partial<Slot<T>> | null;
      return typeof stored?.at === "number" && stored.data?.settings ? (stored as Slot<T>) : null;
    } catch {
      return null; // cut off itself: the other one is whole
    }
  }

  // The newest whole copy, if `owner` is who wrote it.
  async newest(owner: string): Promise<T | null> {
    const slots = (await Promise.all(SLOTS.map((_, i) => this.read(i)))).filter((s) => s?.data.stateOwner === owner) as Slot<T>[];
    return slots.sort((a, b) => b.at - a.at)[0]?.data ?? null;
  }

  // What the device started with, to tell a change of login from it.
  started(data: Backed): void {
    this.login = loginOf(data);
  }

  // Called after data.json was written. Best-effort: failing to keep a copy
  // must never get in sync's way.
  saved(data: T, now = Date.now()): Promise<void> {
    const login = loginOf(data);
    const newLogin = this.login !== login;
    if (!newLogin && now - this.lastAt < BACKUP_EVERY_MS) return this.queue;
    this.login = login;
    this.lastAt = now;
    const text = JSON.stringify({ at: now, data } satisfies Slot<T>);
    return (this.queue = this.queue.then(() => this.write(text, newLogin)));
  }

  private async write(text: string, dropOther: boolean): Promise<void> {
    try {
      if (this.next === null) {
        const [a, b] = await Promise.all([this.read(0), this.read(1)]);
        this.next = (a?.at ?? 0) <= (b?.at ?? 0) ? 0 : 1;
      }
      const slot = this.next;
      this.next = 1 - slot;
      await this.adapter.write(`${this.dir}/${SLOTS[slot]}`, text);
      const other = `${this.dir}/${SLOTS[1 - slot]}`;
      if (dropOther && (await this.adapter.exists(other))) await this.adapter.remove(other);
    } catch (e) {
      console.warn("[obsync] couldn't back up the plugin's state:", e);
    }
  }
}
