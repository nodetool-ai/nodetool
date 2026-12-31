import { useTranslation } from "react-i18next";

import { useTimelineStore } from "../TimelineStore";
import { useTimelineUIStore } from "../TimelineUIStore";
import { Caption, FlexColumn, SelectField, SPACING } from "../../../components/ui_primitives";
import { TrackInstrumentPanel } from "./Tracks/TrackInstrumentPanel";
import "./TimelineInstrumentsPanel.css";

export function TimelineInstrumentsPanel() {
  const { t } = useTranslation();
  const tracks = useTimelineStore(state => state.tracks);
  const clips = useTimelineStore(state => state.clips);
  const selected = useTimelineUIStore(state => state.selectedClipIds);
  const instrumentTrackId = useTimelineUIStore(state => state.expandedInstrumentTrackId);
  const openInstrument = useTimelineUIStore(state => state.toggleExpandedInstrument);
  const midiTracks = tracks.filter(track => track.type === "midi");
  const selectedTrack = clips.find(clip => selected.has(clip.id))?.trackId;
  const track = midiTracks.find(track => track.id === instrumentTrackId)
    ?? midiTracks.find(track => track.id === selectedTrack) ?? midiTracks[0];
  if (!track) {
    return (
      <Caption className="nt-web-timeline-instruments-panel-3d223a-sx-1">
        {t("i18n-next105.timeline.instrumentsPanel.empty")}
      </Caption>
    );
  }
  return <FlexColumn fullHeight className="nt-web-timeline-instruments-panel-3d223a-sx-2" data-testid="timeline-instruments-panel">
    <FlexColumn padding={SPACING.sm}>
      <SelectField label={t("i18n-next105.timeline.instrumentsPanel.trackLabel")} hideLabel size="small" value={track.id}
        options={midiTracks.map(track => ({value: track.id, label: track.name}))} onChange={openInstrument} />
    </FlexColumn>
    <TrackInstrumentPanel key={track.id} trackId={track.id} />
  </FlexColumn>;
}
