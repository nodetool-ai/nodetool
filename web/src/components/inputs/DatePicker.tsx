import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isValid, parseISO } from "../../utils/dateFormat";
import "./DatePicker.css";

interface CustomDatePickerProps {
  value: string;
  onChange: (date: string) => void;
}

/** Convert an ISO/date string to the local "YYYY-MM-DDTHH:mm" form that
 * `<input type="datetime-local">` expects. Returns "" for invalid input. */
const toLocalInputValue = (value: string): string => {
  const date = parseISO(value);
  if (!isValid(date)) {
    return "";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * Datetime input with the same contract as the old MUI X DateTimePicker
 * wrapper: `value` is any parseable date string, `onChange` receives an ISO
 * string when the user commits a valid date (blur or Enter).
 */
const CustomDatePicker: React.FC<CustomDatePickerProps> = ({
  value,
  onChange
}) => {
  const { t } = useTranslation();
  const [inputValue, setInputValue] = useState<string>(() =>
    toLocalInputValue(value)
  );

  useEffect(() => {
    setInputValue(toLocalInputValue(value));
  }, [value]);

  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setInputValue(event.target.value);
    },
    []
  );

  const commit = useCallback(() => {
    if (!inputValue) {
      return;
    }
    // datetime-local values ("YYYY-MM-DDTHH:mm") are parsed as local time.
    const date = new Date(inputValue);
    if (isValid(date)) {
      onChange(date.toISOString());
    }
  }, [inputValue, onChange]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        commit();
      }
    },
    [commit]
  );

  return (
    <input
      type="datetime-local"
      className="nt-web-date-picker-61348f-input-styles"
      value={inputValue}
      onChange={handleInputChange}
      onBlur={commit}
      onKeyDown={handleKeyDown}
      aria-label={t("i18n-next49-color-inputs.datePicker.dateAndTime")}
    />
  );
};

export default CustomDatePicker;
