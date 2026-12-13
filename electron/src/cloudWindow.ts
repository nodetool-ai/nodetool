/**
 * The cloud window of the desktop app (decision D27, technical design,
 * "Cloud window"; WP1.15).
 *
 * A cloud document opens in a second window that talks only to the signed-in
 * cloud server. The main process decides which window that is and for which
 * server and account: the page asks once at boot, so nothing in its URL can
 * make a window a cloud window or point it at another server.
 *
 * The window belongs to one server and one account. It closes when the
 * account signs out or another account signs in. A ready page is first told
 * that it closes, so it can write the edits it holds in memory to the local
 * drafts store (FR11, AC77). It closes once it answers, or after
 * CLOSE_GRACE_MS. Its cloud requests are refused from the account change on,
 * and only its drafts calls on this computer still go through. The window is
 * destroyed, not asked to close: a page with unsaved documents refuses a close
 * request in `beforeunload`, and Electron then leaves the window open. A
 * document asked for before the page is ready waits here until the page takes
 * it. A document asked for while the old window writes its drafts waits until
 * that window is gone.
 */
import type { CloudAccountState, CloudDocumentRef, CloudWindowOpenResult, CloudWindowOrigin } from "./types.d";

export type { CloudDocumentRef, CloudWindowOpenResult, CloudWindowOrigin } from "./types.d";

/** What the cloud window needs of a `BrowserWindow`. */
export interface WindowLike {
  readonly webContentsId: number;
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  /** Closes the window at once. The page is not asked and cannot refuse. */
  destroy(): void;
  loadURL(url: string): void;
  send(document: CloudDocumentRef): void;
  /** Tells the page that the window closes. */
  sendClosing(requestId: number): void;
  onClosed(listener: () => void): void;
}

export interface CloudWindowDeps {
  account: { state(): CloudAccountState };
  /** A new, hidden-until-shown window with the app's secure preferences. */
  createWindow: () => WindowLike;
  /** The URL of the web app on the local server, or null while it starts. */
  appUrl: () => string | null;
  log: (message: string, level?: "info" | "warn" | "error") => void;
  /** Runs `run` after `ms`. Returns a function that cancels it. */
  after: (ms: number, run: () => void) => () => void;
}

/** The server and account of a signed-in state, or null. */
export function originOfState(state: CloudAccountState): CloudWindowOrigin | null {
  if (!state.available || state.state !== "signedIn" || !state.cloudAvailable || !state.serverOrigin || !state.accountId) {
    return null;
  }
  return { server: state.serverOrigin, account: state.accountId };
}

/** Documents a page may hold at once before it is ready. */
const MAX_PENDING_DOCUMENTS = 32;

/** How long a closing page may take to write its drafts. AC77 allows 5 seconds until Signed out shows. */
export const CLOSE_GRACE_MS = 3_000;

/** Every cloud window webContents id opened in this process, for lightweight checks without pulling in window/main. */
const cloudWindowPageIds = new Set<number>();

/** Whether `webContentsId` belongs to a cloud window opened in this launch. */
export function isCloudWindowId(webContentsId: number): boolean {
  return cloudWindowPageIds.has(webContentsId);
}

/**
 * Thread affinity: Electron's main process, on its event loop only. Owns at
 * most one cloud window, which it closes in stateChanged() when the account
 * no longer matches and in dispose().
 */
export class CloudWindow {
  private window: WindowLike | null = null;
  private origin: CloudWindowOrigin | null = null;
  private ready = false;
  private pending: CloudDocumentRef[] = [];
  /** Set while a ready page writes its drafts before the window closes: cancels the grace timer. */
  private cancelClose: (() => void) | null = null;
  /** Documents asked for while the window writes its drafts. They open once it is gone. */
  private queued: CloudDocumentRef[] = [];
  /** Waiters for an explicit flush-and-close before app quit or update restart. */
  private closeWaiters: Array<(closed: boolean) => void> = [];
  /** A refused or timed-out flush blocks quit while this is true. */
  private abortOnCloseFailure = false;
  private closeRequestId = 0;
  /**
   * Every page this launch opened as a cloud window, closed ones included.
   * Electron never reuses a webContents id within a process, so the set
   * grows by one per window opened.
   */
  private readonly pages = new Set<number>();

  constructor(private readonly deps: CloudWindowDeps) {}

  /** Opens `document` in the cloud window, creating the window when there is none. */
  open(document: CloudDocumentRef): CloudWindowOpenResult {
    const origin = originOfState(this.deps.account.state());
    if (!origin) {
      return { ok: false, error: "SIGNED_OUT" };
    }
    if (
      this.window &&
      !this.window.isDestroyed() &&
      !this.cancelClose &&
      this.origin &&
      sameOrigin(this.origin, origin)
    ) {
      this.deliver(document);
      if (this.window.isMinimized()) {
        this.window.restore();
      }
      this.window.show();
      this.window.focus();
      return { ok: true };
    }
    if (this.window && !this.window.isDestroyed() && this.cancelClose) {
      // The old window still writes its drafts. Closing it now would refuse those writes.
      if (this.queued.length < MAX_PENDING_DOCUMENTS) {
        this.queued.push(document);
      }
      return { ok: true };
    }
    const url = this.deps.appUrl();
    if (!url) {
      return { ok: false, error: "STARTING" };
    }
    this.closeWindow();
    const window = this.deps.createWindow();
    this.pages.add(window.webContentsId);
    cloudWindowPageIds.add(window.webContentsId);
    this.window = window;
    this.origin = origin;
    this.ready = false;
    this.pending = [document];
    window.onClosed(() => {
      if (this.window === window) {
        this.windowClosed();
      }
    });
    window.loadURL(url);
    window.show();
    return { ok: true };
  }

  /** The server and account of the window whose page asks, or null for any other window. */
  originFor(webContentsId: number): CloudWindowOrigin | null {
    return this.window && !this.window.isDestroyed() && this.window.webContentsId === webContentsId
      ? this.origin
      : null;
  }

  /** Whether `webContentsId` belongs to a cloud window opened in this launch. */
  isCloudWindow(webContentsId: number): boolean {
    return this.pages.has(webContentsId);
  }

  /**
   * Whether a cloud request of the page `webContentsId` may go out with the
   * signed-in account's credential (TC125). Any other window may. A cloud
   * window may only while it belongs to the account that is signed in now,
   * so a window of account A that is still closing sends nothing under B.
   */
  mayCallCloud(webContentsId: number): boolean {
    if (!this.pages.has(webContentsId)) {
      return true;
    }
    const mine = this.originFor(webContentsId);
    const current = originOfState(this.deps.account.state());
    return mine !== null && current !== null && sameOrigin(mine, current);
  }

  /**
   * The cloud window's page is ready: it gets the documents asked for so
   * far, and later ones as events. Any other window gets nothing.
   */
  takePending(webContentsId: number): CloudDocumentRef[] {
    if (!this.originFor(webContentsId)) {
      return [];
    }
    this.ready = true;
    const pending = this.pending;
    this.pending = [];
    return pending;
  }

  /**
   * The account changed: a window of another server or account closes. A
   * ready page first writes its drafts.
   */
  stateChanged(state: CloudAccountState): void {
    const origin = originOfState(state);
    const window = this.window;
    if (!window || !this.origin || (origin && sameOrigin(origin, this.origin))) {
      return;
    }
    this.deps.log("Closing the cloud window: the account it was opened for is no longer signed in");
    this.abortOnCloseFailure = false;
    if (this.cancelClose) {
      return;
    }
    if (!this.ready) {
      this.closeWindow();
      return;
    }
    this.requestDraftFlush(window);
  }

  /** Ends the current flush if the closing page reports its result. */
  flushed(webContentsId: number, requestId: number, success: boolean): void {
    if (this.cancelClose && requestId === this.closeRequestId && this.originFor(webContentsId)) {
      this.finishDraftFlush(success, "The cloud window could not write all of its drafts");
    }
  }

  /** Whether a cloud window is currently open on screen. */
  hasOpenWindow(): boolean {
    return this.window !== null && !this.window.isDestroyed();
  }

  /**
   * Flushes in-memory drafts before closing for app quit or update installation.
   * With `abortOnFailure`, a failed or timed-out flush leaves the window open
   * and resolves false. An account change still closes its window.
   */
  flushAndClose(options: { readonly abortOnFailure?: boolean } = {}): Promise<boolean> {
    const window = this.window;
    this.queued = [];
    if (!window || window.isDestroyed()) {
      return Promise.resolve(true);
    }
    if (!this.ready) {
      this.closeWindow();
      return Promise.resolve(true);
    }
    const abortOnFailure = options.abortOnFailure === true;
    return new Promise<boolean>((resolve) => {
      this.closeWaiters.push(resolve);
      if (!this.cancelClose) {
        this.abortOnCloseFailure = abortOnFailure;
        this.deps.log("Flushing cloud window drafts before closing");
        this.requestDraftFlush(window);
      } else if (!abortOnFailure) {
        this.abortOnCloseFailure = false;
      }
    });
  }

  private requestDraftFlush(window: WindowLike): void {
    const requestId = ++this.closeRequestId;
    this.cancelClose = this.deps.after(CLOSE_GRACE_MS, () => {
      if (this.window === window && requestId === this.closeRequestId && this.cancelClose) {
        this.finishDraftFlush(false, "The cloud window did not finish writing its drafts in time");
      }
    });
    try {
      window.sendClosing(requestId);
    } catch (error) {
      this.finishDraftFlush(false, `Could not request a cloud draft flush: ${String(error)}`);
    }
  }

  private finishDraftFlush(success: boolean, failure: string): void {
    if (!success) {
      this.deps.log(failure, "warn");
      if (this.abortOnCloseFailure) {
        this.cancelClose?.();
        this.cancelClose = null;
        this.abortOnCloseFailure = false;
        this.finishClose(false);
        return;
      }
    }
    this.closeWindow();
  }

  dispose(): void {
    this.queued = [];
    this.closeWindow();
  }

  private deliver(document: CloudDocumentRef): void {
    if (this.ready) {
      this.window?.send(document);
    } else if (this.pending.length < MAX_PENDING_DOCUMENTS) {
      this.pending.push(document);
    }
  }

  /**
   * Destroys the window. Its `closed` event forgets it, so a window that is
   * still on screen is never forgotten.
   */
  private closeWindow(): void {
    const window = this.window;
    if (window && !window.isDestroyed()) {
      window.destroy();
    }
    if (this.window === window) {
      // No window, or one that was already gone: no `closed` event follows.
      this.windowClosed();
    }
  }

  /** The window is gone: its state is dropped and the documents that waited for it open. */
  private windowClosed(): void {
    this.forget();
    this.finishClose(true);
  }

  private finishClose(closed: boolean): void {
    const waiters = this.closeWaiters;
    this.closeWaiters = [];
    for (const resolve of waiters) {
      resolve(closed);
    }
    const queued = this.queued;
    this.queued = [];
    for (const document of queued) {
      if (!this.open(document).ok) {
        this.deps.log("A cloud document asked for while the window was flushing drafts could not be opened", "warn");
        break;
      }
    }
  }

  private forget(): void {
    this.cancelClose?.();
    this.cancelClose = null;
    this.abortOnCloseFailure = false;
    this.window = null;
    this.origin = null;
    this.ready = false;
    this.pending = [];
  }
}

function sameOrigin(a: CloudWindowOrigin, b: CloudWindowOrigin): boolean {
  return a.server === b.server && a.account === b.account;
}
