import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { ArrowDropDownIcon } from "@nodetool-ai/ui/icons";
import { Box, FlexRow, FlexColumn, Text, SPACING, getSpacingPx, EmptyState } from "../ui_primitives";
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

const EXEC_GRID =
  "minmax(180px, 2.2fr) minmax(120px, 1.5fr) minmax(150px, 1.7fr) 86px 74px 72px 132px 92px";
const GROUP_GRID = "minmax(200px, 2fr) 120px minmax(160px, 2fr) 100px";

const HeaderText: React.FC<
  React.PropsWithChildren<{ align?: "left" | "right" }>
> = ({ children, align = "left" }) => {
  const theme = useTheme();
  return (
    <Text
      size="smaller"
      weight={600}
      sx={{ color: theme.vars.palette.text.disabled, textAlign: align }} className="nt-web-costs-table-2c018c-sx-1"
    >
      {children}
    </Text>
  );
};

const ProviderModel: React.FC<{
  providerId: Execution["providerId"];
  model: string;
}> = ({ providerId, model }) => {
  const theme = useTheme();
  return (
    <FlexRow gap={1} align="center" className="nt-web-costs-table-2c018c-sx-2">
      <Box
        sx={{ backgroundColor: providerColor(providerId) }} className="nt-web-costs-table-2c018c-sx-3"
      />
      <Text size="small" sx={{ color: theme.vars.palette.text.primary }}>
        {providerLabel(providerId)}
      </Text>
      <Text size="smaller" family="secondary" color="secondary" truncate>
        {model}
      </Text>
    </FlexRow>
  );
};

const ExecutionRows: React.FC<{ rows: Execution[] }> = ({ rows }) => {
  const theme = useTheme();
  return (
    <>
      {rows.map((e) => (
        <Box
          key={e.id}
          sx={{ gridTemplateColumns: EXEC_GRID, borderTop: `1px solid ${theme.vars.palette.divider}`, "&:hover": { backgroundColor: theme.vars.palette.action.hover } }} className="nt-web-costs-table-2c018c-sx-4"
        >
          {/* node */}
          <FlexRow gap={SPACING.sm} align="center" className="nt-web-costs-table-2c018c-sx-2">
            <FlexRow
              align="center"
              justify="center"
              sx={{ backgroundColor: theme.vars.palette.action.hover, color: theme.vars.palette.text.secondary }} className="nt-web-costs-table-2c018c-sx-5"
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
                sx={{ color: theme.vars.palette.text.primary }}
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
            sx={{ color: theme.vars.palette.text.primary }} className="nt-web-costs-table-2c018c-sx-7"
          >
            {formatRuntime(e.runtimeSec)}
          </Text>

          {/* status */}
          <FlexRow gap={1} align="center">
            <Box
              sx={{ backgroundColor:
                  e.status === "ok"
                    ? theme.vars.palette.success.main
                    : theme.vars.palette.error.main }} className="nt-web-costs-table-2c018c-sx-8"
            />
            <Text
              size="smaller"
              sx={{
                color:
                  e.status === "ok"
                    ? theme.vars.palette.text.secondary
                    : theme.vars.palette.error.main
              }}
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
            sx={{ color: theme.vars.palette.text.primary }} className="nt-web-costs-table-2c018c-sx-7"
          >
            {formatMoney(e.cost)}
          </Text>
        </Box>
      ))}
    </>
  );
};

const GroupRows: React.FC<{ rows: GroupRow[]; groupBy: GroupByKey }> = ({
  rows,
  groupBy
}) => {
  const theme = useTheme();
  return (
    <>
      {rows.map((r) => (
        <Box
          key={r.key}
          sx={{ gridTemplateColumns: GROUP_GRID, borderTop: `1px solid ${theme.vars.palette.divider}`, "&:hover": { backgroundColor: theme.vars.palette.action.hover } }} className="nt-web-costs-table-2c018c-sx-4"
        >
          {/* name */}
          <FlexRow gap={1} align="center" className="nt-web-costs-table-2c018c-sx-2">
            {r.providerId && (
              <Box
                sx={{ backgroundColor: providerColor(r.providerId) }} className="nt-web-costs-table-2c018c-sx-3"
              />
            )}
            <Text
              size="small"
              weight={600}
              truncate
              family={groupBy === "model" ? "secondary" : "primary"}
              sx={{ color: theme.vars.palette.text.primary }}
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
            <Box
              sx={{ backgroundColor: theme.vars.palette.action.hover }} className="nt-web-costs-table-2c018c-sx-10"
            >
              <Box
                sx={{ width: `${Math.max(r.share * 100, 1.5)}%`, backgroundColor: r.providerId
                    ? providerColor(r.providerId)
                    : theme.vars.palette.primary.main }} className="nt-web-costs-table-2c018c-sx-11"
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
            sx={{ color: theme.vars.palette.text.primary }} className="nt-web-costs-table-2c018c-sx-7"
          >
            {formatMoney(r.cost)}
          </Text>
        </Box>
      ))}
    </>
  );
};

const CostsTableInternal: React.FC<CostsTableProps> = ({
  executions,
  groupBy
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isExecution = groupBy === "execution";

  const headerSx = {
    display: "grid",
    gridTemplateColumns: isExecution ? EXEC_GRID : GROUP_GRID,
    alignItems: "center",
    columnGap: getSpacingPx(SPACING.xl),
    padding: `${getSpacingPx(SPACING.lg)} ${getSpacingPx(SPACING.xxl)}`
  } as const;

  return (
    <Box
      sx={{ backgroundColor: theme.vars.palette.background.paper, border: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-costs-table-2c018c-sx-13"
    >
      <Box sx={headerSx}>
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
                sx={{ color: theme.vars.palette.text.secondary }} className="nt-web-costs-table-2c018c-sx-6"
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
