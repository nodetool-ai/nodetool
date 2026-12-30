import React, { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { ComputerIcon, StorageOutlinedIcon, CheckCircleOutlineIcon, OpenInNewIcon } from "@nodetool-ai/ui/icons";
import { Card, Caption, EditorButton, FlexColumn, FlexRow, Text, SPACING } from "../../ui_primitives";
import type { UnifiedModel } from "../../../stores/ApiTypes";
import { formatBytes } from "../../../utils/modelFormatting";
import { ModelStat } from "../ModelStat";
import { isInstalledModel, isManageableModel } from "./useModels";
import "./LocalModelsHero.css";

const DOCS_URL = "https://docs.nodetool.ai/models-and-providers";

interface LocalModelsHeroProps {
  models: UnifiedModel[];
}

/** What this machine currently holds: how many models, and how much disk. */
const LocalModelsHero: React.FC<LocalModelsHeroProps> = ({ models }) => {
  const theme = useTheme();
  const { t } = useTranslation();

  const stats = useMemo(() => {
    const installed = models.filter(
      (m) => isManageableModel(m) && isInstalledModel(m)
    );
    return {
      count: installed.length,
      size: formatBytes(
        installed.reduce((sum, m) => sum + (m.size_on_disk || 0), 0)
      )
    };
  }, [models]);

  return (
    <Card
      variant="outlined"
      padding="comfortable"
      sx={{ border: `1px solid ${theme.vars.palette.divider}`, backgroundColor: theme.vars.palette.background.paper }} className="nt-web-local-models-hero-808148-sx-1"
    >
      <FlexColumn gap={SPACING.md}>
        <FlexRow align="center" gap={SPACING.md} className="nt-web-local-models-hero-808148-sx-2">
          <FlexRow
            align="center"
            justify="center"
            sx={{ backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.12)`, color: theme.vars.palette.primary.main }} className="nt-web-local-models-hero-808148-sx-3"
          >
            <ComputerIcon size="lg" />
          </FlexRow>
          <Text size="normal" weight={600}>
            {t("i18n-next70.localModelsHero.title")}
          </Text>
        </FlexRow>

        <Caption className="nt-web-local-models-hero-808148-sx-4">
          {t("i18n-next70.localModelsHero.description")}
        </Caption>

        <FlexRow gap={SPACING.xl} align="flex-start">
          <ModelStat
            value={String(stats.count)}
            label={t("i18n-next70.localModelsHero.installed")}
            icon={
              <CheckCircleOutlineIcon
                sx={{ color: theme.vars.palette.success.main }} className="nt-web-local-models-hero-808148-sx-5"
              />
            }
          />
          <ModelStat
            value={stats.size}
            label={t("i18n-next70.localModelsHero.onDisk")}
            icon={
              <StorageOutlinedIcon
                sx={{ color: theme.vars.palette.text.secondary }} className="nt-web-local-models-hero-808148-sx-5"
              />
            }
          />
        </FlexRow>

        <EditorButton
          density="compact"
          variant="outlined"
          size="small"
          fullWidth
          endIcon={<OpenInNewIcon />}
          onClick={() => window.open(DOCS_URL, "_blank", "noopener,noreferrer")}
        >
          {t("i18n-next70.localModelsHero.learnMore")}
        </EditorButton>
      </FlexColumn>
    </Card>
  );
};

export default memo(LocalModelsHero);
