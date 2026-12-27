import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Whether `host` only accepts connections from this machine. */
export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/**
 * The access token of a preview server: the one given, or a random one when
 * the server listens beyond loopback. A loopback server without `--token`
 * needs none.
 */
export function previewToken(host: string, given: string | undefined): string | undefined {
  if (given !== undefined) {
    if (given.trim() === "") throw new Error("--token must not be empty.");
    return given;
  }
  return isLoopbackHost(host) ? undefined : randomBytes(16).toString("hex");
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookieValue(req: IncomingMessage, cookieName: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === cookieName) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * Whether the request carries the preview token, as `?token=` or as the
 * cookie a valid `?token=` sets on `res`. The caller sends the 401 itself.
 */
export function hasPreviewAccess(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  token: string,
  cookieName: string
): boolean {
  const given = url.searchParams.get("token");
  if (given !== null && sameToken(given, token)) {
    res.setHeader("Set-Cookie", `${cookieName}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`);
    return true;
  }
  const cookie = cookieValue(req, cookieName);
  return cookie !== undefined && sameToken(cookie, token);
}
