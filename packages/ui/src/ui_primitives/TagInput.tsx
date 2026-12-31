/**
 * TagInput Component
 *
 * A reusable input component for managing tags/chips with full keyboard support.
 * Users can add tags by typing and pressing Enter, and remove tags by clicking
 * the delete button or pressing Backspace.
 *
 * Semantic HTML + Wave 6A `Chip` & `Tooltip` + `@layer nt.components` CSS.
 */

import React, {
  memo,
  useCallback,
  useRef,
  useState,
  useEffect,
  type KeyboardEvent
} from "react";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon, CloseOutlinedIcon } from "../icons.js";
import { Chip } from "./Chip.js";
import { Tooltip } from "./Tooltip.js";
import { cn } from "../editor_ui/editorUtils.js";

export type TagValidationResult = {
  valid: boolean;
  errorMessage?: string;
};

export interface TagInputProps {
  /** Array of tag strings */
  tags: string[];
  /** Callback when tags change */
  onTagsChange: (tags: string[]) => void;
  /** Placeholder text for the input */
  placeholder?: string;
  /** Label for the input */
  label?: string;
  /** Allow duplicate tags */
  allowDuplicates?: boolean;
  /** Maximum number of tags */
  maxTags?: number;
  /** Custom validation function */
  validateTag?: (tag: string) => TagValidationResult;
  /** Whether the input is disabled */
  disabled?: boolean;
  /** Whether the input has an error */
  error?: boolean;
  /** Helper text to display */
  helperText?: string;
  /** Size variant for chips */
  chipSize?: "small" | "medium";
  /** Custom class name */
  className?: string;
}

export const TagInput: React.FC<TagInputProps> = memo(function TagInput({
  tags,
  onTagsChange,
  placeholder,
  label,
  allowDuplicates = false,
  maxTags,
  validateTag,
  disabled = false,
  error = false,
  helperText,
  chipSize = "small",
  className
}) {
  const { t } = useTranslation();
  const [inputValue, setInputValue] = useState("");
  const [validationError, setValidationError] = useState<string>("");
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Clear validation error when input changes
  useEffect(() => {
    if (inputValue.trim() === "") {
      setValidationError("");
    }
  }, [inputValue]);

  // Focus input on mount if container somehow received focus
  useEffect(() => {
    if (
      !disabled &&
      inputRef.current &&
      document.activeElement === containerRef.current
    ) {
      inputRef.current.focus();
    }
  }, [disabled]);

  const validateAndAddTag = useCallback(
    (tag: string): boolean => {
      const trimmedTag = tag.trim();

      if (trimmedTag === "") {
        setValidationError(t("i18n-next86.tagInput.errors.empty"));
        return false;
      }

      if (!allowDuplicates && tags.includes(trimmedTag)) {
        setValidationError(t("i18n-next86.tagInput.errors.duplicate"));
        return false;
      }

      if (maxTags !== undefined && tags.length >= maxTags) {
        setValidationError(
          t("i18n-next86.tagInput.errors.maxTags", { count: maxTags })
        );
        return false;
      }

      if (validateTag) {
        const result = validateTag(trimmedTag);
        if (!result.valid) {
          setValidationError(
            result.errorMessage || t("i18n-next86.tagInput.errors.invalid")
          );
          return false;
        }
      }

      return true;
    },
    [tags, allowDuplicates, maxTags, validateTag, t]
  );

  const addTag = useCallback(
    (tag: string) => {
      if (disabled) {
        return;
      }

      if (validateAndAddTag(tag)) {
        const trimmedTag = tag.trim();
        onTagsChange([...tags, trimmedTag]);
        setInputValue("");
        setValidationError("");
      }
    },
    [disabled, tags, onTagsChange, validateAndAddTag]
  );

  const removeTag = useCallback(
    (indexToRemove: number) => {
      if (disabled) {
        return;
      }
      onTagsChange(tags.filter((_, index) => index !== indexToRemove));
    },
    [disabled, tags, onTagsChange]
  );

  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setInputValue(event.target.value);
    },
    []
  );

  const handleInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      switch (event.key) {
        case "Enter":
          event.preventDefault();
          if (inputValue.trim()) {
            addTag(inputValue);
          }
          break;
        case "Backspace":
          if (inputValue === "" && tags.length > 0) {
            event.preventDefault();
            removeTag(tags.length - 1);
          }
          break;
        case "Escape":
          setInputValue("");
          setValidationError("");
          break;
      }
    },
    [inputValue, tags, addTag, removeTag]
  );

  const handleAddButtonClick = useCallback(() => {
    if (inputValue.trim()) {
      addTag(inputValue);
    }
  }, [inputValue, addTag]);

  const handleContainerClick = useCallback(() => {
    if (!disabled && inputRef.current) {
      inputRef.current.focus();
    }
  }, [disabled]);

  const isMaxReached = maxTags !== undefined && tags.length >= maxTags;
  const hasError = error || Boolean(validationError);
  const displayHelperText = validationError || helperText;
  const inputPlaceholder = placeholder ?? t("i18n-next86.tagInput.placeholder");
  const helperId = `${label || "tag"}-helper-text`;

  return (
    <div
      data-nt-part="root"
      className={cn("nt-tag-input-root tag-input-root", className)}
    >
      {label && (
        <label
          className={cn(
            "nt-tag-input-label",
            hasError && "nt-tag-input-label--error"
          )}
        >
          {label}
        </label>
      )}
      <div
        ref={containerRef}
        data-nt-part="field"
        className={cn(
          "nt-tag-input-container tag-input-container",
          disabled && "nt-tag-input-container--disabled tag-input-container-disabled",
          hasError && "nt-tag-input-container--error tag-input-container-error"
        )}
        onClick={handleContainerClick}
        role="combobox"
        aria-expanded={false}
        aria-haspopup="listbox"
        aria-label={label || t("i18n-next86.tagInput.label")}
        aria-disabled={disabled}
        aria-describedby={displayHelperText ? helperId : undefined}
      >
        {tags.map((tag, index) => (
          <Chip
            key={`${tag}-${index}`}
            label={tag}
            size={chipSize}
            variant="filled"
            onDelete={() => removeTag(index)}
            deleteIcon={<CloseOutlinedIcon size="sm" />}
            disabled={disabled}
            className="nt-tag-chip tag-chip"
            aria-label={t("i18n-next86.tagInput.removeTag", { tag })}
            tabIndex={-1}
          />
        ))}
        <input
          ref={inputRef}
          type="text"
          data-nt-part="input"
          className={cn(
            "nt-tag-input tag-input",
            disabled && "nt-tag-input--disabled tag-input-disabled"
          )}
          value={inputValue}
          onChange={handleInputChange}
          onKeyDown={handleInputKeyDown}
          placeholder={tags.length === 0 ? inputPlaceholder : ""}
          disabled={disabled || isMaxReached}
          aria-label={t("i18n-next86.tagInput.addNewTag")}
          aria-invalid={hasError}
          aria-describedby={displayHelperText ? helperId : undefined}
        />
        {!disabled && !isMaxReached && inputValue.trim() && (
          <Tooltip title={t("i18n-next86.tagInput.addTag")}>
            <button
              type="button"
              className="nt-tag-add-button add-button"
              onClick={handleAddButtonClick}
              aria-label={t("i18n-next86.tagInput.addTag")}
            >
              <AddOutlinedIcon size="sm" />
            </button>
          </Tooltip>
        )}
      </div>
      {displayHelperText && (
        <span
          id={helperId}
          data-nt-part="helper"
          className={cn(
            "nt-tag-helper-text helper-text",
            hasError && "nt-tag-helper-text--error helper-text-error"
          )}
          role="alert"
          aria-live="polite"
        >
          {displayHelperText}
        </span>
      )}
      {maxTags && (
        <span className="nt-tag-helper-text helper-text">
          {t("i18n-next86.tagInput.tagCount", {
            current: tags.length,
            max: maxTags
          })}
        </span>
      )}
    </div>
  );
});

TagInput.displayName = "TagInput";

export default TagInput;
