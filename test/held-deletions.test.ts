// Each test states what should happen; all but those marked failed on 1.0.72.
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../src/api";
import { FakeApi } from "./fake-api";
import { Device, later, settle, startClock } from "./chaos-harness";
beforeEach(startClock);
async function many(n: number) {
  const server = new FakeApi(), a = new Device(server), b = new Device(server);
  for (let i = 0; i < n; i++) a.write(`n${i}.md`, `text ${i}`);
  await settle([a, b], 2);
  const deleted = () => [...server.entries.values()].filter((e) => e.deleted).length;
  return { server, a, b, deleted };
}
const offline = () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); };
const lose = (d: Device, n: number) => { for (let i = 0; i < n; i++) d.vault.delete(`n${i}.md`); };

describe("held deletions", () => {
  it("H1: 'delete' answered while offline is carried out once back online", async () => {
    const { a, deleted } = await many(30);
    lose(a, 20);
    await a.sync();
    a.engine.resolveHeldDeletions("delete");
    a.gate.fault = (n) => { if (n.startsWith("api.")) offline(); };
    expect((await a.sync())?.offline).toBe(true);
    a.gate.fault = null;
    await a.sync();
    expect(deleted()).toBe(20);
  });
  it("H2: files coming back while held don't let the rest be deleted unasked", async () => {
    const { a, deleted } = await many(30);
    lose(a, 12);
    expect((await a.sync())?.heldDeletions).toBe(12);
    for (let i = 0; i < 4; i++) a.vault.write(`n${i}.md`, `text ${i}`);
    await a.sync();
    expect(deleted()).toBe(0);
  });
  it("H3: new files from another device don't release held deletions", async () => {
    const { a, b, deleted } = await many(30);
    lose(a, 12);
    expect((await a.sync())?.heldDeletions).toBe(12);
    for (let i = 0; i < 10; i++) b.write(`new${i}.md`, `new ${i}`);
    await b.sync();
    await a.sync();
    expect(deleted()).toBe(0);
  });
  it("H4: a restart while held keeps holding, and 'restore' survives being offline", async () => {
    const { a, deleted } = await many(30);
    lose(a, 20);
    await a.sync();
    a.boot();
    expect((await a.sync())?.heldDeletions).toBe(20);
    a.engine.resolveHeldDeletions("restore");
    a.gate.fault = (n) => { if (n.startsWith("api.")) offline(); };
    await a.sync();
    a.boot();
    await a.sync();
    expect(Object.keys(a.vault.snapshot())).toHaveLength(30);
    expect(deleted()).toBe(0);
  });
  it("H5: 'restore' or 'delete' killed at any point never does the other thing", async () => {
    for (const answer of ["restore", "delete"] as const) for (let at = 1; at < 400; at += 3) {
      const { a, b, deleted } = await many(15);
      lose(a, 12);
      await a.sync();
      a.engine.resolveHeldDeletions(answer);
      const died = await a.killedSync(at);
      later();
      await a.sync();
      if (answer === "restore") expect(deleted()).toBe(0);
      else expect([0, 12]).toContain(deleted());
      const back = Object.keys(a.vault.snapshot()).length;
      expect(answer === "restore" ? [3, 15] : [3]).toContain(back);
      void b;
      if (!died) break;
    }
  }, 60_000);
});

describe("connection", () => {
  it("N1: a deletion pass stops at the first lost connection", async () => {
    const { a } = await many(200);
    lose(a, 200);
    await a.sync();
    a.engine.resolveHeldDeletions("delete");
    let calls = 0;
    a.gate.fault = (n, when) => { if (n === "api.commitBatch" && when === "pre") { calls++; throw new ApiError(0, "timeout", "No response after 60s"); } };
    await a.sync();
    expect(calls).toBe(1); // each one is a minute of "syncing"
  }, 30_000);
  it("N2: a file the server keeps refusing at commit isn't uploaded again every cycle", async () => {
    const { server, a } = await many(3);
    a.write("big.bin", "x".repeat(1000));
    let puts = 0;
    a.gate.fault = (n, when) => {
      if (n === "api.putBlob" && when === "pre") puts++;
      if (n === "api.commitBatch" && when === "pre") throw new ApiError(422, "invalid_blob", "refused");
    };
    for (let i = 0; i < 12; i++) { later(300_000); await a.sync(); } // an hour
    void server;
    expect(puts).toBeLessThan(6);
  });
});
