/**
 * Step 1 of the App flow — the idea.
 *
 * A box for the app, three example briefs, and the way in that skips the
 * design: a blank app opened in the builder. The brief is written to the
 * flow's draft as it is typed, so a reload resumes with the text intact.
 */

import React, { memo, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import {
  AlertBanner,
  Box,
  FlexColumn,
  GAP,
  Text,
  TextArea
} from "../../ui_primitives";
import { ExampleBriefs } from "../ExampleBriefs";
import { AlternativesColumn } from "../AlternativesColumn";
import type { AlternativeEntry } from "../AlternativesColumn";
import ReportBugButton from "../../support/ReportBugButton";
import { APP_EXAMPLE_BRIEF_IDS } from "./appSetupModel";

export interface AppIdeaStepProps {
  brief: string;
  onBriefChange: (brief: string) => void;
  /** Makes an empty app and leaves the flow for the builder. */
  onStartBlank: () => void;
  startingBlank?: boolean;
  /** Why the last blank start was refused. */
  blankError?: string | null;
  onDismissBlankError?: () => void;
  readOnly?: boolean;
}

const IdeaStepInternal: React.FC<AppIdeaStepProps> = ({
  brief,
  onBriefChange,
  onStartBlank,
  startingBlank = false,
  blankError = null,
  onDismissBlankError,
  readOnly = false
}) => {
  const { t } = useTranslation();
  const briefField = useRef<HTMLElement | null>(null);
  const examples = useMemo(
    () => APP_EXAMPLE_BRIEF_IDS.map((id) => t(`appSetup.idea.examples.${id}`)),
    [t]
  );

  // A step shown for reading takes no example either.
  const handleExample = useCallback(
    (next: string) => {
      if (!readOnly) {
        onBriefChange(next);
      }
    },
    [onBriefChange, readOnly]
  );

  const alternatives: AlternativeEntry[] = useMemo(
    () => [
      {
        id: "blank",
        title: t("appSetup.idea.blank.title"),
        description: startingBlank
          ? t("appSetup.idea.creating")
          : t("appSetup.idea.blank.description"),
        onSelect: onStartBlank,
        disabled: startingBlank || readOnly,
        disabledReason: startingBlank
          ? t("appSetup.idea.creating")
          : t("appSetup.idea.notEditable")
      }
    ],
    [onStartBlank, readOnly, startingBlank, t]
  );

  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "1fr",
          md: "minmax(0, 2fr) minmax(240px, 1fr)"
        },
        gap: GAP.spacious,
        alignItems: "start"
      }}
    >
      <FlexColumn gap={GAP.comfortable}>
        <FlexColumn gap={GAP.tight}>
          <Text size="big" component="h2">
            {t("appSetup.idea.title")}
          </Text>
          <Text size="normal" color="secondary">
            {t("appSetup.idea.description")}
          </Text>
        </FlexColumn>

        <TextArea
          value={brief}
          autoFocus
          rows={4}
          label={t("appSetup.idea.briefLabel")}
          hideLabel
          placeholder={t("appSetup.idea.briefPlaceholder")}
          onChange={onBriefChange}
          inputRef={briefField}
          disabled={readOnly}
        />

        {blankError ? (
          <AlertBanner
            severity="error"
            onClose={onDismissBlankError}
            action={
              <ReportBugButton
                context={{
                  source: "operation-failure",
                  summary: t("appSetup.idea.blankFailed"),
                  errorText: blankError
                }}
              />
            }
          >
            {blankError}
          </AlertBanner>
        ) : null}

        <ExampleBriefs
          examples={examples}
          brief={brief}
          onSelect={handleExample}
          briefRef={briefField}
        />
      </FlexColumn>

      <AlternativesColumn
        label={t("appSetup.idea.alternativesLabel")}
        alternatives={alternatives}
      />
    </Box>
  );
};

export const AppIdeaStep = memo(IdeaStepInternal);
AppIdeaStep.displayName = "AppIdeaStep";

export default AppIdeaStep;
