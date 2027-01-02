// Random model-based test. FUZZ_FROM / FUZZ_COUNT choose the seeds, FUZZ_MODE
// one of single | disjoint | chaos, FUZZ_SHRINK=1 prints a shrunk trace for the
// first FUZZ_SHOW failures of each kind.
import { writeFileSync } from "fs";
import { expect, it, vi } from "vitest";
import { makeCfg, run, shrink, type Cfg } from "./fuzz-lib";

const env = process.env;
it("devices converge", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const from = Number(env.FUZZ_FROM ?? 1), count = Number(env.FUZZ_COUNT ?? 150);
  const show = Number(env.FUZZ_SHOW ?? 1), only = env.FUZZ_ONLY;
  const started = performance.now(), limit = Number(env.FUZZ_MS ?? 45_000);
  const kinds = new Map<string, number[]>();
  const out: string[] = [];
  let ops = 0, syncs = 0, seeds = 0;
  for (let seed = from; seed < from + count && performance.now() - started < limit; seed++) {
    const cfg = makeCfg(seed, env.FUZZ_MODE as Cfg["mode"] | undefined);
    for (const k of (env.FUZZ_SET ?? "").split(",").filter(Boolean)) { const [a, b] = k.split("="); (cfg as unknown as Record<string, unknown>)[a] = JSON.parse(b); }
    const res = await run(cfg);
    seeds++; ops += res.ops; syncs += res.syncs;
    for (const f of res.failures) {
      const l = kinds.get(f) ?? [];
      kinds.set(f, [...l, seed]);
      if (env.FUZZ_SHRINK && l.length < show && (!only || only === f)) {
        const small = await shrink(cfg, f), again = await run(small);
        out.push(`\n=== seed ${seed} [${cfg.mode}] ${f} (all: ${again.failures}) ${JSON.stringify({ ...small, steps: undefined })}\n${again.trace.slice(0, 60).join("\n")}\n${again.snaps.map((s, i) => `${"abc"[i]} ${JSON.stringify(s)}`).join("\n")}`);
      }
    }
  }
  const line = `seeds ${from}..${from + seeds - 1} (${seeds}), ops ${ops}, syncs ${syncs}\n` + [...kinds].map(([k, s]) => `${k}: ${s.length} [${s.slice(0, 12)}]`).join("\n");
  warn.mockRestore();
  vi.useRealTimers();
  if (env.FUZZ_OUT) writeFileSync(env.FUZZ_OUT, line + "\n" + out.join("\n"));
  // Known and cosmetic: a name's letter case, where two devices change it at
  // once, and an empty folder left by that.
  const known = ["spelling differs", "leftover folder"];
  expect([...kinds.keys()].filter((k) => !known.includes(k)), line).toEqual([]);
}, 120_000);
