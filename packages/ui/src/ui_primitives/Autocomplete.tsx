/**
 * Autocomplete Component
 *
 * Semantic combobox / autocomplete built on `@base-ui/react/popover` +
 * keyboard-navigable WAI-ARIA listbox, wired into `OverlayStackProvider` and
 * `PortalContainerProvider`, and styled via `@layer nt.components` CSS
 * (`styles/formInputs.css`).
 *
 * Falls back to MUI Autocomplete when a caller passes `sx`, an Emotion `css-*`
 * className, custom `renderInput`, or MUI `classes`/`slotProps` overrides,
 * without emitting `[data-nt-ui="base"]`.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent
} from "react";
import { Popover as BasePopover } from "@base-ui/react/popover";
import {
  Autocomplete as MuiAutocomplete,
  type AutocompleteProps as MuiAutocompleteProps,
  Box,
  TextField
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { ArrowDropDownIcon, CloseOutlinedIcon } from "../icons.js";
import { hasEmotionClassName, type CssVarStyle } from "./Box.js";
import { Chip } from "./Chip.js";
import { Label } from "./Label.js";
import { BORDER_RADIUS, CONTROL, TYPOGRAPHY } from "./tokens.js";
import { SPACING } from "./spacing.js";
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

export interface AutocompleteProps<
  T = AutocompleteOption,
  Multiple extends boolean | undefined = false,
  FreeSolo extends boolean | undefined = false
> extends Omit<
    MuiAutocompleteProps<T, Multiple, false, FreeSolo>,
    "renderInput" | "size"
  > {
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
  /** Custom render input override */
  renderInput?: MuiAutocompleteProps<T, Multiple, false, FreeSolo>["renderInput"];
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

function AutocompleteMuiFallback<
  T = AutocompleteOption,
  Multiple extends boolean | undefined = false,
  FreeSolo extends boolean | undefined = false
>({
  placeholder,
  label,
  hideLabel = false,
  size = "medium",
  compact = false,
  error,
  helperText,
  renderInput,
  sx,
  className,
  style,
  id,
  ...props
}: AutocompleteProps<T, Multiple, FreeSolo>) {
  const theme = useTheme();
  const reactId = useId();
  const fieldId = id ?? reactId;

  const { open: openProp, onOpen, onClose, slotProps, ...restProps } = props;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = openProp !== undefined;
  const isOpen = isControlled ? Boolean(openProp) : uncontrolledOpen;
  const parentLayer = useOverlayLayer();
  const portalContainer = usePortalContainerTarget();

  const handleOpen = useCallback(
    (event: SyntheticEvent) => {
      if (!isControlled) {
        setUncontrolledOpen(true);
      }
      onOpen?.(event);
    },
    [isControlled, onOpen]
  );

  const handleClose = useCallback(
    (
      event: SyntheticEvent,
      reason: Parameters<NonNullable<typeof onClose>>[1]
    ) => {
      if (!isControlled) {
        setUncontrolledOpen(false);
      }
      onClose?.(event, reason);
    },
    [isControlled, onClose]
  );

  const overlay = useOverlayRegistration({
    open: isOpen,
    kind: "popover",
    dismissOnEscape: !isControlled || Boolean(onClose),
    onDismiss: () => {
      if (!isControlled) {
        setUncontrolledOpen(false);
      }
      onClose?.(createSyntheticEvent(), "escape");
    }
  });
  const fallbackZIndex =
    parentLayer === undefined ? undefined : parentLayer + 1;
  const effectiveZIndex = overlay.zIndex ?? fallbackZIndex;
  const callerPopper = slotProps?.popper;
  const callerPopperObject =
    typeof callerPopper === "object" && callerPopper !== null
      ? callerPopper
      : undefined;
  const popperStyle =
    effectiveZIndex !== undefined
      ? { ...callerPopperObject?.style, zIndex: effectiveZIndex }
      : callerPopperObject?.style;

  const dense = useFieldDensity() === "compact";
  const effectiveSize = compact || dense ? "small" : size;
  const showLabel = Boolean(label) && !hideLabel;

  const defaultRenderInput: MuiAutocompleteProps<
    T,
    Multiple,
    false,
    FreeSolo
  >["renderInput"] = (params) => (
    <TextField
      {...params}
      inputProps={
        !showLabel && label
          ? { ...params.inputProps, "aria-label": label }
          : params.inputProps
      }
      placeholder={placeholder}
      size={effectiveSize}
      error={error}
      helperText={helperText}
      sx={{
        "& .MuiInputBase-input": dense
          ? TYPOGRAPHY.sans.label
          : { fontSize: theme.fontSizeNormal || "15px" },
        ...(dense && {
          "&& .MuiInputBase-root": {
            minHeight: `${CONTROL.height.sm}px`,
            py: 0,
            pl: 0,
            backgroundColor: theme.vars.palette.background.default
          },
          "&& .MuiAutocomplete-input": { pl: SPACING.md },
          "& .MuiOutlinedInput-notchedOutline": {
            borderColor: theme.vars.palette.c_overlay,
            borderRadius: BORDER_RADIUS.sm
          }
        }),
        "& .MuiInputBase-input::placeholder": {
          opacity: 0.6
        }
      }}
    />
  );

  return (
    <Box
      className={className}
      style={style}
      sx={[{ display: "block" }, ...(Array.isArray(sx) ? sx : [sx])]}
    >
      {showLabel && (
        <Label htmlFor={fieldId} error={error}>
          {label}
        </Label>
      )}
      <MuiAutocomplete
        id={fieldId}
        size={effectiveSize}
        renderInput={renderInput || defaultRenderInput}
        {...restProps}
        open={isControlled ? openProp : uncontrolledOpen}
        onOpen={handleOpen}
        onClose={handleClose}
        slotProps={{
          ...slotProps,
          popper: {
            ...callerPopperObject,
            container: callerPopperObject?.container ?? portalContainer,
            style: popperStyle
          }
        }}
      />
    </Box>
  );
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
    renderInput,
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
    sx,
    className,
    style,
    id,
    classes,
    slotProps,
    onFocus,
    onBlur,
    onKeyDown
  } = allProps;

  const needsMuiFallback =
    sx !== undefined ||
    hasEmotionClassName(className) ||
    renderInput !== undefined ||
    classes !== undefined ||
    slotProps?.paper !== undefined ||
    slotProps?.listbox !== undefined ||
    slotProps?.popper !== undefined ||
    slotProps?.chip !== undefined;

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
  const portalContainer = useMemo<
    HTMLElement | React.RefObject<HTMLElement | null> | undefined
  >(() => {
    if (typeof portalTarget === "function") {
      return {
        get current() {
          return portalTarget();
        }
      };
    }
    return portalTarget;
  }, [portalTarget]);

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
    (
      event: SyntheticEvent,
      reason: Parameters<NonNullable<typeof onClose>>[1]
    ) => {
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
    open: !needsMuiFallback && isOpen,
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
      reason: "input" | "reset" | "clear"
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
      reason: "selectOption" | "removeOption" | "createOption" | "clear" | "blur"
    ) => {
      if (!isValueControlled) {
        setUncontrolledValue(nextValue);
      }
      onChange?.(
        event,
        nextValue as Parameters<NonNullable<typeof onChange>>[1],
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
      if (autoSelect && isFreeSolo && !isMultiple) {
        const trimmed = currentInputValue;
        const currentLabel =
          currentValue != null ? resolveLabel(currentValue as T | string) : "";
        if (trimmed !== currentLabel) {
          commitValue(event, trimmed, "blur");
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

  if (needsMuiFallback) {
    return <AutocompleteMuiFallback {...allProps} />;
  }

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
        { ...optionProps, ...dataAttrs } as Parameters<
          NonNullable<typeof renderOption>
        >[0],
        option,
        {
          selected,
          index,
          inputValue: currentInputValue
        } as Parameters<NonNullable<typeof renderOption>>[2],
        allProps as unknown as Parameters<NonNullable<typeof renderOption>>[3]
      );
    }

    const { key, ...liRest } = optionProps;
    return (
      <li key={key} {...liRest} {...dataAttrs}>
        {resolveLabel(option)}
      </li>
    );
  };

  const zIndexStyle =
    effectiveZIndex !== undefined ? { zIndex: effectiveZIndex } : undefined;

  return (
    <div
      data-nt-ui="base"
      data-nt-part="root"
      className={cn(
        "nt-autocomplete",
        fullWidth && "nt-autocomplete--full-width",
        className
      )}
      style={style}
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
          disabled && "nt-autocomplete-field--disabled"
        )}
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
                  className: "nt-autocomplete-tag",
                  disabled,
                  "data-tag-index": index,
                  tabIndex: -1,
                  onDelete: (e: unknown) =>
                    removeSelectedTag(
                      (e as SyntheticEvent) ?? createSyntheticEvent(),
                      index
                    )
                }),
                allProps as unknown as Parameters<
                  NonNullable<typeof renderTags>
                >[2]
              )
            : selectedValues.map((item, index) => (
                <Chip
                  key={`${resolveLabel(item)}-${index}`}
                  compact
                  variant="filled"
                  label={resolveLabel(item)}
                  disabled={disabled}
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
            className="nt-autocomplete-positioner"
            style={zIndexStyle}
            onKeyDown={overlay.onKeyDown}
          >
            <BasePopover.Popup
              initialFocus={false}
              finalFocus={false}
              data-nt-part="popup"
              className="nt-autocomplete-popup"
              style={POPUP_ANCHOR_VARS}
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
                  id={listboxId}
                  role="listbox"
                  data-nt-part="list"
                  aria-multiselectable={isMultiple ? "true" : undefined}
                  className="nt-autocomplete-listbox"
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
