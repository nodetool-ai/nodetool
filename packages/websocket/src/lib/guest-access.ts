/**
 * What a guest may reach.
 *
 * A guest joined one or more shared documents through a guest link and has no
 * account. The grants stored for the guest's id decide which documents they
 * may open. This module decides which surfaces they may use at all, and both
 * lists are allowlists: a route or a procedure added later is refused until
 * someone adds it here.
 *
 * The auth hook applies {@link isGuestRouteAllowed} and the tRPC base
 * procedure applies {@link isGuestProcedureAllowed}. A guest's WebSocket
 * delivers change notices and accepts no command.
 */

import type { FastifyRequest } from "fastify";
import {
  isGuestSessionToken,
  type GuestSessionTokenProvider
} from "@nodetool-ai/auth";

import { readCookie } from "./read-cookie.js";
import { isWebSocketUpgrade } from "./ws-upgrade.js";

/**
 * Carries the guest session for media only. An `<img>` or a `<video>` cannot
 * send an `Authorization` header. The cookie is HttpOnly, scoped to
 * {@link MEDIA_PREFIX}, and authenticates a read of a stored file and
 * nothing else.
 */
export const GUEST_MEDIA_COOKIE = "nodetool_guest_media";
const MEDIA_PREFIX = "/api/storage/";

const isRead = (method: string): boolean =>
  method === "GET" || method === "HEAD";

const isMediaRead = (pathname: string, method: string): boolean =>
  isRead(method) && pathname.startsWith(MEDIA_PREFIX);

/** The routes a guest session opens. Every handler behind them checks grants. */
export function isGuestRouteAllowed(
  pathname: string,
  method: string
): boolean {
  return (
    (pathname === "/ws" && method === "GET") ||
    pathname.startsWith("/trpc/") ||
    isMediaRead(pathname, method)
  );
}

/**
 * The tRPC procedures a guest may call. Each one checks the caller's role on
 * the document it names, or returns data that belongs to nobody. A guest
 * cannot create, delete, share, upload, generate or run anything.
 */
const GUEST_PROCEDURES: ReadonlySet<string> = new Set([
  "documentSharing.access",
  "documentSharing.sharedWithMe",
  "storyboards.get",
  "storyboards.update",
  "storyboards.stylePresets",
  "scripts.get",
  "scripts.update",
  "timeline.get",
  "timeline.update",
  "timeline.versions.list",
  "timeline.versions.get",
  "timeline.versions.create",
  "timeline.versions.restore",
  "sketch.get",
  "sketch.update",
  "sketch.documentVersions.list",
  "sketch.documentVersions.get",
  "sketch.documentVersions.create",
  "sketch.documentVersions.restore",
  // Media of a shared document: both answer only for assets it shows.
  "assets.get",
  "assets.resolve",
  "storage.signUrl",
  "fonts.list"
]);

export function isGuestProcedureAllowed(path: string): boolean {
  return GUEST_PROCEDURES.has(path);
}

export type GuestAuthDecision =
  /** The request carries no guest credential. */
  | { kind: "none" }
  | { kind: "grant"; userId: string; token: string }
  | { kind: "deny"; status: 401 | 403; error: string };

/**
 * Decide a request that presents a guest session token as its bearer
 * credential. Run this before the local trust bypass: a guest who reaches a
 * local server through a tunnel or a proxy arrives from loopback, and must
 * not become the local owner. A bad token is refused as itself, for the
 * same reason.
 */
export async function decideGuestBearer(
  req: FastifyRequest,
  pathname: string | null,
  provider: GuestSessionTokenProvider
): Promise<GuestAuthDecision> {
  const headers = req.headers as Record<string, string>;
  const token = isWebSocketUpgrade(req)
    ? provider.extractTokenFromWs(
        headers,
        new URLSearchParams(req.url.split("?")[1] ?? "")
      )
    : provider.extractTokenFromHeaders(headers);
  if (!token || !isGuestSessionToken(token)) return { kind: "none" };
  const result = await provider.verifyToken(token);
  if (!result.ok || !result.userId) {
    return { kind: "deny", status: 401, error: "guest_session_invalid" };
  }
  if (pathname === null || !isGuestRouteAllowed(pathname, req.method)) {
    return { kind: "deny", status: 403, error: "guest_forbidden" };
  }
  return { kind: "grant", userId: result.userId, token };
}

/**
 * The guest behind a media read that carries only the media cookie, or null.
 * Run this after the local trust bypass and only when the request has no
 * other credential, so an owner who tests a guest link in their own browser
 * keeps their own media.
 */
export async function guestOfMediaRead(
  req: FastifyRequest,
  pathname: string | null,
  provider: GuestSessionTokenProvider
): Promise<string | null> {
  if (pathname === null || !isMediaRead(pathname, req.method)) return null;
  const token = readCookie(req.headers.cookie, GUEST_MEDIA_COOKIE);
  if (!token) return null;
  const result = await provider.verifyToken(token);
  return result.ok ? (result.userId ?? null) : null;
}

/** The `Set-Cookie` value of the media cookie. An empty token clears it. */
export function guestMediaCookie(
  token: string,
  maxAgeSeconds: number,
  secure: boolean
): string {
  return [
    `${GUEST_MEDIA_COOKIE}=${token}`,
    `Path=${MEDIA_PREFIX}`,
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : [])
  ].join("; ");
}
