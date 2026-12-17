/** @jsxImportSource @emotion/react */
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { createPortal } from "react-dom";

import type { Asset } from "../../../stores/ApiTypes";
import type { Entity } from "@nodetool-ai/protocol";
import { mentionMenuPosition } from "./mentionMenuPosition";
import { useRecentAssetsStore } from "../../../stores/RecentAssetsStore";
import { AssetMentionMenu } from "../../node_types/editing/promptComposer/AssetMentionMenu";
import { useAssetMentionSearch } from "../../node_types/editing/promptComposer/useAssetMentionSearch";
import { entityToUri } from "../../node_types/editing/promptComposer/promptTokens";

/** An active `@`-mention span in a textarea's value. */
interface MentionTrigger {
  /** Index of the `@` character. */
  start: number;
  /** Caret position; the query is `value.slice(start + 1, end)`. */
  end: number;
  query: string;
}

const MAX_QUERY_LENGTH = 64;

const NO_ENTITIES: Entity[] = [];

/**
 * Find the `@`-mention being typed at `caret`, or `null` when none is active.
 *
 * A mention starts at an `@` that sits at the start of the value or right after
 * whitespace (so `user@host` isn't a trigger) and runs, without whitespace, up
 * to the caret. Pure and side-effect free so the detection is unit-testable.
 */
export const findMentionTrigger = (
  value: string,
  caret: number
): MentionTrigger | null => {
  for (let i = caret - 1; i >= 0; i--) {
    const ch = value[i];
    if (ch === "@") {
      const before = i > 0 ? value[i - 1] : "";
      if (before !== "" && !/\s/.test(before)) {
        return null;
      }
      const query = value.slice(i + 1, caret);
      if (query.length > MAX_QUERY_LENGTH) {
        return null;
      }
      return { start: i, end: caret, query };
    }
    if (/\s/.test(ch)) {
      return null;
    }
  }
  return null;
};

/**
 * Cut the `@query` out of `value`. A picked asset is attached, not written into
 * the text, so the space the person typed before `@` is dropped too when the
 * token ends the text or a space follows it. Otherwise a space typed to carry
 * on the sentence left an invisible double space.
 */
export const removeMentionToken = (
  value: string,
  trigger: Pick<MentionTrigger, "start" | "end">
): { head: string; tail: string } => {
  let head = value.slice(0, trigger.start);
  let tail = value.slice(trigger.end);
  if (/[ \t]$/.test(head) && (tail === "" || /^[ \t]/.test(tail))) {
    head = head.slice(0, -1);
  } else if (head === "" && /^[ \t]/.test(tail)) {
    tail = tail.slice(1);
  }
  return { head, tail };
};

const readCaret = (el: HTMLTextAreaElement, value: string): number =>
  el.selectionStart ?? value.length;


const MENTION_MENU_WIDTH = 380;
const MENTION_VIEWPORT_MARGIN = 8;
const MENTION_COMPACT_MARGIN = 4;

const sameRect = (a: DOMRect | null, b: DOMRect): boolean =>
  a !== null &&
  a.top === b.top &&
  a.bottom === b.bottom &&
  a.left === b.left &&
  a.right === b.right &&
  a.width === b.width &&
  a.height === b.height;

/** Clamp horizontal placement so the 380px menu never clips on narrow viewports. */
const clampedMentionMenuPosition = (rect: DOMRect): React.CSSProperties => {
  const base = mentionMenuPosition(rect);
  if (
    typeof window === "undefined" ||
    window.innerWidth <= 0 ||
    typeof base.left !== "number"
  ) {
    return base;
  }
  const margin =
    window.innerWidth < MENTION_MENU_WIDTH + MENTION_VIEWPORT_MARGIN * 2
      ? MENTION_COMPACT_MARGIN
      : MENTION_VIEWPORT_MARGIN;
  const maxLeft = Math.max(margin, window.innerWidth - MENTION_MENU_WIDTH - margin);
  return {
    ...base,
    left: Math.min(base.left, maxLeft)
  };
};

interface UseTextareaAssetMention {
  /** The positioned picker, or `null` when no mention is active. */
  mentionMenu: React.ReactNode;
  /** Whether an `@`-mention popover is currently active. */
  isOpen: boolean;
  /**
   * Keyboard handler for the textarea. Returns `true` when it consumed the
   * event (nav / select / dismiss) so the caller skips its own handling.
   */
  handleKeyDown: (e: React.KeyboardEvent<HTMLElement>) => boolean;
}

interface UseTextareaAssetMentionOptions {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  /** Replace the textarea value (used to strip the `@query` on selection). */
  setValue: (next: string) => void;
  /**
   * Called with the picked asset once the `@query` has been removed. Leave it
   * out for a prompt box that takes no assets: the picker then lists entities
   * only and runs no asset search.
   */
  onSelectAsset?: (asset: Asset) => void;
  /**
   * Offer library entities alongside assets. By default a picked entity is
   * written into the text as its `entity://<id>` token, so the host has
   * nothing to attach.
   */
  includeEntities?: boolean;
  /**
   * For a host with its own entity list, such as a shot's cast. The picked
   * entity's name replaces the `@query` and the host attaches the entity here,
   * instead of the text carrying an `entity://` token.
   */
  onSelectEntity?: (entity: Entity) => void;
  /**
   * Scope saved-asset search to this project instead of the workspace's default
   * project scope (e.g. Home or a project-scoped Create tab).
   */
  projectId?: string;
}

/**
 * Wire `@`-mention asset picking into a plain `<textarea>`. Detects the trigger
 * from the caret, renders the shared {@link AssetMentionMenu} above the input,
 * and on selection strips the typed `@query` and hands the asset to
 * `onSelectAsset` (the composer attaches it). Keyboard nav, Enter/Tab to pick,
 * and Escape to dismiss are handled via {@link handleKeyDown}.
 */
export const useTextareaAssetMention = ({
  textareaRef,
  value,
  setValue,
  onSelectAsset,
  includeEntities = false,
  onSelectEntity,
  projectId
}: UseTextareaAssetMentionOptions): UseTextareaAssetMention => {
  const addRecentAsset = useRecentAssetsStore((state) => state.addRecentAsset);

  const [trigger, setTrigger] = useState<MentionTrigger | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  // Position of a dismissed trigger — keeps the picker closed until the user
  // moves off that `@` (or starts a new one) so Escape actually dismisses.
  const dismissedStartRef = useRef<number | null>(null);
  // Pending caret to restore after a value edit re-renders the textarea.
  const pendingCaretRef = useRef<number | null>(null);
  // The portaled menu's DOM node, so outside-click detection can exempt it.
  const menuRef = useRef<HTMLDivElement | null>(null);

  const {
    activeTab,
    setActiveTab,
    entities: matchedEntities,
    displayedAssets,
    hasMoreSaved,
    loadMoreSaved,
    handleRename
  } = useAssetMentionSearch(
    trigger ? trigger.query : null,
    undefined,
    undefined,
    !!onSelectAsset,
    projectId
  );
  // The shared empty array keeps the identity stable when entities are off; a
  // fresh `[]` per render invalidated `selectIndex` and the portaled menu's
  // memo on every keystroke.
  const entities = (includeEntities && matchedEntities) || NO_ENTITIES;

  const measure = useCallback(() => {
    const el = textareaRef.current;
    if (el) {
      const nextRect = el.getBoundingClientRect();
      setRect((prev) => (sameRect(prev, nextRect) ? prev : nextRect));
    }
  }, [textareaRef]);

  const close = useCallback(() => {
    setTrigger(null);
    setSelectedIndex(0);
  }, []);

  const syncFromTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) {
      close();
      return;
    }
    const next = findMentionTrigger(value, readCaret(el, value));
    if (!next) {
      dismissedStartRef.current = null;
      close();
      return;
    }
    if (dismissedStartRef.current === next.start) {
      // Still on the dismissed `@` — stay closed but track the span.
      return;
    }
    dismissedStartRef.current = null;
    setTrigger((prev) => {
      if (!prev || prev.start !== next.start) {
        setSelectedIndex(0);
      }
      return next;
    });
    measure();
  }, [textareaRef, value, close, measure]);

  // Re-evaluate whenever the value changes (typing, paste, programmatic edits).
  useEffect(() => {
    syncFromTextarea();
  }, [value, syncFromTextarea]);

  // Re-evaluate on caret moves (arrow keys, clicks) while the textarea is focused.
  useEffect(() => {
    const onSelectionChange = () => {
      if (document.activeElement === textareaRef.current) {
        syncFromTextarea();
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () =>
      document.removeEventListener("selectionchange", onSelectionChange);
  }, [textareaRef, syncFromTextarea]);

  // Keep the picker glued to the input while it's open, including when an
  // expanding floating composer shifts the textarea on open.
  useLayoutEffect(() => {
    if (!trigger) {
      return;
    }
    measure();
    const rafId =
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(measure)
        : null;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && textareaRef.current) {
      observer = new ResizeObserver(measure);
      observer.observe(textareaRef.current);
    }
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      observer?.disconnect();
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [trigger, measure, textareaRef]);

  // Dismiss on an outside click — anywhere but the textarea itself or the
  // picker menu.
  useEffect(() => {
    if (!trigger) {
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) {
        return;
      }
      if (textareaRef.current?.contains(target)) {
        return;
      }
      if (menuRef.current?.contains(target)) {
        return;
      }
      dismissedStartRef.current = trigger.start;
      close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", onPointerDown, true);
  }, [trigger, textareaRef, close]);

  // Restore the caret after we strip the `@query` from the value.
  useLayoutEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null) {
      return;
    }
    pendingCaretRef.current = null;
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(caret, caret);
    }
  }, [value, textareaRef]);

  const selectAsset = useCallback(
    (asset: Asset) => {
      if (trigger) {
        const { head, tail } = removeMentionToken(value, trigger);
        pendingCaretRef.current = head.length;
        setValue(head + tail);
      }
      onSelectAsset?.(asset);
      addRecentAsset(asset);
      close();
    },
    [trigger, value, setValue, onSelectAsset, addRecentAsset, close]
  );

  // An entity reads as part of the sentence, so its reference goes inline where
  // the `@query` was — as the `entity://<id>` token the Prompt composer also
  // stores. The server resolves it per turn into the entity's name, its
  // descriptor and its reference image, so a later rename or re-description
  // reaches messages that were already sent. A host that keeps its own entity
  // list gets the name in the text and the entity through `onSelectEntity`.
  const selectEntity = useCallback(
    (entity: Entity) => {
      if (trigger) {
        const inserted = `${onSelectEntity ? entity.name : entityToUri(entity)} `;
        pendingCaretRef.current = trigger.start + inserted.length;
        setValue(
          value.slice(0, trigger.start) + inserted + value.slice(trigger.end)
        );
      }
      onSelectEntity?.(entity);
      close();
    },
    [trigger, value, setValue, onSelectEntity, close]
  );

  // Combined selection order: entities first, then the active asset bucket.
  const optionCount = entities.length + displayedAssets.length;

  const selectIndex = useCallback(
    (index: number) => {
      if (index < entities.length) {
        selectEntity(entities[index]);
        return;
      }
      const asset = displayedAssets[index - entities.length];
      if (asset) {
        selectAsset(asset);
      }
    },
    [entities, displayedAssets, selectEntity, selectAsset]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>): boolean => {
      if (!trigger) {
        return false;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        dismissedStartRef.current = trigger.start;
        close();
        return true;
      }
      if (optionCount === 0) {
        // Nothing to pick — let Enter and friends fall through to the composer.
        return false;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => (i + 1) % optionCount);
        return true;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => (i - 1 + optionCount) % optionCount);
        return true;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        selectIndex(Math.min(selectedIndex, optionCount - 1));
        return true;
      }
      return false;
    },
    [trigger, optionCount, selectedIndex, selectIndex, close]
  );

  const mentionMenu = useMemo(() => {
    if (!trigger || !rect) {
      return null;
    }
    return createPortal(
      <div ref={menuRef} style={clampedMentionMenuPosition(rect)}>
        <AssetMentionMenu
          activeTab={activeTab}
          onTabChange={(tab) => {
            setActiveTab(tab);
            setSelectedIndex(0);
          }}
          entities={entities}
          assets={displayedAssets}
          selectedIndex={selectedIndex}
          onSelect={selectIndex}
          onHighlight={setSelectedIndex}
          onRename={handleRename}
          entitiesOnly={!onSelectAsset}
          queryString={trigger.query}
          hasMore={hasMoreSaved}
          onLoadMore={loadMoreSaved}
        />
      </div>,
      document.body
    );
  }, [
    trigger,
    rect,
    activeTab,
    setActiveTab,
    entities,
    displayedAssets,
    selectedIndex,
    selectIndex,
    handleRename,
    hasMoreSaved,
    loadMoreSaved,
    onSelectAsset
  ]);

  return { mentionMenu, handleKeyDown, isOpen: trigger !== null };
};
