import React from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  Text,
  Caption,
  Chip,
  FlexRow,
  FlexColumn,
  CopyButton,
  SPACING
} from "../../ui_primitives";
import type {
  ModelCompatibilityResult,
  NodeCompatibilityInfo
} from "./useModelCompatibility";
import type { UnifiedModel } from "../../../stores/ApiTypes";
import { VerifiedRoundedIcon, CheckCircleOutlineRoundedIcon, TerminalRoundedIcon } from "@nodetool-ai/ui/icons";
import "./ModelCompatibilityDialog.css";

const NodeList: React.FC<{
  items: NodeCompatibilityInfo[];
  labelKey: string;
  isRecommended?: boolean;
}> = ({ items, labelKey, isRecommended }) => {
  const { t } = useTranslation();
  if (items.length === 0) {
    return (
      <Text size="small" className="empty-state">
        {t("i18n-next29.compatibility.emptyNodes", { category: t(`i18n-next29.compatibility.${labelKey}`) })}
      </Text>
    );
  }

  return (
    <FlexColumn className="node-list" padding={0}>
      {items.map((node, index) => (
        <FlexColumn
          key={node.nodeType}
          className={`node-list-item ${isRecommended ? "recommended-item" : ""}`}
          style={{ animationDelay: `${index * 0.05}s` }}
        >
          <FlexRow
            justify="space-between"
            align="center"
            fullWidth
            className="node-row"
          >
            <FlexColumn className="node-info">
              <FlexRow align="center" className="node-title-row">
                <Text className="node-title" title={node.title}>
                  {node.title}
                </Text>
                {isRecommended && (
                  <Chip
                    label={t("i18n-next29.compatibility.bestMatch")}
                    compact
                    color="primary"
                    variant="outlined"
                  />
                )}
              </FlexRow>
              <FlexRow align="center" className="node-type">
                <TerminalRoundedIcon fontSize="inherit" />
                {node.nodeType}
              </FlexRow>
              {node.propertyNames.length > 0 && (
                <FlexRow className="node-meta" wrap>
                  {node.propertyNames.map((name) => (
                    <Chip
                      key={name}
                      size="small"
                      label={name}
                      className="property-chip"
                      variant="outlined"
                    />
                  ))}
                </FlexRow>
              )}
            </FlexColumn>
            <div className="copy-button">
              <CopyButton
                value={node.nodeType}
                tooltip={t("i18n-next29.compatibility.copyNodeType")}
                tooltipPlacement="left"
              />
            </div>
          </FlexRow>
        </FlexColumn>
      ))}
    </FlexColumn>
  );
};

interface ModelCompatibilityDialogProps {
  open: boolean;
  onClose: () => void;
  model: UnifiedModel;
  compatibility: ModelCompatibilityResult;
}

const ModelCompatibilityDialog: React.FC<ModelCompatibilityDialogProps> = ({
  open,
  onClose,
  model,
  compatibility
}) => {
  const { t } = useTranslation();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      title={t("i18n-next29.compatibility.title")}
    >
      <div className="nt-model-compatibility-dialog">
        <FlexColumn gap={SPACING.lg}>
          <Caption
            className="model-id nt-web-model-compatibility-dialog-9a993b-sx-1"
          >
            {model.repo_id || model.name}
          </Caption>

          <FlexColumn className="compatibility-section" gap={SPACING.xs}>
            <FlexRow
              justify="space-between"
              align="center"
              className="section-header"
              fullWidth
            >
              <FlexRow gap={SPACING.xs} align="center">
                <VerifiedRoundedIcon
                  fontSize="small"
                  className="nt-web-model-compatibility-dialog-9a993b-sx-2"
                />
                <Text size="small" weight={600} className="nt-web-model-compatibility-dialog-9a993b-sx-2">
                  {t("i18n-next29.compatibility.recommendedNodes")}
                </Text>
              </FlexRow>
              <Caption color="secondary">
                {t("i18n-next29.compatibility.matches", { count: compatibility.recommended.length })}
              </Caption>
            </FlexRow>
            <NodeList
              items={compatibility.recommended}
              labelKey="recommended"
              isRecommended
            />
          </FlexColumn>

          <FlexColumn
            className="compatibility-section nt-web-model-compatibility-dialog-9a993b-sx-3"
            gap={SPACING.xs}
           
          >
            <FlexRow
              justify="space-between"
              align="center"
              className="section-header"
              fullWidth
            >
              <FlexRow gap={SPACING.xs} align="center">
                <CheckCircleOutlineRoundedIcon
                  fontSize="small"
                  className="nt-web-model-compatibility-dialog-9a993b-sx-4"
                />
                <Text size="small" weight={600}>
                  {t("i18n-next29.compatibility.compatibleNodes")}
                </Text>
              </FlexRow>
              <Caption color="secondary">
                {t("i18n-next29.compatibility.matches", { count: compatibility.compatible.length })}
              </Caption>
            </FlexRow>
            <NodeList items={compatibility.compatible} labelKey="compatible" />
          </FlexColumn>
        </FlexColumn>
      </div>
    </Dialog>
  );
};

export default ModelCompatibilityDialog;
