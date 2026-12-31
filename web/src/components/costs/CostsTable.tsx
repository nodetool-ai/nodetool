import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDropDownIcon } from "@nodetool-ai/ui/icons";
import { Box, FlexRow, FlexColumn, Text, SPACING, EmptyState } from "../ui_primitives";
import { CostNodeIcon } from "./CostNodeIcon";
import {
  groupExecutions,
  providerColor,
  providerLabel,
  formatMoney,
  formatRuntime,
  formatTokens,
  formatWhen,
  formatPercent,
  type Execution,
  type GroupByKey,
  type GroupRow
} from "./costsData";
import "./CostsTable.css";

interface CostsTableProps {
  executions: Execution[];
  groupBy: GroupByKey;
}

const HeaderText: React.FC<
  React.PropsWithChildren<{ align?: "left" | "right" }>
> = ({ children, align = "left" }) => (
  <Text
    size="smaller"
    weight={600}
    data-align={align}
    className="nt-web-costs-table-2c018c-sx-1"
  >
    {children}
  </Text>
);

const ProviderModel: React.FC<{
  providerId: Execution["providerId"];
  model: string;
}> = ({ providerId, model }) => (
  <FlexRow gap={1} align="center" className="nt-web-costs-table-2c018c-sx-2">
    <Box
      style={{ backgroundColor: providerColor(providerId) }}
      className="nt-web-costs-table-2c018c-sx-3"
    />
    <Text size="small" className="nt-costs-table-text-primary">
      {providerLabel(providerId)}
    </Text>
    <Text size="smaller" family="secondary" color="secondary" truncate>
      {model}
    </Text>
  </FlexRow>
);

const ExecutionRows: React.FC<{ rows: Execution[] }> = ({ rows }) => (
  <>
    {rows.map((e) => {
      const statusTone = e.status === "ok" ? "ok" : "error";
      return (
        <Box
          key={e.id}
          data-mode="execution"
          className="nt-web-costs-table-2c018c-sx-4"
        >
          {/* node */}
          <FlexRow gap={SPACING.sm} align="center" className="nt-web-costs-table-2c018c-sx-2">
            <FlexRow
              align="center"
              justify="center"
              className="nt-web-costs-table-2c018c-sx-5"
            >
              <CostNodeIcon
                category={e.category}
                className="nt-web-costs-table-2c018c-sx-6"
              />
            </FlexRow>
            <FlexColumn className="nt-web-costs-table-2c018c-sx-2">
              <Text
                size="small"
                weight={600}
                truncate
                className="nt-costs-table-text-primary"
              >
                {e.title}
              </Text>
              <Text size="smaller" family="secondary" color="secondary">
                {e.id}
              </Text>
            </FlexColumn>
          </FlexRow>

          {/* workflow */}
          <Text size="small" color="secondary" truncate>
            {e.workflow}
          </Text>

          {/* provider / model */}
          <ProviderModel providerId={e.providerId} model={e.model} />

          {/* tokens */}
          <Text
            size="small"
            family="secondary"
            color="secondary"
            className="nt-web-costs-table-2c018c-sx-7"
          >
            {formatTokens(e.tokensIn)} / {formatTokens(e.tokensOut)}
          </Text>

          {/* runtime */}
          <Text
            size="small"
            family="secondary"
            className="nt-web-costs-table-2c018c-sx-7 nt-costs-table-text-primary"
          >
            {formatRuntime(e.runtimeSec)}
          </Text>

          {/* status */}
          <FlexRow gap={1} align="center">
            <Box
              data-status={statusTone}
              className="nt-web-costs-table-2c018c-sx-8"
            />
            <Text
              size="smaller"
              data-status={statusTone}
              className="nt-costs-table-status-text"
            >
              {e.status}
            </Text>
          </FlexRow>

          {/* when */}
          <Text
            size="smaller"
            family="secondary"
            color="secondary"
            className="nt-web-costs-table-2c018c-sx-9"
          >
            {formatWhen(e.timestamp)}
          </Text>

          {/* cost */}
          <Text
            size="small"
            family="secondary"
            weight={500}
            className="nt-web-costs-table-2c018c-sx-7 nt-costs-table-text-primary"
          >
            {formatMoney(e.cost)}
          </Text>
        </Box>
      );
    })}
  </>
);

const GroupRows: React.FC<{ rows: GroupRow[]; groupBy: GroupByKey }> = ({
  rows,
  groupBy
}) => (
  <>
    {rows.map((r) => (
      <Box
        key={r.key}
        data-mode="group"
        className="nt-web-costs-table-2c018c-sx-4"
      >
        {/* name */}
        <FlexRow gap={1} align="center" className="nt-web-costs-table-2c018c-sx-2">
          {r.providerId && (
            <Box
              style={{ backgroundColor: providerColor(r.providerId) }}
              className="nt-web-costs-table-2c018c-sx-3"
            />
          )}
          <Text
            size="small"
            weight={600}
            truncate
            family={groupBy === "model" ? "secondary" : "primary"}
            className="nt-costs-table-text-primary"
          >
            {r.name}
          </Text>
        </FlexRow>

        {/* executions */}
        <Text
          size="small"
          family="secondary"
          color="secondary"
          className="nt-web-costs-table-2c018c-sx-7"
        >
          {r.executions}
        </Text>

        {/* share bar */}
        <FlexRow gap={1} align="center">
          <Box className="nt-web-costs-table-2c018c-sx-10">
            <Box
              style={{
                width: `${Math.max(r.share * 100, 1.5)}%`,
                backgroundColor: r.providerId
                  ? providerColor(r.providerId)
                  : "var(--nt-color-primary)"
              }}
              className="nt-web-costs-table-2c018c-sx-11"
            />
          </Box>
          <Text
            size="smaller"
            family="secondary"
            color="secondary"
            className="nt-web-costs-table-2c018c-sx-12"
          >
            {formatPercent(r.share)}
          </Text>
        </FlexRow>

        {/* cost */}
        <Text
          size="small"
          family="secondary"
          weight={500}
          className="nt-web-costs-table-2c018c-sx-7 nt-costs-table-text-primary"
        >
          {formatMoney(r.cost)}
        </Text>
      </Box>
    ))}
  </>
);

const CostsTableInternal: React.FC<CostsTableProps> = ({
  executions,
  groupBy
}) => {
  const { t } = useTranslation();
  const isExecution = groupBy === "execution";

  return (
    <Box className="nt-web-costs-table-2c018c-sx-13">
      <Box
        data-mode={isExecution ? "execution" : "group"}
        className="nt-costs-table-header"
      >
        {isExecution ? (
          <>
            <HeaderText>{t("i18n-next1.costs.table.node")}</HeaderText>
            <HeaderText>{t("i18n-next1.costs.table.workflow")}</HeaderText>
            <HeaderText>{t("i18n-next1.costs.table.providerModel")}</HeaderText>
            <HeaderText align="right">
              {t("i18n-next1.costs.table.tokens")}
            </HeaderText>
            <HeaderText align="right">
              {t("i18n-next1.costs.table.runtime")}
            </HeaderText>
            <HeaderText>{t("i18n-next1.costs.table.status")}</HeaderText>
            <FlexRow align="center" justify="flex-end" gap={SPACING.micro}>
              <HeaderText align="right">
                {t("i18n-next1.costs.table.when")}
              </HeaderText>
              <ArrowDropDownIcon
                className="nt-web-costs-table-2c018c-sx-6 nt-costs-table-sort-icon"
              />
            </FlexRow>
            <HeaderText align="right">
              {t("i18n-next1.costs.table.cost")}
            </HeaderText>
          </>
        ) : (
          <>
            <HeaderText>
              {groupBy === "nodeType"
                ? t("i18n-next1.costs.table.nodeType")
                : groupBy === "workflow"
                  ? t("i18n-next1.costs.table.workflow")
                  : groupBy === "provider"
                    ? t("i18n-next1.costs.table.provider")
                    : t("i18n-next1.costs.table.model")}
            </HeaderText>
            <HeaderText align="right">
              {t("i18n-next1.costs.table.executions")}
            </HeaderText>
            <HeaderText>{t("i18n-next1.costs.table.shareOfSpend")}</HeaderText>
            <HeaderText align="right">
              {t("i18n-next1.costs.table.cost")}
            </HeaderText>
          </>
        )}
      </Box>

      {isExecution ? (
        <ExecutionRows rows={executions} />
      ) : (
        <GroupRows
          rows={groupExecutions(executions, groupBy)}
          groupBy={groupBy}
        />
      )}

      {executions.length === 0 && (
        <EmptyState
          variant="no-results"
          size="small"
          title={t("i18n-next1.costs.table.noMatches")}
        />
      )}
    </Box>
  );
};

export const CostsTable = memo(CostsTableInternal);
CostsTable.displayName = "CostsTable";

export default CostsTable;
