import { useTheme } from "@mui/material/styles";
import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip, Text, Divider } from "../ui_primitives";
import { NodeMetadata } from "../../stores/ApiTypes";
import { colorForType, descriptionForType } from "../../config/data_types";
import { hexToRgba } from "../../utils/ColorUtils";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import { titleizeString } from "../../utils/titleizeString";
import { formatNodeDocumentation } from "../../stores/formatNodeDocumentation";
import { HighlightText } from "../ui_primitives";
import {
  formatFalUnitPricingShort,
  formatFalUnitPricingTooltip,
  isFalVagueBillingSummary
} from "../../utils/formatFalUnitPricing";
import KieCreditsFooter from "../node/KieCreditsFooter";
import { isKieNodeMetadata } from "../../utils/isKieNode";
import {
  formatKieUnitPricingShort,
  formatKieUnitPricingTooltip,
  isKieVagueBillingSummary,
} from "../../utils/formatKieUnitPricing";
import isEqual from "../../utils/isEqual";
import "./NodeInfo.css";

interface NodeInfoProps {
  nodeMetadata: NodeMetadata;
  showConnections?: boolean;
  menuWidth?: number;
}

const NodeInfo: React.FC<NodeInfoProps> = ({
  nodeMetadata,
  menuWidth = 300,
  showConnections = true
}) => {
  const { t } = useTranslation();
  const searchTerm = useNodeMenuStore((state) => state.searchTerm);
  const setSearchTerm = useNodeMenuStore((state) => state.setSearchTerm);

  const description = useMemo(
    () =>
      formatNodeDocumentation(
        nodeMetadata?.description || "",
        searchTerm,
        nodeMetadata.searchInfo
      ),
    [nodeMetadata, searchTerm]
  );

  const handleTagClick = useCallback(
    (tag: string) => () => {
      setSearchTerm(tag.trim());
    },
    [setSearchTerm]
  );

  const renderTags = (tags: string = "") => {
    return tags?.split(",").map((tag) => {
      const trimmedTag = tag.trim();
      const handler = handleTagClick(trimmedTag);
      return (
        <span
          onClick={handler}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handler();
            }
          }}
          key={trimmedTag}
          role="button"
          tabIndex={0}
          className="tag"
        >
          {trimmedTag}
        </span>
      );
    });
  };

  const theme = useTheme();
  return (
    <div className="nt-web-node-info-af462f-node-info-styles" style={{ width: menuWidth }}>
      <div className="title-container">
        <Text className="node-title">
          {titleizeString(nodeMetadata.title)}
        </Text>
      </div>
      <div className="node-description">
        <HighlightText
          text={description.description}
          query={searchTerm}
          matchStyle="primary"
        />
      </div>
      <Text className="node-tags">
        {renderTags(description.tags.join(", "))}
      </Text>
      <Text component="div" className="node-usecases">
        {description.useCases.raw && (
          <>
            <HighlightText
              text={description.useCases.raw}
              query={searchTerm}
              matchStyle="primary"
              isBulletList={true}
            />
          </>
        )}
      </Text>

      <Divider className="nt-web-node-info-af462f-sx-1" />

      {nodeMetadata.fal_unit_pricing && (
        <Tooltip
          placement="top-start"
          title={
            <Text className="nt-web-node-info-af462f-sx-2">
              {formatFalUnitPricingTooltip(nodeMetadata.fal_unit_pricing)}
            </Text>
          }
        >
          <Text
            size="small"
            weight={600}
            sx={{ color: isFalVagueBillingSummary(nodeMetadata.fal_unit_pricing)
                ? theme.vars.palette.warning.main
                : theme.vars.palette.success.main }} className="nt-web-node-info-af462f-sx-3"
          >
            FAL: {formatFalUnitPricingShort(nodeMetadata.fal_unit_pricing)}
          </Text>
        </Tooltip>
      )}

      {isKieNodeMetadata(nodeMetadata) && nodeMetadata.kie_unit_pricing && (
        <Tooltip
          placement="top-start"
          title={
            <Text className="nt-web-node-info-af462f-sx-2">
              {formatKieUnitPricingTooltip(nodeMetadata.kie_unit_pricing)}
            </Text>
          }
        >
          <Text
            size="small"
            weight={600}
            sx={{ color: isKieVagueBillingSummary(nodeMetadata.kie_unit_pricing)
                ? theme.vars.palette.warning.main
                : theme.vars.palette.success.main }} className="nt-web-node-info-af462f-sx-3"
          >
            KIE: {formatKieUnitPricingShort(nodeMetadata.kie_unit_pricing)}
          </Text>
        </Tooltip>
      )}

      {isKieNodeMetadata(nodeMetadata) && !nodeMetadata.kie_unit_pricing && (
        <KieCreditsFooter metadata={nodeMetadata} selected variant="inline" />
      )}

      {showConnections && (
        <div className="inputs-outputs">
          <div className="inputs">
            <Text component="h4" size="smaller" color="secondary">
              {t("i18n-next50-node-menu.nodeInfo.inputs")}
            </Text>
            {nodeMetadata.properties.map((property) => (
              <div key={property.name} className="item">
                <Tooltip
                  placement="top-start"
                  title={property.description}
                >
                  <Text
                    size="small"
                    weight={400}
                    className={
                      property.description ? "property description" : "property"
                    }
                  >
                    {property.name}
                  </Text>
                </Tooltip>
                <Tooltip
                  placement="top-end"
                  title={descriptionForType(property.type.type || "")}
                >
                  <Text
                    size="small"
                    weight={400}
                    className="type"
                    style={{
                      borderColor: hexToRgba(colorForType(property.type.type), 0.4)
                    }}
                  >
                    {property.type.type}
                  </Text>
                </Tooltip>
              </div>
            ))}
          </div>
          <div className="outputs">
            <Text component="h4" size="smaller" color="secondary">
              {t("i18n-next50-node-menu.nodeInfo.outputs")}
            </Text>
            {nodeMetadata.outputs.map((property) => (
              <div key={property.name} className="item">
                <Text size="small" weight={400} className="property">
                  {property.name}
                </Text>
                <Tooltip
                  placement="top-end"
                  title={descriptionForType(property.type.type || "")}
                >
                  <Text
                    size="small"
                    weight={400}
                    className="type"
                    style={{
                      borderColor: hexToRgba(colorForType(property.type.type), 0.4)
                    }}
                  >
                    {property.type.type}
                  </Text>
                </Tooltip>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default memo(NodeInfo, isEqual);
