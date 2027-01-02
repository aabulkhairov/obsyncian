import { diff3Merge, diffComm } from "node-diff3";

// What two devices' edits can be put together in. Text merges line by line; a
// .canvas is JSON, which that would break, so it merges card by card
// (mergeCanvas).
export const MERGEABLE_EXTENSIONS = new Set(["md", "txt", "canvas"]);

export function isCanvasPath(path: string): boolean {
  return path.toLowerCase().endsWith(".canvas");
}

export function isMergeablePath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return MERGEABLE_EXTENSIONS.has(path.slice(dot + 1).toLowerCase());
}

// Strict decode: a .md file that isn't valid UTF-8 (someone renamed a binary)
// must fall back to the conflict-copy path, not get mangled by merging.
export function tryDecodeUtf8(buf: ArrayBuffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

// Three-way line merge. Returns the merged text, or null when local and
// remote touched overlapping lines — the caller then keeps today's
// conflict-copy behavior. excludeFalseConflicts makes identical concurrent
// edits (both devices made the same change) merge cleanly.
export function merge3(base: string, local: string, remote: string): string | null {
  const regions = diff3Merge(local.split("\n"), base.split("\n"), remote.split("\n"), {
    excludeFalseConflicts: true,
  });
  const lines: string[] = [];
  for (const region of regions) {
    if (!region.ok) return null;
    lines.push(...region.ok);
  }
  return lines.join("\n");
}

// Labels shown in the git-style conflict markers when "Automatically merge"
// has to preserve overlapping edits inline.
export const MERGE_LABEL_LOCAL = "This device";
export const MERGE_LABEL_REMOTE = "Other device (synced)";

// Three-way merge that ALWAYS returns text — nothing is ever lost. Works
// line by line first, then looks closer at each hunk both sides touched:
//  - identical concurrent edits collapse (excludeFalseConflicts);
//  - both sides ADDED lines at the same spot (the base had nothing there —
//    two devices appending to the same list): both are kept, this device's
//    first. Notes are prose, not code; two additions don't contradict.
//  - both sides changed the same lines: retried word by word, so edits to
//    different sentences of one paragraph (one line in Obsidian) still merge;
//  - one side is the other plus more text (the same sentence, typed further
//    — an earlier save of this very note arriving late): the longer wins;
//  - only edits to the very same words are left inline with git-style
//    <<<<<<< / ======= / >>>>>>> markers.
// `conflict` reports whether any markers were inserted, so the caller can
// flag the file for review.
export function merge3Markers(
  base: string,
  local: string,
  remote: string
): { text: string; conflict: boolean } {
  const regions = diff3Merge(local.split("\n"), base.split("\n"), remote.split("\n"), {
    excludeFalseConflicts: true,
  });
  const lines: string[] = [];
  let conflict = false;
  for (const region of regions) {
    if (region.ok) {
      lines.push(...region.ok);
      continue;
    }
    const { a, o, b } = region.conflict!;
    const longer = continuation(a.join("\n"), b.join("\n"));
    if (longer !== null) {
      lines.push(...longer.split("\n"));
      continue;
    }
    if (o.length === 0) {
      lines.push(...unionLines(a, b));
      continue;
    }
    const byWord = mergeWords(o.join("\n"), a.join("\n"), b.join("\n"));
    if (byWord !== null) {
      lines.push(...byWord.split("\n"));
      continue;
    }
    conflict = true;
    lines.push(`<<<<<<< ${MERGE_LABEL_LOCAL}`, ...a, "=======", ...b, `>>>>>>> ${MERGE_LABEL_REMOTE}`);
  }
  return { text: lines.join("\n"), conflict };
}

// When one text simply continues the other, the longer one; else null. This
// is what two saves of a sentence being typed look like, and choosing the
// longer loses nothing. (A side that removed the text entirely is not a
// shorter version of it.)
function continuation(a: string, b: string): string | null {
  if (a === "" || b === "") return null; // one side deleted it: a real disagreement
  if (b.startsWith(a)) return b;
  if (a.startsWith(b)) return a;
  return null;
}

// Both blocks, minus whatever they share at the start and end (two devices
// that added the same heading and then different items below it).
function unionLines(a: string[], b: string[]): string[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return [...a.slice(0, a.length - tail), ...b.slice(head)];
}

// Words (any script — \w alone would shred Cyrillic), runs of whitespace,
// and single punctuation marks.
const TOKEN = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
const MAX_HUNK_TOKENS = 5000;

// Word-level 3-way merge of one hunk; null when the two sides touched the
// same words (including both inserting at the same position — unlike whole
// lines, two word insertions at one spot have no safe order).
function mergeWords(base: string, local: string, remote: string): string | null {
  const o = base.match(TOKEN) ?? [];
  const a = local.match(TOKEN) ?? [];
  const b = remote.match(TOKEN) ?? [];
  if (Math.max(o.length, a.length, b.length) > MAX_HUNK_TOKENS) return null;
  const out: string[] = [];
  for (const region of diff3Merge(a, o, b, { excludeFalseConflicts: true })) {
    if (region.ok) {
      out.push(...region.ok);
      continue;
    }
    const longer = continuation(region.conflict!.a.join(""), region.conflict!.b.join(""));
    if (longer === null) return null;
    out.push(longer);
  }
  return out.join("");
}

// Below this share of common lines, two same-named files with no shared
// history are treated as unrelated notes rather than versions of one.
const UNION_MIN_SIMILARITY = 0.5;

// Two-way merge for when there is NO base to merge against: the same path
// created independently on two devices (today's daily note), or a vault
// linked on a device that already had the files. Every line of both sides is
// kept, in order, with this device's lines first wherever they differ — git's
// "union" merge. A line edited on one side therefore shows up in both forms;
// `overlap` reports that this happened somewhere, i.e. the result may need a
// look. Returns null when the files share too little to be the same note, so
// the caller keeps both as separate files instead of interleaving them.
export function mergeUnion(local: string, remote: string): { text: string; overlap: boolean } | null {
  if (local.trim() === "") return { text: remote, overlap: false };
  if (remote.trim() === "") return { text: local, overlap: false };
  const a = local.split("\n");
  const b = remote.split("\n");
  const filled = (lines: string[]) => lines.filter((l) => l.trim() !== "").length;
  const lines: string[] = [];
  let common = 0;
  let overlap = false;
  for (const chunk of diffComm(a, b)) {
    if (chunk.common) {
      common += filled(chunk.common);
      lines.push(...chunk.common);
    } else {
      if (chunk.buffer1.length && chunk.buffer2.length) overlap = true;
      lines.push(...chunk.buffer1, ...chunk.buffer2);
    }
  }
  if (common < UNION_MIN_SIMILARITY * Math.min(filled(a), filled(b))) return null;
  return { text: lines.join("\n"), overlap };
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isObject(v: Json | undefined): v is { [key: string]: Json } {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sameJson(x: Json | undefined, y: Json | undefined): boolean {
  return JSON.stringify(x) === JSON.stringify(y);
}

// Key-by-key merge of a settings file (.obsidian/*.json, plugin data.json).
// A key only one side changed takes that side's value; nested objects merge
// recursively; lists both sides changed are put together (see mergeLists);
// any other key both sides changed to different values takes the remote's —
// settings have no meaningful "both", and the remote is the one every other
// device already agreed on. Without a base, a key is "changed" on whichever
// side has it. A file that is itself a list (community-plugins.json) merges
// as one. Returns null when the sides are neither two objects nor two lists.
export function mergeJson(base: string | null, local: string, remote: string): string | null {
  let o: Json | undefined, a: Json, b: Json;
  try {
    o = base === null ? undefined : (JSON.parse(base) as Json);
    a = JSON.parse(local) as Json;
    b = JSON.parse(remote) as Json;
  } catch {
    return null;
  }
  const indent = /^[{[]\r?\n(\s+)/.exec(local)?.[1] ?? /^[{[]\r?\n(\s+)/.exec(remote)?.[1];
  if (Array.isArray(a) && Array.isArray(b)) {
    const list = mergeLists(Array.isArray(o) ? o : undefined, a, b, true);
    return list && JSON.stringify(list, null, indent);
  }
  if (!isObject(a) || !isObject(b)) return null;
  return JSON.stringify(mergeJsonObjects(isObject(o) ? o : undefined, a, b), null, indent);
}

// What makes an entry of a list the same entry after it was edited: an id, or
// for a bookmark (or a group of them) the time it was made. Else its content.
function entryKey(v: Json): string {
  if (isObject(v)) {
    for (const key of ["id", "ctime"]) {
      const id = v[key];
      if (typeof id === "string" || typeof id === "number") return `${key}:${JSON.stringify([v.type ?? null, id])}`;
    }
  }
  return JSON.stringify(v);
}

function keyed(list: Json[], keyOf: (v: Json) => string): Map<string, Json> | null {
  const out = new Map(list.map((v) => [keyOf(v), v]));
  return out.size === list.length ? out : null; // the same entry twice: not a set
}

// Two versions of a list, entry by entry: what either side added stays, what
// either side removed goes (unless the other edited it since), and an entry
// both have merges like any nested value. In the remote's order, with this
// device's additions at the end. Null when the array isn't a list of things
// but a value written as one, which mixing would break: numbers (a colour, a
// position), repeated entries, or, unless `isList` says otherwise, arrays that
// kept their length ("sort by", "ascending").
function mergeLists(base: Json[] | undefined, local: Json[], remote: Json[], isList = false): Json[] | null {
  const all = [...(base ?? []), ...local, ...remote];
  if (!all.every((v) => typeof v === "string" || isObject(v))) return null;
  for (const keyOf of [entryKey, (v: Json) => JSON.stringify(v)]) {
    const o = keyed(base ?? [], keyOf), a = keyed(local, keyOf), b = keyed(remote, keyOf);
    if (!o || !a || !b) continue;
    const identified = all.length > 0 && all.every((v) => keyOf(v) !== JSON.stringify(v));
    if (!isList && !identified && local.length === remote.length && (!base || base.length === local.length)) return null;
    const out: Json[] = [];
    for (const key of new Set([...b.keys(), ...a.keys()])) {
      const value = mergeValue(o.get(key), a.get(key), b.get(key));
      if (value !== undefined) out.push(value);
    }
    return out;
  }
  return null;
}

// One key of an object, or one entry of a list; undefined where there is none.
function mergeValue(o: Json | undefined, a: Json | undefined, b: Json | undefined): Json | undefined {
  if (a === undefined || b === undefined) {
    // Missing on one side: deleted there (drop it) unless the other side
    // changed it since.
    const left = a ?? b;
    return o !== undefined && sameJson(left, o) ? undefined : left;
  }
  if (sameJson(a, b)) return b;
  if (isObject(a) && isObject(b)) return mergeJsonObjects(isObject(o) ? o : undefined, a, b);
  if (o !== undefined && sameJson(b, o)) return a; // only local changed it
  if (o !== undefined && sameJson(a, o)) return b; // only the remote did
  if (Array.isArray(a) && Array.isArray(b)) return mergeLists(Array.isArray(o) ? o : undefined, a, b) ?? b;
  return b;
}

function mergeJsonObjects(
  o: { [key: string]: Json } | undefined,
  a: { [key: string]: Json },
  b: { [key: string]: Json }
): { [key: string]: Json } {
  const out: { [key: string]: Json } = {};
  // Remote's key order first: when nothing local changed the result is
  // byte-for-byte the remote file.
  for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
    const value = mergeValue(o?.[key], a[key], b[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

type JsonObject = { [key: string]: Json };
type Canvas = { rest: JsonObject; nodes: Map<string, JsonObject>; edges: Map<string, JsonObject> };

function parseCanvas(text: string): Canvas | null {
  let data: Json;
  try { data = text.trim() === "" ? {} : (JSON.parse(text) as Json); } catch { return null; }
  if (!isObject(data)) return null;
  const { nodes = [], edges = [], ...rest } = data;
  const byId = (list: Json): Map<string, JsonObject> | null => {
    if (!Array.isArray(list)) return null;
    const out = new Map<string, JsonObject>();
    for (const item of list) {
      if (!isObject(item) || typeof item.id !== "string" || out.has(item.id)) return null;
      out.set(item.id, item);
    }
    return out;
  };
  const n = byId(nodes), e = byId(edges);
  return n && e && { rest, nodes: n, edges: e };
}

// Where a card is and how it looks: when both devices changed it, one of the
// two is as good as the other, and nothing written is lost.
const CANVAS_LOOKS = new Set(["x", "y", "width", "height", "color", "fromSide", "toSide", "fromEnd", "toEnd", "background", "backgroundStyle"]);

// Three-way merge of a canvas, card by card and arrow by arrow: what either
// device added stays, what one removed goes unless the other changed it since,
// and a card both changed merges field by field, its text like a note's. Null
// when it can't be done without losing something (both sides changed a card's
// label, file or link), and the caller then keeps both files. Without a base,
// only for two versions of one board, and only if no card says different things.
export function mergeCanvas(base: string | null, local: string, remote: string): { text: string; conflict: boolean } | null {
  const o = base === null ? null : parseCanvas(base);
  const a = parseCanvas(local), b = parseCanvas(remote);
  if (!a || !b) return null;
  if (!o && a.nodes.size && b.nodes.size) {
    const shared = [...a.nodes.keys()].filter((id) => b.nodes.has(id)).length;
    if (shared < UNION_MIN_SIMILARITY * Math.min(a.nodes.size, b.nodes.size)) return null;
  }

  let conflict = false;
  let impossible = false;
  const mergeItem = (was: JsonObject | undefined, mine: JsonObject, theirs: JsonObject): JsonObject => {
    const out: JsonObject = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const [v, x, y] = [was?.[key], mine[key], theirs[key]];
      let value = mergeValue(v, x, y);
      const bothChanged = !sameJson(x, y) && !sameJson(x, v) && !sameJson(y, v);
      if (bothChanged && !CANVAS_LOOKS.has(key)) {
        if (key === "text" && typeof v === "string" && typeof x === "string" && typeof y === "string") {
          const text = merge3Markers(v, x, y);
          value = text.text;
          conflict ||= text.conflict;
        } else {
          impossible = true;
        }
      }
      if (value !== undefined) out[key] = value;
    }
    return out;
  };
  const mergeItems = (was: Map<string, JsonObject> | undefined, mine: Map<string, JsonObject>, theirs: Map<string, JsonObject>) => {
    const out: JsonObject[] = [];
    // The remote's order, which is also what lies on top of what.
    for (const id of new Set([...theirs.keys(), ...mine.keys()])) {
      const [v, x, y] = [was?.get(id), mine.get(id), theirs.get(id)];
      const item = x && y ? mergeItem(v, x, y) : (mergeValue(v, x, y) as JsonObject | undefined);
      if (item) out.push(item);
    }
    return out;
  };

  const nodes = mergeItems(o?.nodes, a.nodes, b.nodes);
  const there = new Set(nodes.map((n) => n.id));
  // An arrow to a card the other device removed has nothing to point at.
  const edges = mergeItems(o?.edges, a.edges, b.edges).filter((e) => there.has(e.fromNode) && there.has(e.toNode));
  if (impossible) return null;
  const rest = mergeJsonObjects(o?.rest, a.rest, b.rest);
  const same = (c: Canvas) => sameJson([...c.nodes.values()], nodes) && sameJson([...c.edges.values()], edges) && sameJson(c.rest, rest);
  // Byte for byte one of the two where nothing is different, so it isn't
  // uploaded once more.
  const text = same(b) ? remote : same(a) ? local : writeCanvas(nodes, edges, rest);
  return { text, conflict };
}

// The way Obsidian writes one: tabs, and a line per card.
function writeCanvas(nodes: JsonObject[], edges: JsonObject[], rest: JsonObject): string {
  const list = (items: JsonObject[]) => (items.length ? `[\n${items.map((i) => `\t\t${JSON.stringify(i)}`).join(",\n")}\n\t]` : "[]");
  const fields = [["nodes", list(nodes)], ["edges", list(edges)], ...Object.entries(rest).map(([k, v]) => [k, JSON.stringify(v)])];
  return `{\n${fields.map(([k, v]) => `\t${JSON.stringify(k)}:${v}`).join(",\n")}\n}`;
}
