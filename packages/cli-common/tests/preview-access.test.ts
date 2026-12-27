import { describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hasPreviewAccess, isLoopbackHost, previewToken } from "../src/preview-access.js";

function fakeRes(): { res: ServerResponse; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => { headers[k] = v; } } as unknown as ServerResponse;
  return { res, headers };
}
const req = (cookie?: string) => ({ headers: cookie === undefined ? {} : { cookie } }) as IncomingMessage;

describe("preview access", () => {
  it("detects loopback hosts", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
  });

  it("issues a token only beyond loopback, and rejects an empty one", () => {
    expect(previewToken("127.0.0.1", undefined)).toBeUndefined();
    expect(previewToken("0.0.0.0", undefined)).toMatch(/^[0-9a-f]{32}$/);
    expect(previewToken("127.0.0.1", "abc")).toBe("abc");
    expect(() => previewToken("127.0.0.1", " ")).toThrow("--token must not be empty.");
  });

  it("accepts ?token= and sets the cookie", () => {
    const { res, headers } = fakeRes();
    expect(hasPreviewAccess(req(), res, new URL("http://x/?token=s%20k"), "s k", "c")).toBe(true);
    expect(headers["Set-Cookie"]).toBe("c=s%20k; HttpOnly; SameSite=Strict; Path=/");
  });

  it("accepts the cookie and rejects a wrong or missing token", () => {
    const url = new URL("http://x/");
    expect(hasPreviewAccess(req("a=1; c=s%20k"), fakeRes().res, url, "s k", "c")).toBe(true);
    expect(hasPreviewAccess(req("c=nope"), fakeRes().res, url, "s k", "c")).toBe(false);
    expect(hasPreviewAccess(req("c=%E0%A4%A"), fakeRes().res, url, "s k", "c")).toBe(false);
    expect(hasPreviewAccess(req(), fakeRes().res, new URL("http://x/?token=bad"), "s k", "c")).toBe(false);
  });
});
