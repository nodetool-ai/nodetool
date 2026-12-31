/**
 * Autocomplete Component
 *
 * Semantic combobox / autocomplete built on `@base-ui/react/popover` +
 * keyboard-navigable WAI-ARIA listbox, wired into `OverlayStackProvider` and
 * `PortalContainerProvider`, and styled via `@layer nt.components` CSS
 * (`styles/formInputs.css`).
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type SyntheticEvent
} from "react";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { ArrowDropDownIcon, CloseOutlinedIcon } from "../icons.js";
import type { CssVarStyle } from "./Box.js";
import { Chip } from "./Chip.js";
import { Label } from "./Label.js";
import { useFieldDensity } from "./fieldDensity.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { useOverlayLayer } from "./OverlayLayer.js";
import { cn } from "../editor_ui/editorUtils.js";
import { isRecord, isString } from "../utils/typePredicates.js";
import { isImeComposing } from "../utils/ime.js";

export interface AutocompleteOption {
  label: string;
  value: string;
  [key: string]: unknown;
}

export type AutocompleteValue<
  T,
  Multiple extends boolean | undefined,
  FreeSolo extends boolean | undefined
> = Multiple extends true
  ? Array<T | (FreeSolo extends true ? string : never)>
  : T | (FreeSolo extends true ? string : never) | null;

export type AutocompleteChangeReason =
  | "createOption"
  | "selectOption"
  | "removeOption"
  | "clear"
  | "blur";

export type AutocompleteInputChangeReason = "input" | "reset" | "clear";

export type AutocompleteCloseReason =
  | "createOption"
  | "toggleInput"
  | "escape"
  | "selectOption"
  | "removeOption"
  | "blur";

export interface AutocompleteFilterOptionsState<T> {
  inputValue: string;
  getOptionLabel: (option: T) => string;
}

export interface AutocompleteRenderOptionState {
  inputValue: string;
  index: number;
  selected: boolean;
}

export interface AutocompleteRenderTagProps {
  key: number;
  className: string;
  disabled: boolean;
  "data-tag-index": number;
  tabIndex: -1;
  onDelete: (event: unknown) => void;
}

export interface AutocompleteSlotObject extends Record<string, unknown> {
  className?: string;
  style?: CSSProperties;
  container?: Element | (() => Element | null) | null;
}

export interface AutocompleteSlotProps {
  root?: AutocompleteSlotObject;
  paper?: AutocompleteSlotObject;
  listbox?: AutocompleteSlotObject;
  popper?: AutocompleteSlotObject;
  chip?: AutocompleteSlotObject;
  input?: AutocompleteSlotObject;
}

export interface AutocompleteProps<
  T = AutocompleteOption,
  Multiple extends boolean | undefined = false,
  FreeSolo extends boolean | undefined = false
> {
  options: readonly T[];
  value?: AutocompleteValue<T, Multiple, FreeSolo>;
  defaultValue?: AutocompleteValue<T, Multiple, FreeSolo>;
  onChange?: (
    event: SyntheticEvent,
    value: AutocompleteValue<T, Multiple, FreeSolo>,
    reason: AutocompleteChangeReason
  ) => void;
  inputValue?: string;
  onInputChange?: (
    event: SyntheticEvent,
    value: string,
    reason: AutocompleteInputChangeReason
  ) => void;
  open?: boolean;
  onOpen?: (event: SyntheticEvent) => void;
  onClose?: (event: SyntheticEvent, reason: AutocompleteCloseReason) => void;
  multiple?: Multiple;
  freeSolo?: FreeSolo;
  autoSelect?: boolean;
  autoHighlight?: boolean;
  clearOnBlur?: boolean;
  selectOnFocus?: boolean;
  handleHomeEndKeys?: boolean;
  disableClearable?: boolean;
  disableCloseOnSelect?: boolean;
  filterOptions?: (
    options: T[],
    state: AutocompleteFilterOptionsState<T>
  ) => T[];
  filterSelectedOptions?: boolean;
  getOptionLabel?: (option: T | (FreeSolo extends true ? string : never)) => string;
  getOptionKey?: (option: T | (FreeSolo extends true ? string : never)) => string | number;
  getOptionDisabled?: (option: T) => boolean;
  isOptionEqualToValue?: (option: T, value: T) => boolean;
  renderOption?: (
    props: React.HTMLAttributes<HTMLLIElement> & { key: React.Key },
    option: T,
    state: AutocompleteRenderOptionState,
    ownerState: AutocompleteProps<T, Multiple, FreeSolo>
  ) => ReactNode;
  renderTags?: (
    value: T[],
    getTagProps: (params: { index: number }) => AutocompleteRenderTagProps,
    ownerState: AutocompleteProps<T, Multiple, FreeSolo>
  ) => ReactNode;
  groupBy?: (option: T) => string;
  forcePopupIcon?: boolean | "auto";
  loading?: boolean;
  loadingText?: ReactNode;
  noOptionsText?: ReactNode;
  disabled?: boolean;
  readOnly?: boolean;
  fullWidth?: boolean;
  /** Placeholder text for the input */
  placeholder?: string;
  /** Label for the input */
  label?: string;
  /** Hide the visible label. The input keeps it as its accessible name. */
  hideLabel?: boolean;
  /** Size variant */
  size?: "small" | "medium";
  /** Compact mode */
  compact?: boolean;
  /** Error state */
  error?: boolean;
  /** Helper text or error message */
  helperText?: string;
  className?: string;
  style?: CSSProperties;
  id?: string;
  slotProps?: AutocompleteSlotProps;
  onFocus?: React.FocusEventHandler<HTMLDivElement>;
  onBlur?: React.FocusEventHandler<HTMLDivElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
}

const POPUP_ANCHOR_VARS: CssVarStyle = {
  "--nt-autocomplete-anchor-width": "var(--anchor-width)",
  "--nt-autocomplete-available-height": "var(--available-height)"
};

function defaultOptionLabel<T>(option: T | string): string {
  if (isString(option)) {
    return option;
  }
  if (isRecord(option) && isString(option.label)) {
    return option.label;
  }
  if (option == null) {
    return "";
  }
  return String(option);
}

function defaultOptionEqual<T>(option: T, value: T): boolean {
  if (Object.is(option, value)) {
    return true;
  }
  if (
    isRecord(option) &&
    isRecord(value) &&
    "value" in option &&
    "value" in value
  ) {
    return Object.is(option.value, value.value);
  }
  return false;
}

function createSyntheticEvent(): SyntheticEvent {
  return {
    preventDefault() {},
    stopPropagation() {}
  } as SyntheticEvent;
}

function AutocompleteInternal<
  T = AutocompleteOption,
  Multiple extends boolean | undefined = false,
  FreeSolo extends boolean | undefined = false
>(allProps: AutocompleteProps<T, Multiple, FreeSolo>) {
  const {
    options,
    value: valueProp,
    defaultValue,
    onChange,
    inputValue: inputValueProp,
    onInputChange,
    open: openProp,
    onOpen,
    onClose,
    multiple,
    freeSolo,
    autoSelect = false,
    autoHighlight = false,
    clearOnBlur,
    selectOnFocus,
    handleHomeEndKeys = false,
    disableClearable = false,
    disableCloseOnSelect,
    filterOptions,
    filterSelectedOptions = false,
    getOptionLabel,
    getOptionKey,
    getOptionDisabled,
    isOptionEqualToValue,
    renderOption,
    renderTags,
    groupBy,
    forcePopupIcon = "auto",
    loading = false,
    loadingText = "Loading…",
    noOptionsText = "No options",
    disabled = false,
    readOnly = false,
    fullWidth = true,
    placeholder,
    label,
    hideLabel = false,
    size = "medium",
    compact = false,
    error = false,
    helperText,
    className,
    style,
    id,
    slotProps,
    onFocus,
    onBlur,
    onKeyDown
  } = allProps;

  const reactId = useId();
  const fieldId = id ?? reactId;
  const listboxId = `${fieldId}-listbox`;
  const helperId = `${fieldId}-helper-text`;

  const fieldRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isMultiple = Boolean(multiple);
  const isFreeSolo = Boolean(freeSolo);
  const effectiveClearOnBlur = clearOnBlur ?? !isFreeSolo;
  const effectiveSelectOnFocus = selectOnFocus ?? !isFreeSolo;
  const effectiveCloseOnSelect = disableCloseOnSelect ?? isMultiple;

  const resolveLabel = useCallback(
    (option: T | string): string => {
      if (getOptionLabel) {
        return getOptionLabel(option as T);
      }
      return defaultOptionLabel(option);
    },
    [getOptionLabel]
  );

  const checkEqual = useCallback(
    (a: T, b: T): boolean => {
      if (isOptionEqualToValue) {
        return isOptionEqualToValue(a, b);
      }
      return defaultOptionEqual(a, b);
    },
    [isOptionEqualToValue]
  );

  const isValueControlled = valueProp !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = useState<unknown>(() => {
    if (defaultValue !== undefined) {
      return defaultValue;
    }
    return isMultiple ? [] : null;
  });
  const currentValue = isValueControlled ? valueProp : uncontrolledValue;

  const isInputControlled = inputValueProp !== undefined;
  const [uncontrolledInputValue, setUncontrolledInputValue] = useState<string>(
    () => {
      if (!isMultiple && currentValue != null) {
        return resolveLabel(currentValue as T | string);
      }
      return "";
    }
  );
  const currentInputValue = isInputControlled
    ? inputValueProp
    : uncontrolledInputValue;

  const [inputDirty, setInputDirty] = useState(false);

  // Sync single-select input display when external value changes.
  useEffect(() => {
    if (isInputControlled || isMultiple) {
      return;
    }
    setUncontrolledInputValue(
      currentValue != null ? resolveLabel(currentValue as T | string) : ""
    );
    setInputDirty(false);
  }, [currentValue, isInputControlled, isMultiple, resolveLabel]);

  const isOpenControlled = openProp !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = isOpenControlled ? Boolean(openProp) : uncontrolledOpen;

  const [activeIndex, setActiveIndex] = useState<number>(-1);

  const parentLayer = useOverlayLayer();
  const portalTarget = usePortalContainerTarget();
  const popperContainer = slotProps?.popper?.container;
  const portalContainer = useMemo<
    HTMLElement | React.RefObject<HTMLElement | null> | undefined
  >(() => {
    const resolved = popperContainer ?? portalTarget;
    if (typeof resolved === "function") {
      return {
        get current() {
          const node = resolved();
          return node instanceof HTMLElement ? node : null;
        }
      };
    }
    return resolved instanceof HTMLElement ? resolved : undefined;
  }, [popperContainer, portalTarget]);

  const openPopup = useCallback(
    (event: SyntheticEvent) => {
      if (disabled || readOnly) return;
      if (!isOpenControlled) {
        setUncontrolledOpen(true);
      }
      if (!isOpen) {
        onOpen?.(event);
      }
    },
    [disabled, readOnly, isOpenControlled, isOpen, onOpen]
  );

  const closePopup = useCallback(
    (event: SyntheticEvent, reason: AutocompleteCloseReason) => {
      if (!isOpenControlled) {
        setUncontrolledOpen(false);
      }
      setActiveIndex(-1);
      if (isOpen) {
        onClose?.(event, reason);
      }
    },
    [isOpenControlled, isOpen, onClose]
  );

  const dismissOnEscape = !isOpenControlled || Boolean(onClose);
  const overlay = useOverlayRegistration({
    open: isOpen,
    kind: "popover",
    dismissOnEscape,
    onDismiss: () => {
      closePopup(createSyntheticEvent(), "escape");
    }
  });
  const fallbackZIndex =
    parentLayer === undefined ? undefined : parentLayer + 1;
  const effectiveZIndex = overlay.zIndex ?? fallbackZIndex;

  const selectedValues = useMemo<Array<T | string>>(() => {
    if (!isMultiple) return [];
    return Array.isArray(currentValue) ? (currentValue as Array<T | string>) : [];
  }, [currentValue, isMultiple]);

  const isOptionSelected = useCallback(
    (option: T): boolean => {
      if (isMultiple) {
        return selectedValues.some((val) => checkEqual(option, val as T));
      }
      if (currentValue == null) return false;
      return checkEqual(option, currentValue as T);
    },
    [checkEqual, currentValue, isMultiple, selectedValues]
  );

  const filteredOptions = useMemo<T[]>(() => {
    const query = inputDirty || isMultiple ? currentInputValue : "";
    let list: T[];
    if (filterOptions) {
      list = filterOptions([...options], {
        inputValue: query,
        getOptionLabel: resolveLabel as (option: T) => string
      });
    } else {
      const normalized = query.trim().toLowerCase();
      list = normalized
        ? options.filter((option) =>
            resolveLabel(option).toLowerCase().includes(normalized)
          )
        : [...options];
    }
    if (filterSelectedOptions && isMultiple) {
      list = list.filter((option) => !isOptionSelected(option));
    }
    return list;
  }, [
    options,
    inputDirty,
    isMultiple,
    currentInputValue,
    filterOptions,
    resolveLabel,
    filterSelectedOptions,
    isOptionSelected
  ]);

  const findNextEnabledIndex = useCallback(
    (start: number, step: 1 | -1): number => {
      const len = filteredOptions.length;
      if (len === 0) return -1;
      for (let i = 0; i < len; i++) {
        const idx = (start + step * i + len) % len;
        const opt = filteredOptions[idx];
        if (!getOptionDisabled?.(opt)) {
          return idx;
        }
      }
      return -1;
    },
    [filteredOptions, getOptionDisabled]
  );

  useEffect(() => {
    if (!isOpen) {
      setActiveIndex(-1);
      return;
    }
    if (autoHighlight) {
      setActiveIndex(findNextEnabledIndex(0, 1));
    } else if (activeIndex >= filteredOptions.length) {
      setActiveIndex(-1);
    }
  }, [isOpen, autoHighlight, filteredOptions.length, findNextEnabledIndex, activeIndex]);

  const emitInputValue = useCallback(
    (
      event: SyntheticEvent,
      next: string,
      reason: AutocompleteInputChangeReason
    ) => {
      if (!isInputControlled) {
        setUncontrolledInputValue(next);
      }
      onInputChange?.(event, next, reason);
    },
    [isInputControlled, onInputChange]
  );

  const commitValue = useCallback(
    (
      event: SyntheticEvent,
      nextValue: unknown,
      reason: AutocompleteChangeReason
    ) => {
      if (!isValueControlled) {
        setUncontrolledValue(nextValue);
      }
      onChange?.(
        event,
        nextValue as AutocompleteValue<T, Multiple, FreeSolo>,
        reason
      );
    },
    [isValueControlled, onChange]
  );

  const selectOption = useCallback(
    (event: SyntheticEvent, option: T) => {
      if (getOptionDisabled?.(option)) return;
      if (isMultiple) {
        const existingIndex = selectedValues.findIndex((item) =>
          checkEqual(option, item as T)
        );
        const nextValues =
          existingIndex >= 0
            ? selectedValues.filter((_, idx) => idx !== existingIndex)
            : [...selectedValues, option];
        commitValue(
          event,
          nextValues,
          existingIndex >= 0 ? "removeOption" : "selectOption"
        );
        emitInputValue(event, "", "reset");
        setInputDirty(false);
        if (!effectiveCloseOnSelect) {
          closePopup(event, "selectOption");
        }
        return;
      }

      commitValue(event, option, "selectOption");
      emitInputValue(event, resolveLabel(option), "reset");
      setInputDirty(false);
      if (!effectiveCloseOnSelect) {
        closePopup(event, "selectOption");
      }
    },
    [
      getOptionDisabled,
      isMultiple,
      selectedValues,
      checkEqual,
      commitValue,
      emitInputValue,
      effectiveCloseOnSelect,
      closePopup,
      resolveLabel
    ]
  );

  const removeSelectedTag = useCallback(
    (event: SyntheticEvent, index: number) => {
      if (disabled || readOnly || !isMultiple) return;
      const next = selectedValues.filter((_, idx) => idx !== index);
      commitValue(event, next, "removeOption");
    },
    [disabled, readOnly, isMultiple, selectedValues, commitValue]
  );

  const handleClear = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      commitValue(event, isMultiple ? [] : null, "clear");
      emitInputValue(event, "", "clear");
      setInputDirty(false);
      inputRef.current?.focus();
    },
    [commitValue, emitInputValue, isMultiple]
  );

  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value;
      setInputDirty(true);
      emitInputValue(event, next, "input");
      if (!isOpen) {
        openPopup(event);
      }
    },
    [emitInputValue, isOpen, openPopup]
  );

  const handleInputFocus = useCallback(
    (event: React.FocusEvent<HTMLInputElement>) => {
      onFocus?.(event as unknown as React.FocusEvent<HTMLDivElement>);
      if (effectiveSelectOnFocus && inputRef.current) {
        inputRef.current.select();
      }
    },
    [effectiveSelectOnFocus, onFocus]
  );

  const handleInputBlur = useCallback(
    (event: React.FocusEvent<HTMLInputElement>) => {
      onBlur?.(event as unknown as React.FocusEvent<HTMLDivElement>);
      if (autoSelect && isFreeSolo) {
        if (isMultiple) {
          if (currentInputValue.trim() !== "") {
            commitValue(event, [...selectedValues, currentInputValue], "blur");
            emitInputValue(event, "", "reset");
          }
        } else {
          const trimmed = currentInputValue;
          const currentLabel =
            currentValue != null ? resolveLabel(currentValue as T | string) : "";
          if (trimmed !== currentLabel) {
            commitValue(event, trimmed, "blur");
          }
        }
      } else if (effectiveClearOnBlur) {
        if (isMultiple) {
          if (currentInputValue !== "") {
            emitInputValue(event, "", "reset");
          }
        } else {
          const expected =
            currentValue != null
              ? resolveLabel(currentValue as T | string)
              : "";
          if (currentInputValue !== expected) {
            emitInputValue(event, expected, "reset");
          }
        }
      }
      setInputDirty(false);
      closePopup(event, "blur");
    },
    [
      onBlur,
      autoSelect,
      isFreeSolo,
      isMultiple,
      currentInputValue,
      currentValue,
      selectedValues,
      resolveLabel,
      commitValue,
      effectiveClearOnBlur,
      emitInputValue,
      closePopup
    ]
  );

  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(event as unknown as React.KeyboardEvent<HTMLDivElement>);
      if (event.defaultPrevented) {
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (!isOpen) {
          openPopup(event);
          setActiveIndex(findNextEnabledIndex(0, 1));
        } else {
          setActiveIndex((prev) =>
            findNextEnabledIndex(prev < 0 ? 0 : prev + 1, 1)
          );
        }
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (!isOpen) {
          openPopup(event);
          setActiveIndex(findNextEnabledIndex(filteredOptions.length - 1, -1));
        } else {
          setActiveIndex((prev) =>
            findNextEnabledIndex(
              prev < 0 ? filteredOptions.length - 1 : prev - 1,
              -1
            )
          );
        }
        return;
      }

      if (handleHomeEndKeys && isOpen && event.key === "Home") {
        event.preventDefault();
        setActiveIndex(findNextEnabledIndex(0, 1));
        return;
      }

      if (handleHomeEndKeys && isOpen && event.key === "End") {
        event.preventDefault();
        setActiveIndex(findNextEnabledIndex(filteredOptions.length - 1, -1));
        return;
      }

      if (event.key === "Enter" && !isImeComposing(event)) {
        if (isOpen && activeIndex >= 0 && activeIndex < filteredOptions.length) {
          event.preventDefault();
          selectOption(event, filteredOptions[activeIndex]);
          return;
        }
        if (isFreeSolo && currentInputValue.trim() !== "") {
          event.preventDefault();
          const trimmed = currentInputValue;
          if (isMultiple) {
            commitValue(event, [...selectedValues, trimmed], "createOption");
            emitInputValue(event, "", "reset");
            setInputDirty(false);
          } else {
            commitValue(event, trimmed, "createOption");
            closePopup(event, "selectOption");
          }
          return;
        }
      }

      if (
        event.key === "Backspace" &&
        isMultiple &&
        currentInputValue === "" &&
        selectedValues.length > 0
      ) {
        removeSelectedTag(event, selectedValues.length - 1);
        return;
      }

      if (event.key === "Escape" && isOpen) {
        if (!overlay.managed || overlay.isTopmost) {
          event.preventDefault();
          event.stopPropagation();
          closePopup(event, "escape");
        }
      }
    },
    [
      onKeyDown,
      isOpen,
      openPopup,
      findNextEnabledIndex,
      filteredOptions,
      handleHomeEndKeys,
      activeIndex,
      selectOption,
      isFreeSolo,
      currentInputValue,
      isMultiple,
      commitValue,
      selectedValues,
      emitInputValue,
      closePopup,
      removeSelectedTag,
      overlay.managed,
      overlay.isTopmost
    ]
  );

  const handlePopoverOpenChange = useCallback(
    (nextOpen: boolean, eventDetails: BasePopover.Root.ChangeEventDetails) => {
      if (nextOpen) {
        return;
      }
      if (eventDetails.reason === "escape-key" && overlay.managed) {
        if (!overlay.isTopmost || !dismissOnEscape) {
          eventDetails.cancel();
          eventDetails.allowPropagation();
          return;
        }
        (eventDetails.event as KeyboardEvent | undefined)?.stopImmediatePropagation?.();
        closePopup(createSyntheticEvent(), "escape");
        return;
      }
      if (eventDetails.reason === "outside-press") {
        closePopup(createSyntheticEvent(), "blur");
        return;
      }
      if (eventDetails.reason === "focus-out") {
        eventDetails.cancel();
        return;
      }
      closePopup(createSyntheticEvent(), "blur");
    },
    [overlay.managed, overlay.isTopmost, dismissOnEscape, closePopup]
  );

  const handleOpenChangeComplete = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        overlay.onExited();
      }
    },
    [overlay]
  );

  const dense = useFieldDensity() === "compact";
  const effectiveSize = compact || dense ? "small" : size;
  const showLabel = Boolean(label) && !hideLabel;
  const showPopupIcon =
    forcePopupIcon === true || (forcePopupIcon === "auto" && !isFreeSolo);
  const hasValue = isMultiple
    ? selectedValues.length > 0
    : currentValue != null && currentValue !== "";
  const showClearButton =
    !disableClearable &&
    !disabled &&
    !readOnly &&
    (hasValue || currentInputValue.length > 0);
  const activeOptionId =
    isOpen && activeIndex >= 0 ? `${fieldId}-option-${activeIndex}` : undefined;

  const groupedEntries = (() => {
    if (!groupBy) {
      return null;
    }
    const groups = new Map<string, Array<{ option: T; index: number }>>();
    filteredOptions.forEach((option, index) => {
      const groupName = groupBy(option);
      const bucket = groups.get(groupName);
      if (bucket) {
        bucket.push({ option, index });
      } else {
        groups.set(groupName, [{ option, index }]);
      }
    });
    return Array.from(groups.entries());
  })();

  const renderSingleOption = (option: T, index: number) => {
    const selected = isOptionSelected(option);
    const isHighlighted = index === activeIndex;
    const isDisabled = Boolean(getOptionDisabled?.(option));
    const optionId = `${fieldId}-option-${index}`;
    const optionKey = getOptionKey
      ? getOptionKey(option)
      : `${resolveLabel(option)}-${index}`;

    const optionProps: React.HTMLAttributes<HTMLLIElement> & { key: React.Key } = {
      key: optionKey,
      id: optionId,
      role: "option",
      "aria-selected": selected,
      "aria-disabled": isDisabled || undefined,
      className: "nt-autocomplete-option",
      onMouseEnter: () => {
        if (!isDisabled) {
          setActiveIndex(index);
        }
      },
      onMouseDown: (e) => {
        // Prevent input blur before selection fires.
        e.preventDefault();
      },
      onClick: (e) => {
        if (!isDisabled) {
          selectOption(e, option);
        }
      }
    };

    const dataAttrs = {
      "data-highlighted": isHighlighted ? "" : undefined,
      "data-selected": selected ? "" : undefined,
      "data-nt-part": "option"
    };

    if (renderOption) {
      return renderOption(
        { ...optionProps, ...dataAttrs },
        option,
        {
          selected,
          index,
          inputValue: currentInputValue
        },
        allProps
      );
    }

    const { key, ...liRest } = optionProps;
    return (
      <li key={key} {...liRest} {...dataAttrs}>
        {resolveLabel(option)}
      </li>
    );
  };

  const positionerStyle: CSSProperties | undefined =
    effectiveZIndex !== undefined || slotProps?.popper?.style
      ? {
          ...slotProps?.popper?.style,
          ...(effectiveZIndex !== undefined ? { zIndex: effectiveZIndex } : undefined)
        }
      : undefined;

  const {
    className: listboxClassName,
    style: listboxStyle,
    container: _listboxContainer,
    ...listboxRest
  } = slotProps?.listbox ?? {};

  return (
    <div
      data-nt-ui="base"
      data-nt-part="root"
      className={cn(
        "nt-autocomplete",
        fullWidth && "nt-autocomplete--full-width",
        className,
        slotProps?.root?.className
      )}
      style={
        slotProps?.root?.style
          ? { ...style, ...slotProps.root.style }
          : style
      }
    >
      {showLabel && (
        <Label htmlFor={fieldId} disabled={disabled} error={error}>
          {label}
        </Label>
      )}
      <div
        ref={fieldRef}
        data-nt-part="field"
        className={cn(
          "nt-autocomplete-field",
          effectiveSize === "small" && "nt-autocomplete-field--small",
          dense && "nt-autocomplete-field--dense",
          error && "nt-autocomplete-field--error",
          disabled && "nt-autocomplete-field--disabled",
          slotProps?.input?.className
        )}
        style={slotProps?.input?.style}
        onClick={(e) => {
          if (disabled) return;
          inputRef.current?.focus();
          if (!isOpen && !readOnly) {
            openPopup(e);
          }
        }}
      >
        {isMultiple && selectedValues.length > 0 && (
          renderTags
            ? renderTags(
                selectedValues as T[],
                ({ index }) => ({
                  key: index,
                  className: cn("nt-autocomplete-tag", slotProps?.chip?.className),
                  disabled,
                  "data-tag-index": index,
                  tabIndex: -1,
                  onDelete: (e: unknown) =>
                    removeSelectedTag(
                      (e as SyntheticEvent) ?? createSyntheticEvent(),
                      index
                    )
                }),
                allProps
              )
            : selectedValues.map((item, index) => (
                <Chip
                  key={`${resolveLabel(item)}-${index}`}
                  compact
                  variant="filled"
                  label={resolveLabel(item)}
                  disabled={disabled}
                  className={slotProps?.chip?.className}
                  style={slotProps?.chip?.style}
                  onDelete={
                    disabled || readOnly
                      ? undefined
                      : (e) => removeSelectedTag(e, index)
                  }
                />
              ))
        )}
        <input
          ref={inputRef}
          id={fieldId}
          type="text"
          role="combobox"
          data-nt-part="input"
          className="nt-autocomplete-input"
          style={{ outline: "none" }}
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-controls={isOpen ? listboxId : undefined}
          aria-activedescendant={activeOptionId}
          aria-label={!showLabel && label ? label : undefined}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={helperText ? helperId : undefined}
          placeholder={
            isMultiple && selectedValues.length > 0 ? undefined : placeholder
          }
          value={currentInputValue}
          disabled={disabled}
          readOnly={readOnly}
          onChange={handleInputChange}
          onFocus={handleInputFocus}
          onBlur={handleInputBlur}
          onKeyDown={handleInputKeyDown}
        />
        {(showClearButton || showPopupIcon) && (
          <span className="nt-autocomplete-actions">
            {showClearButton && (
              <button
                type="button"
                tabIndex={-1}
                aria-label="Clear"
                className="nt-autocomplete-action-button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleClear}
              >
                <CloseOutlinedIcon size="xs" />
              </button>
            )}
            {showPopupIcon && (
              <button
                type="button"
                tabIndex={-1}
                aria-label={isOpen ? "Close" : "Open"}
                disabled={disabled}
                className="nt-autocomplete-action-button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isOpen) {
                    closePopup(e, "toggleInput");
                  } else {
                    inputRef.current?.focus();
                    openPopup(e);
                  }
                }}
              >
                <ArrowDropDownIcon
                  size="sm"
                  className={cn(isOpen && "nt-autocomplete-popup-icon--open")}
                />
              </button>
            )}
          </span>
        )}
      </div>
      {helperText && (
        <p
          id={helperId}
          data-nt-part="helper"
          className={cn(
            "nt-text-helper",
            error && "nt-text-helper--error",
            disabled && "nt-text-helper--disabled"
          )}
        >
          {helperText}
        </p>
      )}
      <BasePopover.Root
        open={isOpen}
        modal={false}
        onOpenChange={handlePopoverOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
      >
        <BasePopover.Portal container={portalContainer}>
          <BasePopover.Positioner
            anchor={fieldRef}
            side="bottom"
            align="start"
            sideOffset={4}
            positionMethod="fixed"
            className={cn("nt-autocomplete-positioner", slotProps?.popper?.className)}
            style={positionerStyle}
            onKeyDown={overlay.onKeyDown}
          >
            <BasePopover.Popup
              initialFocus={false}
              finalFocus={false}
              data-nt-part="popup"
              className={cn("nt-autocomplete-popup", slotProps?.paper?.className)}
              style={{ ...POPUP_ANCHOR_VARS, ...slotProps?.paper?.style }}
            >
              {loading ? (
                <div className="nt-autocomplete-empty" role="presentation">
                  {loadingText}
                </div>
              ) : filteredOptions.length === 0 ? (
                <div className="nt-autocomplete-empty" role="presentation">
                  {noOptionsText}
                </div>
              ) : (
                <ul
                  {...(listboxRest as React.HTMLAttributes<HTMLUListElement>)}
                  id={listboxId}
                  role="listbox"
                  data-nt-part="list"
                  aria-multiselectable={isMultiple ? "true" : undefined}
                  className={cn("nt-autocomplete-listbox", listboxClassName)}
                  style={listboxStyle}
                >
                  {groupedEntries
                    ? groupedEntries.map(([groupName, entries]) => (
                        <React.Fragment key={groupName}>
                          <li
                            role="presentation"
                            className="nt-autocomplete-group-label"
                          >
                            {groupName}
                          </li>
                          {entries.map(({ option, index }) =>
                            renderSingleOption(option, index)
                          )}
                        </React.Fragment>
                      ))
                    : filteredOptions.map((option, index) =>
                        renderSingleOption(option, index)
                      )}
                </ul>
              )}
            </BasePopover.Popup>
          </BasePopover.Positioner>
        </BasePopover.Portal>
      </BasePopover.Root>
    </div>
  );
}

export const Autocomplete =
  // SAFETY: `memo` returns a non-generic `MemoExoticComponent`, dropping the
  // three type parameters callers pass. The runtime value is unchanged; only
  // the generic call signature is restored.
  memo(AutocompleteInternal) as typeof AutocompleteInternal;
