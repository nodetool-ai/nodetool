/**
 * FalPricingFooter
 *
 * A small footer "FAL: $X" chip rendered on selected FAL nodes (BaseNode).
 * Clicking opens a Popover that shows:
 *   - the full per-call pricing breakdown,
 *   - a historical per-run cost estimate (when FAL_API_KEY is configured),
 *   - the user's FAL account credit balance (fetched on open), and
 *   - a "View on fal.ai" deep-link to the model page.
 *
 * Extracted from BaseNode.tsx so the per-node FAL logic lives in one place
 * and BaseNode only needs to render `<FalPricingFooter metadata=... selected=... />`.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { LaunchIcon } from "@nodetool-ai/ui/icons";
import { Popover, Divider, Text, Caption, FlexColumn, FlexRow, LoadingSpinner, ExternalLink, MenuItemPrimitive } from "../ui_primitives";
import { EditorButton } from "../editor_ui";
import type { NodeMetadata } from "../../stores/ApiTypes";
import {
  formatFalUnitPricingShort,
  formatFalUnitPricingTooltip,
  formatFalPerRunEstimate,
  isFalVagueBillingSummary
} from "../../utils/formatFalUnitPricing";
import {
  FAL_DASHBOARD_KEYS_URL,
  falCreditsDetailSuggestsKeysLink,
  fetchFalCredits,
  formatCredits,
  type FalCredits
} from "../../utils/falCredits";
import {
  fetchFalPricingEstimate,
  type FalPricingEstimate
} from "../../utils/fetchFalPricingEstimate";
import "./FalPricingFooter.css";

interface FalPricingFooterProps {
  metadata: NodeMetadata;
  /** Only render the chip while the parent node is selected. */
  selected: boolean;
  /**
   * Canvas chip anchored under the node. `inline`: compact chip for panels (inspector).
   * @default "nodeFooter"
   */
  variant?: "nodeFooter" | "inline";
  /**
   * When this identity changes while the menu is open, close the menu
   * (use the inspected node's id when `variant === "inline"`).
   */
  popoverResetDep?: string;
}

const FalPricingFooterInternal: React.FC<FalPricingFooterProps> = ({
  metadata,
  selected,
  variant = "nodeFooter",
  popoverResetDep
}) => {
  const { t } = useTranslation();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [creditsLoading, setCreditsLoading] = useState(false);
  const [creditsData, setCreditsData] = useState<FalCredits | null | "error">(
    null
  );
  const [estimateLoading, setEstimateLoading] = useState(false);
  const [estimateData, setEstimateData] = useState<FalPricingEstimate | null>(
    null
  );
  const menuOpen = Boolean(anchorEl);

  const handleClick = useCallback(
    async (e: React.MouseEvent<HTMLElement>) => {
      e.stopPropagation();
      e.preventDefault();
      setAnchorEl(e.currentTarget);
      const endpointId = metadata.fal_unit_pricing?.endpoint_id;
      setCreditsLoading(true);
      setEstimateLoading(true);
      setCreditsData(null);
      setEstimateData(null);

      const [creditsResult, estimateResult] = await Promise.all([
        fetchFalCredits(),
        endpointId ? fetchFalPricingEstimate(endpointId) : Promise.resolve(null),
      ]);

      setCreditsLoading(false);
      setEstimateLoading(false);
      setCreditsData(creditsResult ?? "error");
      setEstimateData(estimateResult);
    },
    [metadata.fal_unit_pricing?.endpoint_id]
  );

  const handleClose = useCallback(() => {
    setAnchorEl(null);
  }, []);

  // Close the menu whenever the parent node is deselected — matches the
  // BaseNode behavior in sketch-editor-main.
  useEffect(() => {
    if (!selected) {
      setAnchorEl(null);
    }
  }, [selected]);

  const popoverAnchorPrev = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (popoverResetDep === undefined) {
      return;
    }
    if (
      popoverAnchorPrev.current !== undefined &&
      popoverAnchorPrev.current !== popoverResetDep
    ) {
      setAnchorEl(null);
    }
    popoverAnchorPrev.current = popoverResetDep;
  }, [popoverResetDep]);

  const pricing = metadata.fal_unit_pricing ?? null;
  const vaguePrice =
    pricing != null ? isFalVagueBillingSummary(pricing) : false;
  const tierName = vaguePrice ? "warning" : "success";

  const placement = variant === "inline" ? "bottom-left" : "top-right";

  if (!selected || !pricing) {
    return null;
  }

  return (
    <>
      <EditorButton
        variant="text"
        className={`node-fal-pricing nodrag nopan fal-pricing-${variant} nt-web-fal-pricing-footer-chip`}
        data-tier={tierName}
        aria-haspopup="true"
        aria-expanded={menuOpen}
        onClick={handleClick}
      >
        {pricing.source === "live" && (
          <span
            className="nt-web-fal-pricing-footer-live-dot"
            aria-label={t("i18n-next66.node.falPricingFooter.livePrice")}
          >
            ●
          </span>
        )}
        {formatFalUnitPricingShort(pricing)}
      </EditorButton>

      <Popover
        anchorEl={anchorEl}
        open={menuOpen}
        onClose={handleClose}
        placement={placement}
        paperStyle={{ minWidth: 220 }}
      >
        <FlexColumn gap={0} className="nt-web-fal-pricing-footer-50dd26-sx-1">
          <Caption
            data-tier={tierName}
            className="nt-web-fal-pricing-footer-50dd26-sx-2 nt-web-fal-pricing-footer-tier-text"
          >
            {t("i18n-next66.node.falPricingFooter.falPricing")}
          </Caption>
          <Text
            size="small"
            className="nt-web-fal-pricing-footer-50dd26-sx-3 nt-web-fal-pricing-footer-text-secondary"
          >
            {formatFalUnitPricingTooltip(pricing)}
          </Text>
          {estimateLoading ? (
            <FlexRow gap={1} align="center" className="nt-web-fal-pricing-footer-50dd26-sx-4">
              <LoadingSpinner inline size={14} />
              <Text
                size="small"
                className="nt-web-fal-pricing-footer-text-secondary"
              >
                {t("i18n-next66.node.falPricingFooter.loadingEstimate")}
              </Text>
            </FlexRow>
          ) : estimateData != null ? (
            <Text
              size="small"
              className="nt-web-fal-pricing-footer-50dd26-sx-5 nt-web-fal-pricing-footer-text-primary"
            >
              {formatFalPerRunEstimate(
                estimateData.total_cost,
                estimateData.currency
              )}
            </Text>
          ) : null}
        </FlexColumn>

        <Divider />

        <FlexColumn gap={0} className="nt-web-fal-pricing-footer-50dd26-sx-1">
          <Caption
            className="nt-web-fal-pricing-footer-50dd26-sx-2 nt-web-fal-pricing-footer-text-secondary"
          >
            {t("i18n-next66.node.falPricingFooter.accountCredits")}
          </Caption>
          {creditsLoading ? (
            <FlexRow gap={1} align="center" className="nt-web-fal-pricing-footer-50dd26-sx-6">
              <LoadingSpinner inline size={14} />
              <Text
                size="small"
                className="nt-web-fal-pricing-footer-text-secondary"
              >
                {t("i18n-next66.node.falPricingFooter.loading")}
              </Text>
            </FlexRow>
          ) : creditsData === "error" || creditsData === null ? (
            <Text
              size="small"
              className="nt-web-fal-pricing-footer-50dd26-sx-6 nt-web-fal-pricing-footer-text-disabled"
            >
              {creditsData === "error"
                ? t("i18n-next66.node.falPricingFooter.creditsLoadFailed")
                : "—"}
            </Text>
          ) : creditsData.unavailable ? (
            <FlexColumn gap={0.5} className="nt-web-fal-pricing-footer-50dd26-sx-6">
              <Text
                size="small"
                className="nt-web-fal-pricing-footer-50dd26-sx-7 nt-web-fal-pricing-footer-text-warning"
              >
                {creditsData.detail ?? t("i18n-next66.node.falPricingFooter.creditsUnavailable")}
              </Text>
              {falCreditsDetailSuggestsKeysLink(creditsData.detail) && (
                <ExternalLink
                  href={FAL_DASHBOARD_KEYS_URL}
                  iconVariant="launch"
                  size="small"
                >
                  {t("i18n-next66.node.falPricingFooter.apiKeys")}
                </ExternalLink>
              )}
            </FlexColumn>
          ) : (
            <Text
              size="small"
              className="nt-web-fal-pricing-footer-50dd26-sx-8 nt-web-fal-pricing-footer-text-success"
            >
              {t("i18n-next66.node.falPricingFooter.creditsRemaining", {
                credits: formatCredits(creditsData)
              })}
            </Text>
          )}
        </FlexColumn>

        <Divider />

        <MenuItemPrimitive
          label={t("i18n-next66.node.falPricingFooter.viewOnFal")}
          icon={<LaunchIcon />}
          onClick={() => {
            window.open(
              `https://fal.ai/models/${pricing.endpoint_id}`,
              "_blank",
              "noopener,noreferrer"
            );
            handleClose();
          }}
        />
      </Popover>
    </>
  );
};

export const FalPricingFooter = memo(FalPricingFooterInternal);
export default FalPricingFooter;
