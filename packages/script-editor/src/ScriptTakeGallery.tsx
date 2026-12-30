import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StarIcon, StarBorderIcon, DeleteOutlineIcon, CheckCircleIcon, PlayArrowIcon } from "@nodetool-ai/ui/icons";
import {
  FlexColumn,
  FlexRow,
  Box,
  Text,
  Divider,
  ToolbarIconButton,
  EmptyState,
  SPACING,
  selectableRowStyles
} from "@nodetool-ai/ui";
import {
  useScriptStore,
 useScriptInstance,
  type ScriptTake
} from "./ScriptStore.js";

import { useTakePlayer, useScriptTools } from "./ScriptTools.js";
export interface ScriptTakeGalleryProps {
  readOnly?: boolean;
  scriptId: string;
  lineId: string;
  takes: ScriptTake[];
  currentTakeId: string | null;
}

const TakeRow = ({
  scriptId,
  lineId,
  take,
  readOnly,
  isCurrent
}: {
  scriptId: string;
  lineId: string;
  take: ScriptTake;
  isCurrent: boolean;
  readOnly?: boolean;
}) => {
  const { t } = useTranslation();
  const { onTakeChanged, takeActions: TakeActions } = useScriptTools();
 const { store } = useScriptInstance();
 const play = useTakePlayer();
 const setCurrentTake = useScriptStore((s) => s.setCurrentTake);
  const toggleFavorite = useScriptStore((s) => s.toggleTakeFavorite);
  const removeTake = useScriptStore((s) => s.removeTake);

  const useTake = useCallback(() => {
    setCurrentTake(scriptId, lineId, take.id);
    // Round-trip the newly-selected take into the assembled timeline, if any.
    void onTakeChanged?.(scriptId, lineId, take);
  }, [setCurrentTake, scriptId, lineId, take, onTakeChanged]);

  const deleteTake = useCallback(() => {
    removeTake(scriptId, lineId, take.id);
    const line = store
      .getState()
      .getScript(scriptId)
      ?.sections.flatMap((section) => section.lines)
      .find((candidate) => candidate.id === lineId);
    const currentTake = line?.takes.find(
      (candidate) => candidate.id === line.currentTakeId
    );
    void onTakeChanged?.(scriptId, lineId, currentTake ?? null);
  }, [removeTake, scriptId, lineId, take.id, store, onTakeChanged]);

  return (
    <FlexRow
      align="center"
      gap={SPACING.sm}
      fullWidth
      aria-current={isCurrent ? "true" : undefined}
      sx={(theme) => ({
        ...selectableRowStyles(theme, { selected: isCurrent }),
        px: SPACING.xs
      })}
    >
      <ToolbarIconButton
        tooltip={t(
          isCurrent
            ? "i18n-next62.scriptTakeGallery.currentTake"
            : "i18n-next62.scriptTakeGallery.useTake"
        )}
        disabled={readOnly}
 onClick={useTake}
        icon={
          <CheckCircleIcon
            fontSize="small"
            color={isCurrent ? "primary" : "disabled"}
          />
        }
      />
      <FlexColumn gap={SPACING.none} style={{ flex: 1, minWidth: 0 }}>
        <Text
          size="small"
          truncate
          title={take.textSnapshot}
          sx={{ fontStyle: "italic" }}
        >
          {take.textSnapshot || t("i18n-next62.scriptTakeGallery.empty")}
        </Text>
        <Text size="smaller" color="secondary">
          {t("i18n-next62.scriptTakeGallery.duration", {
            seconds: (take.durationMs / 1000).toFixed(1)
          })}
          {take.voiceSnapshot ? ` · ${take.voiceSnapshot.voice}` : ""}
          {take.costCredits != null
            ? ` · ${t("i18n-next62.scriptTakeGallery.credits", {
                credits: take.costCredits
              })}`
            : ""}
        </Text>
      </FlexColumn>
      <ToolbarIconButton
        tooltip={t("i18n-next62.scriptTakeGallery.playTake")}
        onClick={() => void play(take.assetId)}
        icon={<PlayArrowIcon fontSize="small" />}
      />
      {TakeActions && <TakeActions take={take}
        tooltip={t("i18n-next62.scriptTakeGallery.sendToWorkflow")}
      />}
      <ToolbarIconButton
        tooltip={t(
          take.favorite
            ? "i18n-next62.scriptTakeGallery.unfavorite"
            : "i18n-next62.scriptTakeGallery.favorite"
        )}
        disabled={readOnly}
 onClick={() => toggleFavorite(scriptId, lineId, take.id)}
        icon={
          take.favorite ? (
            <StarIcon fontSize="small" color="warning" />
          ) : (
            <StarBorderIcon fontSize="small" />
          )
        }
      />
      <ToolbarIconButton
        tooltip={t("i18n-next62.scriptTakeGallery.deleteTake")}
        disabled={readOnly}
 onClick={deleteTake}
        icon={<DeleteOutlineIcon fontSize="small" />}
      />
    </FlexRow>
  );
};

/** Popover body: the ordered take history for one line. */
const ScriptTakeGallery = ({
  scriptId,
  lineId,
  takes,
 readOnly,
  currentTakeId
}: ScriptTakeGalleryProps) => {
  const { t } = useTranslation();
  if (takes.length === 0) {
    return (
      <Box sx={{ minWidth: 260, padding: SPACING.md }}>
        <EmptyState
          title={t("i18n-next62.scriptTakeGallery.noTakes")}
          description={t("i18n-next62.scriptTakeGallery.noTakesDescription")}
        />
      </Box>
    );
  }
  return (
    <FlexColumn
      gap={SPACING.xs}
      sx={{ minWidth: 320, padding: SPACING.md }}
    >
      <Text size="smaller" color="secondary">
        {t("i18n-next62.scriptTakeGallery.takeCount", { count: takes.length })}
      </Text>
      <Divider />
      {takes
        .slice()
        .reverse()
        .map((take) => (
          <TakeRow
            key={take.id}
            scriptId={scriptId}
            lineId={lineId}
            take={take}
            isCurrent={take.id === currentTakeId}
 readOnly={readOnly}
          />
        ))}
    </FlexColumn>
  );
};

export default ScriptTakeGallery;
