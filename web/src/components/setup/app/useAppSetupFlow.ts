/**
 * The App flow's config: Idea → Design (written, then reviewed) → Build.
 *
 * The one model call before the build is the design: the build's own Spec
 * stage, run alone, which writes the operations, the screen and the tests the
 * build is measured against. The creator edits that text, and the build gets
 * it back as a pinned spec, so what is built is what was read. Nothing is
 * created on the server until the build is green; until then the draft lives
 * in local storage under the guided tab's key.
 */

import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";

import { useTranslation } from "react-i18next";
import { formatUsd } from "@nodetool-ai/model-pricing";

import {
  buildApplication,
  specifyApplication,
  type AppBuildProgress,
  type AppSpec
} from "../../../utils/applicationBuild";
import { installApplicationBundle } from "../../../utils/applicationBundle";
import { isObjectLike } from "../../../utils/typePredicates";
import type { SetupFlowConfig, SetupStep } from "../types";
import { PlannerModelFooterField } from "../workflow/CategoryStep";
import { AppIdeaStep } from "./IdeaStep";
import { AppReviewStep } from "./ReviewStep";
import { AppBuildStep } from "./BuildStep";
import {
  appBuildPendingLabel,
  appSpecGaps,
  emptyAppSetupDraft,
  readAppSetupDraft,
  writeAppSetupDraft,
  type AppSetupDraft,
  type AppSetupModel,
  type AppSetupStage
} from "./appSetupModel";


/** The Spec stage's per-turn output bound, as the server reserves it. */
const SPEC_MAX_OUTPUT_TOKENS = 4096;

/** What one build may spend. Sent with the build, so the line shown holds. */
export const APP_BUILD_COST_CAP_USD = 2;

export interface BuiltApp {
  appId: string;
  name: string;
}

export interface AppSetupFlowOptions {
  /** Where the draft is kept: the guided tab, else the project. */
  draftKey: string;
  initialBrief: string;
  projectId: string;
  /** The model until the creator picks one; null when none is offered. */
  defaultModel: AppSetupModel | null;
  /** Makes an empty app, without the design. */
  createBlankApp: () => Promise<BuiltApp>;
  /** Runs once the app exists — the host opens it. */
  onFinish: (app: BuiltApp) => void;
}

export interface AppSetupFlowResult extends SetupFlowConfig<AppSetupStage> {
  brief: string;
}

const errorText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const useAppSetupFlow = ({
  draftKey,
  initialBrief,
  projectId,
  defaultModel,
  createBlankApp,
  onFinish
}: AppSetupFlowOptions): AppSetupFlowResult => {
  const { t, i18n } = useTranslation();
  const labels = useMemo(
    () => ({ title: t("flowShell.titles.app"), subline: t("flowShell.app.subline") }),
    [t]
  );
  const [draft, setDraft] = useState<AppSetupDraft>(
    () => readAppSetupDraft(draftKey) ?? emptyAppSetupDraft(initialBrief)
  );
  useEffect(() => {
    writeAppSetupDraft(draftKey, draft);
  }, [draft, draftKey]);
  const update = useCallback(
    (patch: Partial<Omit<AppSetupDraft, "version">>) =>
      setDraft((current) => ({ ...current, ...patch })),
    []
  );

  const [startingBlank, setStartingBlank] = useState(false);
  const [blankError, setBlankError] = useState<string | null>(null);
  const [redesigning, setRedesigning] = useState(false);
  const [designError, setDesignError] = useState<string | null>(null);
  const [buildProgress, setBuildProgress] = useState<AppBuildProgress | null>(
    null
  );
  // True while the built app is added to the project. That request cannot be
  // stopped, so Cancel is not offered through it.
  const [installing, setInstalling] = useState(false);
  const redesignRef = useRef<AbortController | null>(null);
  // A re-design answers onto the review, so it stops with the flow.
  useEffect(() => () => redesignRef.current?.abort(), []);

  const brief = draft.brief;
  const text = brief.trim();
  const spec = draft.spec;
  const model = draft.model ?? defaultModel;
  // Stepping back to read the brief must not throw the reviewed design away.
  const designIsCurrent = spec !== null && draft.specBrief === text;
  const gaps = useMemo(
    () => (spec ? appSpecGaps(spec, t) : [t("flowShell.common.gapDesign")]),
    [spec, t]
  );
  const name = draft.name ?? spec?.title ?? "";

  const writeDesign = useCallback(
    async (signal?: AbortSignal) => {
      if (!model) {
        return;
      }
      const next = await specifyApplication({
        prompt: text,
        provider: model.provider,
        model: model.id,
        signal
      });
      update({ spec: next, specBrief: text });
    },
    [model, text, update]
  );

  const redesign = useCallback(() => {
    redesignRef.current?.abort();
    const controller = new AbortController();
    redesignRef.current = controller;
    setRedesigning(true);
    setDesignError(null);
    void writeDesign(controller.signal)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setDesignError(errorText(cause));
        }
      })
      .finally(() => {
        if (redesignRef.current === controller) {
          redesignRef.current = null;
          setRedesigning(false);
        }
      });
  }, [writeDesign]);

  const cancelRedesign = useCallback(() => {
    redesignRef.current?.abort();
    redesignRef.current = null;
    setRedesigning(false);
  }, []);

  const startBlank = useCallback(async () => {
    setBlankError(null);
    setStartingBlank(true);
    try {
      onFinish(await createBlankApp());
    } catch (cause) {
      setBlankError(errorText(cause));
    } finally {
      setStartingBlank(false);
    }
  }, [createBlankApp, onFinish]);

  const footerModel = useCallback(
    ({ readOnly }: { readOnly: boolean }) =>
      createElement(PlannerModelFooterField, {
        plannerModel: model,
        onPlannerModelChange: (next: AppSetupModel) => update({ model: next }),
        readOnly
      }),
    [model, update]
  );

  const steps = useMemo<SetupStep<AppSetupStage>[]>(
    () => [
      {
        stage: "idea",
        label: t("flowShell.common.idea"),
        primaryLabel: designIsCurrent
          ? t("flowShell.common.continueToDesign")
          : spec
            ? t("flowShell.app.redesign")
            : t("flowShell.common.writeDesign"),
        // A design that is kept spends nothing, so it needs no model.
        canAdvance:
          !startingBlank &&
          text.length > 0 &&
          (designIsCurrent || model !== null),
        // A blank app lands by leaving this flow, so Back and Change flow
        // wait until it has.
        holdNavigation: startingBlank,
        blockedReason: startingBlank
          ? t("flowShell.app.creatingApp")
          : text.length === 0
            ? t("flowShell.app.describeFirst")
            : t("flowShell.common.connectProviderModel"),
        generation: designIsCurrent
          ? undefined
          : {
              result: t("flowShell.app.designResult"),
              next: t("flowShell.app.designNext"),
              model,
              brief,
              maxOutputTokens: SPEC_MAX_OUTPUT_TOKENS
            },
        primaryDetail: designIsCurrent
          ? t("flowShell.common.designUnchanged")
          : undefined,
        pendingLabel: t("flowShell.common.writingDesign"),
        footerControls: footerModel,
        render: (context) =>
          createElement(AppIdeaStep, {
            brief,
            onBriefChange: (next: string) => update({ brief: next }),
            onStartBlank: () => {
              void startBlank();
            },
            startingBlank,
            blankError,
            onDismissBlankError: () => setBlankError(null),
            readOnly: context?.readOnly ?? false
          }),
        onAdvance: async (context) => {
          if (designIsCurrent) {
            return;
          }
          await writeDesign(context?.signal);
        }
      },
      {
        stage: "review",
        label: t("flowShell.common.design"),
        primaryLabel: t("flowShell.app.continueToBuild"),
        // A re-design answers onto this step, so Back waits for it.
        holdNavigation: redesigning,
        canAdvance: !redesigning && gaps.length === 0,
        blockedReason: redesigning
          ? t("flowShell.app.redesigning")
          : t("flowShell.common.writeGaps", {
              gaps: new Intl.ListFormat(i18n.language, {
                type: "conjunction"
              }).format(gaps)
            }),
        footerControls: footerModel,
        render: (context) =>
          spec
            ? createElement(AppReviewStep, {
                spec,
                onSpecChange: (next: AppSpec) => update({ spec: next }),
                onRedesign: redesign,
                // Re-design calls the model, so it waits for one.
                redesignBlockedReason: model
                  ? undefined
                  : t("flowShell.common.connectProviderModel"),
                redesignPending: redesigning,
                onCancelRedesign: cancelRedesign,
                error: designError,
                // The same paid call as the idea step's button.
                generation: model
                  ? {
                      result: t("flowShell.app.redesignResult"),
                      next: t("flowShell.app.redesignNext"),
                      model,
                      brief,
                      maxOutputTokens: SPEC_MAX_OUTPUT_TOKENS
                    }
                  : undefined,
                readOnly: context?.readOnly ?? false
              })
            : null
      },
      {
        stage: "build",
        label: t("flowShell.common.build"),
        primaryLabel: t("flowShell.app.buildApp"),
        primaryDetail: t("flowShell.app.buildDetail", {
          cap: formatUsd(APP_BUILD_COST_CAP_USD)
        }),
        canAdvance:
          spec !== null &&
          gaps.length === 0 &&
          model !== null &&
          name.trim().length > 0,
        blockedReason:
          model === null
            ? t("flowShell.common.connectProviderModel")
            : name.trim().length === 0
              ? t("flowShell.app.nameApp")
              : t("flowShell.common.finishDesignFirst"),
        // Study 8: one fixed sentence through a minute of building read as
        // stalled, so the label follows the stage the server reports.
        pendingLabel: installing
          ? t("flowShell.app.pending.installing")
          : appBuildPendingLabel(
              buildProgress,
              spec?.operations.some((op) => !op.workflowId) ?? true,
              t
            ),
        cancelable: !installing,
        footerControls: footerModel,
        render: (context) =>
          spec
            ? createElement(AppBuildStep, {
                spec,
                name,
                onNameChange: (next: string) => update({ name: next }),
                progress: buildProgress,
                readOnly: context?.readOnly ?? false
              })
            : null,
        onAdvance: async (context) => {
          if (!spec || !model) {
            return false;
          }
          setBuildProgress(null);
          const built = await buildApplication({
            prompt: text,
            spec,
            provider: model.provider,
            model: model.id,
            costCapUsd: APP_BUILD_COST_CAP_USD,
            onProgress: setBuildProgress,
            signal: context?.signal
          }).finally(() => setBuildProgress(null));
          // Cancel pressed as the build answered: nothing is installed, as
          // the canceled notice says.
          if (context?.signal.aborted) {
            return false;
          }
          const appName = name.trim();
          // A failed install otherwise surfaced as the bare HTTP text ("Not
          // found"), which reads as the build failing.
          setInstalling(true);
          const installed = await installApplicationBundle(
            isObjectLike(built.bundle)
              ? { ...built.bundle, name: appName }
              : built.bundle,
            projectId
          )
            .catch((cause: unknown) => {
              throw new Error(
                t("flowShell.app.installFailed", { detail: errorText(cause) })
              );
            })
            .finally(() => setInstalling(false));
          onFinish({ appId: installed.id, name: installed.name || appName });
          return true;
        }
      }
    ],
    [
      blankError,
      brief,
      buildProgress,
      cancelRedesign,
      designError,
      designIsCurrent,
      footerModel,
      gaps,
      installing,
      model,
      name,
      onFinish,
      projectId,
      redesign,
      redesigning,
      spec,
      startBlank,
      startingBlank,
      t,
      i18n.language,
      text,
      update,
      writeDesign
    ]
  );

  // A failed re-design's reason belongs to the visit that saw it.
  const onStageChange = useCallback(
    (stage: AppSetupStage) => {
      setDesignError(null);
      update({ stage });
    },
    [update]
  );

  return {
    labels,
    steps,
    stage: draft.stage,
    onStageChange,
    brief
  };
};

export default useAppSetupFlow;
