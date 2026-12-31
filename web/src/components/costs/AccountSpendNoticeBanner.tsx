/**
 * AccountSpendNoticeBanner
 *
 * Displays account-billed spend context (account label, request count, credit
 * estimate or explicit "Cost not published by <service>", and balance when
 * known) without ever mixing provider credits into USD totals.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import type { AccountSpendNotice } from "@nodetool-ai/protocol";
import {
  Caption,
  FlexColumn,
  FlexRow,
  SPACING,
  Text,
  Tooltip
} from "../ui_primitives";

export interface AccountSpendNoticeBannerProps {
  notice: AccountSpendNotice;
  /** Compact inline form for composer/toolbar surfaces beside Generate. */
  compact?: boolean;
}

const formatUnitAmount = (
  amount: number,
  unit: string,
  locale: string
): string => {
  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2
  }).format(amount);
  return `${formatted} ${unit}`;
};

const AccountSpendNoticeBannerInternal: React.FC<
  AccountSpendNoticeBannerProps
> = ({ notice, compact = false }) => {
  const { t, i18n } = useTranslation();

  const accountSummary = notice.accountLabel
    ? t("accountSpend.billedToAccount", {
        service: notice.service,
        account: notice.accountLabel,
        defaultValue: "Billed to your {{service}} account ({{account}})"
      })
    : t("accountSpend.billedToServiceAccount", {
        service: notice.service,
        defaultValue: "Billed to your {{service}} account"
      });

  const requestSummary =
    notice.requestCount === 1
      ? t("accountSpend.oneRequest", { defaultValue: "1 request" })
      : t("accountSpend.manyRequests", {
          count: notice.requestCount,
          defaultValue: "{{count}} requests"
        });

  const estimateText = notice.estimate
    ? t("accountSpend.estimatedCredits", {
        amount: formatUnitAmount(
          notice.estimate.amount,
          notice.estimate.unit,
          i18n.language
        ),
        defaultValue: "Estimated cost: {{amount}}"
      })
    : t("accountSpend.costNotPublished", {
        service: notice.service,
        defaultValue: "Cost not published by {{service}}"
      });

  const balanceText = notice.balance
    ? t("accountSpend.balance", {
        amount: formatUnitAmount(
          notice.balance.amount,
          notice.balance.unit,
          i18n.language
        ),
        defaultValue: "Balance: {{amount}}"
      })
    : null;

  if (compact) {
    const compactLabel = notice.estimate
      ? formatUnitAmount(
          notice.estimate.amount,
          notice.estimate.unit,
          i18n.language
        )
      : t("accountSpend.costNotPublished", {
          service: notice.service,
          defaultValue: "Cost not published by {{service}}"
        });

    const detail = (
      <FlexColumn gap={SPACING.xs}>
        <Text size="small">{accountSummary}</Text>
        <Caption color="secondary">{requestSummary}</Caption>
        <Caption color="secondary">{estimateText}</Caption>
        {balanceText && <Caption color="secondary">{balanceText}</Caption>}
      </FlexColumn>
    );

    return (
      <Tooltip title={detail} placement="top">
        <Caption
          component="span"
          color="muted"
          className="account-spend-notice-compact"
          aria-label={`${accountSummary}. ${estimateText}`}
          sx={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
        >
          {compactLabel}
        </Caption>
      </Tooltip>
    );
  }

  return (
    <FlexColumn
      gap={SPACING.xs}
      className="account-spend-notice"
      role="note"
      aria-label={accountSummary}
    >
      <Text size="small" weight={500}>
        {accountSummary}
      </Text>
      <FlexRow align="center" gap={SPACING.md} wrap>
        <Caption color="secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
          {requestSummary}
        </Caption>
        <Caption color="secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
          {estimateText}
        </Caption>
        {balanceText && (
          <Caption color="secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
            {balanceText}
          </Caption>
        )}
      </FlexRow>
    </FlexColumn>
  );
};

export const AccountSpendNoticeBanner = memo(AccountSpendNoticeBannerInternal);
export default AccountSpendNoticeBanner;
