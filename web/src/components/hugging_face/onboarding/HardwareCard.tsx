import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { MemoryIcon, DeveloperBoardIcon } from "@nodetool-ai/ui/icons";
import { Box, Card, Caption, Chip, Tooltip, FlexColumn, FlexRow, SelectField, Text, SPACING } from "../../ui_primitives";
import { useModelManagerStore } from "../../../stores/ModelManagerStore";
import { ModelStat } from "../ModelStat";
import type { HardwareProfile } from "./useHardwareProfile";
import "./HardwareCard.css";

interface HardwareCardProps {
  profile: HardwareProfile;
  /**
   * Narrow-column layout: header, stats, and the budget select stack instead
   * of sitting on one row. Used by the model manager's info rail.
   */
  dense?: boolean;
}

const AUTO_VALUE = "auto";
const OVERRIDE_VALUES = ["4", "6", "8", "12", "16", "24", "32", "48"];

const budgetNoteKey = (profile: HardwareProfile): string => {
  switch (profile.budgetSource) {
    case "gpu":
      return "gpu";
    case "unified-memory":
      return "unifiedMemory";
    case "manual":
      return "manual";
    default:
      return "unknown";
  }
};

const gb = (value: number | null | undefined, unavailable: string): string =>
  value != null ? `${Math.round(value)} GB` : unavailable;

/** Tier labels read "Name — what it runs"; the chip shows the name only. */
const tierName = (label: string): string => label.split("—")[0].trim();

const HardwareCard: React.FC<HardwareCardProps> = ({
  profile,
  dense = false
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const setVramOverrideGb = useModelManagerStore(
    (state) => state.setVramOverrideGb
  );
  const override = useModelManagerStore((state) => state.vramOverrideGb);

  const handleOverrideChange = useCallback(
    (value: string) => {
      setVramOverrideGb(value === AUTO_VALUE ? null : Number(value));
    },
    [setVramOverrideGb]
  );

  const selectValue = useMemo(
    () => (override != null && override > 0 ? String(override) : AUTO_VALUE),
    [override]
  );
  const overrideOptions = useMemo(
    () => [
      { value: AUTO_VALUE, label: t("i18n-next33.hardware.autoDetect") },
      ...OVERRIDE_VALUES.map((value) => ({ value, label: `${value} GB` }))
    ],
    [t]
  );
  const hardwareTier = profile.tier ? t(`i18n-next33.hardware.tiers.${profile.tier}`) : null;

  const header = (
    <FlexRow gap={SPACING.md} align="center" className="nt-web-hardware-card-c4041b-sx-1">
      <FlexRow
        align="center"
        justify="center"
        sx={{ width: dense ? 36 : 44, height: dense ? 36 : 44, minWidth: dense ? 36 : 44, backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.12)`, color: theme.vars.palette.primary.main }} className="nt-web-hardware-card-c4041b-sx-2"
      >
        <DeveloperBoardIcon sx={{ fontSize: dense ? 20 : 22 }} />
      </FlexRow>
      <FlexColumn className="nt-web-hardware-card-c4041b-sx-1">
        <FlexRow gap={SPACING.xs} align="center" wrap>
          <Text size="normal" weight={600}>
            {t("i18n-next33.hardware.yourMachine")}
          </Text>
          {profile.tier && hardwareTier && (
            <Tooltip title={hardwareTier}>
              <Chip
                label={tierName(hardwareTier)}
                compact
                variant="outlined"
                className="nt-web-hardware-card-c4041b-sx-3"
              />
            </Tooltip>
          )}
        </FlexRow>
        {!dense && (
          <Caption className="nt-web-hardware-card-c4041b-sx-4">
            {t(`i18n-next33.hardware.budgetNotes.${budgetNoteKey(profile)}`)}
          </Caption>
        )}
      </FlexColumn>
    </FlexRow>
  );

  const stats = (
    <>
      <ModelStat
        icon={<DeveloperBoardIcon size="xs" />}
        label={t("i18n-next33.hardware.gpuMemory")}
        value={gb(profile.vramGb, t("i18n-next33.hardware.unavailable"))}
      />
      <ModelStat
        icon={<MemoryIcon size="xs" />}
        label={t("i18n-next33.hardware.systemRam")}
        value={gb(profile.ramGb, t("i18n-next33.hardware.unavailable"))}
      />
      <ModelStat
        label={t("i18n-next33.hardware.modelBudget")}
        value={profile.budgetGb != null ? `${profile.budgetGb} GB` : t("i18n-next33.hardware.notSet")}
        highlight
      />
    </>
  );

  const budgetSelect = (
    <FlexColumn gap={SPACING.micro} className="nt-web-hardware-card-c4041b-sx-5">
      <Caption className="nt-web-hardware-card-c4041b-sx-6">
        {t("i18n-next33.hardware.setGpuMemory")}
      </Caption>
      <SelectField
        label={t("i18n-next33.hardware.gpuMemoryBudget")}
        hideLabel
        variant="outlined"
        value={selectValue}
        onChange={handleOverrideChange}
        options={overrideOptions}
      />
    </FlexColumn>
  );

  return (
    <Card
      variant="outlined"
      padding="comfortable"
      sx={{ border: `1px solid ${theme.vars.palette.divider}`, backgroundColor: theme.vars.palette.background.paper }} className="nt-web-hardware-card-c4041b-sx-7"
    >
      {dense ? (
        <FlexColumn gap={SPACING.md}>
          {header}
          <Caption className="nt-web-hardware-card-c4041b-sx-8">
            {t(`i18n-next33.hardware.budgetNotes.${budgetNoteKey(profile)}`)}
          </Caption>
          <Box
            className="nt-web-hardware-card-c4041b-sx-9"
          >
            {stats}
          </Box>
          {budgetSelect}
        </FlexColumn>
      ) : (
        <FlexRow
          gap={SPACING.md}
          align="center"
          justify="space-between"
          wrap
        >
          {header}
          <FlexRow gap={SPACING.lg} align="center" wrap>
            {stats}
            {budgetSelect}
          </FlexRow>
        </FlexRow>
      )}
    </Card>
  );
};

export default memo(HardwareCard);
