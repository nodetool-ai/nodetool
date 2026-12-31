import { useEffect, useRef, useState } from "react";
import { fitExpressionToDuration, moveNotes, setVelocity } from "@nodetool-ai/timeline";
import type { MidiNote } from "@nodetool-ai/timeline";
import { useTranslation } from "react-i18next";
import { Caption, FlexColumn, FlexRow, NumberField, SPACING } from "@nodetool-ai/ui";
import "../../styles/midiStep.css";

interface Props {
  notes: readonly MidiNote[];
  selectedIds: ReadonlySet<string>;
  beatTicks: number;
  onChange: (notes: MidiNote[]) => void;
}

interface FieldSpec {
  id: string;
  label: string;
  short: string;
  value: number | null;
  min: number;
  max?: number;
  step: number;
  apply: (value: number) => MidiNote[];
}

function NoteNumberField({
  field,
  disabled,
  title,
  onApply
}: {
  field: FieldSpec;
  disabled: boolean;
  title: string | undefined;
  onApply: (value: number) => void;
}) {
  const initial = field.value === null ? "" : String(field.value);
  const [text, setText] = useState(initial);
  const rootRef = useRef<HTMLDivElement>(null);
  const cancelledRef = useRef(false);
  useEffect(() => {
    const input = rootRef.current?.querySelector("input");
    if (!input) return;
    if (title) input.setAttribute("title", title);
    else input.removeAttribute("title");
  }, [title]);
  return (
    <NumberField
      ref={rootRef}
      label={field.label}
      hideLabel
      compact
      fullWidth
      disabled={disabled}
      value={text}
      placeholder={disabled ? "—" : "*"}
      min={field.min}
      max={field.max}
      step={field.step}
      title={title}
      onFocus={() => {
        cancelledRef.current = false;
      }}
      onChange={(event) => setText(event.target.value)}
      onBlur={(event) => {
        if (cancelledRef.current) {
          cancelledRef.current = false;
          setText(initial);
          return;
        }
        const raw = event.target.value;
        const value = Math.round(Number(raw) / field.step) * field.step;
        if (
          raw.trim() &&
          Number.isFinite(value) &&
          value >= field.min &&
          (field.max === undefined || value <= field.max) &&
          value !== field.value
        ) {
          onApply(value);
        }
        setText(initial);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          cancelledRef.current = true;
          setText(initial);
          (event.target as HTMLInputElement).blur();
        } else if (event.key === "Enter") {
          (event.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/**
 * Number fields for the selected notes, shown in the local inspector's Note
 * section. Each field shows a short visible label; its accessible name is the
 * full one.
 */
export function NoteSelectionInspector({
  notes,
  selectedIds,
  beatTicks,
  onChange
}: Props) {
  const { t } = useTranslation();
  const selected = notes.filter((note) => selectedIds.has(note.id));
  const first = selected[0];
  const lowest = selected.reduce((min, note) => Math.min(min, note.pitch), 127);
  const start = selected.reduce(
    (min, note) => Math.min(min, note.startTick),
    Infinity
  );
  const common = (read: (note: MidiNote) => number) =>
    first && selected.every((note) => read(note) === read(first))
      ? read(first)
      : null;
  const length = common((note) => note.durationTick);
  const fields: FieldSpec[] = [
    {
      id: "pitch",
      label: t("pass3_20.pianoRoll.inspector.lowestPitch"),
      short: t("pass3_20.pianoRoll.inspector.pitch"),
      value: first ? lowest : null,
      min: 0,
      max: 127,
      step: 1,
      apply: (value: number) =>
        moveNotes(notes, selectedIds, {
          deltaPitch: Math.round(value) - lowest,
          deltaTick: 0
        })
    },
    {
      id: "start",
      label: t("pass3_20.pianoRoll.inspector.startBeat"),
      short: t("pass3_20.pianoRoll.inspector.start"),
      value: first ? 1 + start / beatTicks : null,
      min: 1,
      step: 1 / beatTicks,
      apply: (value: number) =>
        moveNotes(notes, selectedIds, {
          deltaPitch: 0,
          deltaTick: Math.round((value - 1) * beatTicks) - start
        })
    },
    {
      id: "length",
      label: t("pass3_20.pianoRoll.inspector.lengthBeats"),
      short: t("pass3_20.pianoRoll.inspector.length"),
      value: length === null ? null : length / beatTicks,
      min: 1 / beatTicks,
      step: 1 / beatTicks,
      apply: (value: number) =>
        notes.map((note) =>
          selectedIds.has(note.id)
            ? fitExpressionToDuration({
                ...note,
                durationTick: Math.max(1, Math.round(value * beatTicks))
              })
            : note
        )
    },
    {
      id: "velocity",
      label: t("pass3_20.pianoRoll.inspector.velocity"),
      short: t("pass3_20.pianoRoll.inspector.velocityShort"),
      value: common((note) => note.velocity),
      min: 1,
      max: 127,
      step: 1,
      apply: (value: number) => setVelocity(notes, selectedIds, value)
    },
    {
      id: "releaseVelocity",
      label: t("pass3_20.pianoRoll.inspector.releaseVelocity"),
      short: t("pass3_20.pianoRoll.inspector.releaseVelocityShort"),
      // An absent release velocity plays as 0, so it reads as 0.
      value: common((note) => note.releaseVelocity ?? 0),
      min: 0,
      max: 127,
      step: 1,
      apply: (value: number) =>
        notes.map((note) =>
          selectedIds.has(note.id) ? { ...note, releaseVelocity: value } : note
        )
    },
    {
      id: "channel",
      label: t("pass3_20.pianoRoll.inspector.channel"),
      short: t("pass3_20.pianoRoll.inspector.channelShort"),
      // Shown 1..16, stored 0..15.
      value: common((note) => (note.channel ?? 0) + 1),
      min: 1,
      max: 16,
      step: 1,
      apply: (value: number) =>
        notes.map((note) =>
          selectedIds.has(note.id) ? { ...note, channel: value - 1 } : note
        )
    }
  ];
  const selKey = selected.map((note) => note.id).join(",");
  return (
    <FlexColumn gap={SPACING.xs}>
      {fields.map((field) => (
        <FlexRow key={field.id} align="center" gap={SPACING.sm}>
          <Caption color="muted" aria-hidden className="nt-timeline-note-field-label">
            {field.short}
          </Caption>
          <NoteNumberField
            key={`${field.id}:${field.value}:${selKey}`}
            field={field}
            disabled={!first}
            title={first && field.value === null ? t("pass3_20.pianoRoll.inspector.mixed") : undefined}
            onApply={(value) => onChange(field.apply(value))}
          />
        </FlexRow>
      ))}
    </FlexColumn>
  );
}
