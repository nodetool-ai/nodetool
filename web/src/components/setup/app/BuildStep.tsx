/**
 * Step 3 of the App flow — the build.
 *
 * The app's name, which starts as the design's title, and what pressing Build
 * does with the design: a workflow per operation, the screen, then the test
 * run. The model that builds it sits in the shell's footer beside the button
 * that spends on it.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";

import {
  Box,
  Caption,
  FlexColumn,
  GAP,
  StatusIndicator,
  Text,
  TextInput
} from "../../ui_primitives";
import { SETUP_FIELD_WIDTH } from "../layout";
import type {
  AppBuildProgress,
  AppSpec
} from "../../../utils/applicationBuild";
import {
  APP_BUILD_PHASES,
  appBuildPhase,
  isLayoutWidget,
  type AppBuildPhase
} from "./appSetupModel";
import "./BuildStep.css";

export interface AppBuildStepProps {
  spec: AppSpec;
  name: string;
  onNameChange: (name: string) => void;
  /** Where a running build is; null before it starts and after it ends. */
  progress?: AppBuildProgress | null;
  readOnly?: boolean;
}

const phaseStatus = (
  phase: AppBuildPhase,
  current: AppBuildPhase
): "success" | "running" | "pending" => {
  const at = APP_BUILD_PHASES.indexOf(current);
  const index = APP_BUILD_PHASES.indexOf(phase);
  return index < at ? "success" : index === at ? "running" : "pending";
};

const BuildStepInternal: React.FC<AppBuildStepProps> = ({
  spec,
  name,
  onNameChange,
  progress = null,
  readOnly = false
}) => {
  const { t } = useTranslation();
  const planned = spec.operations.filter((op) => !op.workflowId).length;
  const bound = spec.operations.length - planned;
  const widgets = spec.widgets.filter((w) => !isLayoutWidget(w.type)).length;
  const steps: { phase: AppBuildPhase; line: string }[] = [
    planned > 0
      ? {
          phase: "workflows" as const,
          line: t("appSetup.build.plan", { count: planned })
        }
      : null,
    bound > 0
      ? {
          phase: "workflows" as const,
          line: t("appSetup.build.connect", { count: bound })
        }
      : null,
    {
      phase: "screen" as const,
      line: t("appSetup.build.place", { count: widgets })
    },
    {
      phase: "test" as const,
      line: t("appSetup.build.test", { count: spec.interactions.length })
    }
  ].filter((step): step is { phase: AppBuildPhase; line: string } => step !== null);
  // While the build runs, the list is its progress: done, now, next.
  const current = progress ? appBuildPhase(progress) : null;

  return (
    <FlexColumn gap={GAP.spacious}>
      <FlexColumn gap={GAP.tight}>
        <Text size="big" component="h2">
          {t("appSetup.build.heading")}
        </Text>
        <Text size="normal" color="secondary">
          {t("appSetup.build.description")}
        </Text>
      </FlexColumn>

      <Box sx={{ maxWidth: SETUP_FIELD_WIDTH }}>
        <TextInput
          label={t("appSetup.build.nameLabel")}
          value={name}
          placeholder={t("appSetup.build.namePlaceholder")}
          onChange={(event) => onNameChange(event.target.value)}
          disabled={readOnly}
        />
      </Box>

      <FlexColumn gap={GAP.tight}>
        <Text size="small" component="h3">
          {t("appSetup.build.stepsHeading")}
        </Text>
        <FlexColumn gap={GAP.tight} component="ol" className="nt-web-build-step-85b6d6-sx-1">
          {steps.map(({ phase, line }) =>
            current ? (
              <Box
                key={line}
                component="li"
                className="nt-web-build-step-85b6d6-sx-2"
                aria-current={
                  phaseStatus(phase, current) === "running" ? "step" : undefined
                }
              >
                <StatusIndicator
                  status={phaseStatus(phase, current)}
                  label={line}
                  labelTone={
                    phaseStatus(phase, current) === "running" ? "status" : "muted"
                  }
                  pulse={phaseStatus(phase, current) === "running"}
                />
              </Box>
            ) : (
              <Caption key={line} component="li" color="secondary">
                {line}
              </Caption>
            )
          )}
        </FlexColumn>
      </FlexColumn>
    </FlexColumn>
  );
};

export const AppBuildStep = memo(BuildStepInternal);
AppBuildStep.displayName = "AppBuildStep";

export default AppBuildStep;
