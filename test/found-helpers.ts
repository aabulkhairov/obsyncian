import { FakeApi } from "./fake-api";
import { makeClient } from "./helpers";
import { strict, type Client } from "./fuzz-lib";

// Devices on one vault whose mock vaults keep explicit folders like the app.
export function devices(n = 2) {
  const server = new FakeApi();
  return { server, d: Array.from({ length: n }, () => strict(makeClient(server))) };
}
// Everyone syncs until nothing can change; errors of the last round.
export async function settle(d: Client[], rounds = 5) {
  let errors: string[] = [];
  for (let i = 0; i < rounds; i++) {
    errors = [];
    for (const c of d) {
      c.engine.clearBlocked(); // "Sync now": no waiting for a backoff
      errors.push(...((await c.engine.sync())?.errors ?? []));
    }
  }
  return errors;
}
export const paths = (c: Client) => Object.keys(c.vault.snapshot()).sort();

// The server applies the upload, the reply never arrives.
export async function syncLosingReply(server: FakeApi, c: Client) {
  const real = server.commitBatch.bind(server);
  server.commitBatch = async (...a) => { await real(...a); throw new Error("net::ERR_CONNECTION_RESET"); };
  await c.engine.sync();
  server.commitBatch = real;
}
