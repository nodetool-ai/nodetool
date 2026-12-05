/**
 * Browser history entries for in-app places that have no URL of their own:
 * the open document and an open bottom sheet. Phones go back with a system
 * gesture, and without these entries that gesture leaves the app.
 *
 * Entries keep the URL and the router's own state and add one key, so the
 * router sees a pop to the location it already shows.
 */

const TAB_KEY = "nodetoolTab";
/** Recorded while no tab is active, which shows the project's home. */
export const HOME_ENTRY = "home";
const SHEET_KEY = "nodetoolSheet";

/** A pop that this module started itself, ignored by the tab listener. */
const SELF_POP_WINDOW_MS = 500;
let selfPopAt = 0;

type EntryState = Record<string, unknown> | null;

const currentState = (): EntryState =>
  (window.history.state as EntryState) ?? null;

const withoutKeys = (state: EntryState): Record<string, unknown> => {
  const next = { ...(state ?? {}) };
  delete next[TAB_KEY];
  delete next[SHEET_KEY];
  return next;
};

/** The tab id an entry records, if it records one. */
export const tabOfEntry = (state: unknown): string | null => {
  const value = (state as EntryState)?.[TAB_KEY];
  return typeof value === "string" ? value : null;
};

/** The sheet id an entry records, if it records one. */
export const sheetOfEntry = (state: unknown): string | null => {
  const value = (state as EntryState)?.[SHEET_KEY];
  return typeof value === "string" ? value : null;
};

/**
 * Record a tab as the current place. The first call replaces the entry the
 * app loaded on. A tab picked from an open sheet replaces the sheet's entry,
 * so going back from the new tab lands on the previous tab and not on a
 * sheet that is already closed.
 */
export const recordTabEntry = (tabId: string, replace = false): void => {
  const state = currentState();
  if (tabOfEntry(state) === tabId && !sheetOfEntry(state)) {
    return;
  }
  const next = { ...withoutKeys(state), [TAB_KEY]: tabId };
  if (replace || tabOfEntry(state) === null || sheetOfEntry(state) !== null) {
    window.history.replaceState(next, "");
  } else {
    window.history.pushState(next, "");
  }
};

/** Add an entry for an open sheet, so going back closes it. */
export const pushSheetEntry = (sheetId: string): void => {
  const state = currentState();
  window.history.pushState(
    { ...withoutKeys(state), [TAB_KEY]: tabOfEntry(state), [SHEET_KEY]: sheetId },
    ""
  );
};

/** Drop a sheet's entry after the sheet closed without going back. */
export const popSheetEntry = (sheetId: string): void => {
  if (sheetOfEntry(currentState()) !== sheetId) {
    return;
  }
  selfPopAt = Date.now();
  window.history.back();
};

/** Whether a pop came from popSheetEntry rather than from the person. */
export const isSelfPop = (): boolean =>
  Date.now() - selfPopAt < SELF_POP_WINDOW_MS;
