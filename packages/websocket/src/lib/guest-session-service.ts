/**
 * Guest sign-in: turn a guest link and a name into an identity that holds a
 * grant on the linked document.
 *
 * A guest is a row in the user directory with `auth_source: "guest"` and an
 * opaque id, and an ordinary link grant (`DocumentCollaborator.redeem`). So
 * the owner sees them in the share dialog, sets their role and removes them
 * there, and an admin can disable them, as for anyone else.
 */

import {
  GUEST_AUTH_SOURCE,
  DocumentCollaborator,
  DocumentShare,
  createTimeOrderedUuid,
  getUserAccount,
  recordSignIn
} from "@nodetool-ai/models";
import {
  mintGuestSessionToken,
  type GuestSessionTokenProvider
} from "@nodetool-ai/auth";
import {
  GUEST_NAME_MAX_LENGTH,
  guestLinkDocumentTypeSchema,
  type GuestErrorCode,
  type GuestLinkDocument,
  type GuestSessionInput,
  type GuestSessionOutput
} from "@nodetool-ai/protocol/api-schemas/document-sharing.js";

import { effectiveAccess, loadSharedDocument } from "./document-access.js";
import { guestSessionSigningKey, shareTokenOfGuestLink } from "./guest-links.js";
import { invalidateSharedAssets } from "./shared-assets.js";

/** A guest who opens the link again within this time keeps their identity. */
export const GUEST_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * The most people one link admits. Anyone who has the link can join as many
 * times as they like, so this bounds the rows a leaked link can create.
 */
export const MAX_PEOPLE_PER_GUEST_LINK = 100;

const STATUS_BY_CODE: Record<GuestErrorCode, 400 | 403 | 404 | 429> = {
  invalid_request: 400,
  guest_name_required: 400,
  guest_access_removed: 403,
  guest_link_unavailable: 404,
  guest_limit_reached: 429
};

export class GuestAccessError extends Error {
  readonly status: 400 | 403 | 404 | 429;

  constructor(readonly code: GuestErrorCode) {
    super(code);
    this.name = "GuestAccessError";
    this.status = STATUS_BY_CODE[code];
  }
}

/**
 * A name as others will read it: one line, trimmed, at most
 * {@link GUEST_NAME_MAX_LENGTH} characters. Control characters and the ones
 * that reorder text go, so a name cannot disguise itself.
 */
export function cleanGuestName(name: string): string {
  const oneLine = name
    .replace(/\s+/gu, " ")
    .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")
    .trim();
  return [...oneLine].slice(0, GUEST_NAME_MAX_LENGTH).join("").trim();
}

interface OpenGuestLink {
  share: DocumentShare;
  document: GuestLinkDocument;
}

/** The share and document behind a guest link that still admits people. */
async function openGuestLink(link: string): Promise<OpenGuestLink> {
  const shareToken = await shareTokenOfGuestLink(link);
  const share = shareToken ? await DocumentShare.findByToken(shareToken) : null;
  const type = guestLinkDocumentTypeSchema.safeParse(share?.document_type);
  if (!share || share.isRevoked || share.role === "public" || !type.success) {
    throw new GuestAccessError("guest_link_unavailable");
  }
  const document = await loadSharedDocument(type.data, share.document_id);
  if (!document) throw new GuestAccessError("guest_link_unavailable");
  return {
    share,
    document: {
      type: type.data,
      id: document.id,
      name: document.name,
      role: share.role
    }
  };
}

export async function describeGuestLink(
  link: string
): Promise<GuestLinkDocument> {
  return (await openGuestLink(link)).document;
}

/** The guest a session token names, or null when it names none any more. */
async function returningGuest(
  token: string | null,
  provider: GuestSessionTokenProvider
): Promise<{ id: string; name: string } | null> {
  if (!token) return null;
  const session = await provider.verifyToken(token);
  if (!session.ok || !session.userId) return null;
  const account = await getUserAccount(session.userId);
  if (!account || account.authSource !== GUEST_AUTH_SOURCE) return null;
  if (account.status !== "active") {
    throw new GuestAccessError("guest_access_removed");
  }
  return { id: account.userId, name: account.displayName ?? "" };
}

/** The last admission of each share, so the next one waits for its grant. */
const admissions = new Map<string, Promise<void>>();

/**
 * Run one admission per share at a time: the count in {@link admit} must see
 * every grant made before it. Each server process counts for itself, so
 * several replicas can pass the limit by one person each.
 */
async function inTurn<T>(shareId: string, task: () => Promise<T>): Promise<T> {
  const previous = admissions.get(shareId) ?? Promise.resolve();
  const result = previous.then(task);
  const settled = result.then(
    () => undefined,
    () => undefined
  );
  admissions.set(shareId, settled);
  try {
    return await result;
  } finally {
    if (admissions.get(shareId) === settled) admissions.delete(shareId);
  }
}

/** Give a guest their grant, and a new one an identity first. */
async function admit(
  share: DocumentShare,
  returning: { id: string; name: string } | null,
  name: string | undefined
): Promise<{ id: string; name: string }> {
  const displayName = cleanGuestName(name ?? "");
  if (!returning && !displayName) {
    throw new GuestAccessError("guest_name_required");
  }
  const joined = (
    await DocumentCollaborator.listForDocument(
      share.document_type,
      share.document_id
    )
  ).filter((grant) => grant.share_id === share.id);
  if (
    joined.length >= MAX_PEOPLE_PER_GUEST_LINK &&
    !joined.some((grant) => grant.user_id === returning?.id)
  ) {
    throw new GuestAccessError("guest_limit_reached");
  }
  const user = returning ?? {
    id: (
      await recordSignIn({
        userId: createTimeOrderedUuid(),
        displayName,
        authSource: GUEST_AUTH_SOURCE
      })
    ).userId,
    name: displayName
  };
  // Null when the owner removed this guest: the link admits them no more.
  if (!(await DocumentCollaborator.redeem(share, user.id))) {
    throw new GuestAccessError("guest_access_removed");
  }
  return user;
}

/**
 * Join the document behind a guest link.
 *
 * @param sessionToken - The guest session the browser already holds. A live
 *   one keeps its identity and is renewed, so a person who opens a second
 *   link, or the same one again, stays one person.
 */
export async function joinAsGuest(
  input: GuestSessionInput,
  sessionToken: string | null,
  provider: GuestSessionTokenProvider
): Promise<GuestSessionOutput> {
  const { share, document } = await openGuestLink(input.link);
  const returning = await returningGuest(sessionToken, provider);
  const user = await inTurn(share.id, () =>
    admit(share, returning, input.name)
  );
  // The document's media must load on the very next request.
  invalidateSharedAssets(user.id);
  // The owner may have changed this guest's role since they joined.
  const access = await effectiveAccess(user.id, document.type, document.id);
  const session = mintGuestSessionToken(
    await guestSessionSigningKey(),
    user.id,
    GUEST_SESSION_TTL_SECONDS
  );
  return {
    token: session.token,
    expires_at: session.expiresAt,
    user,
    document: {
      ...document,
      role: access?.role === "editor" ? "editor" : "viewer"
    }
  };
}
