/**
 * Guest links and the keys behind guest access.
 *
 * A guest link is a document's share token plus a signature of this server.
 * The signature is what admits people without an account: a share token on
 * its own never does, so a link copied before guest access existed, or
 * copied for signed-in people, admits no guest. Disabling the share disables
 * the guest link with it.
 *
 * No column marks a link as open to guests. A new migration would stop every
 * local daemon that does not know it yet (`schema_too_new`).
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { deriveKey, getMasterKey } from "@nodetool-ai/security";

import { ensureGamePlaySigningKey } from "./game-play-token.js";

/**
 * Joins the share token and the signature. It is URL-safe, outside the
 * base64url alphabet, and not a dot: the server answers 404 for an app path
 * that contains one.
 */
const SEPARATOR = "~";

interface GuestKeys {
  /** Signs guest session tokens. */
  session: Buffer;
  /** Signs guest links. */
  link: Buffer;
}

let cached: { secret: string; keys: GuestKeys } | null = null;

/**
 * The guest signing keys, each derived under its own label. The secret is the
 * master key, or in daemon mode the signing secret the daemon stores, because
 * the daemon does not share its master key.
 */
async function guestKeys(): Promise<GuestKeys> {
  const secret = (await ensureGamePlaySigningKey()) ?? getMasterKey();
  if (cached?.secret !== secret) {
    cached = {
      secret,
      keys: {
        session: deriveKey(secret, "nodetool-guest-session"),
        link: deriveKey(secret, "nodetool-guest-link")
      }
    };
  }
  return cached.keys;
}

export async function guestSessionSigningKey(): Promise<Buffer> {
  return (await guestKeys()).session;
}

function signatureOf(shareToken: string, key: Buffer): string {
  return createHmac("sha256", key).update(shareToken).digest("base64url");
}

/** The guest link token for a share. The same share gives the same token. */
export async function guestLinkToken(shareToken: string): Promise<string> {
  const { link } = await guestKeys();
  return `${shareToken}${SEPARATOR}${signatureOf(shareToken, link)}`;
}

/** The share token inside a guest link, or null when this server did not sign it. */
export async function shareTokenOfGuestLink(
  guestToken: string
): Promise<string | null> {
  const separator = guestToken.lastIndexOf(SEPARATOR);
  if (separator <= 0) return null;
  const shareToken = guestToken.slice(0, separator);
  const { link } = await guestKeys();
  const presented = Buffer.from(guestToken.slice(separator + 1), "utf-8");
  const expected = Buffer.from(signatureOf(shareToken, link), "utf-8");
  return presented.length === expected.length &&
    timingSafeEqual(presented, expected)
    ? shareToken
    : null;
}

/**
 * The origin to put in a guest link, from `NODETOOL_PUBLIC_URL`. A local owner
 * opens the app at `localhost`, which reaches nothing on a guest's computer.
 */
export function guestLinkOrigin(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const configured = env["NODETOOL_PUBLIC_URL"]?.trim();
  if (!configured || !URL.canParse(configured)) return null;
  const { origin, protocol } = new URL(configured);
  return protocol === "https:" || protocol === "http:" ? origin : null;
}
