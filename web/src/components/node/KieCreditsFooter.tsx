/**
 * KieCreditsFooter
 *
 * Pricing chip + popover for kie.ai nodes (list price when known, account
 * credits on open). Mirrors FalPricingFooter where kie exposes pricing data.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { LaunchIcon } from "@nodetool-ai/ui/icons";
import { Popover, Divider, Text, Caption, FlexColumn, FlexRow, LoadingSpinner, ExternalLink, MenuItemPrimitive } from "../ui_primitives";
import { EditorButton } from "../editor_ui";
import type { NodeMetadata, ProviderCost } from "../../stores/ApiTypes";
import { isKieNodeMetadata } from "../../utils/isKieNode";
import {
  KIE_API_KEY_URL,
  KIE_BILLING_URL,
  KIE_PRICING_URL,
  fetchKieCredits,
  formatKieCredits,
  kieCreditsDetailSuggestsKeysLink,
  type KieCredits,
} from "../../utils/kieCredits";
import { useNodeProviderCost } from "../../hooks/nodes/useNodeExecState";
import {
  formatKieUnitPricingShort,
  formatKieUnitPricingTooltip,
  isKieVagueBillingSummary,
  kiePricingExternalUrl,
} from "../../utils/formatKieUnitPricing";
import { isNumber } from "../../utils/typePredicates";
import "./KieCreditsFooter.css";

/**
 * Format a kie node's actual last-run charge. Since #3426, `provider_cost.amount`
 * is USD with the credit count carried in `quantity` — show both so it reads in
 * the credits users buy and the dollars actually billed.
 */
function formatKieLastRun(cost: ProviderCost): string {
  const parts: string[] = [];
  if (
    cost.billing_unit === "credits" &&
    cost.quantity != null &&
    Number.isFinite(cost.quantity)
  ) {
    parts.push(formatKieCredits({ credit_balance: cost.quantity }));
  }
  if (
    cost.currency === "USD" &&
    isNumber(cost.amount) &&
    Number.isFinite(cost.amount)
  ) {
    parts.push(`$${cost.amount.toFixed(4)}`);
  }
  if (parts.length === 0 && isNumber(cost.amount)) {
    return `${cost.amount}${cost.unit ? ` ${cost.unit}` : ""}`;
  }
  return parts.join(" · ");
}

interface KieCreditsFooterProps {
  metadata: NodeMetadata;
  /** Only render the chip while the parent node is selected. */
  selected: boolean;
  nodeId?: string;
  workflowId?: string;
  variant?: "nodeFooter" | "inline";
  popoverResetDep?: string;
}

const KieCreditsFooterInternal: React.FC<KieCreditsFooterProps> = ({
  metadata,
  selected,
  nodeId,
  workflowId,
  variant = "nodeFooter",
  popoverResetDep,
}) => {
  const { t } = useTranslation();
  const lastRunCost = useNodeProviderCost(workflowId ?? "", nodeId ?? "");
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [creditsLoading, setCreditsLoading] = useState(false);
  const [creditsData, setCreditsData] = useState<KieCredits | null | "error">(
    null,
  );
  const menuOpen = Boolean(anchorEl);

  const pricing = metadata.kie_unit_pricing ?? null;
  const vaguePrice =
    pricing != null ? isKieVagueBillingSummary(pricing) : false;
  const tierName = pricing ? (vaguePrice ? "warning" : "success") : "info";

  const handleClick = useCallback(async (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    e.preventDefault();
    setAnchorEl(e.currentTarget);
    setCreditsLoading(true);
    setCreditsData(null);
    const result = await fetchKieCredits();
    setCreditsLoading(false);
    setCreditsData(result ?? "error");
  }, []);

  const handleClose = useCallback(() => {
    setAnchorEl(null);
  }, []);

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

  const placement = variant === "inline" ? "bottom-left" : "top-right";

  if (!selected || !isKieNodeMetadata(metadata)) {
    return null;
  }

  const chipLabel = pricing
    ? formatKieUnitPricingShort(pricing)
    : t("screen_editor.kieCredits.label");

  return (
    <>
      <EditorButton
        variant="text"
        className={`node-kie-pricing nodrag nopan kie-pricing-${variant} nt-web-kie-credits-footer-chip`}
        data-tier={tierName}
        aria-haspopup="true"
        aria-expanded={menuOpen}
        onClick={handleClick}
      >
        {pricing?.source === "live" && (
          <span
            className="nt-web-kie-credits-footer-live-dot"
            aria-label={t("screen_editor.kieCredits.livePrice")}
          >
            ●
          </span>
        )}
        {chipLabel}
      </EditorButton>

      <Popover
        anchorEl={anchorEl}
        open={menuOpen}
        onClose={handleClose}
        placement={placement}
        paperStyle={{ minWidth: 220 }}
      >
        {pricing ? (
          <>
            <FlexColumn gap={0} className="nt-web-kie-credits-footer-231ab1-sx-1">
              <Caption
                data-tier={tierName}
                className="nt-web-kie-credits-footer-231ab1-sx-2 nt-web-kie-credits-footer-tier-text"
              >
                {t("screen_editor.kieCredits.pricing")}
              </Caption>
              <Text
                size="small"
                className="nt-web-kie-credits-footer-231ab1-sx-3 nt-web-kie-credits-footer-text-secondary"
              >
                {formatKieUnitPricingTooltip(pricing)}
              </Text>
            </FlexColumn>
            <Divider />
          </>
        ) : (
          <>
            <FlexColumn gap={0} className="nt-web-kie-credits-footer-231ab1-sx-1">
              <Caption
                data-tier={tierName}
                className="nt-web-kie-credits-footer-231ab1-sx-2 nt-web-kie-credits-footer-tier-text"
              >
                kie.ai
              </Caption>
              <Text
                size="small"
                className="nt-web-kie-credits-footer-231ab1-sx-4 nt-web-kie-credits-footer-text-secondary"
              >
                {t("screen_editor.kieCredits.noBundledPrice")}
              </Text>
            </FlexColumn>
            <Divider />
          </>
        )}

        <FlexColumn gap={0} className="nt-web-kie-credits-footer-231ab1-sx-1">
          <Caption
            className="nt-web-kie-credits-footer-231ab1-sx-2 nt-web-kie-credits-footer-text-secondary"
          >
            {t("screen_editor.kieCredits.accountCredits")}
          </Caption>
          {creditsLoading ? (
            <FlexRow gap={1} align="center" className="nt-web-kie-credits-footer-231ab1-sx-4">
              <LoadingSpinner inline size={14} />
              <Text
                size="small"
                className="nt-web-kie-credits-footer-text-secondary"
              >
                {t("screen_editor.kieCredits.loading")}
              </Text>
            </FlexRow>
          ) : creditsData === "error" || creditsData === null ? (
            <Text
              size="small"
              className="nt-web-kie-credits-footer-231ab1-sx-4 nt-web-kie-credits-footer-text-disabled"
            >
              {creditsData === "error" ? t("screen_editor.kieCredits.loadError") : "—"}
            </Text>
          ) : creditsData.unavailable ? (
            <FlexColumn gap={0.5} className="nt-web-kie-credits-footer-231ab1-sx-4">
              <Text
                size="small"
                className="nt-web-kie-credits-footer-231ab1-sx-5 nt-web-kie-credits-footer-text-warning"
              >
                {creditsData.detail ?? t("screen_editor.kieCredits.unavailable")}
              </Text>
              {kieCreditsDetailSuggestsKeysLink(creditsData.detail) && (
                <ExternalLink
                  href={KIE_API_KEY_URL}
                  iconVariant="launch"
                  size="small"
                >
                  {t("screen_editor.kieCredits.apiKeys")}
                </ExternalLink>
              )}
            </FlexColumn>
          ) : (
            <Text
              size="small"
              className="nt-web-kie-credits-footer-231ab1-sx-6 nt-web-kie-credits-footer-text-success"
            >
              {t("screen_editor.kieCredits.remaining", { credits: formatKieCredits(creditsData) })}
            </Text>
          )}
        </FlexColumn>

        {lastRunCost?.provider === "kie" ? (
          <>
            <Divider />
            <FlexColumn gap={0} className="nt-web-kie-credits-footer-231ab1-sx-1">
              <Caption
                className="nt-web-kie-credits-footer-231ab1-sx-2 nt-web-kie-credits-footer-text-secondary"
              >
                {t("screen_editor.kieCredits.lastRun")}
              </Caption>
              <Text
                size="small"
                className="nt-web-kie-credits-footer-231ab1-sx-6 nt-web-kie-credits-footer-text-info"
              >
                {formatKieLastRun(lastRunCost)}
              </Text>
            </FlexColumn>
          </>
        ) : null}

        <Divider />

        <MenuItemPrimitive
          label={t("screen_editor.kieCredits.viewPricing")}
          icon={<LaunchIcon />}
          onClick={() => {
            window.open(
              pricing ? kiePricingExternalUrl(pricing) : KIE_PRICING_URL,
              "_blank",
              "noopener,noreferrer",
            );
            handleClose();
          }}
        />

        <MenuItemPrimitive
          label={t("screen_editor.kieCredits.topUp")}
          icon={<LaunchIcon />}
          onClick={() => {
            window.open(KIE_BILLING_URL, "_blank", "noopener,noreferrer");
            handleClose();
          }}
        />
      </Popover>
    </>
  );
};

export const KieCreditsFooter = memo(KieCreditsFooterInternal);
export default KieCreditsFooter;
