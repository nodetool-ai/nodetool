/**
 * Per-flow configuration for `SetupFlow` (PRD § 6.2).
 *
 * A creation flow is data, not a subclass: the five flows differ only in their
 * labels, their step bodies, and what each step's primary button does. The
 * shell holds no wizard store — the stage lives on the document the flow
 * produces (PRD § 6.4, D1/D3), so a reload or a second host resumes at the
 * same place with no extra state to reconcile.
 */

import type { ReactNode } from "react";
import type { GenerationSummaryProps } from "./GenerationSummary";

/** Flow heading and subline, shown above the stepper. */
export interface SetupFlowLabels {
  title: string;
  /** One line under the title. Omit when the title says enough. */
  subline?: string;
}

/** Context passed to an action that can be canceled by the setup shell. */
export interface SetupOperationContext {
  signal: AbortSignal;
}

/** Presentation state handed to a step body by the shared setup shell. */
export interface SetupStepRenderContext {
  readOnly: boolean;
}

/**
 * One stage of a flow: what the creator sees, what the primary button says,
 * and what pressing it does before the stage moves on.
 */
export interface SetupStep<Stage extends string> {
  /** The document stage this step renders (PRD § 6.4). */
  stage: Stage;
  /**
   * Stepper label, e.g. "Idea". Consecutive steps sharing a label collapse
   * into one stepper entry, which is how a flow's step 2 covers both its
   * picker stage and the plan review that follows it (PRD § 6.2 table).
   */
  label: string;
  /** Primary button label. It names the outcome: "Generate your storyboard". */
  primaryLabel: string;
  /**
   * The step body. The shell disables its fieldset while the step is pending,
   * and `readOnly` is true then too.
   */
  render: (context?: SetupStepRenderContext) => ReactNode;
  /** False disables the primary button — nothing chosen yet. */
  canAdvance?: boolean;
  /**
   * Why the primary button is off, in the creator's words: "Pick a video
   * model". A dead button with no reason beside it is the worst state a step
   * can be in, so a step that can block owes one. Read only while
   * `canAdvance` is false.
   */
  blockedReason?: string;
  /**
   * The step's action: the flow's plan generator on the shape step, its
   * generate action on the last one. The stage moves only after this resolves,
   * so a rejected Director call leaves the creator where they were with the
   * message on the button (PRD § 7.2).
   */
  onAdvance?: (
    context?: SetupOperationContext
  ) => void | boolean | Promise<void | boolean>;
  /**
   * Cancels the operation represented by `pending`. The shell moves to its
   * terminal canceled state immediately, even if this cleanup is asynchronous.
   * Without it, Cancel is offered only while the shell awaits `onAdvance`,
   * since that is the one run the shell can abort. After canceling a run the
   * shell did not start, the primary button returns to the step instead of
   * retrying, unless the step reports `canceled` itself.
   */
  onCancel?: () => void | Promise<void>;
  /**
   * False hides Cancel while the shell awaits `onAdvance`: the action writes
   * something it cannot take back, so stopping the wait would report a draft
   * left unchanged when it was not.
   */
  cancelable?: boolean;
  /**
   * Keep this operation alive when its own document stage deliberately
   * replaces the setup shell. The document owns the remaining work from that
   * point. Explicit Cancel still aborts it and runs `onCancel`.
   */
  continueAfterUnmount?: boolean;
  /** External terminal cancellation state for operations owned by a flow. */
  canceled?: boolean;
  /**
   * Pending state owned elsewhere (a mutation, a queued job). The shell also
   * marks itself busy while it awaits `onAdvance`; either one disables the
   * primary button.
   */
  pending?: boolean;
  /**
   * What the wait is, in the creator's words: "Writing 6 shots". Shown beside
   * the animated mark while the step is pending, in place of the cost detail —
   * during a wait, what is happening beats what it will cost.
   */
  pendingLabel?: string;
  /**
   * Rendered beside the primary button — the cost estimate on a generate step.
   * PRD § 6.2: nothing shows when nothing was measured, so pass `undefined`.
   */
  primaryDetail?: ReactNode;
  /**
   * The run's cost and wait, shown as one line beside the primary button when
   * nothing more pressing (a wait, a block reason, `primaryDetail`) is.
   */
  generation?: GenerationSummaryProps;
  /**
   * The inputs that decide what the primary button spends: the model, the shot
   * count. They sit in the footer beside the estimate they change, so the
   * creator never scrolls away from the price to change it. Keep them compact:
   * a `SetupFooterField` or a small select, never a card grid. `readOnly` is
   * also true while the step's run is pending.
   */
  footerControls?: (context: SetupStepRenderContext) => ReactNode;
  /**
   * Keeps Back and Change flow off while the step body stays usable: a run the
   * step owns (an example copy, a re-plan) would land after the creator left.
   */
  holdNavigation?: boolean;
  /** Optional way to leave a non-required step without making a selection. */
  skipLabel?: string;
  onSkip?: () => void | Promise<void>;
  /**
   * False disables Skip: the step it leads to needs something this one has
   * not been given yet, such as the brief. The primary button's
   * `blockedReason` already says what is missing.
   */
  canSkip?: boolean;
  /**
   * What the canceled notice says in place of "Your draft is unchanged", for
   * a run that keeps what it had made when it was stopped.
   */
  canceledDescription?: string;
}

export interface SetupFlowConfig<Stage extends string> {
  labels: SetupFlowLabels;
  steps: SetupStep<Stage>[];
  /** The document's current stage. The flow is a function of it. */
  stage: Stage;
  /** Advance or rewind by writing the stage back onto the document. */
  onStageChange: (stage: Stage) => void;
}
