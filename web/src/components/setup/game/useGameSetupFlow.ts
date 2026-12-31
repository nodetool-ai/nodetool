/**
 * The Game flow's config: the one place that maps a workflow's
 * `settings.game.stage` onto a step.
 *
 * Everything the flow needs is on the workflow, so any host — the guided-flow
 * tab, or a workflow tab reopened after a refresh — builds the same steps from
 * a workflow id and resumes where the creator left off. `done` maps to no
 * step: from there the game belongs to the game editor.
 *
 * Idea → Design (template, then the review) → Look and build. Nothing is spent
 * before the last step except the one designer call, and the design it writes
 * is text the creator can edit. The build draws one image per visual slot,
 * then the build makes a playable level and the editor's assistant tunes it to the design.
 */

import { createElement, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { formatUsd } from "@nodetool-ai/model-pricing";
import {
  DEFAULT_NATIVE_GAME_TEMPLATE,
  STILL_RESOLUTION,
  designSourceOf,
  findNativeGameTemplate,
  pinnedGameInspirationChip
} from "@nodetool-ai/protocol";
import type {
  GameDesign,
  GameSetupStage
} from "@nodetool-ai/protocol/api-schemas/workflows.js";

import {
  useGameSetupDocument,
  useGameSetupStage,
  useGameSetupWriter
} from "../../../hooks/game/useGameSetup";
import {
  GAME_DESIGNER_MAX_OUTPUT_TOKENS,
  useDesignGame
} from "../../../hooks/game/useDesignGame";
import {
  gameImageSlots,
  gameSlotsToDraw,
  useBuildGame,
  useGameHeldArt,
  type BuildGameResult
} from "../../../hooks/game/useBuildGame";
import { priceRenderStep } from "../../../editor_host/storyboard/shotCostPricing";
import type { StylePresetEntity } from "../../../serverState/useStylePresets";
import type { GenerationSummaryProps } from "../GenerationSummary";
import type { SetupFlowConfig, SetupStep } from "../types";
import { GameIdeaStep, type GameStartAlternative } from "./IdeaStep";
import { DesignerModelFooterField, GameTemplateStep } from "./TemplateStep";
import { GameDesignMissing, GameReviewStep } from "./ReviewStep";
import { GameLookStep, ImageModelFooterField } from "./LookStep";
import {
  NO_GAME_STYLE_ID,
  describeGameSlot,
  gameDesignGaps,
  gameStyleChoice,
  imageModelTileId,
  parseImageModelTileId
} from "./gameSetupModel";


export interface GameSetupFlowOptions {
  workflowId: string;
  /** The project the game is created in. */
  projectId: string;
  /** The designer until the creator picks one; null when none is offered. */
  defaultDesignerModel: { provider: string; id: string } | null;
  /** The image model until the creator picks one: the saved default. */
  defaultImageModel: { provider: string; id: string } | null;
  stylePresets: readonly StylePresetEntity[];
  stylePresetsLoading: boolean;
  /** Why the styles could not be read, and how to ask again. */
  stylePresetsError?: string | null;
  onRetryStylePresets?: () => void;
  /** No connected provider offers a text-to-image model. */
  imageProviderMissing?: boolean;
  /** Makes a game without the design and leaves the flow. */
  onStartAlternative: (kind: GameStartAlternative) => Promise<void>;
  /** Runs when the build made the game — the host opens it. */
  onFinish: (result: BuildGameResult) => void;
}

export interface GameSetupFlowResult extends SetupFlowConfig<GameSetupStage> {
  building: boolean;
  cancelBuild: () => void;
}

export const useGameSetupFlow = ({
  workflowId,
  projectId,
  defaultDesignerModel,
  defaultImageModel,
  stylePresets,
  stylePresetsLoading,
  stylePresetsError = null,
  onRetryStylePresets,
  imageProviderMissing = false,
  onStartAlternative,
  onFinish
}: GameSetupFlowOptions): GameSetupFlowResult => {
  const { t, i18n } = useTranslation();
  const labels = useMemo(() => ({ title: t("flowShell.titles.game") }), [t]);
  const stage = useGameSetupStage(workflowId);
  const game = useGameSetupDocument(workflowId);
  const { setGame, setGameQuietly, editGame } = useGameSetupWriter(workflowId);
  const {
    designGame,
    cancelDesign,
    designing,
    filled,
    error: designError,
    clearError: clearDesignError
  } = useDesignGame(workflowId);
  const {
    buildGame,
    cancelBuild,
    building,
    progress,
    joinedError: buildJoinedError,
    dismissJoinedError: dismissBuildJoinedError
  } = useBuildGame(workflowId);
  const [startingAlternative, setStartingAlternative] =
    useState<GameStartAlternative | null>(null);
  const [alternativeError, setAlternativeError] = useState<string | null>(null);

  const brief = game?.brief ?? "";
  const templateId = game?.template ?? DEFAULT_NATIVE_GAME_TEMPLATE;
  const template = findNativeGameTemplate(templateId);
  const slots = useMemo(() => template?.manifest.slots ?? [], [template]);
  const imageSlots = useMemo(() => gameImageSlots(slots), [slots]);
  const design: GameDesign | null = game?.design ?? null;
  // What the designer left out, kept on the workflow so a reload still shows it.
  const filledSlots = game?.design_filled ?? filled;
  const designerModel = game?.designer_model ?? defaultDesignerModel;
  const hasPinnedDesign =
    pinnedGameInspirationChip(templateId, brief) !== null;
  // Whether the stored design still answers the brief and template on screen,
  // so stepping back to read the template does not throw the design away.
  const designIsCurrent =
    design !== null &&
    game?.design_source === designSourceOf(templateId, brief.trim());

  const imageModel = parseImageModelTileId(game?.image_model) ?? defaultImageModel;
  // A build started before the styles are read would draw without one, and
  // the next build would then pay to draw every piece again with it.
  const stylesPending = stylePresetsLoading && stylePresets.length === 0;
  // A saved style the list no longer has cannot be pasted into a prompt, so
  // the first style stands in where the creator can see it.
  const savedStyleId = game?.style_entity_id;
  const styleEntityId =
    savedStyleId !== undefined &&
    (savedStyleId === NO_GAME_STYLE_ID ||
      stylePresets.some((preset) => preset.entityId === savedStyleId))
      ? savedStyleId
      : (stylePresets[0]?.entityId ?? null);
  const style = useMemo(
    () =>
      styleEntityId === NO_GAME_STYLE_ID
        ? null
        : gameStyleChoice(stylePresets, styleEntityId),
    [styleEntityId, stylePresets]
  );
  const name = game?.project_name ?? design?.title ?? "";

  // A failed design call's reason belongs to the visit that saw it.
  const onStageChange = useCallback(
    (next: GameSetupStage) => {
      clearDesignError();
      setGameQuietly({ stage: next });
    },
    [clearDesignError, setGameQuietly]
  );

  const handleAlternative = useCallback(
    async (kind: GameStartAlternative) => {
      setAlternativeError(null);
      setStartingAlternative(kind);
      try {
        await onStartAlternative(kind);
      } catch (cause) {
        setAlternativeError(
          cause instanceof Error ? cause.message : String(cause)
        );
      } finally {
        setStartingAlternative(null);
      }
    },
    [onStartAlternative]
  );

  // What the build is about to spend, priced the way the storyboard prices a
  // still: one image per visual slot on the chosen model.
  // A rebuild keeps every piece whose model and prompt are unchanged, so it
  // is priced for the pieces it draws, not for the whole set.
  const rebuilding = Boolean(game?.game_id);
  const drawnSlots = game?.drawn_slots;
  const heldSlots = useGameHeldArt(game?.game_id, stage === "look");
  const drawCount = useMemo(
    () =>
      rebuilding && design && imageModel
        ? gameSlotsToDraw(
            slots,
            design,
            style,
            imageModel,
            drawnSlots,
            heldSlots
          ).length
        : imageSlots.length,
    [
      design,
      drawnSlots,
      heldSlots,
      imageModel,
      imageSlots,
      rebuilding,
      slots,
      style
    ]
  );
  const estimate = useMemo(() => {
    if (!imageModel || drawCount === 0) {
      return null;
    }
    const step = priceRenderStep(
      "Image",
      { id: imageModel.id, provider: imageModel.provider },
      "image model",
      STILL_RESOLUTION,
      undefined,
      []
    );
    return step.cost === null ? null : step.cost * drawCount;
  }, [drawCount, imageModel]);
  const drawnImages = t("flowShell.game.imageCount", { count: drawCount });
  const buildDetail =
    rebuilding && drawCount === 0
      ? t("flowShell.game.keepsArt")
      : rebuilding && drawCount < imageSlots.length
        ? estimate === null
          ? t("flowShell.game.redraws", { images: drawnImages })
          : t("flowShell.game.redrawsPriced", {
              images: drawnImages,
              cost: formatUsd(estimate)
            })
        : estimate === null
          ? t("flowShell.game.draws", { images: drawnImages })
          : t("flowShell.game.drawsPriced", {
              images: drawnImages,
              cost: formatUsd(estimate)
            });

  const designGaps = useMemo(
    () =>
      design
        ? gameDesignGaps(design, slots, t)
        : [t("flowShell.common.gapDesign")],
    [design, slots, t]
  );

  // The review's Re-design is the same paid call as the template step's
  // button, so it carries the same model, price and wait beside it.
  const redesignGeneration = useMemo<GenerationSummaryProps>(
    () => ({
      result: t("flowShell.game.redesignResult"),
      next: t("flowShell.game.redesignNext"),
      model: designerModel,
      brief,
      maxOutputTokens: GAME_DESIGNER_MAX_OUTPUT_TOKENS,
      noModelCall: !designerModel?.id && hasPinnedDesign
    }),
    [brief, designerModel, hasPinnedDesign, t]
  );

  const steps = useMemo<SetupStep<GameSetupStage>[]>(
    () => [
      {
        stage: "idea",
        label: t("flowShell.common.idea"),
        primaryLabel: t("flowShell.common.continue"),
        canAdvance: startingAlternative === null && brief.trim().length > 0,
        // A blank game lands by leaving this flow, so Back and Change flow
        // wait until it has.
        holdNavigation: startingAlternative !== null,
        blockedReason:
          startingAlternative !== null
            ? t("flowShell.game.creatingGame")
            : t("flowShell.game.describeGame"),
        render: (context) =>
          createElement(GameIdeaStep, {
            workflowId,
            brief,
            onBriefChange: (next: string) => editGame({ brief: next }),
            onStartAlternative: (kind: GameStartAlternative) => {
              void handleAlternative(kind);
            },
            startingAlternative,
            alternativeError,
            onDismissAlternativeError: () => setAlternativeError(null),
            readOnly: context?.readOnly ?? false
          }),
        // The template step opens on a template, so the design call always
        // has a manifest to write against.
        onAdvance: async () => {
          if (!game?.template) {
            await setGame({ template: DEFAULT_NATIVE_GAME_TEMPLATE });
          }
        }
      },
      {
        // Template and review are both step 2, so they share one stepper
        // entry.
        stage: "template",
        label: t("flowShell.common.design"),
        primaryLabel: designIsCurrent
          ? t("flowShell.common.continueToDesign")
          : design
            ? t("flowShell.game.redesign")
            : t("flowShell.common.writeDesign"),
        canAdvance:
          template !== null &&
          (designIsCurrent || Boolean(designerModel?.id) || hasPinnedDesign),
        blockedReason:
          template === null
            ? t("flowShell.game.pickTemplate")
            : t("flowShell.game.pickDesigner"),
        generation: designIsCurrent
          ? undefined
          : {
              result: t("flowShell.game.designResult"),
              next: t("flowShell.game.designNext"),
              model: designerModel,
              brief,
              maxOutputTokens: GAME_DESIGNER_MAX_OUTPUT_TOKENS,
              noModelCall: !designerModel?.id && hasPinnedDesign
            },
        primaryDetail: designIsCurrent
          ? t("flowShell.common.designUnchanged")
          : undefined,
        pending: designing,
        pendingLabel: t("flowShell.common.writingDesign"),
        footerControls: (context) =>
          createElement(DesignerModelFooterField, {
            designerModel,
            onDesignerModelChange: (model: { provider: string; id: string }) =>
              setGameQuietly({ designer_model: model }),
            readOnly: context.readOnly
          }),
        render: (context) =>
          createElement(GameTemplateStep, {
            selectedId: template?.id ?? null,
            onSelect: (id: string) => setGameQuietly({ template: id }),
            readOnly: context?.readOnly ?? false
          }),
        onAdvance: async () => {
          if (designIsCurrent) {
            return;
          }
          const refusal = await designGame({
            brief,
            template: templateId,
            model: designerModel
          });
          if (refusal) {
            throw new Error(refusal);
          }
        },
        onCancel: cancelDesign
      },
      {
        stage: "review",
        label: t("flowShell.common.design"),
        primaryLabel: t("flowShell.game.continueToLook"),
        // A re-design answers onto this step, so Back waits for it.
        holdNavigation: designing,
        canAdvance: !designing && designGaps.length === 0,
        blockedReason: designing
          ? t("flowShell.game.redesigning")
          : t("flowShell.common.writeGaps", {
              gaps: new Intl.ListFormat(i18n.language, {
                type: "conjunction"
              }).format(designGaps)
            }),
        render: (context) =>
          design
            ? createElement(GameReviewStep, {
                workflowId,
                design,
                slots,
                filled: filledSlots,
                onDesignChange: (next: GameDesign) => editGame({ design: next }),
                onRedesign: () => {
                  void designGame({
                    brief,
                    template: templateId,
                    model: designerModel
                  });
                },
                redesignPending: designing,
                onCancelRedesign: cancelDesign,
                error: designError,
                generation: redesignGeneration,
                readOnly: context?.readOnly ?? false
              })
            : createElement(GameDesignMissing)
      },
      {
        stage: "look",
        label: t("flowShell.common.build"),
        primaryLabel: t("flowShell.game.buildGame"),
        // The assistant takes over in the editor, so the creator knows the
        // game is not finished when the editor opens.
        primaryDetail: buildDetail,
        canAdvance:
          design !== null &&
          designGaps.length === 0 &&
          imageModel !== null &&
          name.trim().length > 0 &&
          !stylesPending,
        blockedReason:
          imageModel === null
            ? t("flowShell.game.pickImageModel")
            : name.trim().length === 0
              ? t("flowShell.game.nameGame")
              : stylesPending
                ? t("pass3_6.game.look.loadingStyles")
                : t("flowShell.common.finishDesignFirst"),
        pending: building,
        pendingLabel: progress
          ? t(
              progress.kind === "music"
                ? "flowShell.game.composing"
                : "flowShell.game.drawing",
              {
                label: progress.label,
                done: progress.done + 1,
                total: progress.total
              }
            )
          : t("flowShell.game.creatingGame"),
        // A stopped build keeps the game it made and the art drawn so far.
        canceledDescription: t("flowShell.game.canceled"),
        footerControls: (context) =>
          createElement(ImageModelFooterField, {
            model: imageModel,
            onModelChange: (model: { provider: string; id: string }) =>
              setGameQuietly({ image_model: imageModelTileId(model) }),
            readOnly: context.readOnly
          }),
        render: (context) =>
          createElement(GameLookStep, {
            presets: stylePresets,
            presetsLoading: stylePresetsLoading,
            presetsError: stylePresetsError,
            onRetryPresets: onRetryStylePresets,
            workflowId,
            styleEntityId,
            onStyleSelect: (entityId: string) =>
              setGameQuietly({ style_entity_id: entityId }),
            name,
            onNameChange: (next: string) => editGame({ project_name: next }),
            imageSlots: imageSlots.map(describeGameSlot),
            imageProviderMissing,
            buildError: buildJoinedError,
            onDismissBuildError: dismissBuildJoinedError,
            readOnly: context?.readOnly ?? false
          }),
        // The build writes `done` itself once the art is in.
        continueAfterUnmount: true,
        onAdvance: async (context) => {
          if (!design || !imageModel) {
            return;
          }
          const result = await buildGame(
            {
              projectId,
              name: name.trim(),
              template: templateId,
              design,
              style,
              imageModel,
              ...(game?.game_id && {
                gameId: game.game_id,
                drawnSlots: game.drawn_slots
              }),
              setGame,
              t
            },
            context?.signal
          );
          onFinish(result);
        },
        onCancel: cancelBuild
      }
    ],
    [
      alternativeError,
      brief,
      buildGame,
      building,
      cancelBuild,
      cancelDesign,
      design,
      designError,
      designGame,
      designGaps,
      designIsCurrent,
      designerModel,
      designing,
      editGame,
      buildDetail,
      style,
      stylesPending,
      filledSlots,
      game?.game_id,
      game?.drawn_slots,
      game?.template,
      handleAlternative,
      hasPinnedDesign,
      imageModel,
      imageSlots,
      name,
      onFinish,
      progress,
      projectId,
      redesignGeneration,
      setGame,
      setGameQuietly,
      slots,
      startingAlternative,
      styleEntityId,
      stylePresets,
      stylePresetsError,
      imageProviderMissing,
      buildJoinedError,
      dismissBuildJoinedError,
      stylePresetsLoading,
      onRetryStylePresets,
      template,
      templateId,
      t,
      i18n.language,
      workflowId
    ]
  );

  return {
    labels,
    steps,
    stage,
    onStageChange,
    building,
    cancelBuild
  };
};

export default useGameSetupFlow;
