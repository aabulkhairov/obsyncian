import { describe, expect, it } from "vitest";
import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";

async function vaultWithPhotos() {
  const server = new FakeApi();
  const a = makeClient(server);
  for (let i = 0; i < 3; i++) a.vault.write(`img/p${i}.png`, `photo ${i}`);
  await a.engine.sync();
  for (let i = 0; i < 3; i++) a.vault.write(`n${i}.md`, `note ${i}`);
  await a.engine.sync();
  return { server, a };
}

describe("notes come before attachments", () => {
  it("on a new device, across pages", async () => {
    const { server, a } = await vaultWithPhotos();
    server.pageSize = 2;
    const b = makeClient(server);
    const order: string[] = [];
    const write = b.vault.createBinary.bind(b.vault);
    b.vault.createBinary = async (path, data) => { order.push(path); return write(path, data); };
    const report = await b.engine.sync();
    expect(order.slice(0, 3).every((p) => p.endsWith(".md"))).toBe(true);
    expect(b.vault.snapshot()).toEqual(a.vault.snapshot());
    expect(report?.pulled).toBe(6);
    expect(report?.pushed).toBe(0);
    expect(b.state.pending).toEqual({});
  });

  it("attachments cut off midway arrive on the next sync, even if changed or deleted meanwhile", async () => {
    const { server, a } = await vaultWithPhotos();
    const b = makeClient(server);
    const real = server.getBlob.bind(server);
    let served = 0;
    server.getBlob = async (...args: Parameters<typeof real>) => {
      if (++served > 3) throw new Error("net::ERR_INTERNET_DISCONNECTED");
      return real(...args);
    };
    await b.engine.sync();
    expect(Object.keys(b.vault.snapshot()).sort()).toEqual(["n0.md", "n1.md", "n2.md"]);
    expect(Object.keys(b.state.pending ?? {}).length).toBe(3);

    server.getBlob = real;
    a.vault.write("img/p0.png", "photo 0, retouched");
    a.vault.delete("img/p1.png");
    await a.engine.sync();
    await b.engine.sync();
    expect(b.vault.snapshot()).toEqual(a.vault.snapshot());
    expect(b.state.pending).toEqual({});
  });
});
