/** @jsxImportSource @emotion/react */
import React, { memo, useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { OpenInNewIcon, CheckCircleIcon, ExtensionOutlinedIcon } from "@nodetool-ai/ui/icons";
import { Card, Caption, Chip, EditorButton, FlexColumn, FlexRow, Text, TextLink, SPACING, getSpacingPx } from "../../ui_primitives";
import useNodePacksStore from "../../../stores/NodePacksStore";
import { useShallow } from "zustand/react/shallow";
import { useOpenPackageManagerInNewTab } from "../../../hooks/useOpenPackageManager";
import {
  ONBOARDING_ENGINES,
  ONBOARDING_NODE_PACKS,
  type OnboardingEngine,
  type OnboardingNodePack
} from "./onboardingCatalog";
import "./EngineGuide.css";

const EngineCard: React.FC<{ engine: OnboardingEngine }> = ({ engine }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const statusChip = engine.separateInstallUrl ? (
    <Chip label={t("i18n-next70.engineGuide.separateApp")} compact variant="outlined" />
  ) : engine.runtimeId ? (
    <Chip label={t("i18n-next70.engineGuide.runtime")} compact variant="outlined" />
  ) : null;

  return (
    <Card
      variant="outlined"
      padding="normal"
      sx={{ border: `1px solid ${theme.vars.palette.divider}`, backgroundColor: theme.vars.palette.background.paper }} className="nt-web-engine-guide-b7d5c3-sx-1"
    >
      <FlexColumn gap={SPACING.xs} fullHeight>
        <FlexRow gap={SPACING.xs} align="center" justify="space-between">
          <Text size="normal" weight={600}>
            {engine.name}
          </Text>
          {statusChip}
        </FlexRow>
        <Caption sx={{ color: theme.vars.palette.primary.main }}>
          {t(`i18n-next70.engineGuide.engines.${engine.id}.tagline`)}
        </Caption>
        <Caption className="nt-web-engine-guide-b7d5c3-sx-2">
          {t(`i18n-next70.engineGuide.engines.${engine.id}.description`)}
        </Caption>
        {engine.platform && (
          <Caption className="nt-web-engine-guide-b7d5c3-sx-3">
            {t(`i18n-next70.engineGuide.engines.${engine.id}.platform`)}
          </Caption>
        )}
        <FlexRow
          gap={SPACING.micro}
          className="nt-web-engine-guide-b7d5c3-sx-4"
        >
          {engine.formats.map((fmt) => (
            <Chip key={fmt} label={fmt} compact variant="outlined" />
          ))}
        </FlexRow>
        {engine.separateInstallUrl && (
          <TextLink
            href={engine.separateInstallUrl}
            external
            className="nt-web-engine-guide-b7d5c3-sx-5"
          >
            {t("i18n-next70.engineGuide.download", { name: engine.name })}{" "}
            <OpenInNewIcon fontSize="inherit" className="nt-web-engine-guide-b7d5c3-sx-6" />
          </TextLink>
        )}
        <TextLink
          href={engine.docsUrl}
          external
          className="nt-web-engine-guide-b7d5c3-sx-5"
        >
          {t("i18n-next70.engineGuide.learnMore")}{" "}
          <OpenInNewIcon fontSize="inherit" className="nt-web-engine-guide-b7d5c3-sx-6" />
        </TextLink>
      </FlexColumn>
    </Card>
  );
};

const NodePackRow: React.FC<{ pack: OnboardingNodePack }> = ({ pack }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  // Select primitives only — deriving a new array inside the selector would
  // change the snapshot on every render and loop useSyncExternalStore.
  const available = useNodePacksStore((state) => state.available);
  const install = useNodePacksStore((state) => state.install);
  const isInstalled = useNodePacksStore((state) =>
    state.installed.some((p) => p.repo_id === pack.repoId)
  );
  const isBusy = useNodePacksStore((state) => state.busyIds.includes(pack.repoId));
  const openPackageManager = useOpenPackageManagerInNewTab();

  const handleInstall = useCallback(() => {
    if (available) {
      void install(pack.repoId);
    } else {
      openPackageManager();
    }
  }, [available, install, openPackageManager, pack.repoId]);

  return (
    <FlexRow
      gap={SPACING.md}
      align="center"
      justify="space-between"
      sx={{ border: `1px solid ${theme.vars.palette.divider}`, backgroundColor: theme.vars.palette.background.paper }} className="nt-web-engine-guide-b7d5c3-sx-7"
    >
      <FlexColumn gap={SPACING.micro} className="nt-web-engine-guide-b7d5c3-sx-8">
        <Text size="small" weight={600}>
          {pack.name}
        </Text>
        <Caption className="nt-web-engine-guide-b7d5c3-sx-9">
          {t("i18n-next70.engineGuide.nodePacks.huggingFace.description")}
        </Caption>
      </FlexColumn>
      {isInstalled ? (
        <FlexRow gap={SPACING.micro} align="center" className="nt-web-engine-guide-b7d5c3-sx-10">
          <CheckCircleIcon
            sx={{ color: theme.vars.palette.success.main }} className="nt-web-engine-guide-b7d5c3-sx-11"
          />
          <Caption color="secondary">
            {t("i18n-next70.engineGuide.installed")}
          </Caption>
        </FlexRow>
      ) : (
        <EditorButton
          variant="outlined"
          density="compact"
          size="small"
          loading={isBusy}
          onClick={handleInstall}
          startIcon={<ExtensionOutlinedIcon />}
          className="nt-web-engine-guide-b7d5c3-sx-10"
        >
          {available
            ? t("i18n-next70.engineGuide.install")
            : t("i18n-next70.engineGuide.openManager")}
        </EditorButton>
      )}
    </FlexRow>
  );
};

const EngineGuide: React.FC = () => {
  const theme = useTheme();
  const { t } = useTranslation();
  const { available, refresh } = useNodePacksStore(
    useShallow((state) => ({
      available: state.available,
      refresh: state.refresh
    }))
  );
  const openPackageManager = useOpenPackageManagerInNewTab();

  useEffect(() => {
    if (available) {
      void refresh();
    }
  }, [available, refresh]);

  const engines = useMemo(() => ONBOARDING_ENGINES, []);

  return (
    <FlexColumn gap={SPACING.lg}>
      <FlexColumn gap={SPACING.sm}>
        <FlexColumn gap={SPACING.micro}>
          <Text size="big" weight={600}>
            {t("i18n-next70.engineGuide.localEngines")}
          </Text>
          <Caption className="nt-web-engine-guide-b7d5c3-sx-12">
            {t("i18n-next70.engineGuide.localEnginesDescription")}
          </Caption>
        </FlexColumn>
        <div
          css={{
            display: "grid",
            gap: getSpacingPx(SPACING.lg),
            gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))"
          }}
        >
          {engines.map((engine) => (
            <EngineCard key={engine.id} engine={engine} />
          ))}
        </div>
      </FlexColumn>

      <FlexColumn gap={SPACING.sm}>
        <FlexRow gap={SPACING.xs} align="center" justify="space-between">
          <FlexColumn gap={SPACING.micro}>
            <Text size="big" weight={600}>
              {t("i18n-next70.engineGuide.nodePacksTitle")}
            </Text>
            <Caption className="nt-web-engine-guide-b7d5c3-sx-12">
              {available
                ? t("i18n-next70.engineGuide.nodePacksAvailableDescription")
                : t("i18n-next70.engineGuide.nodePacksUnavailableDescription")}
            </Caption>
          </FlexColumn>
          <EditorButton
            variant="text"
            density="compact"
            size="small"
            endIcon={<OpenInNewIcon />}
            onClick={openPackageManager}
          >
            {t("i18n-next70.engineGuide.packageManager")}
          </EditorButton>
        </FlexRow>
        <FlexColumn gap={SPACING.xs}>
          {ONBOARDING_NODE_PACKS.map((pack) => (
            <NodePackRow key={pack.repoId} pack={pack} />
          ))}
        </FlexColumn>
        {!available && (
          <Caption sx={{ color: theme.vars.palette.text.secondary }} className="nt-web-engine-guide-b7d5c3-sx-3">
            {t("i18n-next70.engineGuide.browserDescription")}
          </Caption>
        )}
      </FlexColumn>
    </FlexColumn>
  );
};

export default memo(EngineGuide);
