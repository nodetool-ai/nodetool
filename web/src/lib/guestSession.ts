/**
 * The browser side of guest sign-in.
 *
 * A guest opens `/guest/<link>`, gives a name, and gets an `ntg_` session
 * token from this server. The token opens the documents the guest joined and
 * nothing else. See `packages/websocket/src/routes/guest-access.ts`.
 */
import type { documentSharing } from "@nodetool-ai/protocol/api-schemas";
import { BASE_URL } from "../stores/BASE_URL";

export type GuestLinkDocument = documentSharing.GuestLinkDocument;
type GuestErrorCode = documentSharing.GuestErrorCode;

/** The stored part of a join: who the guest is, and the credential. */
export type GuestSession = Pick<
  documentSharing.GuestSessionOutput,
  "token" | "expires_at" | "user"
>;

const STORAGE_KEY = "nodetool.guestSession";
const GUEST_PATH = "/guest/";

/**
 * Whether this page was opened through a guest link. Read once, at load: a
 * page that starts as a guest stays one through any in-app navigation, and
 * an owner who tries a link in one tab stays the owner in the others.
 */
const GUEST_PAGE =
  typeof window !== "undefined" &&
  window.location.pathname.startsWith(GUEST_PATH);

export const isGuestPage = (): boolean => GUEST_PAGE;

/** A refused guest request, with the server's reason. */
export class GuestAccessError extends Error {
  constructor(readonly code: GuestErrorCode | "request_failed") {
    super(code);
    this.name = "GuestAccessError";
  }
}

let memorySession: GuestSession | null = null;

const readStorage = (): GuestSession | null => {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    // Only this module writes the key, and the server checks the token.
    return stored ? (JSON.parse(stored) as GuestSession) : null;
  } catch {
    return null;
  }
};

const writeStorage = (session: GuestSession | null): void => {
  try {
    if (session) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Storage blocked: the session lasts as long as the page.
  }
};

/** The current guest session, or null when there is none or it expired. */
export const getGuestSession = (): GuestSession | null => {
  const session = memorySession ?? readStorage();
  if (!session || !(Date.parse(session.expires_at) > Date.now())) {
    return null;
  }
  memorySession = session;
  return session;
};

/** Drop a session the server no longer accepts. */
export const forgetGuestSession = (): void => {
  memorySession = null;
  writeStorage(null);
};

const guestRequest = async <T>(
  path: string,
  init?: RequestInit
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}/api/guest/${path}`, init);
  } catch {
    throw new GuestAccessError("request_failed");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = (body as { error?: GuestErrorCode } | null)?.error;
    throw new GuestAccessError(code ?? "request_failed");
  }
  return body as T;
};

/** The document a guest link opens. Needs no session. */
export const fetchGuestLink = async (
  link: string
): Promise<GuestLinkDocument> => {
  const { document } = await guestRequest<documentSharing.GuestLinkOutput>(
    `links/${encodeURIComponent(link)}`
  );
  return document;
};

/**
 * Join the document behind a guest link and keep the session. A guest who
 * already holds one keeps their identity, and `name` is not needed.
 */
export const joinAsGuest = async (
  link: string,
  name?: string
): Promise<GuestLinkDocument> => {
  const headers = new Headers({ "Content-Type": "application/json" });
  const current = getGuestSession();
  if (current) {
    headers.set("Authorization", `Bearer ${current.token}`);
  }
  const { document, ...session } =
    await guestRequest<documentSharing.GuestSessionOutput>("session", {
      method: "POST",
      headers,
      body: JSON.stringify({ link, name })
    });
  memorySession = session;
  writeStorage(session);
  return document;
};

/**
 * Leave on this browser, then load the page again. The token stays in memory
 * until the page goes, so the last save of an open editor still succeeds.
 */
export const leaveAsGuest = async (): Promise<void> => {
  writeStorage(null);
  await fetch(`${BASE_URL}/api/guest/session`, { method: "DELETE" }).catch(
    // Offline: the cookie stays until it expires. The session is gone.
    () => undefined
  );
  window.location.reload();
};
