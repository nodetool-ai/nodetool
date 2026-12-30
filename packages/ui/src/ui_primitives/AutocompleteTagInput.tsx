/**
 * AutocompleteTagInput Component
 *
 * A tag input with autocomplete suggestions built on the Base UI `Autocomplete`
 * primitive. Users can select from suggestions or type custom tags (freeSolo).
 */

import React, { memo, useCallback, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Autocomplete } from "./Autocomplete.js";
import { isString } from "../utils/typePredicates.js";

export interface AutocompleteTagInputProps {
  /** Label for the input */
  label: string;
  /** Current selected tags */
  value: string[];
  /** Called when tags change */
  onChange: (tags: string[]) => void;
  /** Suggested tag options */
  suggestions?: string[];
  /** Placeholder text */
  placeholder?: string;
  /** Description text below the input */
  description?: string;
  /** Whether the input is disabled */
  disabled?: boolean;
  /** Size variant */
  size?: "small" | "medium";
}

const AutocompleteTagInputInternal: React.FC<AutocompleteTagInputProps> = ({
  label,
  value,
  onChange,
  suggestions = [],
  placeholder,
  description,
  disabled = false,
  size = "small"
}) => {
  const { t } = useTranslation();
  const fieldId = useId();
  const placeholderText =
    placeholder ?? t("i18n-next87.autocompleteTagInput.placeholder");
  const [open, setOpen] = useState(false);

  const handleChange = useCallback(
    (
      _event: React.SyntheticEvent,
      newValue: (string | { inputValue?: string })[]
    ) => {
      const tags = newValue.map((v) =>
        isString(v) ? v : (v.inputValue ?? "")
      );
      onChange(tags);
    },
    [onChange]
  );

  const filterOptions = useCallback(
    (
      options: string[],
      params: { inputValue: string; getOptionLabel: (option: string) => string }
    ) => {
      const query = params.inputValue.trim().toLowerCase();
      const filtered = query
        ? options.filter((opt) =>
            params.getOptionLabel(opt).toLowerCase().includes(query)
          )
        : [...options];
      const { inputValue } = params;
      const isExisting = options.some(
        (option) => inputValue.toLowerCase() === option.toLowerCase()
      );
      if (inputValue !== "" && !isExisting) {
        filtered.push(inputValue);
      }
      return filtered;
    },
    []
  );

  const getOptionLabel = useCallback(
    (option: string | { inputValue?: string }) =>
      isString(option) ? option : (option.inputValue ?? ""),
    []
  );

  const renderOption = useCallback(
    (
      props: React.HTMLAttributes<HTMLLIElement> & { key: React.Key },
      option: string
    ) => {
      const { key, ...rest } = props;
      const isNew = option !== "" && !suggestions.includes(option);
      return (
        <li key={key} {...rest}>
          {isNew
            ? t("i18n-next87.autocompleteTagInput.addOption", { option })
            : option}
        </li>
      );
    },
    [suggestions, t]
  );

  return (
    <div className="nt-autocomplete-tag-input">
      <Autocomplete<string, true, true>
        id={fieldId}
        label={label}
        placeholder={placeholderText}
        size={size}
        open={open}
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
        multiple
        freeSolo
        selectOnFocus
        clearOnBlur
        handleHomeEndKeys
        disabled={disabled}
        options={suggestions}
        value={value}
        onChange={handleChange}
        filterOptions={filterOptions}
        getOptionLabel={getOptionLabel}
        renderOption={renderOption}
      />
      {description && (
        <span className="nt-autocomplete-tag-description">{description}</span>
      )}
    </div>
  );
};

export const AutocompleteTagInput = memo(AutocompleteTagInputInternal);
AutocompleteTagInput.displayName = "AutocompleteTagInput";
