/**
 * ToggleGroup & ToggleOption Components
 *
 * Semantic toggle group and toggle option built on `@base-ui/react/toggle-group`
 * and `@base-ui/react/toggle` with `@layer nt.components` styling.
 */

import React, {
  createContext,
  forwardRef,
  memo,
  useCallback,
  useContext,
  useMemo
} from "react";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import { Toggle as BaseToggle } from "@base-ui/react/toggle";
import { cn } from "../editor_ui/editorUtils.js";

const InToggleGroupContext = createContext(false);

function encodeToggleValue(value: unknown): string {
  if (typeof value === "string") return `s:${value}`;
  if (typeof value === "number") return `n:${value}`;
  if (typeof value === "boolean") return `b:${value}`;
  try {
    return `j:${JSON.stringify(value)}`;
  } catch {
    return `s:${String(value)}`;
  }
}

function decodeToggleValue(encoded: string): unknown {
  if (encoded.startsWith("s:")) return encoded.slice(2);
  if (encoded.startsWith("n:")) return Number(encoded.slice(2));
  if (encoded.startsWith("b:")) return encoded.slice(2) === "true";
  if (encoded.startsWith("j:")) {
    try {
      return JSON.parse(encoded.slice(2));
    } catch {
      return encoded.slice(2);
    }
  }
  return encoded;
}

// --- ToggleGroup ---

export interface ToggleGroupProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "color"> {
  /** Selected value (single value when `exclusive`, or array of values) */
  value?: unknown;
  /** Change handler */
  onChange?(event: React.MouseEvent<HTMLElement>, value: unknown): void;
  /** Only allow one option to be selected at a time */
  exclusive?: boolean;
  /** Disable all options in the group */
  disabled?: boolean;
  /** Layout orientation */
  orientation?: "horizontal" | "vertical";
  /** Size variant */
  size?: "small" | "medium" | "large";
  /** Compact mode with reduced padding */
  compact?: boolean;
  /** Semantic density preset: default, compact (28px toolbars), or micro (24px tight rows). */
  density?: "default" | "compact" | "micro";
  /** Quiet node controls: no enclosing border, with a filled selected option. */
  quiet?: boolean;
  /**
   * Segmented toolbar variant: a single bordered pill with a fixed 32px
   * height, sentence-case small text, and standardized selected/hover colors.
   */
  segmented?: boolean;
  /** Full width */
  fullWidth?: boolean;
  /** Retained for prop compatibility */
  color?: string;
}

/**
 * ToggleGroup - A themed toggle button group
 */
const ToggleGroupInternal = forwardRef<HTMLDivElement, ToggleGroupProps>(
  (
    {
      size = "medium",
      compact = false,
      density,
      quiet = false,
      segmented = false,
      fullWidth = false,
      exclusive = false,
      disabled = false,
      orientation = "horizontal",
      className,
      children,
      value,
      onChange,
      color: _color,
      ...rest
    },
    ref
  ) => {
    const encodedGroupValue = useMemo<readonly string[] | undefined>(() => {
      if (value === undefined) {
        return undefined;
      }
      if (value === null) {
        return [];
      }
      if (Array.isArray(value)) {
        return value.map(encodeToggleValue);
      }
      return [encodeToggleValue(value)];
    }, [value]);

    const handleValueChange = useCallback(
      (
        nextEncodedValues: string[],
        eventDetails: BaseToggleGroup.ChangeEventDetails
      ) => {
        if (!onChange) {
          return;
        }
        const event =
          eventDetails.event as unknown as React.MouseEvent<HTMLElement>;
        if (exclusive) {
          const next =
            nextEncodedValues.length > 0
              ? decodeToggleValue(nextEncodedValues[0])
              : null;
          onChange(event, next);
        } else {
          onChange(event, nextEncodedValues.map(decodeToggleValue));
        }
      },
      [exclusive, onChange]
    );

    const isDenseCompact = density === "compact";
    const isDenseMicro = density === "micro";

    const rootClassName = cn(
      "nt-toggle-group",
      segmented && "toggle-group-segmented nt-toggle-group--segmented",
      quiet && "nt-toggle-group--quiet",
      compact &&
        !segmented &&
        !isDenseCompact &&
        !isDenseMicro &&
        "nt-toggle-group--compact",
      isDenseCompact && "nt-toggle-group--density-compact",
      isDenseMicro && "nt-toggle-group--density-micro",
      fullWidth && "nt-toggle-group--full-width",
      orientation === "vertical" && "nt-toggle-group--vertical",
      !segmented &&
        !isDenseCompact &&
        !isDenseMicro &&
        size !== "medium" &&
        `nt-toggle-group--size-${size}`,
      className
    );

    return (
      <InToggleGroupContext.Provider value={true}>
        <BaseToggleGroup
          ref={ref}
          value={encodedGroupValue}
          multiple={!exclusive}
          disabled={disabled}
          orientation={orientation}
          onValueChange={handleValueChange}
          data-nt-ui="base"
          data-nt-part="root"
          data-nt-density={density}
          className={rootClassName}
          {...(rest as Record<string, unknown>)}
        >
          {children}
        </BaseToggleGroup>
      </InToggleGroupContext.Provider>
    );
  }
);

export const ToggleGroup = memo(ToggleGroupInternal);
ToggleGroup.displayName = "ToggleGroup";

// --- ToggleOption ---

export interface ToggleOptionProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "onChange" | "onClick" | "value" | "color"
  > {
  /** Option value */
  value: unknown;
  /** Controlled pressed/selected state when used standalone */
  selected?: boolean;
  /** Change handler when used standalone */
  onChange?(event: React.MouseEvent<HTMLElement>, value: unknown): void;
  /** Click handler */
  onClick?(event: React.MouseEvent<HTMLElement>, value: unknown): void;
  /** Icon shown before label text */
  icon?: React.ReactNode;
  /** Retained for prop compatibility */
  color?: string;
  /** Retained for prop compatibility */
  size?: "small" | "medium" | "large";
  /** Retained for prop compatibility */
  fullWidth?: boolean;
}

/**
 * ToggleOption - A single option within a ToggleGroup
 */
const ToggleOptionInternal = forwardRef<HTMLButtonElement, ToggleOptionProps>(
  (
    {
      icon,
      children,
      selected,
      value,
      disabled,
      onChange,
      onClick,
      className,
      color: _color,
      size: _size,
      fullWidth: _fullWidth,
      ...rest
    },
    ref
  ) => {
    const inGroup = useContext(InToggleGroupContext);

    const handleStandalonePressedChange = useCallback(
      (
        _nextPressed: boolean,
        eventDetails: BaseToggle.ChangeEventDetails
      ) => {
        if (!inGroup && onChange) {
          onChange(
            eventDetails.event as unknown as React.MouseEvent<HTMLElement>,
            value
          );
        }
      },
      [inGroup, onChange, value]
    );

    const handleClick = useCallback(
      (event: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(event, value);
      },
      [onClick, value]
    );

    const mergedClassName = cn("nt-toggle-option", className);
    const encodedValue = value !== undefined ? encodeToggleValue(value) : undefined;

    return (
      <BaseToggle
        ref={ref}
        value={encodedValue}
        pressed={selected}
        disabled={disabled}
        onPressedChange={handleStandalonePressedChange}
        onClick={onClick ? handleClick : undefined}
        className={mergedClassName}
        render={(renderProps, state) => (
          <button
            {...renderProps}
            data-nt-ui="base"
            data-nt-part="button"
            data-nt-selected={state.pressed ? "true" : undefined}
          />
        )}
        {...(rest as Record<string, unknown>)}
      >
        {icon && (
          <span
            className={cn(
              "nt-toggle-option-icon",
              !children && "nt-toggle-option-icon--solo"
            )}
          >
            {icon}
          </span>
        )}
        {children}
      </BaseToggle>
    );
  }
);

export const ToggleOption = memo(ToggleOptionInternal);
ToggleOption.displayName = "ToggleOption";
