/** @jsxImportSource @emotion/react */
import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import ShieldOutlinedIcon from "@mui/icons-material/ShieldOutlined";
import { EditorButton } from "../../editor_ui";
import {
  Caption,
  Card,
  CardActions,
  CodeBlock,
  CollapsibleSection,
  FlexColumn,
  FlexRow,
  BORDER_RADIUS,
  FONT_SIZE_SANS,
  FONT_WEIGHT,
  SPACING,
  Text,
  Tooltip,
  TYPOGRAPHY
} from "../../ui_primitives";
import type { AccountSpendNotice } from "@nodetool-ai/protocol";
import { isString } from "../../../utils/typePredicates";
import { toolDisplayName } from "../../../utils/toolDisplayName";
import type { ApprovalDecision } from "../../../stores/GlobalChatStore";
import { AccountSpendNoticeBanner } from "../../costs/AccountSpendNoticeBanner";
import { estimateToolCallCost, toolCallPrompt } from "./toolApprovalCost";

interface ToolApprovalCardProps {
  approvalId: string;
  toolName: string;
  category: string;
  message: string;
  /**
   * Plain-sentence account of what the call will do. A high-risk code action
   * carries one; when it is empty the card asks about `message` instead.
   */
  description?: string;
  args: Record<string, unknown>;
  /**
   * The tool asks every time, so an Always allow answer would not be saved
   * and the card leaves that button out.
   */
  alwaysAsk?: boolean;
  /** Account-billed spend notice for connected external-account generations (D7). */
  accountSpendNotice?: AccountSpendNotice;
  onResolve: (approvalId: string, decision: ApprovalDecision) => void;
}

const styles = (theme: Theme) =>
  css({
    ".approval-body": {
      padding: theme.spacing(SPACING.lg, SPACING.lg, SPACING.md)
    },
    ".approval-icon": {
      color: theme.vars.palette.warning.main,
      fontSize: FONT_SIZE_SANS.title,
      flexShrink: 0
    },
    ".approval-question": {
      ...TYPOGRAPHY.sans.body,
      fontWeight: FONT_WEIGHT.semibold,
      color: theme.vars.palette.text.primary,
      margin: 0
    },
    // The summary often ends in an ID or a path: let it break anywhere
    // rather than push the card wider than the chat column.
    ".approval-summary": {
      ...TYPOGRAPHY.sans.label,
      fontWeight: FONT_WEIGHT.normal,
      color: theme.vars.palette.text.secondary,
      margin: 0,
      overflowWrap: "anywhere"
    },
    // The prompt is what the money buys, so it is shown whole, never folded.
    ".approval-prompt": {
      ...TYPOGRAPHY.sans.label,
      fontWeight: FONT_WEIGHT.normal,
      color: theme.vars.palette.text.primary,
      margin: 0,
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere"
    },
    ".approval-actions": {
      button: {
        ...TYPOGRAPHY.sans.label,
        borderRadius: BORDER_RADIUS.pill,
        textTransform: "none",
        letterSpacing: 0
      },
      ".approval-deny": {
        marginLeft: "auto",
        color: theme.vars.palette.text.secondary,
        "&:hover": {
          color: theme.vars.palette.error.main
        }
      }
    }
  });

/**
 * Inline approval prompt for a gated tool call. It asks one question — do you
 * want this done? — and answers it with the caller's own account of the call
 * (`description`, else the status message). The code and the remaining
 * arguments stay folded: a wall of unfolded JavaScript is not something a user
 * can answer yes or no to, but it has to be readable for the ones who want it.
 *
 * A media generation also states what it will cost and shows its prompt whole,
 * so the answer covers the spend and not only the tool name. The price is the
 * composer's own estimate and is left out when the catalog has no figure.
 *
 * Three decisions, as in Claude: Allow once (this call), Always allow (saved
 * for the user, editable under Settings › Permissions), Deny.
 */
const ToolApprovalCard: React.FC<ToolApprovalCardProps> = ({
  approvalId,
  toolName,
  category,
  message,
  description,
  args,
  alwaysAsk = false,
  accountSpendNotice,
  onResolve
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const cssStyles = useMemo(() => styles(theme), [theme]);

  const question = category === "execute"
    ? t("i18n-next19.chat.toolApprovalCard.questions.execute")
    : category === "write"
      ? t("i18n-next19.chat.toolApprovalCard.questions.write")
      : t("i18n-next19.chat.toolApprovalCard.questions.allow");
  const summary = description?.trim() || message;

  const cost = useMemo(
    () => estimateToolCallCost(toolName, args),
    [toolName, args]
  );
  const prompt = useMemo(() => toolCallPrompt(toolName, args), [toolName, args]);

  const code = useMemo(() => {
    const raw = args?.["code"];
    return isString(raw) && raw.trim().length > 0 ? raw : null;
  }, [args]);

  const argsText = useMemo(() => {
    const rest: Record<string, unknown> = { ...(args ?? {}) };
    delete rest["code"];
    const keys = Object.keys(rest);
    if (keys.length === 0) return null;
    try {
      return JSON.stringify(rest, null, 2);
    } catch {
      return String(rest);
    }
  }, [args]);

  const handleAllow = useCallback(
    () => onResolve(approvalId, "allow"),
    [approvalId, onResolve]
  );
  const handleAllowAlways = useCallback(
    () => onResolve(approvalId, "allow_always"),
    [approvalId, onResolve]
  );
  const handleDeny = useCallback(
    () => onResolve(approvalId, "deny"),
    [approvalId, onResolve]
  );

  return (
    <Card
      variant="inline"
      tone="warning"
      css={cssStyles}
      className="tool-approval-card"
      role="group"
      aria-label={question}
    >
      <FlexColumn gap={SPACING.sm} className="approval-body">
        <FlexRow gap={SPACING.md} align="center">
          <ShieldOutlinedIcon className="approval-icon" aria-hidden />
          <p className="approval-question">{question}</p>
        </FlexRow>
        {summary && <p className="approval-summary">{summary}</p>}
        {prompt && <p className="approval-prompt">{prompt}</p>}
        {accountSpendNotice ? (
          <AccountSpendNoticeBanner notice={accountSpendNotice} />
        ) : (
          cost && (
            <FlexColumn gap={0.5} className="approval-cost">
              <Text size="small">
                {t("i18n-next18.chat.composer.mediaCost.estimatedCostLabel", {
                  amount: cost.label
                })}
              </Text>
              {cost.breakdown && (
                <Caption color="secondary">{cost.breakdown}</Caption>
              )}
              {cost.warnings?.map((line) => (
                <Caption key={line} color="secondary">
                  {line}
                </Caption>
              ))}
              <Caption color="secondary">
                {t("i18n-next18.chat.composer.mediaCost.billingNote")}
              </Caption>
            </FlexColumn>
          )
        )}
        {code && (
          <CollapsibleSection
            compact
            defaultOpen={false}
            unmountOnExit
            title={
              <Caption size="small" color="secondary">
                {t("i18n-next19.chat.toolApprovalCard.showCode")}
              </Caption>
            }
          >
            <CodeBlock>{code}</CodeBlock>
          </CollapsibleSection>
        )}
        {argsText && (
          <CollapsibleSection
            compact
            defaultOpen={false}
            unmountOnExit
            title={
              <Caption size="small" color="secondary">
                {t("i18n-next19.chat.toolApprovalCard.showArguments")}
              </Caption>
            }
          >
            <CodeBlock>{argsText}</CodeBlock>
          </CollapsibleSection>
        )}
      </FlexColumn>
      <CardActions className="approval-actions">
        <EditorButton
          variant="contained"
          color="primary"
          density="normal"
          disableElevation
          onClick={handleAllow}
        >
          {t("i18n-next19.chat.toolApprovalCard.allowOnce")}
        </EditorButton>
        {!alwaysAsk && (
          <Tooltip
            describeChild
            title={t("i18n-next19.chat.toolApprovalCard.allowAlwaysHint", {
              tool: toolDisplayName(toolName)
            })}
          >
            <EditorButton
              variant="outlined"
              color="primary"
              density="normal"
              onClick={handleAllowAlways}
            >
              {t("i18n-next19.chat.toolApprovalCard.allowAlways")}
            </EditorButton>
          </Tooltip>
        )}
        <EditorButton
          variant="text"
          color="inherit"
          density="normal"
          className="approval-deny"
          onClick={handleDeny}
        >
          {t("i18n-next19.chat.toolApprovalCard.deny")}
        </EditorButton>
      </CardActions>
    </Card>
  );
};

export default memo(ToolApprovalCard);
