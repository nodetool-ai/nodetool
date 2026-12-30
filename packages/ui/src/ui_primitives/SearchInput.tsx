import React, { useCallback, useRef, useState, memo, forwardRef } from "react";
import { useTranslation } from "react-i18next";
import type { SxProps, Theme } from "@mui/material/styles";
import {
  IconButton as MuiIconButton,
  InputAdornment as MuiInputAdornment,
  TextField as MuiTextField
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Box, hasEmotionClassName } from "./Box.js";
import { CONTROL, MOTION, sxEntries } from "./tokens.js";
import { SPACING, getSpacingPx } from "./spacing.js";
import { useFieldDensity } from "./fieldDensity.js";
import { Tooltip } from "./Tooltip.js";
import { LoadingSpinner } from "./LoadingSpinner.js";
import { ClearIcon, SearchIcon } from "../icons.js";
import type { InputHTMLAttributes, ReactNode } from "react";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { isImeComposing } from "../utils/ime.js";
import { cn } from "../editor_ui/editorUtils.js";

export interface SearchInputProps {
  /** Current search value */
  value: string;
  /** Callback when value changes */
  onChange: (value: string) => void;
  /** Placeholder text */
  placeholder?: string;
  /** Accessible name. Defaults to the placeholder, which is the only visible
   * hint these fields carry — without it the input is announced unnamed. */
  ariaLabel?: string;
  /** Whether to show clear button */
  showClear?: boolean;
  /** Size variant */
  size?: "small" | "medium";
  /** Whether the input is disabled */
  disabled?: boolean;
  /** Auto-focus on mount. Ignored on touch devices, where it would raise the
   * virtual keyboard over the panel that just opened. */
  autoFocus?: boolean;
  /** Whether the host permits focusing a search field on open. */
  autoFocusEnabled?: boolean;
  /** Debounce delay in ms (0 = no debounce) */
  debounceMs?: number;
  /** Callback when Enter is pressed */
  onSubmit?: (value: string) => void;
  /** Callback when clear button is clicked */
  onClear?: () => void;
  /** Additional className */
  className?: string;
  /** Full width */
  fullWidth?: boolean;
  /** Tooltip for clear button. A string also names the button for assistive
   * tech. A node (for example a keyboard hint) falls back to "Clear search". */
  clearTooltip?: ReactNode;
  /** Replaces the leading search icon, e.g. with a mode toggle button. */
  startAdornment?: ReactNode;
  /** Shows a spinner in place of the clear button while a search runs. */
  loading?: boolean;
  /** Key handler that runs before the built-in Enter and Escape handling.
   * Calling `preventDefault()` skips the built-in handling for that key. */
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  /** Escape clears a non-empty query and stops propagation (default). Pass
   * false when a host such as a menu owns Escape. */
  escapeClears?: boolean;
  /** Extra attributes for the native input, such as `id`, `role` or
   * `data-testid`. */
  inputProps?: InputHTMLAttributes<HTMLInputElement> & {
    "data-testid"?: string;
  };
  /** Shown at the end while the field is empty, e.g. a keyboard shortcut
   * hint. Replaced by the clear button once there is a value. */
  endHint?: ReactNode;
  /** `data-testid` for the clear button. */
  clearTestId?: string;
  /** Tooltip placement */
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  /** Additional sx applied to the underlying TextField root. */
  sx?: SxProps<Theme>;
}

interface SearchInputMuiFallbackProps {
  localValue: string;
  handleChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  handleClear: () => void;
  setInputRef: (node: HTMLInputElement | null) => void;
  placeholderText: string;
  ariaLabel: string;
  clearLabel: string;
  clearTooltipText: ReactNode;
  tooltipPlacement: "top" | "bottom" | "left" | "right";
  size: "small" | "medium";
  dense: boolean;
  disabled: boolean;
  autoFocus: boolean;
  fullWidth: boolean;
  showClear: boolean;
  loading: boolean;
  startAdornment?: ReactNode;
  endHint?: ReactNode;
  clearTestId?: string;
  inputProps?: SearchInputProps["inputProps"];
  className?: string;
  sx?: SxProps<Theme>;
}

function SearchInputMuiFallback({
  localValue,
  handleChange,
  handleKeyDown,
  handleClear,
  setInputRef,
  placeholderText,
  ariaLabel,
  clearLabel,
  clearTooltipText,
  tooltipPlacement,
  size,
  dense,
  disabled,
  autoFocus,
  fullWidth,
  showClear,
  loading,
  startAdornment,
  endHint,
  clearTestId,
  inputProps,
  className,
  sx
}: SearchInputMuiFallbackProps) {
  const theme = useTheme();
  return (
    <Box
      className={cn("search-input-wrapper nodrag", className)}
      sx={{
        "& .search-input .MuiInputBase-root": {
          borderRadius: CONTROL.radius,
          backgroundColor: theme.vars.palette.Paper.overlay,
          transition: MOTION.all,
          minHeight: `${CONTROL.height.lg}px`,
          "&.MuiInputBase-sizeSmall": {
            minHeight: `${CONTROL.height.sm}px`
          },
          "&:hover": {
            backgroundColor: theme.vars.palette.action.selected
          },
          "&.Mui-focused": {
            backgroundColor: theme.vars.palette.action.selected,
            boxShadow: `0 0 0 2px color-mix(in srgb, ${theme.vars.palette.primary.main} 25%, transparent)`
          }
        },
        "& .search-input .MuiOutlinedInput-input": {
          paddingTop: 0,
          paddingBottom: 0
        },
        "& .search-input .MuiInputBase-input": {
          fontSize: dense ? "var(--fontSizeSmall)" : "var(--fontSizeNormal)"
        },
        "& .search-input .MuiInputBase-input::placeholder": {
          opacity: 0.6
        },
        "& .search-input .MuiOutlinedInput-notchedOutline": {
          borderColor: theme.vars.palette.divider,
          transition: MOTION.border
        },
        "& .search-input:hover .MuiOutlinedInput-notchedOutline": {
          borderColor: theme.vars.palette.text.disabled
        },
        "& .search-input .Mui-focused .MuiOutlinedInput-notchedOutline": {
          borderColor: theme.vars.palette.primary.main
        },
        "& .search-icon": {
          color: theme.vars.palette.text.disabled
        },
        "& .clear-button": {
          padding: getSpacingPx(SPACING.xs),
          color: theme.vars.palette.text.disabled,
          transition: `color ${MOTION.normal}`,
          "&:hover": {
            color: theme.vars.palette.text.primary,
            backgroundColor: "transparent"
          }
        }
      }}
    >
      <MuiTextField
        className="search-input"
        value={localValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholderText}
        size={size}
        disabled={disabled}
        autoFocus={autoFocus}
        fullWidth={fullWidth}
        sx={sx ? [...sxEntries(sx)] : undefined}
        inputRef={setInputRef}
        slotProps={{
          htmlInput: { "aria-label": ariaLabel, ...inputProps },
          input: {
            startAdornment: (
              <MuiInputAdornment position="start">
                {startAdornment ?? (
                  <SearchIcon className="search-icon" size="sm" />
                )}
              </MuiInputAdornment>
            ),
            endAdornment: loading ? (
              <MuiInputAdornment position="end">
                <LoadingSpinner size="small" />
              </MuiInputAdornment>
            ) : showClear && localValue ? (
              <MuiInputAdornment position="end">
                <Tooltip
                  title={clearTooltipText}
                  enterDelay={TOOLTIP_ENTER_DELAY}
                  placement={tooltipPlacement}
                >
                  <MuiIconButton
                    className="clear-button"
                    aria-label={clearLabel}
                    data-testid={clearTestId}
                    onClick={handleClear}
                    size="small"
                  >
                    <ClearIcon size="sm" />
                  </MuiIconButton>
                </Tooltip>
              </MuiInputAdornment>
            ) : endHint ? (
              <MuiInputAdornment position="end">{endHint}</MuiInputAdornment>
            ) : null
          }
        }}
      />
    </Box>
  );
}

export const SearchInput = memo(
  forwardRef<HTMLInputElement, SearchInputProps>(
    (
      {
        value,
        onChange,
        placeholder,
        ariaLabel,
        showClear = true,
        size = "small",
        disabled = false,
        autoFocusEnabled = true,
        autoFocus = false,
        debounceMs = 0,
        onSubmit,
        onClear,
        className,
        fullWidth = false,
        clearTooltip,
        tooltipPlacement = "top",
        startAdornment,
        loading = false,
        onKeyDown,
        escapeClears = true,
        inputProps,
        endHint,
        clearTestId,
        sx
      },
      ref
    ) => {
      const { t } = useTranslation();
      const placeholderText =
        placeholder ?? t("i18n-next85.uiPrimitives.search");
      const clearTooltipText =
        clearTooltip ?? t("i18n-next85.uiPrimitives.clearSearch");
      const dense = useFieldDensity() === "compact";
      const [localValue, setLocalValue] = useState(value);
      const timeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(
        undefined
      );
      const inputRef = useRef<HTMLInputElement | null>(null);
      const setInputRef = useCallback(
        (node: HTMLInputElement | null) => {
          inputRef.current = node;
          if (typeof ref === "function") {
            ref(node);
          } else if (ref) {
            ref.current = node;
          }
        },
        [ref]
      );

      const handleChange = useCallback(
        (e: React.ChangeEvent<HTMLInputElement>) => {
          const newValue = e.target.value;
          setLocalValue(newValue);

          if (debounceMs > 0) {
            if (timeoutRef.current) {
              clearTimeout(timeoutRef.current);
            }
            timeoutRef.current = setTimeout(() => {
              onChange(newValue);
            }, debounceMs);
          } else {
            onChange(newValue);
          }
        },
        [onChange, debounceMs]
      );

      const handleClear = useCallback(() => {
        // Drop the pending debounced change, or it fires after the clear and puts
        // the query the user just wiped back into the parent.
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
          timeoutRef.current = undefined;
        }
        setLocalValue("");
        onChange("");
        onClear?.();
        // Keep the cursor in the field so typing can continue after a clear.
        inputRef.current?.focus();
      }, [onChange, onClear]);

      const handleKeyDown = useCallback(
        (e: React.KeyboardEvent<HTMLInputElement>) => {
          onKeyDown?.(e);
          if (e.defaultPrevented) {
            return;
          }
          if (e.key === "Enter" && onSubmit && !isImeComposing(e)) {
            onSubmit(localValue);
          }
          if (escapeClears && e.key === "Escape" && localValue) {
            // Escape clears the query first; a second Escape reaches the menu or
            // dialog around us and closes it. One key press must not do both.
            e.stopPropagation();
            handleClear();
          }
        },
        [localValue, onSubmit, handleClear, onKeyDown, escapeClears]
      );

      const clearLabel =
        typeof clearTooltipText === "string"
          ? clearTooltipText
          : t("i18n-next85.uiPrimitives.clearSearch");

      React.useEffect(() => {
        setLocalValue(value);
      }, [value]);

      React.useEffect(() => {
        return () => {
          if (timeoutRef.current) {
            clearTimeout(timeoutRef.current);
          }
        };
      }, []);

      const effectiveAriaLabel = ariaLabel ?? placeholderText;
      const shouldAutoFocus = autoFocus && autoFocusEnabled;

      if (sx !== undefined || hasEmotionClassName(className)) {
        return (
          <SearchInputMuiFallback
            localValue={localValue}
            handleChange={handleChange}
            handleKeyDown={handleKeyDown}
            handleClear={handleClear}
            setInputRef={setInputRef}
            placeholderText={placeholderText}
            ariaLabel={effectiveAriaLabel}
            clearLabel={clearLabel}
            clearTooltipText={clearTooltipText}
            tooltipPlacement={tooltipPlacement}
            size={size}
            dense={dense}
            disabled={disabled}
            autoFocus={shouldAutoFocus}
            fullWidth={fullWidth}
            showClear={showClear}
            loading={loading}
            startAdornment={startAdornment}
            endHint={endHint}
            clearTestId={clearTestId}
            inputProps={inputProps}
            className={className}
            sx={sx}
          />
        );
      }

      const {
        className: inputClassName,
        onChange: _ignoredInputOnChange,
        onKeyDown: _ignoredInputOnKeyDown,
        ...restInputProps
      } = inputProps ?? {};

      return (
        <div
          data-nt-ui="base"
          data-nt-part="root"
          className={cn(
            "nt-search-input-wrapper search-input-wrapper nodrag",
            fullWidth && "nt-search-input-wrapper--full-width",
            className
          )}
        >
          <div
            data-nt-part="field"
            className={cn(
              "nt-search-input search-input",
              size === "small" && "nt-search-input--size-small",
              dense && "nt-search-input--dense",
              disabled && "nt-search-input--disabled"
            )}
          >
            <span className="nt-search-input-adornment nt-search-input-adornment--start">
              {startAdornment ?? (
                <SearchIcon className="nt-search-icon search-icon" size="sm" />
              )}
            </span>
            <input
              ref={setInputRef}
              type="text"
              data-nt-part="input"
              aria-label={effectiveAriaLabel}
              {...restInputProps}
              className={cn("nt-search-input-control", inputClassName)}
              style={{ outline: "none", ...restInputProps.style }}
              value={localValue}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              placeholder={placeholderText}
              disabled={disabled}
              autoFocus={shouldAutoFocus}
            />
            {loading ? (
              <span className="nt-search-input-adornment nt-search-input-adornment--end">
                <LoadingSpinner size="small" />
              </span>
            ) : showClear && localValue ? (
              <span className="nt-search-input-adornment nt-search-input-adornment--end">
                <Tooltip
                  title={clearTooltipText}
                  enterDelay={TOOLTIP_ENTER_DELAY}
                  placement={tooltipPlacement}
                >
                  <button
                    type="button"
                    className="nt-search-clear-button clear-button"
                    aria-label={clearLabel}
                    data-testid={clearTestId}
                    onClick={handleClear}
                    disabled={disabled}
                  >
                    <ClearIcon size="sm" />
                  </button>
                </Tooltip>
              </span>
            ) : endHint ? (
              <span className="nt-search-input-adornment nt-search-input-adornment--end">
                {endHint}
              </span>
            ) : null}
          </div>
        </div>
      );
    }
  )
);

SearchInput.displayName = "SearchInput";

export default SearchInput;
