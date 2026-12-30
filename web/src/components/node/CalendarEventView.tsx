import React, { memo } from "react";
import { Text, FlexRow, Card, Chip } from "../ui_primitives";
import { CalendarEvent, Datetime } from "../../stores/ApiTypes";
import { formatDateTime } from "../../utils/formatUtils";
import { EventIcon, LocationOnIcon, NotesIcon, AccessTimeIcon } from "@nodetool-ai/ui/icons";
import { isString } from "../../utils/typePredicates";
import "./CalendarEventView.css";

interface CalendarEventViewProps {
  event: CalendarEvent;
}

const formatDatetime = (dt: Datetime | string | null | undefined): string => {
  if (!dt) return "";
  if (isString(dt)) return dt;
  // Month is 1-indexed in the API but 0-indexed in JS Date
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

const CalendarEventView: React.FC<CalendarEventViewProps> = ({ event }) => {
  return (
    <Card className="nt-web-calendar-event-view-f70935-sx-1" padding="normal">
      <FlexRow align="center" className="nt-web-calendar-event-view-f70935-sx-2">
        <EventIcon color="primary" className="nt-web-calendar-event-view-f70935-sx-3" />
        <Text size="normal" weight={600} component="div">
          {event.title}
        </Text>
      </FlexRow>

      <FlexRow align="center" className="nt-web-calendar-event-view-f70935-sx-4">
        <AccessTimeIcon fontSize="small" color="action" className="nt-web-calendar-event-view-f70935-sx-3" />
        <Text size="small" color="secondary">
          {formatDatetime(event.start_date)} - {formatDatetime(event.end_date)}
        </Text>
      </FlexRow>

      {event.location && (
        <FlexRow align="center" className="nt-web-calendar-event-view-f70935-sx-4">
          <LocationOnIcon fontSize="small" color="action" className="nt-web-calendar-event-view-f70935-sx-3" />
          <Text size="small" color="secondary">
            {event.location}
          </Text>
        </FlexRow>
      )}

      {event.calendar && (
        <div style={{ marginBottom: 8, marginTop: 8 }}>
          <Chip label={event.calendar} size="small" variant="outlined" />
        </div>
      )}

      {event.notes && (
        <FlexRow align="flex-start" className="nt-web-calendar-event-view-f70935-sx-5">
          <NotesIcon fontSize="small" color="action" className="nt-web-calendar-event-view-f70935-sx-6" />
          <Text size="small" className="nt-web-calendar-event-view-f70935-sx-7">
            {event.notes}
          </Text>
        </FlexRow>
      )}
    </Card>
  );
};

export default memo(CalendarEventView);
