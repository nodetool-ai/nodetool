/**
 * SelectField Component
 *
 * Semantic select control built on `@base-ui/react/select`, wired into
 * `OverlayStackProvider` and `PortalContainerProvider`. Styled via
 * `@layer nt.components` rules in `styles/selectControls.css`.
 */

import React, { memo, useCallback, useId, useMemo, useState } from "react";
import { Select, type SelectRoot } from "@base-ui/react/select";
import { ArrowDropDownIcon } from "../icons.js";
import { joinClassNames, type CssVarStyle } from "./Box.js";
import { Label } from "./Label.js";
import { useFormFieldContext } from "./formFieldContext.js";
import { useFieldDensity } from "./fieldDensity.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { useOverlayLayer } from "./OverlayLayer.js";

export interface SelectOption {
  /** Option value */
  value: string | number;
  /** Display label */
  label: string;
  /** Keeps an unavailable choice visible without allowing selection. */
  disabled?: boolean;
}

export interface SelectOptionGroup {
  /** Group heading label */
  label: string;
  /** Options in this group */
  options: readonly SelectOption[];
}

export interface SelectFieldProps {
  /** Label text */
  label: string;
  /** Current value */
  value: string | number;
  /** Change handler */
  onChange: (value: string) => void;
  /** Available options */
  options?: readonly SelectOption[];
  /** Optional grouped options rendered as named sections */
  groups?: readonly SelectOptionGroup[];
  /** Placeholder shown when `value` matches no option */
  placeholder?: string;
  /** Message rendered inside the popup when no options are available */
  emptyText?: string;
  /** Optional custom renderer for the displayed value */
  renderValue?: (value: string | number) => React.ReactNode;
  /** Optional description text shown below */
  description?: string;
  /** Optional helper text shown below (alias when `description` is omitted) */
  helperText?: React.ReactNode;
  /** Error state (boolean or error message shown below the control) */
  error?: boolean | string;
  /** Whether the control fills its container width (default true) */
  fullWidth?: boolean;
  /** Whether the select is disabled */
  disabled?: boolean;
  /** HTML id */
  id?: string;
  /** Size variant */
  size?: "small" | "medium";
  /**
   * `inspector` forces the compact field look. Without it, the field follows
   * the surrounding `FieldDensityContext`.
   */
  appearance?: "default" | "inspector";
  /** Visual variant. `filled` is not part of the token-height contract. */
  variant?: "standard" | "outlined";
  /** Additional class name for the root element */
  className?: string;
  /** Optional inline styles for the root element */
  style?: React.CSSProperties;
  /** Hide the label entirely (nothing rendered; the control keeps an aria-label) */
  hideLabel?: boolean;
  open?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
}

const EMPTY_OPTIONS: readonly SelectOption[] = [];

const POPUP_ANCHOR_VARS: CssVarStyle = {
  "--nt-select-anchor-width": "var(--anchor-width)",
  "--nt-select-available-height": "var(--available-height)"
};

const isSelectValueEqual = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (a != null &&
    b != null &&
    typeof a !== "object" &&
    typeof b !== "object" &&
    String(a) === String(b));

/**
 * SelectField - A themed select field with label and optional description.
 */
const SelectFieldInternal = React.forwardRef<HTMLDivElement, SelectFieldProps>(
  function SelectFieldInternal(
    {
      label,
      value,
      onChange,
      options = EMPTY_OPTIONS,
      groups,
      placeholder,
      emptyText,
      renderValue,
      description,
      helperText,
      error,
      fullWidth = true,
      disabled = false,
      id,
      size = "medium",
      appearance = "default",
      variant = "outlined",
      className,
      style,
      hideLabel = false,
      open,
      onOpen,
      onClose
    },
    ref
  ) {
    const formField = useFormFieldContext();
    const autoId = useId();
    const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
    const isControlled = open !== undefined;
    const isOpen = isControlled ? Boolean(open) : uncontrolledOpen;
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

    const dismissOnEscape = !isControlled || Boolean(onClose);

    const handleClose = useCallback(() => {
      if (!isControlled) {
        setUncontrolledOpen(false);
      }
      onClose?.();
    }, [isControlled, onClose]);

    const overlay = useOverlayRegistration({
      open: isOpen,
      kind: "menu",
      dismissOnEscape,
      onDismiss: handleClose
    });
    const fallbackZIndex =
      parentLayer === undefined ? undefined : parentLayer + 1;
    const effectiveZIndex = overlay.zIndex ?? fallbackZIndex;

    const handleOpenChange = useCallback(
      (nextOpen: boolean, eventDetails: SelectRoot.OpenChangeEventDetails) => {
        if (
          !nextOpen &&
          eventDetails.reason === "escape-key" &&
          overlay.managed
        ) {
          if (!overlay.isTopmost || !dismissOnEscape) {
            eventDetails.cancel();
            eventDetails.allowPropagation();
            return;
          }
          (
            eventDetails.event as KeyboardEvent | undefined
          )?.stopImmediatePropagation?.();
        }
        if (nextOpen) {
          if (!isControlled) {
            setUncontrolledOpen(true);
          }
          onOpen?.();
        } else {
          if (!isControlled) {
            setUncontrolledOpen(false);
          }
          onClose?.();
        }
      },
      [
        dismissOnEscape,
        isControlled,
        onClose,
        onOpen,
        overlay.isTopmost,
        overlay.managed
      ]
    );

    const handleOpenChangeComplete = useCallback(
      (nextOpen: boolean) => {
        if (!nextOpen) {
          overlay.onExited();
        }
      },
      [overlay]
    );

    const handleValueChange = useCallback(
      (nextValue: unknown) => {
        onChange(nextValue == null ? "" : String(nextValue));
      },
      [onChange]
    );

    const handleTriggerMouseDown = useCallback(
      (
        event: React.MouseEvent<HTMLButtonElement> & {
          preventBaseUIHandler?: () => void;
        }
      ) => {
        if (disabled || isOpen || event.button !== 0) {
          return;
        }
        event.preventBaseUIHandler?.();
        if (!isControlled) {
          setUncontrolledOpen(true);
        }
        onOpen?.();
      },
      [disabled, isControlled, isOpen, onOpen]
    );

    const handleItemClick = useCallback((event: React.MouseEvent) => {
      // jsdom `fireEvent.click` dispatches a MouseEvent without `pointerType`
      // and without a preceding `pointerdown`. Mark it as a virtual click so
      // Base UI's SelectItem commits the selection the same way real browsers'
      // synthetic PointerEvent clicks do.
      if (
        event.nativeEvent.detail === 0 &&
        !("pointerType" in event.nativeEvent)
      ) {
        Object.defineProperty(event.nativeEvent, "pointerType", {
          value: "",
          configurable: true
        });
      }
    }, []);

    // Flatten options + groups for label lookup and Base UI `items` metadata.
    const allOptions = useMemo<readonly SelectOption[]>(() => {
      if (!groups || groups.length === 0) {
        return options;
      }
      const combined: SelectOption[] = [...options];
      for (const group of groups) {
        combined.push(...group.options);
      }
      return combined;
    }, [options, groups]);

    const baseItems = useMemo(
      () => allOptions.map((opt) => ({ value: opt.value, label: opt.label })),
      [allOptions]
    );

    const selectedOption = useMemo(
      () =>
        allOptions.find((opt) => opt.value === value) ??
        allOptions.find((opt) => isSelectValueEqual(opt.value, value)),
      [allOptions, value]
    );

    // Inside a FormField the context id wins (even over a caller `id`) so the
    // `${controlId}-label` convention stays aligned with FormField.
    const selectId = formField ? formField.controlId : (id ?? autoId);
    const labelId = `${selectId}-label`;
    const suppressed = Boolean(formField?.labeled);
    const showLabel = !suppressed && Boolean(label) && !hideLabel;
    const hasError = Boolean(error);
    const messageText =
      typeof error === "string" && error.length > 0
        ? error
        : (description ?? helperText);
    const messageId = messageText ? `${selectId}-description` : undefined;

    const density = useFieldDensity();
    const compact = appearance === "inspector" || density === "compact";

    const displayContent = useMemo(() => {
      if (renderValue) {
        return renderValue(value);
      }
      if (selectedOption) {
        return selectedOption.label;
      }
      if (placeholder) {
        return <span className="nt-select-placeholder">{placeholder}</span>;
      }
      return null;
    }, [placeholder, renderValue, selectedOption, value]);

    const rootClassName = joinClassNames(
      "nt-select-field",
      fullWidth && "nt-select-field--full-width",
      className
    );

    const triggerClassName = joinClassNames(
      "nt-select-trigger",
      size === "small" && "nt-select-trigger--size-small",
      compact && "nt-select-trigger--compact",
      variant === "standard" && "nt-select-trigger--standard",
      hasError && "nt-select-trigger--error"
    );

    const zIndexStyle =
      effectiveZIndex !== undefined ? { zIndex: effectiveZIndex } : undefined;

    return (
      <div
        ref={ref}
        className={rootClassName}
        style={style}
        data-nt-part="root"
      >
        {showLabel && (
          <Label id={labelId} disabled={disabled} error={hasError}>
            {label}
          </Label>
        )}
        <Select.Root
          value={value}
          onValueChange={handleValueChange}
          open={isOpen}
          onOpenChange={handleOpenChange}
          onOpenChangeComplete={handleOpenChangeComplete}
          disabled={disabled}
          items={baseItems}
          isItemEqualToValue={isSelectValueEqual}
        >
          <Select.Trigger
            id={formField ? undefined : selectId}
            className={triggerClassName}
            data-nt-part="trigger"
            data-nt-variant={variant}
            data-nt-size={size}
            data-nt-density={compact ? "compact" : "normal"}
            aria-labelledby={showLabel || formField ? labelId : undefined}
            aria-label={!showLabel && !formField && label ? label : undefined}
            aria-describedby={messageId}
            aria-disabled={disabled ? "true" : undefined}
            aria-invalid={hasError ? "true" : undefined}
            onMouseDown={handleTriggerMouseDown}
          >
            <Select.Value className="nt-select-value" data-nt-part="value">
              {() => displayContent}
            </Select.Value>
            <Select.Icon className="nt-select-icon" data-nt-part="icon">
              <ArrowDropDownIcon size="inherit" />
            </Select.Icon>
          </Select.Trigger>
          <Select.Portal container={portalContainer}>
            <Select.Backdrop
              className="nt-select-backdrop"
              style={zIndexStyle}
            />
            <Select.Positioner
              className="nt-select-positioner"
              alignItemWithTrigger={false}
              side="bottom"
              align="start"
              sideOffset={4}
              style={zIndexStyle}
              onKeyDown={overlay.onKeyDown}
            >
              <Select.Popup
                className="nt-select-popup"
                data-nt-part="popup"
                style={POPUP_ANCHOR_VARS}
              >
                <Select.List className="nt-select-list" data-nt-part="list">
                  {options.map((option) => (
                    <Select.Item
                      key={String(option.value)}
                      value={option.value}
                      label={option.label}
                      disabled={option.disabled}
                      className="nt-select-item"
                      data-nt-part="option"
                      onClick={handleItemClick}
                    >
                      <Select.ItemText className="nt-select-item-text">
                        {option.label}
                      </Select.ItemText>
                    </Select.Item>
                  ))}
                  {groups?.map((group) => (
                    <Select.Group
                      key={group.label}
                      className="nt-select-group"
                      data-nt-part="group"
                    >
                      <Select.GroupLabel className="nt-select-group-label">
                        {group.label}
                      </Select.GroupLabel>
                      {group.options.map((option) => (
                        <Select.Item
                          key={String(option.value)}
                          value={option.value}
                          label={option.label}
                          disabled={option.disabled}
                          className="nt-select-item"
                          data-nt-part="option"
                          onClick={handleItemClick}
                        >
                          <Select.ItemText className="nt-select-item-text">
                            {option.label}
                          </Select.ItemText>
                        </Select.Item>
                      ))}
                    </Select.Group>
                  ))}
                  {allOptions.length === 0 && emptyText ? (
                    <div className="nt-select-empty" role="presentation">
                      {emptyText}
                    </div>
                  ) : null}
                </Select.List>
              </Select.Popup>
            </Select.Positioner>
          </Select.Portal>
        </Select.Root>
        {messageText && (
          <p
            id={messageId}
            className={joinClassNames(
              "nt-select-description",
              hasError && "nt-select-description--error"
            )}
            data-nt-part="helper"
          >
            {messageText}
          </p>
        )}
      </div>
    );
  }
);

export const SelectField = memo(SelectFieldInternal);
SelectField.displayName = "SelectField";
