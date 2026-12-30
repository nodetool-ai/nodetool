/** Multiline field with an optional host-provided writing assistant. */

import React, { memo, Suspense, useState } from "react";
import { TextInput, type TextInputProps } from "./TextInput.js";
import { cn } from "../editor_ui/editorUtils.js";
import { isRecord, isString } from "../utils/typePredicates.js";

/** One key of a MUI slot prop, which may be an object or a function. */
const slotValue = (slot: unknown, key: string): unknown =>
  isRecord(slot) ? slot[key] : undefined;

interface TextAssistProps {
  value: string;
  onApply: (value: string) => void;
  onOpenChange: (open: boolean) => void;
  field: {
    label?: string;
    description?: string;
    placeholder?: string;
    context?: string;
  };
}

export interface TextAreaProps
  extends Omit<TextInputProps, "multiline" | "value" | "onChange"> {
  value: string;
  onChange: (value: string) => void;
  /** Minimum visible rows. Default: 1 */
  minRows?: number;
  /** Maximum rows before the field scrolls. Default: no limit */
  maxRows?: number;
  /** Show the writing assistant. Default: true */
  assist?: boolean;
  assistButton?: React.ComponentType<TextAssistProps>;
  /**
   * What the assistant should know beyond the label, hint and placeholder,
   * e.g. "The entity is a character named Hermann."
   */
  assistContext?: string;
  /**
   * Receives an accepted suggestion. Default: `onChange`. Set it on a field
   * that saves on blur, because an accepted suggestion causes no blur.
   */
  onAssistApply?: (value: string) => void;
}

/**
 * TextArea - A multiline text field with a writing assistant
 */
export const TextArea = memo(
  ({
    value,
    onChange,
    minRows,
    maxRows,
    assist = true,
    assistButton: TextAssistButton,
    assistContext,
    onAssistApply,
    label,
    helperText,
    placeholder,
    disabled,
    className,
    slotProps,
    sx,
    ...props
  }: TextAreaProps) => {
    const [assistOpen, setAssistOpen] = useState(false);
    const inputSlot = slotProps?.input;
    const htmlInputSlot = slotProps?.htmlInput;
    // Callers mark a field read-only through any of MUI's input prop paths.
    const readOnly = Boolean(
      props.readOnly ||
        props.InputProps?.readOnly ||
        props.inputProps?.readOnly ||
        slotValue(inputSlot, "readOnly") ||
        slotValue(htmlInputSlot, "readOnly")
    );
    const showAssist =
      assist && !disabled && !readOnly && Boolean(TextAssistButton);

    const corner =
      showAssist && TextAssistButton ? (
        <div
          className={cn(
            "nt-text-area-assist-corner text-assist-corner",
            assistOpen && "nt-text-area-assist-corner--open"
          )}
        >
          <Suspense fallback={null}>
            <TextAssistButton
              value={value}
              onApply={onAssistApply ?? onChange}
              onOpenChange={setAssistOpen}
              field={{
                label: isString(label) ? label : undefined,
                description: isString(helperText) ? helperText : undefined,
                placeholder,
                context: assistContext
              }}
            />
          </Suspense>
        </div>
      ) : null;

    const existingEndAdornment = slotValue(inputSlot, "endAdornment") as
      | React.ReactNode
      | undefined;

    const mergedSlotProps =
      corner || slotProps
        ? {
            ...slotProps,
            ...(corner
              ? {
                  input: {
                    ...(typeof inputSlot === "object" ? inputSlot : undefined),
                    endAdornment: existingEndAdornment ? (
                      <>
                        {existingEndAdornment}
                        {corner}
                      </>
                    ) : (
                      corner
                    )
                  }
                }
              : undefined)
          }
        : undefined;

    return (
      <TextInput
        {...props}
        multiline
        minRows={minRows}
        maxRows={maxRows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        label={label}
        helperText={helperText}
        placeholder={placeholder}
        disabled={disabled}
        className={cn(showAssist && "nt-text-area--assist", className)}
        slotProps={mergedSlotProps}
        sx={sx}
      />
    );
  }
);

TextArea.displayName = "TextArea";
