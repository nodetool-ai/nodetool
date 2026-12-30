/**
 * Step 2 of the App flow — the design.
 *
 * The spec the build will be measured against, as editable text: the app's
 * title, what each workflow behind it does, and the label of everything on
 * the screen. The test run the build closes with is listed underneath, in
 * words, so the creator knows what "green" will mean. Nothing has been built
 * yet, and every edit writes straight back to the draft the build reads.
 */

import React, { memo, useId, useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  Text
} from "../../ui_primitives";
import GenerationSummary, {
  type GenerationSummaryProps
} from "../GenerationSummary";
import { PlanReview } from "../PlanReview";
import type { PlanReviewGroup, PlanReviewSection } from "../PlanReview";
import { REVIEW_CONTENT_WIDTH } from "../reviewStyles";
import ErrorBanner from "../../support/ErrorBanner";
import type { AppSpec } from "../../../utils/applicationBuild";
import {
  describeInteraction,
  humanizeSlug,
  isLayoutWidget,
  renameWidget,
  widgetTypeLabel
} from "./appSetupModel";
import "./ReviewStep.css";

export interface AppReviewStepProps {
  spec: AppSpec;
  onSpecChange: (spec: AppSpec) => void;
  onRedesign: () => void;
  /** Why Re-design is off, such as no model to write with. */
  redesignBlockedReason?: string;
  redesignPending: boolean;
  onCancelRedesign: () => void;
  error: string | null;
  /** What Re-design spends, shown beside it. */
  generation?: GenerationSummaryProps;
  readOnly?: boolean;
}

const fieldList = (fields: readonly { name: string }[]): string =>
  fields.map((field) => humanizeSlug(field.name).toLowerCase()).join(", ");

const ReviewStepInternal: React.FC<AppReviewStepProps> = ({
  spec,
  onSpecChange,
  onRedesign,
  redesignBlockedReason,
  redesignPending,
  onCancelRedesign,
  error,
  generation,
  readOnly = false
}) => {
  const { t, i18n } = useTranslation();
  const redesignReasonId = useId();
  const locked = readOnly || redesignPending;

  const sections = useMemo<PlanReviewSection[]>(() => {
    const operations: PlanReviewGroup[] = spec.operations.map(
      (operation, index) => {
        const takes = fieldList(operation.inputs);
        const gives = fieldList(operation.outputs);
        return {
          id: `operation-${operation.id}`,
          header: humanizeSlug(operation.id),
          meta: operation.streaming ? t("appSetup.review.streams") : undefined,
          rows: [
            {
              id: `operation-${operation.id}-objective`,
              label: t("appSetup.review.whatItDoes"),
              value: operation.objective,
              multiline: true,
              // A bound workflow already exists; there is nothing to plan.
              readOnly: locked || Boolean(operation.workflowId),
              hint: [
                takes ? t("appSetup.review.takes", { fields: takes }) : null,
                gives ? t("appSetup.review.gives", { fields: gives }) : null,
                operation.workflowId ? t("appSetup.review.bound") : null
              ]
                .filter(Boolean)
                .join(" "),
              onChange: (value: string) =>
                onSpecChange({
                  ...spec,
                  operations: spec.operations.map((entry, position) =>
                    position === index ? { ...entry, objective: value } : entry
                  )
                })
            }
          ]
        };
      }
    );

    const screen = spec.widgets
      .filter((widget) => !isLayoutWidget(widget.type))
      .map((widget) => ({
        id: `widget-${widget.role}`,
        label: widgetTypeLabel(widget.type),
        value: widget.label,
        compact: true,
        readOnly: locked,
        onChange: (value: string) =>
          onSpecChange(renameWidget(spec, widget.role, value))
      }));

    return [
      {
        id: "app",
        header: t("appSetup.review.appSection"),
        rows: [
          {
            id: "title",
            label: t("appSetup.review.titleField"),
            value: spec.title,
            readOnly: locked,
            onChange: (value: string) => onSpecChange({ ...spec, title: value })
          }
        ]
      },
      {
        id: "operations",
        header: t("appSetup.review.operationsSection"),
        subheader: t("appSetup.review.operationsDescription"),
        rows: [],
        groups: operations
      },
      {
        id: "screen",
        header: t("appSetup.review.screenSection"),
        subheader: t("appSetup.review.screenDescription"),
        rows: screen
      }
    ];
  }, [locked, onSpecChange, spec, t]);

  return (
    <FlexColumn gap={GAP.comfortable}>
      <FlexRow gap={GAP.normal} align="flex-start" justify="space-between" wrap>
        <FlexColumn gap={GAP.tight}>
          <Text size="big" component="h2">
            {t("appSetup.review.heading")}
          </Text>
          <Text size="normal" color="secondary">
            {t("appSetup.review.description")}
          </Text>
        </FlexColumn>
        <FlexRow gap={GAP.normal} align="center">
          <EditorButton
            variant="outlined"
            size="small"
            onClick={onRedesign}
            disabled={locked || redesignBlockedReason !== undefined}
            loading={redesignPending}
            aria-describedby={
              redesignBlockedReason && !readOnly ? redesignReasonId : undefined
            }
          >
            {redesignPending
              ? t("appSetup.review.redesigning")
              : t("appSetup.review.redesign")}
          </EditorButton>
          {redesignPending && !readOnly ? (
            <EditorButton variant="text" size="small" onClick={onCancelRedesign}>
              {t("appSetup.review.cancelRedesign")}
            </EditorButton>
          ) : null}
        </FlexRow>
      </FlexRow>

      {error ? (
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: t("appSetup.review.designFailed"),
            errorText: error
          }}
        >
          {error}
        </ErrorBanner>
      ) : null}

      {generation && !readOnly ? (
        <GenerationSummary {...generation} compact />
      ) : null}
      {redesignBlockedReason && !readOnly ? (
        <Caption color="secondary" component="p" id={redesignReasonId}>
          {redesignBlockedReason}
        </Caption>
      ) : null}

      <PlanReview sections={sections} />

      {spec.interactions.length > 0 ? (
        <FlexColumn
          gap={GAP.tight}
          component="section"
          aria-label={t("appSetup.review.testsHeading")}
          sx={{ maxWidth: REVIEW_CONTENT_WIDTH }}
        >
          <Text size="normal" component="h3">
            {t("appSetup.review.testsHeading")}
          </Text>
          <Caption color="secondary" component="p">
            {t("appSetup.review.testsDescription")}
          </Caption>
          <FlexColumn component="ul" gap={GAP.tight} className="nt-web-review-step-82d5db-sx-1">
            {spec.interactions.map((interaction) => (
              <Text key={interaction.name} size="normal" component="li">
                {describeInteraction(spec, interaction, t, i18n.language)}
              </Text>
            ))}
          </FlexColumn>
        </FlexColumn>
      ) : null}
    </FlexColumn>
  );
};

export const AppReviewStep = memo(ReviewStepInternal);
AppReviewStep.displayName = "AppReviewStep";

export default AppReviewStep;
