import React, { memo } from "react";
import Actions from "./Actions";
import { outputClassName } from "./styles";
import { Datetime } from "../../../stores/ApiTypes";
import { formatDateTime } from "../../../utils/formatUtils";

/**
 * Format a Datetime object into a human-readable string.
 * Note: Month is 1-indexed in the API but 0-indexed in JS Date.
 * Note: Timezone information (tzinfo/utc_offset) and microseconds are not
 * included in the display for simplicity. The date is shown in the user's
 * local timezone. This matches the behavior in CalendarEventView.
 */
const formatDatetime = (dt: Datetime): string => {
  const date = new Date(
    dt.year,
    dt.month - 1,
    dt.day,
    dt.hour,
    dt.minute,
    dt.second
  );
  return formatDateTime(date);
};

const DatetimeRendererInternal: React.FC<{
  value: Datetime;
}> = ({ value }) => {
  const formattedDate = formatDatetime(value);
  return (
    <div className={outputClassName(true, "output value")}>
      <Actions copyValue={formattedDate} />
      <p className="nt-output-value-text">{formattedDate}</p>
    </div>
  );
};

export const DatetimeRenderer = memo(DatetimeRendererInternal);
