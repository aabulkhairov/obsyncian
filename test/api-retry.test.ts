import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, MIRROR_SERVER_URL } from "../src/api";

// The mock requestUrl calls fetch.
describe("API requests answered with a gateway error", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const answers = (...statuses: number[]) => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
      calls.push(String(url));
      const status = statuses.length > 1 ? statuses.shift()! : statuses[0];
      return new Response(status === 200 ? "{}" : "<html>error</html>", { status });
    }));
    return calls;
  };
  const switched: string[] = [];
  const api = () => new ApiClient(() => "https://obsyncian.com", () => "token", (url) => switched.push(url));
  const outcome = async (request: Promise<unknown>) => {
    const settled = request.then(() => "ok", (e: unknown) => e);
    await vi.runAllTimersAsync();
    return settled;
  };

  it("asks again when a read gets one 502", async () => {
    const calls = answers(502, 200);
    expect(await outcome(api().config())).toBe("ok");
    expect(calls).toHaveLength(2);
  });

  it("gives up with the gateway's status, without moving to the mirror", async () => {
    const calls = answers(502);
    const e = await outcome(api().config());
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(502);
    expect(calls).toHaveLength(3);
    expect(calls.some((url) => url.startsWith(MIRROR_SERVER_URL))).toBe(false);
    expect(switched).toEqual([]);
  });

  it("never repeats a write, which may have gone through", async () => {
    const calls = answers(502, 200);
    expect(await outcome(api().requestCode("a@example.com"))).toBeInstanceOf(ApiError);
    expect(calls).toHaveLength(1);
  });

  it.each([429, 500, 402])("does not repeat a read the server itself answered with %i", async (status) => {
    const calls = answers(status, 200);
    expect(await outcome(api().config())).toBeInstanceOf(ApiError);
    expect(calls).toHaveLength(1);
  });
});
