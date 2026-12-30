import React, { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Caption, FlexColumn, FlexRow, Text, SPACING } from "../../ui_primitives";
import type { PlanDocumentModel } from "./parsePlanDocument";
import "./PlanDocument.css";


interface PlanDocumentProps {
  plan: PlanDocumentModel;
  /**
   * When false, the parent already supplies the frame (the approval card).
   * Tool-result rendering leaves the default on so the plan reads as a
   * document, not as JSON in a collapsed row.
   */
  framed?: boolean;
}

const PlanDocument: React.FC<PlanDocumentProps> = ({
  plan,
  framed = true
}) => {
  const { t } = useTranslation();
  const stepCount = plan.tasks.reduce((sum, task) => sum + task.steps.length, 0);
  const titleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const task of plan.tasks) {
      map.set(task.id, task.title);
    }
    return map;
  }, [plan.tasks]);

  const counts = [t("i18n-next19.chat.planDocument.taskCount", { count: plan.tasks.length }), t("i18n-next19.chat.planDocument.stepCount", { count: stepCount })].join(" · ");

  return (
    <div
     
      className={[framed ? "plan-document framed" : "plan-document", "nt-web-plan-document-6dfc1f-styles"].filter(Boolean).join(" ")}
      role="article"
      aria-label={plan.title}
    >
      <FlexColumn className="plan-document-header" gap={SPACING.xs}>
        <FlexRow
          align="baseline"
          justify="space-between"
          gap={SPACING.md}
          fullWidth
          className="nt-web-plan-document-6dfc1f-sx-1"
        >
          <Caption className="plan-document-kicker" color="secondary">
            {t("i18n-next19.chat.planDocument.label")}
          </Caption>
          <span className="plan-document-counts">{counts}</span>
        </FlexRow>
        <Text
          component="h2"
          size="big"
          className="plan-document-title nt-web-plan-document-6dfc1f-sx-2"
         
        >
          {plan.title}
        </Text>
        {plan.parallelizable > 1 && (
          <Caption color="secondary">
            {t("i18n-next19.chat.planDocument.canRunTogether", { count: plan.parallelizable })}
          </Caption>
        )}
      </FlexColumn>
      <div className="plan-document-tasks">
        {plan.tasks.map((task, i) => {
          const depTitles = task.dependsOn
            .map((id) => titleById.get(id) ?? id)
            .filter(Boolean);
          return (
            <FlexRow
              key={task.id}
              className="plan-task"
              align="flex-start"
              gap={SPACING.md}
            >
              <Text
                component="span"
                size="small"
                className="plan-task-index"
              >
                {i + 1}
              </Text>
              <FlexColumn gap={SPACING.xs} className="nt-web-plan-document-6dfc1f-sx-3">
                <Text size="small" className="nt-web-plan-document-6dfc1f-sx-4">
                  {task.title}
                </Text>
                {depTitles.length > 0 && (
                  <Caption className="plan-task-deps">
                    {t("i18n-next19.chat.planDocument.afterDependencies", { dependencies: depTitles.join(", ") })}
                  </Caption>
                )}
                {task.steps.map((step) => (
                  <Text
                    key={step.id}
                    size="small"
                    color="secondary"
                    className="nt-web-plan-document-6dfc1f-sx-5"
                  >
                    {step.instructions}
                  </Text>
                ))}
              </FlexColumn>
            </FlexRow>
          );
        })}
      </div>
      {plan.executed === false && (
        <Caption color="secondary" className="plan-document-note">
          {t("i18n-next19.chat.planDocument.idleNote")}
        </Caption>
      )}
    </div>
  );
};

export default memo(PlanDocument);
