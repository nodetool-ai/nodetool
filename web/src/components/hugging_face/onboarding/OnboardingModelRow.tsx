/** @jsxImportSource @emotion/react */
import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { DownloadIcon, CheckCircleIcon } from "@nodetool-ai/ui/icons";
import { Box, Caption, Chip, EditorButton, FlexColumn, FlexRow, Text, Tooltip, SPACING, createPadding } from "../../ui_primitives";
import { useModelDownloadStore } from "../../../stores/ModelDownloadStore";
import { DownloadProgress } from "../DownloadProgress";
import {
  getEngine,
  type FitLevel,
  type OnboardingModel
} from "./onboardingCatalog";
import "./OnboardingModelRow.css";

interface OnboardingModelRowProps {
  entry: OnboardingModel;
  fit: FitLevel;
  downloaded: boolean;
  onDownload: (entry: OnboardingModel) => void;
}

const FIT_COLOR = {
  fits: "success",
  tight: "warning",
  over: "error",
  unknown: "default"
} satisfies Record<FitLevel, "success" | "warning" | "error" | "default">;

const OnboardingModelRow: React.FC<OnboardingModelRowProps> = ({
  entry,
  fit,
  downloaded,
  onDownload
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const downloadId = entry.model.repo_id || entry.model.id;
  const download = useModelDownloadStore((state) => state.downloads[downloadId]);
  const engine = getEngine(entry.engine);

  const handleDownload = useCallback(() => {
    onDownload(entry);
  }, [onDownload, entry]);

  return (
    <FlexColumn
      gap={SPACING.xs}
      sx={{ padding: createPadding(theme, SPACING.lg, SPACING.xl), border: `1px solid ${theme.vars.palette.divider}`, backgroundColor: theme.vars.palette.background.paper }} className="nt-web-onboarding-model-row-e251c4-sx-1"
    >
      <FlexRow gap={SPACING.md} align="flex-start" justify="space-between">
        <FlexColumn gap={SPACING.micro} className="nt-web-onboarding-model-row-e251c4-sx-2">
          <FlexRow gap={SPACING.xs} align="center" wrap>
            <Text size="normal" weight={600} className="nt-web-onboarding-model-row-e251c4-sx-3">
              {entry.name}
            </Text>
            {entry.featured && (
              <Chip label={t("i18n-next33.models.popular")} compact color="primary" variant="outlined" />
            )}
            {engine && (
              <Tooltip title={engine.description}>
                <Chip label={engine.name} compact variant="outlined" />
              </Tooltip>
            )}
          </FlexRow>
          <Caption className="nt-web-onboarding-model-row-e251c4-sx-4">
            {entry.blurb}
          </Caption>
          <FlexRow
            gap={SPACING.xs}
            align="center"
            className="nt-web-onboarding-model-row-e251c4-sx-5"
          >
            <Caption className="nt-web-onboarding-model-row-e251c4-sx-6">
              ~{entry.approxSizeGb} GB{entry.quant ? ` · ${entry.quant}` : ""}
            </Caption>
            <Caption className="nt-web-onboarding-model-row-e251c4-sx-7">·</Caption>
            <Caption className="nt-web-onboarding-model-row-e251c4-sx-6">
              {t("i18n-next33.models.memoryEstimate", { count: entry.minVramGb })}
            </Caption>
          </FlexRow>
        </FlexColumn>

        <FlexColumn gap={SPACING.xs} align="flex-end" className="nt-web-onboarding-model-row-e251c4-sx-8">
          <Chip
            label={t(`i18n-next33.models.fit.${fit}`)}
            compact
            color={FIT_COLOR[fit]}
          />
          {downloaded ? (
            <FlexRow gap={SPACING.micro} align="center">
              <CheckCircleIcon
                sx={{ color: theme.vars.palette.success.main }} className="nt-web-onboarding-model-row-e251c4-sx-9"
              />
              <Caption color="secondary">{t("i18n-next33.models.installed")}</Caption>
            </FlexRow>
          ) : (
            <EditorButton
              variant={fit === "over" ? "outlined" : "contained"}
              density="compact"
              size="small"
              startIcon={<DownloadIcon />}
              onClick={handleDownload}
            >
              {t("i18n-next33.models.download")}
            </EditorButton>
          )}
        </FlexColumn>
      </FlexRow>

      {download && (
        <Box className="nt-web-onboarding-model-row-e251c4-sx-10">
          <DownloadProgress name={downloadId} />
        </Box>
      )}
    </FlexColumn>
  );
};

export default memo(OnboardingModelRow);
