/**
 * CostEstimateSummary
 *
 * The plan-before-spend table: one row per AI-model node (provider / model /
 * units / cost, unknown-price nodes flagged), an honestly-labeled total, and
 * the price-source credit. Pure presentation over
 * {@link useCostEstimateSummary} — any surface that wants a cost estimate
 * mounts this instead of the editor's `WorkflowCostEstimatePanel`, which adds
 * only the section header around it.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { HelpOutlineIcon } from "@nodetool-ai/ui/icons";
import type { WorkflowCostEstimateDetail } from "@nodetool-ai/node-sdk/cost-estimate";
import { Box, Caption, ExternalLink, Tooltip } from "../ui_primitives";
import { genspendPricingCatalog } from "@nodetool-ai/model-pricing/genspend-catalog";
import { useCostEstimateSummary } from "./useCostEstimateSummary";
import "./CostEstimateSummary.css";

/** Date the shipped GenSpend prices last moved, e.g. "2026-07-29". */
const genspendUpdatedOn = genspendPricingCatalog.updatedAt.slice(0, 10);
/** The upstream snapshot those prices were read from, when the catalog says. */
const genspendSnapshotOn =
  genspendPricingCatalog.catalogGeneratedAt?.slice(0, 10) ?? null;

export interface CostEstimateSummaryProps {
  estimate: WorkflowCostEstimateDetail | null;
  /** Shown when `estimate` is null — the caller has no graph to estimate yet. */
  unavailableMessage?: string;
  /** Shown when the graph has no AI-model nodes to price. */
  emptyMessage?: string;
  /** Hide the "prices from provider catalogs / genspend.io" footnote. */
  showPriceCredit?: boolean;
}

const CostEstimateSummaryInternal: React.FC<CostEstimateSummaryProps> = ({
  estimate,
  unavailableMessage,
  emptyMessage,
  showPriceCredit = true
}) => {
  const { t } = useTranslation();
  const summary = useCostEstimateSummary(estimate);

  if (!summary) {
    return (
      <Caption size="smaller" color="muted">
        {unavailableMessage ??
          t("i18n-next71.costEstimateSummary.unavailable")}
      </Caption>
    );
  }
  if (!summary.hasItems) {
    return (
      <Caption size="smaller" color="muted">
        {emptyMessage ?? t("i18n-next71.costEstimateSummary.empty")}
      </Caption>
    );
  }

  return (
    <Box className="cost-estimate-summary nt-web-cost-estimate-summary-334cd0-styles">
      <div className="cost-table">
        <div className="cost-row is-head">
          <span className="cost-col-head">
            {t("i18n-next71.costEstimateSummary.node")}
          </span>
          <span className="cost-col-head">
            {t("i18n-next71.costEstimateSummary.providerModel")}
          </span>
          <span className="cost-col-head" style={{ textAlign: "right" }}>
            {t("i18n-next71.costEstimateSummary.units")}
          </span>
          <span className="cost-col-head" style={{ textAlign: "right" }}>
            {t("i18n-next71.costEstimateSummary.cost")}
          </span>
        </div>
        {summary.rows.map((row) => {
          const rowEl = (
            <div className="cost-row">
              <span className="cost-cell-node" title={row.nodeType}>
                {row.nodeTitle}
              </span>
              {row.unknown ? (
                <Tooltip title={row.unknownReason}>
                  <span
                    className="cost-unknown"
                    aria-label={t(
                      "i18n-next71.costEstimateSummary.priceUnknown"
                    )}
                  >
                    <HelpOutlineIcon fontSize="inherit" />
                  </span>
                </Tooltip>
              ) : (
                <span className="cost-cell-model">{row.providerModel}</span>
              )}
              <span className="cost-cell-num">{row.units}</span>
              <span className="cost-cell-num">
                {row.unknown
                  ? "—"
                  : `${row.isLowerBound ? "≥ " : row.isApproximate ? "~" : ""}${row.costLabel}`}
              </span>
            </div>
          );
          return (
            <div className="cost-item" key={row.key}>
              {row.tooltip ? (
                <Tooltip title={row.tooltip}>
                  {rowEl}
                </Tooltip>
              ) : (
                rowEl
              )}
              {row.assumptions.length > 0 ? (
                <span className="cost-assumption">
                  {row.assumptions.join(" · ")}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="cost-total">
        <span className="cost-total-key">
          {t("i18n-next71.costEstimateSummary.total", {
            currency: summary.currency
          })}
        </span>
        <span className="cost-total-value">
          {summary.isTotalLowerBound
            ? "≥ "
            : summary.isTotalApproximate
              ? "~"
              : ""}
          {summary.totalLabel}
        </span>
      </div>
      {summary.unknownCount > 0 && (
        <span className="cost-note">
          {t("i18n-next71.costEstimateSummary.unknownExcluded", {
            count: summary.unknownCount
          })}
        </span>
      )}
      {showPriceCredit && (
        <Tooltip
          title={
            genspendSnapshotOn
              ? t("i18n-next71.costEstimateSummary.snapshotTooltip", {
                  date: genspendSnapshotOn
                })
              : t("i18n-next71.costEstimateSummary.catalogTooltip")
          }
        >
          <span className="cost-credit">
            {t("i18n-next71.costEstimateSummary.priceCreditPrefix")} {" "}
            <ExternalLink href="https://genspend.io" size="small">
              genspend.io
            </ExternalLink>
            {t("i18n-next71.costEstimateSummary.priceCreditSuffix", {
              date: genspendUpdatedOn
            })}
          </span>
        </Tooltip>
      )}
    </Box>
  );
};

export const CostEstimateSummary = memo(CostEstimateSummaryInternal);
export default CostEstimateSummary;
