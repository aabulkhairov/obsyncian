import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, DEFAULT_SERVER_URL, MIRROR_SERVER_URL } from "../src/api";

// The mock requestUrl calls fetch: a blocked host is a fetch that throws.
function network(answers: Record<string, () => Response>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const host = Object.keys(answers).find((h) => url.startsWith(h));
    if (!host) throw new TypeError("net::ERR_CONNECTION_RESET");
    return answers[host]();
  });
  return calls;
}

const ok = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200 });

function client(serverUrl = DEFAULT_SERVER_URL) {
  const settings = { serverUrl };
  const switched: string[] = [];
  const api = new ApiClient(() => settings.serverUrl, () => "token", (url) => {
    switched.push(url);
    settings.serverUrl = url;
  });
  return { api, settings, switched };
}

afterEach(() => vi.unstubAllGlobals());

describe("falling back to the mirror", () => {
  it("sends the login code through the mirror when obsyncian.com is blocked, and remembers it", async () => {
    const calls = network({ [MIRROR_SERVER_URL]: ok({}) });
    const { api, settings, switched } = client();

    await api.requestCode("me@example.com");

    expect(calls).toEqual([`${DEFAULT_SERVER_URL}/v1/auth/request_code`, `${MIRROR_SERVER_URL}/v1/auth/request_code`]);
    expect(switched).toEqual([MIRROR_SERVER_URL]);
    expect(settings.serverUrl).toBe(MIRROR_SERVER_URL);

    await api.me();
    expect(calls.at(-1)).toBe(`${MIRROR_SERVER_URL}/v1/me`);
  });

  it("stays on obsyncian.com when it answers, even with an error", async () => {
    const calls = network({
      [MIRROR_SERVER_URL]: ok({}),
      [DEFAULT_SERVER_URL]: () => new Response(JSON.stringify({ error: { code: "invalid_code", message: "Wrong code" } }), { status: 422 }),
    });
    const { api, switched } = client();

    await expect(api.verify("me@example.com", "000000", "Mac")).rejects.toMatchObject({ status: 422, code: "invalid_code" });
    expect(calls).toHaveLength(1);
    expect(switched).toEqual([]);
  });

  it("switches when the mirror answers with an error, and passes that error on", async () => {
    network({ [MIRROR_SERVER_URL]: () => new Response(JSON.stringify({ error: { code: "invalid_code", message: "Wrong code" } }), { status: 422 }) });
    const { api, switched } = client();

    await expect(api.verifyTelegram("123456", "Phone")).rejects.toMatchObject({ status: 422, code: "invalid_code" });
    expect(switched).toEqual([MIRROR_SERVER_URL]);
  });

  it("offline: both fail, the original error comes back and nothing changes", async () => {
    network({});
    const { api, settings, switched } = client();

    await expect(api.me()).rejects.toThrow("ERR_CONNECTION_RESET");
    expect(switched).toEqual([]);
    expect(settings.serverUrl).toBe(DEFAULT_SERVER_URL);
  });

  it("leaves a server address the person typed themselves alone", async () => {
    const calls = network({ [MIRROR_SERVER_URL]: ok({}) });
    const { api, switched } = client("https://sync.example.com");

    await expect(api.me()).rejects.toThrow();
    expect(calls).toEqual(["https://sync.example.com/v1/me"]);
    expect(switched).toEqual([]);
  });

  it("treats the default address with a trailing slash as the default", async () => {
    network({ [MIRROR_SERVER_URL]: ok({ telegram_bot: null, telegram_login: false }) });
    const { api, switched } = client(`${DEFAULT_SERVER_URL}/`);

    await api.config();
    expect(switched).toEqual([MIRROR_SERVER_URL]);
  });

  it("a timeout counts as unreachable", () => {
    expect(new ApiError(0, "timeout", "No response").status).toBe(0);
  });
});

describe("the server location choice", () => {
  it("reads an address saved before the choice existed", async () => {
    const { locationFromUrl, urlForLocation } = await import("../src/settings");
    expect(locationFromUrl(DEFAULT_SERVER_URL)).toBe("auto");
    expect(locationFromUrl(`${DEFAULT_SERVER_URL}/`)).toBe("auto");
    expect(locationFromUrl(MIRROR_SERVER_URL)).toBe("russia");
    expect(locationFromUrl("https://notes.example.org")).toBe("custom");
    expect(urlForLocation("worldwide", MIRROR_SERVER_URL)).toBe(DEFAULT_SERVER_URL);
    expect(urlForLocation("russia", DEFAULT_SERVER_URL)).toBe(MIRROR_SERVER_URL);
    expect(urlForLocation("custom", "https://notes.example.org")).toBe("https://notes.example.org");
  });

  it("only Automatic switches to the mirror by itself", async () => {
    const calls = network({ [MIRROR_SERVER_URL]: ok({}) });
    const settings = { serverUrl: DEFAULT_SERVER_URL };
    const api = new ApiClient(() => settings.serverUrl, () => "token", () => {}, () => "", () => false);

    await expect(api.requestCode("me@example.com")).rejects.toBeDefined();
    expect(calls).toEqual([`${DEFAULT_SERVER_URL}/v1/auth/request_code`]);
  });
});
