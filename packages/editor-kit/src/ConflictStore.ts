/**
 * Conflict Store
 *
 * Holds the conflicts a merge produced for one open document, keyed
 * `${type}:${id}` like the document sync registry.
 *
 * `accept` takes an external value from the conflict banner into the draft.
 * It is the user's own edit: each surface registers an accept callback that
 * applies the value through its own store mutation, so the accept lands on
 * the undo stack. `discard` keeps the draft version and drops the offer.
 *
 * Resolvers are held per offer, not per document. A batch of external writes
 * arrives as several merges and the user answers at their own pace, so an
 * offer must stay resolvable by the merge that made it — its callback closes
 * over the server document that offer came from.
 */
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { isString } from "./predicates.js";
import type { MergeConflict } from "./documentMerge.js";

// Older hosts address a bare ID. A port, field and test can share a name,
// so banners address a specific offer by both kind and ID.
type ConflictTarget = string | { readonly actionId: string };

interface ConflictResolvers {
  /** Take the external value into the draft through the surface's own mutation. */
  onAccept: (unitId: string, conflict: MergeConflict) => void;
  /** Keep the draft version; drop the offered value. */
  onDiscard: (unitId: string) => void;
}

interface RegisteredConflicts {
  conflicts: MergeConflict[];
  /** The resolvers each offer was registered with, by `kind:id`. */
  resolvers: Record<string, ConflictResolvers>;
}

export interface ConflictState {
  byKey: Record<string, RegisteredConflicts>;
  /**
   * Replace the conflict list for one document and wire its resolvers.
   * An empty list clears the registration.
   */
  setConflicts(
    key: string,
    conflicts: MergeConflict[],
    resolvers: ConflictResolvers
  ): void;
  /**
   * Fold one merge's conflicts into what is already offered.
   *
   * Replacing the list on every merge dropped every offer the user had not
   * reached yet: an agent rendering six stills onto a dirty board left five of
   * them unreachable, with no sign anything had been refused. A unit offered
   * again carries the newer external value and the newer resolver.
   */
  addConflicts(
    key: string,
    conflicts: MergeConflict[],
    resolvers: ConflictResolvers
  ): void;
  /** Drop every conflict for one document without resolving them. */
  clear: (key: string) => void;
  /** Apply one external value through the surface's resolver, then unlist it. */
  accept: (key: string, target: ConflictTarget) => void;
  /** Reject one external value, then unlist it. */
  discard: (key: string, target: ConflictTarget) => void;
}

export function conflictActionId(unit: MergeConflict["unit"]): string {
  return `${unit.kind}:${unit.id}`;
}

const unitKey = (conflict: MergeConflict): string =>
  conflictActionId(conflict.unit);

/** Drop one unit's offer and its resolver; returns null when none is left. */
const withoutUnit = (
  entry: RegisteredConflicts,
  resolved: MergeConflict
): RegisteredConflicts | null => {
  const conflicts = entry.conflicts.filter((c) => c !== resolved);
  if (conflicts.length === 0) {
    return null;
  }
  const keep = new Set(conflicts.map(unitKey));
  return {
    conflicts,
    resolvers: Object.fromEntries(
      Object.entries(entry.resolvers).filter(([k]) => keep.has(k))
    )
  };
};

function findOffer(
  entry: RegisteredConflicts,
  target: ConflictTarget
): MergeConflict | undefined {
  if (!isString(target)) {
    return entry.conflicts.find((item) => unitKey(item) === target.actionId);
  }
  const matches = entry.conflicts.filter((item) => item.unit.id === target);
  return matches.length === 1 ? matches[0] : undefined;
}

const replaceEntry = (
  state: ConflictState,
  key: string,
  entry: RegisteredConflicts | null
): Pick<ConflictState, "byKey"> => {
  const byKey = { ...state.byKey };
  if (entry) {
    byKey[key] = entry;
  } else {
    delete byKey[key];
  }
  return { byKey };
};

export type ConflictStore = UseBoundStore<StoreApi<ConflictState>>;

export const createConflictStore = (): ConflictStore =>
  create<ConflictState>((set, get) => {
    const resolve = (
      key: string,
      target: ConflictTarget,
      accept: boolean
    ): void => {
      const entry = get().byKey[key];
      if (!entry) {
        return;
      }
      const offer = findOffer(entry, target);
      if (!offer) {
        return;
      }
      const resolver = entry.resolvers[unitKey(offer)];
      if (accept) {
        resolver.onAccept(offer.unit.id, offer);
      } else {
        resolver.onDiscard(offer.unit.id);
      }
      // A resolver can publish another merge. Keep a replacement for this
      // same unit, and never resurrect an entry cleared by the resolver.
      set((state) => {
        const current = state.byKey[key];
        return current
          ? replaceEntry(state, key, withoutUnit(current, offer))
          : state;
      });
    };
    return {
      byKey: {},
      setConflicts: (key, conflicts, resolvers) =>
        set((state) =>
          replaceEntry(
            state,
            key,
            conflicts.length === 0
              ? null
              : {
                  conflicts,
                  resolvers: Object.fromEntries(
                    conflicts.map((c) => [unitKey(c), resolvers])
                  )
                }
          )
        ),
      addConflicts: (key, conflicts, resolvers) =>
        set((state) => {
          const existing = state.byKey[key];
          if (conflicts.length === 0) {
            return state;
          }
          const byUnit = new Map(
            (existing?.conflicts ?? []).map((c) => [unitKey(c), c])
          );
          const merged = { ...(existing?.resolvers ?? {}) };
          for (const conflict of conflicts) {
            byUnit.set(unitKey(conflict), conflict);
            merged[unitKey(conflict)] = resolvers;
          }
          return replaceEntry(state, key, {
            conflicts: [...byUnit.values()],
            resolvers: merged
          });
        }),
      clear: (key) =>
        set((state) =>
          key in state.byKey ? replaceEntry(state, key, null) : state
        ),
      accept: (key, target) => resolve(key, target, true),
      discard: (key, target) => resolve(key, target, false)
    };
  });
