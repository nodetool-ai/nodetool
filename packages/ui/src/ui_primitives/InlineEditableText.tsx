/**
 * InlineEditableText
 *
 * Rename-in-place control: a display element that swaps for a transparent
 * input while `editing` is true.
 */

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ElementType,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode
} from "react";
import type { SxProps, Theme } from "@mui/material/styles";

import { Box, hasEmotionClassName } from "./Box.js";
import { Tooltip } from "./Tooltip.js";
import { BORDER_RADIUS } from "./tokens.js";
import { SPACING, getSpacingPx } from "./spacing.js";
import { isImeComposing } from "../utils/ime.js";
import { cn } from "../editor_ui/editorUtils.js";

export interface InlineEditableTextProps {
  /** The committed text. Seeds the draft each time editing starts. */
  value: string;
  /** Controlled edit state — the parent decides which element is editable. */
  editing: boolean;
  /** Called with false on commit or cancel, and with true on double-click. */
  onEditingChange: (editing: boolean) => void;
  /** Fired only for a trimmed, non-empty, changed value. */
  onCommit: (next: string) => void;
  /** Fired on Escape, after edit mode is left. */
  onCancel?: () => void;
  /** Select the whole draft when the input takes focus. */
  selectOnFocus?: boolean;
  /** Render a textarea; plain Enter inserts a newline, Cmd/Ctrl+Enter commits. */
  multiline?: boolean;
  maxLength?: number;
  placeholder?: string;
  /** Accessible name for the input — required, these controls have no label. */
  ariaLabel: string;
  /** Element for the default display node. */
  as?: ElementType;
  /**
   * Keep one input element in both states — read-only at rest, editable while
   * `editing`. For layouts whose resting name is already drawn as an input;
   * the DOM node survives the transition instead of being swapped out.
   */
  displayAsInput?: boolean;
  /**
   * Hint shown in a tooltip over the resting display node (for example
   * "Double-click to rename"). Hidden while editing.
   */
  title?: string;
  /** Skip the primitive's own input styling; the caller supplies all of it. */
  unstyled?: boolean;
  /**
   * Allow committing an empty value (a clear). Off by default: an emptied
   * rename field is a mistake, not an instruction.
   */
  allowEmpty?: boolean;
  /** Rewrite each keystroke, e.g. to strip characters an identifier can't hold. */
  sanitize?: (raw: string) => string;
  /** Mirror the draft upward for call sites whose parent still holds it. */
  onDraftChange?: (draft: string) => void;
  /** Stop click/keydown escaping to a clickable row behind the input. */
  stopPropagation?: boolean;
  /** Applied to the input. */
  className?: string;
  /** Applied to the input. */
  sx?: SxProps<Theme>;
  /** Applied to the default display node. */
  displayClassName?: string;
  /** Applied to the default display node. */
  displaySx?: SxProps<Theme>;
  /** Replaces the default display node entirely; ignored while editing. */
  children?: ReactNode;
}

const inputBaseSx: SxProps<Theme> = {
  background: "transparent",
  border: "none",
  outline: "none",
  color: "inherit",
  font: "inherit",
  minWidth: 0,
  padding: `0 ${getSpacingPx(SPACING.micro)}`,
  borderRadius: BORDER_RADIUS.sm,
  resize: "none"
};

export const InlineEditableText = ({
  value,
  editing,
  onEditingChange,
  onCommit,
  onCancel,
  selectOnFocus = true,
  multiline = false,
  maxLength,
  placeholder,
  ariaLabel,
  as = "span",
  displayAsInput = false,
  title,
  unstyled = false,
  allowEmpty = false,
  sanitize,
  onDraftChange,
  stopPropagation = true,
  className,
  sx,
  displayClassName,
  displaySx,
  children
}: InlineEditableTextProps) => {
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const suppressBlurRef = useRef(false);
  const editingRef = useRef(editing);
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    editingRef.current = editing;
    if (!editing) {
      return;
    }
    suppressBlurRef.current = false;
    setDraft(valueRef.current);
    const id = setTimeout(() => {
      inputRef.current?.focus();
      if (selectOnFocus) {
        inputRef.current?.select();
      }
    }, 0);
    return () => clearTimeout(id);
  }, [editing, selectOnFocus]);

  const commit = useCallback(
    (raw: string) => {
      if (!editingRef.current) {
        return;
      }
      editingRef.current = false;
      onEditingChange(false);
      const next = raw.trim();
      if (!next && !allowEmpty) {
        return;
      }
      if (next === value) {
        return;
      }
      onCommit(next);
    },
    [allowEmpty, onCommit, onEditingChange, value]
  );

  const cancel = useCallback(() => {
    suppressBlurRef.current = true;
    editingRef.current = false;
    setDraft(valueRef.current);
    onEditingChange(false);
    onCancel?.();
  }, [onCancel, onEditingChange]);

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (suppressBlurRef.current) {
        suppressBlurRef.current = false;
        return;
      }
      commit(event.currentTarget.value);
    },
    [commit]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (event.key === "Enter" && !isImeComposing(event)) {
        if (multiline && !(event.metaKey || event.ctrlKey)) {
          return;
        }
        event.preventDefault();
        if (stopPropagation) {
          event.stopPropagation();
        }
        const raw = event.currentTarget.value;
        suppressBlurRef.current = true;
        commit(raw);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (stopPropagation) {
          event.stopPropagation();
        }
        cancel();
      }
    },
    [cancel, commit, multiline, stopPropagation]
  );

  const handleClick = useCallback(
    (event: MouseEvent) => {
      if (stopPropagation) {
        event.stopPropagation();
      }
    },
    [stopPropagation]
  );

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (selectOnFocus) {
        event.currentTarget.select();
      }
    },
    [selectOnFocus]
  );

  const handleDisplayDoubleClick = useCallback(
    (event: MouseEvent) => {
      event.preventDefault();
      if (stopPropagation) {
        event.stopPropagation();
      }
      onEditingChange(true);
    },
    [onEditingChange, stopPropagation]
  );

  const withHint = (node: ReactElement): ReactElement =>
    title === undefined ? (
      node
    ) : (
      <Tooltip title={editing ? "" : title} describeChild>
        {node}
      </Tooltip>
    );

  if (editing || displayAsInput) {
    const handleChange = (
      event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
    ) => {
      const next = sanitize ? sanitize(event.target.value) : event.target.value;
      setDraft(next);
      onDraftChange?.(next);
    };

    if (sx !== undefined || hasEmotionClassName(className)) {
      return withHint(
        <Box
          component={multiline ? "textarea" : "input"}
          ref={inputRef}
          className={className}
          aria-label={ariaLabel}
          value={editing ? draft : value}
          readOnly={!editing}
          placeholder={placeholder}
          maxLength={maxLength}
          rows={multiline ? 2 : undefined}
          type={multiline ? undefined : "text"}
          onChange={handleChange}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
          onClick={handleClick}
          onDoubleClick={editing ? handleClick : handleDisplayDoubleClick}
          sx={(unstyled ? sx : { ...inputBaseSx, ...sx }) as SxProps<Theme>}
        />
      );
    }

    const inputClassName = cn(!unstyled && "nt-inline-editable-input", className);
    const control = multiline ? (
      <textarea
        ref={inputRef}
        className={inputClassName}
        aria-label={ariaLabel}
        value={editing ? draft : value}
        readOnly={!editing}
        placeholder={placeholder}
        maxLength={maxLength}
        rows={2}
        onChange={handleChange}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onClick={handleClick}
        onDoubleClick={editing ? handleClick : handleDisplayDoubleClick}
      />
    ) : (
      <input
        ref={inputRef}
        type="text"
        className={inputClassName}
        aria-label={ariaLabel}
        value={editing ? draft : value}
        readOnly={!editing}
        placeholder={placeholder}
        maxLength={maxLength}
        onChange={handleChange}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onClick={handleClick}
        onDoubleClick={editing ? handleClick : handleDisplayDoubleClick}
      />
    );
    return withHint(control);
  }

  if (children !== undefined) {
    return <>{children}</>;
  }

  if (displaySx !== undefined || hasEmotionClassName(displayClassName)) {
    return withHint(
      <Box
        component={as}
        className={displayClassName}
        onDoubleClick={handleDisplayDoubleClick}
        sx={displaySx}
      >
        {value}
      </Box>
    );
  }

  return withHint(
    React.createElement(
      as,
      {
        className: displayClassName,
        onDoubleClick: handleDisplayDoubleClick
      },
      value
    )
  );
};

export default InlineEditableText;
