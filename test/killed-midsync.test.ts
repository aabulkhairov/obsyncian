// Each test states what should happen; all but those marked failed on 1.0.72.
// "Killed" = nothing in memory survives, only the disk and the last saveState.
import { beforeEach, describe, expect, it } from "vitest";
import { FakeApi } from "./fake-api";
import { Device, serverFiles, settle, startClock } from "./chaos-harness";
beforeEach(startClock);
const BODY = "one\ntwo\nthree\nfour\nfive\nsix\n";
async function pair(files: Record<string, string>) {
  const server = new FakeApi(), a = new Device(server), b = new Device(server);
  for (const [p, t] of Object.entries(files)) a.write(p, t);
  await settle([a, b], 2);
  return { server, a, b };
}
// Kills `d`'s next cycle at the n-th await point whose label matches.
async function killAt(d: Device, label: RegExp, torn = false) {
  const names: string[] = [];
  const gate = d.gate;
  gate.torn = torn;
  const pass = gate.pass.bind(gate);
  gate.pass = async (name, when, args) => {
    const l = `${when} ${name}`;
    names.push(l);
    // A torn write happens on the way in, so the point to die at is the next one.
    if (torn && when === "pre" && label.test(l)) { gate.at = gate.count + 2; }
    else if (!torn && label.test(l)) gate.at = gate.count + 1;
    return pass(name, when, args);
  };
  const run = d.sync().catch(() => null);
  await Promise.race([run, gate.died]);
  if (!gate.dead) throw new Error(`never reached ${label}: ${names.join(", ")}`);
  d.boot();
}
const folders = (d: Device) => [...d.vault.folders].sort();

describe("the app is killed in the middle of a sync", () => {
  it("K1a: a folder deleted elsewhere doesn't stay behind empty", async () => {
    const { a, b } = await pair({ "Old/1.md": BODY, "keep.md": "k" });
    a.deleteFolder("Old");
    await a.sync();
    await killAt(b, /post fm\.trashFile/);
    await settle([b, a]);
    expect(folders(b)).toEqual([]);
  });
  it("K1b: a folder moved elsewhere doesn't stay behind empty", async () => {
    const { a, b } = await pair({ "Old/1.md": BODY, "keep.md": "k" });
    a.moveFolder("Old", "New");
    await a.sync();
    await killAt(b, /post vault\.rename/);
    await settle([b, a]);
    expect(folders(b)).toEqual(["New"]);
  });
  it("K2: a note cut off while being written is not spread as the person's own edit", async () => {
    const { server, a, b } = await pair({ "n.md": BODY });
    a.write("n.md", "zero\n" + BODY);
    await a.sync();
    await killAt(b, /vault\.modifyBinary/, true);
    await settle([b, a]);
    expect(serverFiles(server)["n.md"]).toBe("zero\n" + BODY);
    expect(a.vault.read("n.md")).toBe("zero\n" + BODY);
  });
  it("K3: a new image cut off while being written doesn't replace the whole one", async () => {
    const { server, a, b } = await pair({ "keep.md": "k" });
    a.write("p.png", "0123456789");
    await a.sync();
    await killAt(b, /vault\.createBinary/, true);
    await settle([b, a]);
    expect(serverFiles(server)).toEqual({ "keep.md": "k", "p.png": "0123456789" });
  });
  // Known and rare: remembering the upload across a crash would take one more
  // save of the whole index per batch.
  it.fails("K4: an upload the server took, unheard of here: later typing isn't merged with the older self", async () => {
    const { a, b } = await pair({ "n.md": BODY });
    a.write("n.md", BODY + "draft\n");
    await killAt(a, /post api\.commitBatch/);
    a.write("n.md", BODY + "final\n");
    await settle([a, b]);
    expect(b.vault.read("n.md")).toBe(BODY + "final\n");
  });
  it("K5: one conflict leaves one conflict copy", async () => {
    const { a, b } = await pair({ "p.png": "base" });
    a.write("p.png", "from a"); b.write("p.png", "from b!");
    await a.sync();
    await killAt(b, /post vault\.createBinary/);
    await settle([b, a]);
    expect(Object.keys(a.vault.snapshot()).filter((p) => p.includes("conflict"))).toHaveLength(1);
  });
  it("K6: conflict markers aren't put around conflict markers", async () => {
    const { a, b } = await pair({ "n.md": BODY });
    a.write("n.md", BODY.replace("two", "AAA")); b.write("n.md", BODY.replace("two", "BBB"));
    await a.sync();
    await killAt(b, /post vault\.modifyBinary/);
    await settle([b, a]);
    expect(b.vault.read("n.md")!.match(/<<<<<<</g)).toHaveLength(1);
  });
});
