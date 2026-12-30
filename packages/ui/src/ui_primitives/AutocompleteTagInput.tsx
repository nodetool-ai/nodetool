/**
 * AutocompleteTagInput Component
 *
 * A tag input with autocomplete suggestions, wrapping MUI Autocomplete.
 * Users can select from suggestions or type custom tags (freeSolo).
 *
 * @example
 * <AutocompleteTagInput
 *   label="Tags"
 *   value={tags}
 *   onChange={setTags}
 *   suggestions={["image", "audio", "video"]}
 * />
 *
 * @example
 * <AutocompleteTagInput
 *   label="Categories"
 *   value={categories}
 *   onChange={setCategories}
 *   suggestions={allCategories}
 *   placeholder="Add category..."
 *   description="Select or type custom categories"
 * />
 */

import React, { memo, useCallback, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Autocomplete,
  TextField,
  createFilterOptions
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Label } from "./Label.js";
import { isString } from "../utils/typePredicates.js";
import { useOverlayRegistration } from "../OverlayStack.js";
import { usePortalContainerTarget } from "../PortalContainerContext.js";
import { useOverlayLayer } from "./OverlayLayer.js";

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

const filter = createFilterOptions<string>();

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
  const theme = useTheme();
  const { t } = useTranslation();
  const fieldId = useId();
  const placeholderText = placeholder ?? t("i18n-next87.autocompleteTagInput.placeholder");
  const [open, setOpen] = useState(false);
  const parentLayer = useOverlayLayer();
  const portalContainer = usePortalContainerTarget();
  const overlay = useOverlayRegistration({
    open,
    kind: "popover",
    dismissOnEscape: true,
    onDismiss: () => setOpen(false)
  });
  const fallbackZIndex =
    parentLayer === undefined ? undefined : parentLayer + 1;
  const effectiveZIndex = overlay.zIndex ?? fallbackZIndex;

  const handleChange = useCallback(
    (_event: React.SyntheticEvent, newValue: (string | { inputValue?: string })[]) => {
      const tags = newValue.map((v) =>
        isString(v) ? v : (v.inputValue ?? "")
      );
      onChange(tags);
    },
    [onChange]
  );

  const filterOptions = useCallback(
    (options: string[], params: { inputValue: string; getOptionLabel: (option: string) => string }) => {
      const filtered = filter(options, params);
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

  const getOptionLabel = useCallback((option: string | { inputValue?: string }) => {
    return isString(option) ? option : (option.inputValue ?? "");
  }, []);

  const renderOption = useCallback(
    (props: React.HTMLAttributes<HTMLLIElement> & { key: React.Key }, option: string) => {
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
    <div style={{ marginBottom: theme.spacing(1) }}>
      <Label htmlFor={fieldId} disabled={disabled}>
        {label}
      </Label>
      <Autocomplete
        id={fieldId}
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
        slotProps={{
          popper: {
            container: portalContainer,
            style:
              effectiveZIndex !== undefined
                ? { zIndex: effectiveZIndex }
                : undefined
          }
        }}
        renderInput={(params) => (
          <TextField
            {...params}
            placeholder={placeholderText}
            sx={{
              // Shared form-control sizing with TextInput/SelectField: value at
              // the 15px body token, placeholder softened to read as a hint.
              "& .MuiInputBase-input": {
                fontSize: theme.fontSizeNormal || "15px"
              },
              "& .MuiInputBase-input::placeholder": {
                opacity: 0.6
              }
            }}
          />
        )}
      />
      {description && (
        <span
          style={{
            display: "block",
            marginTop: theme.spacing(0.5),
            color: theme.vars.palette.text.secondary,
            fontSize: theme.fontSizeSmaller
          }}
        >
          {description}
        </span>
      )}
    </div>
  );
};

export const AutocompleteTagInput = memo(AutocompleteTagInputInternal);
AutocompleteTagInput.displayName = "AutocompleteTagInput";
