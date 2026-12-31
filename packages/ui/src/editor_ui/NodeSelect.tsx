/**
 * NodeSelect and NodeMenuItem
 *
 * Editor-density select primitives built on `@base-ui/react/select`, wired
 * into `OverlayStackProvider` and `PortalContainerProvider`, while preserving
 * nodrag behavior and the existing prop surface (`value`, `onChange`,
 * `multiple`, `displayEmpty`, `renderValue`, `MenuProps`).
 */

import React, {
  memo,
  useCallback,
  useId,
  useMemo,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref
} from "react";
import { useTranslation } from "react-i18next";
import { Select, type SelectRoot } from "@base-ui/react/select";
import { ArrowDropDownIcon } from "../icons.js";
import type { CssVarStyle } from "../ui_primitives/Box.js";
import { useOverlayLayer } from "../ui_primitives/OverlayLayer.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { useEditorScope } from "./EditorUiContext.js";
import { editorUiClasses } from "../editorUiClasses.js";
import { editorClassNames, cn } from "./editorUtils.js";

export type NodeSelectChangeEvent<T = unknown> =
  | (Event & { target: { value: T; name: string } })
  | { target: { value: T; name: string } };

export interface NodeSelectMenuProps {
  container?: Element | (() => Element | null) | null;
  anchorOrigin?: {
    vertical?: "top" | "center" | "bottom" | number;
    horizontal?: "left" | "center" | "right" | number;
  };
  PaperProps?: { className?: string; style?: CSSProperties; [key: string]: unknown };
  classes?: { paper?: string; list?: string; [key: string]: string | undefined };
  [key: string]: unknown;
}

export interface NodeSelectProps {
  /** Additional class name for the root element. */
  className?: string;
  style?: CSSProperties;
  /** Value differs from default — shows visual indicator (right border). */
  changed?: boolean;
  /** Validation failed — shows error state. */
  invalid?: boolean;
  error?: boolean;
  /** Density variant. */
  density?: "compact" | "normal";
  /** Placeholder text when no value is selected. */
  placeholder?: string;
  /** Message rendered inside the popup when no items are present. */
  emptyText?: string;
  value?: unknown;
  defaultValue?: unknown;
  onChange?: (event: NodeSelectChangeEvent<unknown>, child: ReactNode) => void;
  multiple?: boolean;
  displayEmpty?: boolean;
  renderValue?: (value: unknown) => ReactNode;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  labelId?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpen?: (event: React.SyntheticEvent) => void;
  onClose?: (event: React.SyntheticEvent) => void;
  MenuProps?: Partial<NodeSelectMenuProps>;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  autoFocus?: boolean;
  tabIndex?: number;
  title?: string;
  onFocus?: React.FocusEventHandler<HTMLElement>;
  onBlur?: React.FocusEventHandler<HTMLElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  onClick?: React.MouseEventHandler<HTMLElement>;
  onMouseDown?: React.MouseEventHandler<HTMLElement>;
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
  /** Legacy compatibility props stripped before DOM. */
  variant?: "standard" | "outlined" | "filled";
  fullWidth?: boolean;
  autoWidth?: boolean;
  native?: boolean;
  disableUnderline?: boolean;
  margin?: "dense" | "none";
  color?: string;
  label?: ReactNode;
  inputProps?: Record<string, unknown>;
  [key: `data-${string}`]: unknown;
  [key: `aria-${string}`]: unknown;
}

const POPUP_ANCHOR_VARS: CssVarStyle = {
  "--nt-select-anchor-width": "var(--anchor-width)",
  "--nt-select-available-height": "var(--available-height)"
};

const isNodeSelectValueEqual = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (a != null &&
    b != null &&
    typeof a !== "object" &&
    typeof b !== "object" &&
    String(a) === String(b));

interface ExtractedOption {
  value: unknown;
  label: ReactNode;
}

function collectOptionsFromChildren(
  children: ReactNode,
  out: ExtractedOption[]
): void {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) {
      return;
    }
    const element = child as ReactElement<{
      value?: unknown;
      children?: ReactNode;
    }>;
    if (element.type === React.Fragment) {
      collectOptionsFromChildren(element.props.children, out);
      return;
    }
    if ("value" in element.props && element.props.value !== undefined) {
      out.push({
        value: element.props.value,
        label: element.props.children
      });
    }
  });
}

function mapAnchorOriginToSideAlign(
  anchorOrigin?: {
    vertical?: "top" | "center" | "bottom" | number;
    horizontal?: "left" | "center" | "right" | number;
  }
): {
  side: "top" | "bottom";
  align: "start" | "center" | "end";
} {
  const side = anchorOrigin?.vertical === "top" ? "top" : "bottom";
  const align =
    anchorOrigin?.horizontal === "right"
      ? "end"
      : anchorOrigin?.horizontal === "center"
        ? "center"
        : "start";
  return { side, align };
}

/**
 * A styled Select for use in node properties and editor UI.
 * Applies editor tokens for consistent styling and maintains nodrag behavior.
 */
export function NodeSelect({
  className,
  style,
  MenuProps,
  changed,
  invalid,
  error,
  density = "compact",
  children,
  ref,
  value,
  defaultValue,
  onChange,
  multiple = false,
  displayEmpty = false,
  renderValue,
  disabled = false,
  readOnly = false,
  required = false,
  name,
  id,
  labelId,
  open,
  defaultOpen,
  onOpen,
  onClose,
  placeholder,
  emptyText,
  "aria-label": ariaLabelProp,
  "aria-labelledby": ariaLabelledByProp,
  variant: _variant,
  native: _native,
  autoWidth: _autoWidth,
  inputProps: _inputProps,
  disableUnderline: _disableUnderline,
  margin: _margin,
  color: _color,
  fullWidth: _fullWidth,
  label: _label,
  autoFocus,
  tabIndex,
  onFocus,
  onBlur,
  onKeyDown,
  onClick,
  onMouseDown,
  title,
  ...restProps
}: NodeSelectProps) {
  const { t } = useTranslation();
  const scope = useEditorScope();
  const scopeClass =
    scope === "inspector"
      ? editorUiClasses.scopeInspector
      : editorUiClasses.scopeNode;

  const [uncontrolledOpen, setUncontrolledOpen] = useState(Boolean(defaultOpen));
  const isControlled = open !== undefined;
  const isOpen = isControlled ? Boolean(open) : uncontrolledOpen;
  const parentLayer = useOverlayLayer();
  const defaultPortalTarget = usePortalContainerTarget();
  const menuContainer = MenuProps?.container;

  const portalContainer = useMemo<
    HTMLElement | React.RefObject<HTMLElement | null> | undefined
  >(() => {
    const resolvedTarget = menuContainer ?? defaultPortalTarget;
    if (typeof resolvedTarget === "function") {
      return {
        get current() {
          return resolvedTarget() as HTMLElement | null;
        }
      };
    }
    return (resolvedTarget as HTMLElement | null | undefined) ?? undefined;
  }, [menuContainer, defaultPortalTarget]);

  const dismissOnEscape = !isControlled || Boolean(onClose);

  const handleClose = useCallback(() => {
    if (!isControlled) {
      setUncontrolledOpen(false);
    }
    onClose?.({} as React.SyntheticEvent);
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
      if (!nextOpen && eventDetails.reason === "escape-key" && overlay.managed) {
        if (!overlay.isTopmost || !dismissOnEscape) {
          eventDetails.cancel();
          eventDetails.allowPropagation();
          return;
        }
        (eventDetails.event as KeyboardEvent | undefined)?.stopImmediatePropagation?.();
      }
      if (nextOpen) {
        if (!isControlled) {
          setUncontrolledOpen(true);
        }
        onOpen?.(eventDetails.event as unknown as React.SyntheticEvent);
      } else {
        if (!isControlled) {
          setUncontrolledOpen(false);
        }
        onClose?.(eventDetails.event as unknown as React.SyntheticEvent);
      }
    },
    [dismissOnEscape, isControlled, onClose, onOpen, overlay.isTopmost, overlay.managed]
  );

  const handleOpenChangeComplete = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        overlay.onExited();
      }
    },
    [overlay]
  );

  const extractedOptions = useMemo(() => {
    const out: ExtractedOption[] = [];
    collectOptionsFromChildren(children, out);
    return out;
  }, [children]);

  const baseItems = useMemo(
    () =>
      extractedOptions.map((opt) => ({
        value: opt.value,
        label: opt.label
      })),
    [extractedOptions]
  );

  const handleValueChange = useCallback(
    (nextValue: unknown) => {
      if (!onChange) {
        return;
      }
      const normalized = multiple
        ? Array.isArray(nextValue)
          ? nextValue
          : []
        : nextValue ?? "";
      const syntheticEvent: NodeSelectChangeEvent<unknown> = {
        target: {
          value: normalized,
          name: name ?? ""
        }
      };
      onChange(syntheticEvent, null);
    },
    [multiple, name, onChange]
  );

  const handleTriggerMouseDown = useCallback(
    (
      event: React.MouseEvent<HTMLButtonElement> & {
        preventBaseUIHandler?: () => void;
      }
    ) => {
      (onMouseDown as React.MouseEventHandler<HTMLButtonElement> | undefined)?.(
        event
      );
      if (event.defaultPrevented || disabled || isOpen || event.button !== 0) {
        return;
      }
      event.preventBaseUIHandler?.();
      if (!isControlled) {
        setUncontrolledOpen(true);
      }
      onOpen?.(event);
    },
    [disabled, isControlled, isOpen, onMouseDown, onOpen]
  );

  const resolveDisplayContent = useCallback(
    (currentValue: unknown): ReactNode => {
      if (renderValue) {
        return renderValue(currentValue);
      }
      if (multiple) {
        const values = Array.isArray(currentValue) ? currentValue : [];
        if (values.length === 0) {
          return placeholder ? (
            <span className="nt-select-placeholder">{placeholder}</span>
          ) : null;
        }
        return values
          .map((item) => {
            const match =
              extractedOptions.find((opt) => opt.value === item) ??
              extractedOptions.find((opt) =>
                isNodeSelectValueEqual(opt.value, item)
              );
            return match ? match.label : String(item);
          })
          .map((part, idx) => (
            <React.Fragment key={idx}>
              {idx > 0 ? ", " : null}
              {part}
            </React.Fragment>
          ));
      }

      if (currentValue === "" && !displayEmpty) {
        const emptyOption = extractedOptions.find((opt) => opt.value === "");
        if (!emptyOption) {
          return placeholder ? (
            <span className="nt-select-placeholder">{placeholder}</span>
          ) : null;
        }
      }

      const match =
        extractedOptions.find((opt) => opt.value === currentValue) ??
        extractedOptions.find((opt) =>
          isNodeSelectValueEqual(opt.value, currentValue)
        );
      if (match) {
        return match.label;
      }
      if (placeholder) {
        return <span className="nt-select-placeholder">{placeholder}</span>;
      }
      return null;
    },
    [displayEmpty, extractedOptions, multiple, placeholder, renderValue]
  );

  const hasError = Boolean(invalid || error);
  const effectiveAriaLabel =
    ariaLabelProp ?? t("i18n-next60.editorUi.select.selectOption");
  const effectiveAriaLabelledBy = ariaLabelledByProp ?? labelId;
  const triggerId = id && id !== effectiveAriaLabelledBy ? id : undefined;

  const { side, align } = mapAnchorOriginToSideAlign(MenuProps?.anchorOrigin);
  const paperExtraClass = MenuProps?.PaperProps?.className;
  const popupClassName = cn(
    "nt-select-popup",
    editorClassNames.nodrag,
    editorUiClasses.menuPaper,
    MenuProps?.classes?.paper,
    paperExtraClass
  );
  const listClassName = cn(
    "nt-select-list",
    editorUiClasses.menuList,
    MenuProps?.classes?.list
  );

  const zIndexStyle =
    effectiveZIndex !== undefined ? { zIndex: effectiveZIndex } : undefined;

  // Extract safe data-* / aria-* attributes from restProps.
  const triggerExtraProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(restProps)) {
    if (k.startsWith("data-") || k.startsWith("aria-")) {
      triggerExtraProps[k] = v;
    }
  }

  const normalizedValue =
    value !== undefined
      ? multiple
        ? Array.isArray(value)
          ? value
          : []
        : value
      : undefined;
  const normalizedDefaultValue =
    defaultValue !== undefined
      ? multiple
        ? Array.isArray(defaultValue)
          ? defaultValue
          : []
        : defaultValue
      : undefined;

  const rootClassName = cn(
    "nt-node-select",
    editorClassNames.nodrag,
    className
  );
  const triggerClassName = cn(
    "nt-node-select-trigger",
    density === "normal"
      ? "nt-node-select-trigger--normal"
      : "nt-node-select-trigger--compact",
    hasError && "nt-node-select-trigger--invalid",
    changed && "nt-node-select-trigger--changed",
    editorClassNames.nodrag,
    editorUiClasses.control,
    scopeClass
  );

  return (
    <div
      ref={ref}
      className={rootClassName}
      style={style}
      data-nt-part="root"
    >
      <Select.Root
        value={normalizedValue}
        defaultValue={normalizedDefaultValue}
        onValueChange={handleValueChange}
        open={isOpen}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
        multiple={multiple}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        name={name || undefined}
        items={baseItems}
        isItemEqualToValue={isNodeSelectValueEqual}
      >
        <Select.Trigger
          id={triggerId}
          className={triggerClassName}
          data-nt-part="trigger"
          data-nt-density={density}
          aria-label={effectiveAriaLabel}
          aria-labelledby={effectiveAriaLabelledBy}
          aria-disabled={disabled ? "true" : undefined}
          aria-invalid={hasError ? "true" : undefined}
          autoFocus={autoFocus}
          tabIndex={tabIndex}
          title={title}
          onFocus={onFocus as React.FocusEventHandler<HTMLButtonElement> | undefined}
          onBlur={onBlur as React.FocusEventHandler<HTMLButtonElement> | undefined}
          onKeyDown={onKeyDown as React.KeyboardEventHandler<HTMLButtonElement> | undefined}
          onClick={onClick as React.MouseEventHandler<HTMLButtonElement> | undefined}
          onMouseDown={handleTriggerMouseDown}
          {...triggerExtraProps}
        >
          <Select.Value className="nt-select-value" data-nt-part="value">
            {(currentVal) => resolveDisplayContent(currentVal)}
          </Select.Value>
          <Select.Icon className="nt-node-select-icon" data-nt-part="icon">
            <ArrowDropDownIcon size="inherit" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal container={portalContainer}>
          <Select.Backdrop className="nt-select-backdrop" style={zIndexStyle} />
          <Select.Positioner
            className={cn("nt-select-positioner", editorClassNames.nodrag)}
            alignItemWithTrigger={false}
            side={side}
            align={align}
            sideOffset={4}
            style={zIndexStyle}
            onKeyDown={overlay.onKeyDown}
          >
            <Select.Popup
              className={popupClassName}
              data-nt-part="popup"
              style={POPUP_ANCHOR_VARS}
            >
              <Select.List className={listClassName} data-nt-part="list">
                {children}
                {React.Children.count(children) === 0 && emptyText ? (
                  <div className="nt-select-empty" role="presentation">
                    {emptyText}
                  </div>
                ) : null}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}

export default memo(NodeSelect);

export interface NodeMenuItemProps extends Omit<React.HTMLAttributes<HTMLElement>, "ref"> {
  /** Additional class name for the root element. */
  className?: string;
  value?: string | number | readonly string[];
  disabled?: boolean;
  divider?: boolean;
  dense?: boolean;
  disableGutters?: boolean;
  selected?: boolean;
  ref?: Ref<HTMLElement>;
}

/**
 * A styled select option for use inside NodeSelect.
 * Renders a Base UI `Select.Item` with editor menu item styling.
 */
function NodeMenuItemBase({
  className,
  style,
  ref,
  value,
  disabled = false,
  divider = false,
  children,
  onClick,
  dense: _dense,
  disableGutters: _disableGutters,
  selected: _selected,
  ...restProps
}: NodeMenuItemProps) {
  const autoId = useId();
  const effectiveValue =
    value !== undefined ? value : `__nt_node_menu_placeholder_${autoId}`;
  const labelText = typeof children === "string" ? children : undefined;

  const itemClassName = cn(
    "nt-select-item",
    editorUiClasses.menuItem,
    divider && "nt-editor-menu-item--divider",
    className
  );

  const safeDomProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(restProps)) {
    if (k.startsWith("data-") || k.startsWith("aria-") || k === "title" || k === "id") {
      safeDomProps[k] = v;
    }
  }

  const handleItemClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (
        event.nativeEvent.detail === 0 &&
        !("pointerType" in event.nativeEvent)
      ) {
        Object.defineProperty(event.nativeEvent, "pointerType", {
          value: "",
          configurable: true
        });
      }
      (onClick as React.MouseEventHandler<HTMLDivElement> | undefined)?.(event);
    },
    [onClick]
  );

  return (
    <Select.Item
      ref={ref}
      value={effectiveValue}
      label={labelText}
      disabled={disabled}
      className={itemClassName}
      style={style}
      data-nt-part="option"
      onClick={handleItemClick}
      {...safeDomProps}
    >
      <Select.ItemText className="nt-select-item-text">
        {children}
      </Select.ItemText>
    </Select.Item>
  );
}

const NodeMenuItem = memo(NodeMenuItemBase);

export { NodeMenuItem };
