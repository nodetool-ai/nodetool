import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { PersonAddAltIcon as PersonAddIcon, DeleteOutlineIcon, MicNoneIcon, TuneIcon } from "@nodetool-ai/ui/icons";
import { Box, FlexColumn, FlexRow, Caption, Chip, SelectField, TextInput, TruncatedText, EditorButton, ToolbarIconButton, EmptyState, SPACING } from "../../components/ui_primitives";
import TTSModelSelect from "../../components/properties/TTSModelSelect";
import type { TTSModelValue } from "../../stores/ApiTypes";
import { useInStudio } from "../../studio/StudioContext";
import { STUDIO_VOICE } from "../../studio/curatedModels";
import {
  useScriptStore,
  type ScriptSpeaker,
  type VoiceBinding
} from "./ScriptStore";
import { useEntities } from "../../serverState/useEntities";
import { useScriptWriting } from "./scriptWrites";
import { ENTITY_KIND_COLOR } from "../../components/entities/entityKind";
import ScriptSpeakerAvatar from "./ScriptSpeakerAvatar";
import "./ScriptCastPanel.css";

interface ScriptCastPanelProps {
  scriptId: string;
  cast: ScriptSpeaker[];
  readOnly: boolean;
}

let speakerCounter = 0;
const newSpeakerId = (): string =>
  `spk_${Date.now().toString(36)}_${(speakerCounter++).toString(36)}`;

/** VoiceBinding → the TTSModelValue shape the picker consumes. */
const voiceToModelValue = (voice: VoiceBinding | null): TTSModelValue => ({
  type: "tts_model",
  id: voice?.model ?? "",
  provider: voice?.provider ?? "empty",
  name: voice?.model ?? "",
  voices: voice?.voice ? [voice.voice] : [],
  selected_voice: voice?.voice ?? ""
});

const modelValueToVoice = (value: TTSModelValue): VoiceBinding => ({
  provider: String(value.provider),
  model: value.id,
  voice: value.selected_voice || value.voices?.[0] || ""
});

/** Portrait size on a cast card. */
const CARD_AVATAR_PX = 52;

const SPEAKER_COLORS = [
  "var(--nt-color-primary)",
  "var(--nt-color-secondary)",
  "var(--nt-color-success)",
  "var(--nt-color-warning)",
  "var(--nt-color-info)",
  "var(--nt-color-error)"
] as const;

const SpeakerCard = ({
  scriptId,
  speaker,
  readOnly
}: {
  scriptId: string;
  speaker: ScriptSpeaker;
  readOnly: boolean;
}) => {
  const { t } = useTranslation();
  const updateSpeaker = useScriptStore((s) => s.updateSpeaker);
  const removeSpeaker = useScriptStore((s) => s.removeSpeaker);
  const { data: entities } = useEntities();
  // A speaker with no voice opens on its settings: it cannot be voiced yet.
  const [expanded, setExpanded] = useState(() => !speaker.voice);

  const onVoiceChange = useCallback(
    (value: TTSModelValue) =>
      updateSpeaker(scriptId, speaker.id, {
        voice: modelValueToVoice(value)
      }),
    [updateSpeaker, scriptId, speaker.id]
  );

  const onEntityChange = useCallback(
    (value: string) =>
      updateSpeaker(scriptId, speaker.id, {
        entityId: value ? value : null
      }),
    [updateSpeaker, scriptId, speaker.id]
  );

  const linkedEntity = speaker.entityId
    ? entities?.find((e) => e.id === speaker.entityId) ?? null
    : null;
  const isDangling = !!speaker.entityId && !!entities && !linkedEntity;
  const entityOptions = [
    { value: "", label: t("i18n-next62.scriptCastPanel.noEntity") },
    ...(entities ?? []).map((e) => ({
      value: e.id,
      label: `${e.name} · ${e.kind}`
    }))
  ];
  const voiceSummary = speaker.voice
    ? speaker.voice.voice || speaker.voice.model
    : t("i18n-next62.scriptCastPanel.noVoice");

  return (
    <FlexColumn
      gap={SPACING.md}
      fullWidth
      data-expanded={expanded ? "true" : undefined}
      className="nt-web-script-cast-panel-0ac9be-sx-1"
    >
      <FlexRow align="center" gap={SPACING.lg} fullWidth>
        <ScriptSpeakerAvatar speaker={speaker} size={CARD_AVATAR_PX} />
        <FlexColumn gap={SPACING.micro} className="nt-web-script-cast-panel-0ac9be-sx-2">
          <FlexRow align="center" gap={SPACING.xs} fullWidth>
            <TextInput
              value={speaker.name}
              onChange={(e) =>
                updateSpeaker(scriptId, speaker.id, { name: e.target.value })
              }
              hideLabel
              label={t("i18n-next62.scriptCastPanel.speakerName")}
              compact
              fullWidth
              appearance="quiet"
              disabled={readOnly}
              className="nt-web-script-cast-panel-quiet-name"
            />
            {linkedEntity && (
              <Chip
                label={linkedEntity.kind}
                compact
                variant="outlined"
                color={ENTITY_KIND_COLOR[linkedEntity.kind]}
                className="nt-web-script-cast-panel-0ac9be-sx-3"
              />
            )}
          </FlexRow>
          <FlexRow
            align="center"
            gap={SPACING.xs}
            className="nt-web-script-cast-panel-0ac9be-sx-4"
          >
            <MicNoneIcon
              data-has-voice={speaker.voice ? "true" : undefined}
              className="nt-web-script-cast-panel-0ac9be-sx-5"
            />
            <TruncatedText
              title={speaker.voice?.model}
              className="nt-web-script-cast-panel-0ac9be-sx-6"
            >
              {voiceSummary}
            </TruncatedText>
          </FlexRow>
        </FlexColumn>
        {!readOnly && (
          <ToolbarIconButton
            tooltip={t(
              expanded
                ? "i18n-next62.scriptCastPanel.hideVoiceSettings"
                : "i18n-next62.scriptCastPanel.voiceSettings"
            )}
            ariaLabel={t(
              expanded
                ? "i18n-next62.scriptCastPanel.hideVoiceSettings"
                : "i18n-next62.scriptCastPanel.voiceSettings"
            )}
            onClick={() => setExpanded((open) => !open)}
            icon={<TuneIcon fontSize="small" />}
            className={expanded ? "nt-web-script-cast-panel-tune-expanded" : undefined}
          />
        )}
      </FlexRow>
      {readOnly && linkedEntity && (
        <Caption color="secondary">
          {linkedEntity.name} · {linkedEntity.kind}
        </Caption>
      )}
      {readOnly && !linkedEntity && speaker.entityId && (
        <Caption color="warning">
          {t("i18n-next62.scriptCastPanel.linkedEntityMissing")}
        </Caption>
      )}
      {!readOnly && expanded && (
        <FlexColumn gap={SPACING.sm} fullWidth>
          <TTSModelSelect
            value={voiceToModelValue(speaker.voice ?? null)}
            onChange={onVoiceChange}
          />
          <SelectField
            label={t("i18n-next62.scriptCastPanel.linkedEntity")}
            value={speaker.entityId ?? ""}
            onChange={onEntityChange}
            options={entityOptions}
            size="small"
            hideLabel
          />
          {isDangling && (
            <Caption color="warning">
              {t("i18n-next62.scriptCastPanel.linkedEntityNotFound")}
            </Caption>
          )}
          <FlexRow justify="flex-end">
            <EditorButton
              size="small"
              variant="text"
              color="error"
              startIcon={<DeleteOutlineIcon />}
              onClick={() => removeSpeaker(scriptId, speaker.id)}
            >
              {t("i18n-next62.scriptCastPanel.removeSpeaker")}
            </EditorButton>
          </FlexRow>
        </FlexColumn>
      )}
    </FlexColumn>
  );
};

const ScriptCastPanel = ({
  scriptId,
  cast,
  readOnly: readOnlyProp
}: ScriptCastPanelProps) => {
  const { t } = useTranslation();
  // A running write replaces the cast with the writer's, so the cast locks
  // until it lands, as the lines do.
  const writing = useScriptWriting(scriptId);
  const readOnly = readOnlyProp || writing;
  const addSpeaker = useScriptStore((s) => s.addSpeaker);
  // Studio hands a new speaker a curated voice, so the beginner shell never
  // starts a cast on an unset picker.
  const inStudio = useInStudio();

  const onAdd = useCallback(() => {
    addSpeaker(scriptId, {
      id: newSpeakerId(),
      name: t("i18n-next62.scriptCastPanel.speakerDefaultName", {
        count: cast.length + 1
      }),
      color: SPEAKER_COLORS[cast.length % SPEAKER_COLORS.length],
      voice:
        inStudio && STUDIO_VOICE
          ? modelValueToVoice(STUDIO_VOICE)
          : null
    });
  }, [addSpeaker, scriptId, cast.length, inStudio, t]);

  return (
    <FlexColumn
      gap={SPACING.lg}
      className="nt-web-script-cast-panel-0ac9be-sx-7"
    >
      <FlexRow align="center" justify="space-between" fullWidth>
        <Box
          component="h3"
          className="nt-web-script-cast-panel-0ac9be-sx-8"
        >
          {t("i18n-next62.scriptCastPanel.cast")}
        </Box>
        {!readOnly && (
          <EditorButton
            size="small"
            variant="text"
            startIcon={<PersonAddIcon />}
            onClick={onAdd}
          >
            {t("i18n-next62.scriptCastPanel.add")}
          </EditorButton>
        )}
      </FlexRow>
      {cast.length === 0 ? (
        <EmptyState
          title={t("i18n-next62.scriptCastPanel.noSpeakers")}
          description={t("i18n-next62.scriptCastPanel.noSpeakersDescription")}
          actionText={
            readOnly ? undefined : t("i18n-next62.scriptCastPanel.addSpeaker")
          }
          onAction={readOnly ? undefined : onAdd}
        />
      ) : (
        cast.map((speaker) => (
          <SpeakerCard
            key={speaker.id}
            scriptId={scriptId}
            speaker={speaker}
            readOnly={readOnly}
          />
        ))
      )}
    </FlexColumn>
  );
};

export default ScriptCastPanel;
