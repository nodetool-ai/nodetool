import React from "react";
import ReactDOM from "react-dom";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { I18nextProvider } from "react-i18next";

import { createAppI18n } from "../../../i18n/i18n";
import mockTheme from "../../../__mocks__/themeMock";
import { useBugReportStore } from "../../../stores/BugReportStore";
import { PlanReview } from "../PlanReview";
import { SetupFlow } from "../SetupFlow";
import { mockMatchMedia } from "../../../test-utils/matchMedia";
import type {
  SetupFlowConfig,
  SetupOperationContext,
  SetupStep
} from "../types";

type Stage = "idea" | "genre" | "review" | "look";

const step = (overrides: Partial<SetupStep<Stage>> & { stage: Stage }) =>
  ({
    label: "Idea",
    primaryLabel: "Continue",
    render: () => <div>{`${overrides.stage} body`}</div>,
    ...overrides
  }) as SetupStep<Stage>;

// Two stages share the "Story" label: a flow's step 2 is a picker followed by
// the plan it produces, and the creator sees one stepper entry for both.
const steps: SetupStep<Stage>[] = [
  step({ stage: "idea", label: "Idea", primaryLabel: "Continue" }),
  step({
    stage: "genre",
    label: "Story",
    primaryLabel: "Review your screenplay"
  }),
  step({
    stage: "review",
    label: "Story",
    primaryLabel: "Continue to storyboard"
  }),
  step({
    stage: "look",
    label: "Storyboard",
    primaryLabel: "Generate your storyboard"
  })
];

const flow = (
  config: SetupFlowConfig<Stage>,
  onChangeFlow?: () => void | Promise<void>
) => (
  <ThemeProvider theme={mockTheme}>
    <SetupFlow<Stage> config={config} onChangeFlow={onChangeFlow} />
  </ThemeProvider>
);

const renderFlow = (
  config: Partial<SetupFlowConfig<Stage>> = {},
  onChangeFlow?: () => void | Promise<void>
) => {
  const onStageChange = jest.fn();
  const result = render(
    flow(
      {
        labels: { title: "Storyboard", subline: "We'll turn it in." },
        steps,
        stage: "idea",
        onStageChange,
        ...config
      },
      onChangeFlow
    )
  );
  return { ...result, onStageChange };
};

describe("SetupFlow", () => {
  it("advances on Cmd+Enter from inside the step body", async () => {
    const user = userEvent.setup();
    const onAdvance = jest.fn();
    const { onStageChange } = renderFlow({
      stage: "genre",
      steps: steps.map((entry) =>
        entry.stage === "genre"
          ? {
              ...entry,
              onAdvance,
              render: () => <input aria-label="Genre" />
            }
          : entry
      )
    });

    await user.click(screen.getByRole("textbox", { name: "Genre" }));
    await user.keyboard("{Meta>}{Enter}{/Meta}");

    await waitFor(() => expect(onAdvance).toHaveBeenCalledTimes(1));
    expect(onStageChange).toHaveBeenCalledWith("review");
  });

  it("ignores Cmd+Enter pressed inside a dialog portaled from the step", async () => {
    const user = userEvent.setup();
    const onAdvance = jest.fn();
    const { onStageChange } = renderFlow({
      stage: "genre",
      steps: steps.map((entry) =>
        entry.stage === "genre"
          ? {
              ...entry,
              onAdvance,
              render: () =>
                ReactDOM.createPortal(
                  <input aria-label="Style name" />,
                  document.body
                )
            }
          : entry
      )
    });

    await user.click(screen.getByRole("textbox", { name: "Style name" }));
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onAdvance).not.toHaveBeenCalled();
    expect(onStageChange).not.toHaveBeenCalled();
  });

  it("ignores Cmd+Enter while the step blocks the primary action", async () => {
    const user = userEvent.setup();
    const onAdvance = jest.fn();
    const { onStageChange } = renderFlow({
      stage: "genre",
      steps: steps.map((entry) =>
        entry.stage === "genre"
          ? {
              ...entry,
              onAdvance,
              canAdvance: false,
              blockedReason: "Pick a genre",
              render: () => <input aria-label="Genre" />
            }
          : entry
      )
    });

    await user.click(screen.getByRole("textbox", { name: "Genre" }));
    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(onAdvance).not.toHaveBeenCalled();
    expect(onStageChange).not.toHaveBeenCalled();
  });

  it("commits a single-line review edit before Cmd+Enter advances", async () => {
    const user = userEvent.setup();
    const onAdvance = jest.fn();
    const onStageChange = jest.fn();
    const Host = () => {
      const [draft, setDraft] = React.useState("3");
      const [committed, setCommitted] = React.useState("3");
      const reviewSteps = steps.map((entry) =>
        entry.stage === "review"
          ? {
              ...entry,
              canAdvance: committed === "9",
              blockedReason: committed === "9" ? undefined : "Enter 9 seconds",
              onAdvance,
              render: () => (
                <PlanReview
                  sections={[
                    {
                      id: "beat-1",
                      header: "Beat 1",
                      rows: [
                        {
                          id: "duration",
                          label: "Seconds",
                          value: draft,
                          onChange: setDraft,
                          onCommit: setCommitted
                        }
                      ]
                    }
                  ]}
                />
              )
            }
          : entry
      );
      return flow({
        labels: { title: "Video" },
        steps: reviewSteps,
        stage: "review",
        onStageChange
      });
    };
    render(<Host />);

    const field = screen.getByRole("textbox", { name: "Seconds" });
    await user.clear(field);
    await user.type(field, "9");
    await user.keyboard("{Control>}{Enter}{/Control}");

    await waitFor(() => expect(onAdvance).toHaveBeenCalledTimes(1));
    expect(onStageChange).toHaveBeenCalledWith("look");
  });

  it("keeps an invalid single-line review edit blocked on Cmd+Enter", async () => {
    const user = userEvent.setup();
    const onAdvance = jest.fn();
    const onStageChange = jest.fn();
    const Host = () => {
      const [draft, setDraft] = React.useState("9");
      const [valid, setValid] = React.useState(true);
      const reviewSteps = steps.map((entry) =>
        entry.stage === "review"
          ? {
              ...entry,
              canAdvance: valid,
              blockedReason: valid ? undefined : "Enter a valid duration",
              onAdvance,
              render: () => (
                <PlanReview
                  sections={[
                    {
                      id: "beat-1",
                      header: "Beat 1",
                      rows: [
                        {
                          id: "duration",
                          label: "Seconds",
                          value: draft,
                          onChange: setDraft,
                          onCommit: (value) => setValid(value === "9")
                        }
                      ]
                    }
                  ]}
                />
              )
            }
          : entry
      );
      return flow({
        labels: { title: "Video" },
        steps: reviewSteps,
        stage: "review",
        onStageChange
      });
    };
    render(<Host />);

    const field = screen.getByRole("textbox", { name: "Seconds" });
    await user.clear(field);
    await user.type(field, "bad");
    await user.keyboard("{Meta>}{Enter}{/Meta}");

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Continue to storyboard" })
      ).toBeDisabled()
    );
    expect(onAdvance).not.toHaveBeenCalled();
    expect(onStageChange).not.toHaveBeenCalled();
  });

  it("describes the disabled primary button with the reason it is off", () => {
    renderFlow({
      stage: "genre",
      steps: steps.map((entry) =>
        entry.stage === "genre"
          ? { ...entry, canAdvance: false, blockedReason: "Pick a genre" }
          : entry
      )
    });

    expect(
      screen.getByRole("button", { name: "Review your screenplay" })
    ).toHaveAccessibleDescription("Pick a genre");
  });

  it("takes its stepper labels from the config, one entry per label", () => {
    renderFlow();

    const stepper = screen.getByRole("navigation", { name: "Setup steps" });
    expect(stepper).toHaveTextContent("1. Idea");
    expect(stepper).toHaveTextContent("2. Story");
    expect(stepper).toHaveTextContent("3. Storyboard");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("disables Back on step 1 and enables it after", () => {
    const { rerender, onStageChange } = renderFlow();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();

    rerender(
      <ThemeProvider theme={mockTheme}>
        <SetupFlow<Stage>
          config={{
            labels: { title: "What's your story?" },
            steps,
            stage: "genre",
            onStageChange
          }}
        />
      </ThemeProvider>
    );
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
  });

  it("labels the primary button with the current step's label", () => {
    const { rerender, onStageChange } = renderFlow();
    expect(
      screen.getByRole("button", { name: "Continue" })
    ).toBeInTheDocument();

    rerender(
      <ThemeProvider theme={mockTheme}>
        <SetupFlow<Stage>
          config={{
            labels: { title: "What's your story?" },
            steps,
            stage: "look",
            onStageChange
          }}
        />
      </ThemeProvider>
    );
    expect(
      screen.getByRole("button", { name: "Generate your storyboard" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("renders the current step's body and moves to the next stage", async () => {
    const user = userEvent.setup();
    const { onStageChange } = renderFlow({ stage: "genre" });

    expect(screen.getByText("genre body")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    expect(onStageChange).toHaveBeenCalledWith("review");
  });

  it("keeps the stage and reports a failure above the step body", async () => {
    const user = userEvent.setup();
    const failingAction = jest
      .fn()
      .mockRejectedValue(new Error("Director unavailable"));
    const failing = steps.map((entry) =>
      entry.stage === "genre"
        ? {
            ...entry,
            onAdvance: failingAction
          }
        : entry
    );
    const { onStageChange } = renderFlow({ stage: "genre", steps: failing });

    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Director unavailable"
      )
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't complete this step"
    );
    // The step stays usable, so the creator can pick something else in place.
    expect(screen.getByText("genre body")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();

    await user.click(
      screen.getByRole("button", { name: "Report this failure" })
    );
    expect(useBugReportStore.getState().context).toMatchObject({
      source: "manual",
      summary: "Storyboard setup failed at Story",
      errorText: "Director unavailable"
    });
    expect(onStageChange).not.toHaveBeenCalled();
  });

  // A merged entry is one dot for a picker and the plan review it produces
  // (PRD § 6.2). The dot does not multiply when the plan arrives, so the entry
  // says which half the creator is on instead.
  it("names the review substep on the current entry", () => {
    renderFlow({ stage: "review" });

    const stepper = screen.getByRole("navigation", { name: "Setup steps" });
    expect(stepper).toHaveTextContent("2. Story · Review");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("names only the entry label on the picker half", () => {
    renderFlow({ stage: "genre" });

    const stepper = screen.getByRole("navigation", { name: "Setup steps" });
    expect(stepper).toHaveTextContent("2. Story");
    expect(stepper).not.toHaveTextContent("· Review");
  });

  // A merged entry stands for a picker and the plan review it produced. The
  // review is the stage the creator left, so the entry returns them to it —
  // returning to the picker would leave the plan they came back for behind.
  it("rewinds a merged entry to its review, not to its picker", async () => {
    const user = userEvent.setup();
    const { onStageChange } = renderFlow({ stage: "look" });

    await user.click(screen.getByRole("button", { name: "2. Story" }));
    expect(onStageChange).toHaveBeenCalledWith("review");
  });

  it("rewinds a single-stage entry to that stage", async () => {
    const user = userEvent.setup();
    const { onStageChange } = renderFlow({ stage: "look" });

    await user.click(screen.getByRole("button", { name: "1. Idea" }));
    expect(onStageChange).toHaveBeenCalledWith("idea");
  });

  // A model call can outlive the stage that asked for it. The creator has
  // moved on, so its answer must not move them again.
  it("ignores an action that resolves after the stage has changed", async () => {
    const user = userEvent.setup();
    let finish: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      finish = () => resolve();
    });
    const slow = steps.map((entry) =>
      entry.stage === "genre" ? { ...entry, onAdvance: () => running } : entry
    );
    const onStageChange = jest.fn();
    const labels = { title: "What's your story?" };
    const { rerender } = render(
      flow({ labels, steps: slow, stage: "genre", onStageChange })
    );

    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    // The document moves elsewhere — an agent tool, a second host — while the
    // Director is still working.
    rerender(flow({ labels, steps: slow, stage: "idea", onStageChange }));
    finish();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled()
    );
    expect(onStageChange).not.toHaveBeenCalled();
    expect(screen.getByText("idea body")).toBeInTheDocument();
  });

  it("drops the message of an action that failed for a stage left behind", async () => {
    const user = userEvent.setup();
    let fail: () => void = () => undefined;
    const running = new Promise<void>((_resolve, reject) => {
      fail = () => reject(new Error("Director unavailable"));
    });
    const slow = steps.map((entry) =>
      entry.stage === "genre" ? { ...entry, onAdvance: () => running } : entry
    );
    const onStageChange = jest.fn();
    const labels = { title: "What's your story?" };
    const { rerender } = render(
      flow({ labels, steps: slow, stage: "genre", onStageChange })
    );

    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    rerender(flow({ labels, steps: slow, stage: "idea", onStageChange }));
    fail();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled()
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a document-owned operation alive when its setup shell hands off", async () => {
    const user = userEvent.setup();
    let operationSignal: AbortSignal | null = null;
    let finish: () => void = () => undefined;
    const remainingWork = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const Host = () => {
      const [showSetup, setShowSetup] = React.useState(true);
      if (!showSetup) {
        return <div>Workflow canvas</div>;
      }
      return flow({
        labels: { title: "Workflow" },
        steps: [
          step({
            stage: "idea",
            label: "Build",
            primaryLabel: "Build your workflow",
            continueAfterUnmount: true,
            onAdvance: async (context) => {
              operationSignal = context?.signal ?? null;
              setShowSetup(false);
              await remainingWork;
            }
          })
        ],
        stage: "idea",
        onStageChange: jest.fn()
      });
    };
    render(<Host />);

    await user.click(
      screen.getByRole("button", { name: "Build your workflow" })
    );
    await screen.findByText("Workflow canvas");

    expect(operationSignal).not.toBeNull();
    const operationWasAborted = (): boolean => operationSignal?.aborted ?? false;
    expect(operationWasAborted()).toBe(false);
    finish();
  });

  it("still aborts a document-owned operation on explicit Cancel", async () => {
    const user = userEvent.setup();
    let operationSignal: AbortSignal | null = null;
    let finish: () => void = () => undefined;
    const remainingWork = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onCancel = jest.fn();
    const cancellable = steps.map((entry) =>
      entry.stage === "genre"
        ? {
            ...entry,
            continueAfterUnmount: true,
            onAdvance: async (context?: SetupOperationContext) => {
              operationSignal = context?.signal ?? null;
              await remainingWork;
            },
            onCancel
          }
        : entry
    );
    renderFlow({ stage: "genre", steps: cancellable });

    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    const operationWasAborted = (): boolean => operationSignal?.aborted ?? false;
    expect(operationWasAborted()).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Back to this step" })
      ).toBeEnabled()
    );
  });

  // Navigation while a replacement is unresolved is what lets a late answer
  // land on the wrong screen, so the shell closes both routes out of the step.
  it("disables Back and the stepper links while the step is pending", () => {
    const waiting = steps.map((entry) =>
      entry.stage === "review"
        ? { ...entry, pending: true, pendingLabel: "Re-planning the beats" }
        : entry
    );
    renderFlow({ stage: "review", steps: waiting });

    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "1. Idea" })).toBeDisabled();
  });

  it("disables the primary button while the step cannot advance", () => {
    const blocked = steps.map((entry) =>
      entry.stage === "idea" ? { ...entry, canAdvance: false } : entry
    );
    renderFlow({ steps: blocked });
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  // A wait on a model is the longest thing this shell does. It says what is
  // running rather than only dimming the button, and it replaces the cost
  // detail: during the wait, what is happening beats what it will cost.
  it("shows the wait, with its label, in place of the detail", () => {
    const waiting = steps.map((entry) =>
      entry.stage === "idea"
        ? {
            ...entry,
            pending: true,
            pendingLabel: "Writing 6 shots",
            primaryDetail: "6 stills · about $0.02"
          }
        : entry
    );
    renderFlow({ steps: waiting });

    expect(screen.getByRole("status")).toHaveTextContent("Writing 6 shots");
    expect(screen.getByTestId("thinking-mark")).toBeInTheDocument();
    expect(
      screen.queryByText("6 stills · about $0.02")
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  // On a phone the step body gets the height: the estimate scrolls with the
  // step instead of pinning above the action row, and the status sits on its
  // own line so it does not crush the buttons.
  describe("on a phone-width viewport", () => {
    const originalMatchMedia = window.matchMedia;
    beforeEach(() => {
      mockMatchMedia((query) => query.includes("max-width"));
    });
    afterEach(() => {
      window.matchMedia = originalMatchMedia;
    });

    it("stacks the footer controls above the buttons, outside the body", () => {
      const withControls = steps.map((entry) =>
        entry.stage === "genre"
          ? {
              ...entry,
              canAdvance: false,
              blockedReason: "Pick a genre",
              footerControls: () => <button type="button">shots control</button>
            }
          : entry
      );
      renderFlow({ stage: "genre", steps: withControls });

      const controls = screen.getByRole("group", {
        name: "Generation settings"
      });
      const body = screen.getByText("genre body").closest("fieldset");
      expect(body?.parentElement).not.toContainElement(controls);
      expect(controls).toHaveTextContent("shots control");
      expect(screen.getByText("Pick a genre")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Review your screenplay" })
      ).toHaveAccessibleDescription("Pick a genre");
    });
  });

  it("shows the estimate as one line in the footer, beside its controls", async () => {
    const withEstimate = steps.map((entry) =>
      entry.stage === "genre"
        ? {
            ...entry,
            footerControls: ({ readOnly }: { readOnly: boolean }) => (
              <button type="button" disabled={readOnly}>
                model control
              </button>
            ),
            generation: {
              result: "Write a 6-shot screenplay",
              next: "Review it next.",
              model: { id: "m", provider: "p", name: "Model M" },
              brief: "",
              maxOutputTokens: 1000
            }
          }
        : entry
    );
    renderFlow({ stage: "genre", steps: withEstimate });

    const estimate = await screen.findByRole("group", {
      name: "Before you generate"
    });
    expect(estimate).toHaveTextContent("Cost unknown · ~30–60s");
    // The picker beside it already names the model.
    expect(estimate).not.toHaveTextContent("Model M");
    expect(screen.queryByText("Review it next.")).not.toBeInTheDocument();
    const body = screen.getByText("genre body").closest("fieldset");
    expect(body?.parentElement).not.toContainElement(estimate);
    expect(
      screen.getByRole("button", { name: "model control" })
    ).toBeEnabled();
  });

  it("locks the footer controls while the step's run is pending", () => {
    const pendingStep = steps.map((entry) =>
      entry.stage === "genre"
        ? {
            ...entry,
            pending: true,
            footerControls: ({ readOnly }: { readOnly: boolean }) => (
              <button type="button" disabled={readOnly}>
                model control
              </button>
            )
          }
        : entry
    );
    renderFlow({ stage: "genre", steps: pendingStep });

    expect(
      screen.getByRole("button", { name: "model control" })
    ).toBeDisabled();
  });

  it("returns to the unchanged step after canceling the shell's run", async () => {
    const user = userEvent.setup();
    let resolveCurrent: () => void = () => undefined;
    const onAdvance = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCurrent = resolve;
        })
    );
    const onCancel = jest.fn();
    const cancellable = steps.map((entry) =>
      entry.stage === "genre"
        ? { ...entry, onAdvance, onCancel }
        : entry
    );
    const { onStageChange } = renderFlow({
      stage: "genre",
      steps: cancellable
    });

    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("heading", { name: "This step was canceled" })
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("draft is unchanged");
    expect(
      screen.getByRole("button", { name: "Back to this step" })
    ).toBeDisabled();

    // The canceled request may still resolve, but it cannot advance the draft.
    resolveCurrent();
    await waitFor(() => expect(onStageChange).not.toHaveBeenCalled());
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Back to this step" })
      ).toBeEnabled()
    );

    // The way on shows the step's choices again, and nothing is re-run.
    await user.click(screen.getByRole("button", { name: "Back to this step" }));
    expect(screen.getByText("genre body")).toBeInTheDocument();
    expect(onAdvance).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    expect(onAdvance).toHaveBeenCalledTimes(2);
    resolveCurrent();
    await waitFor(() => expect(onStageChange).toHaveBeenCalledWith("review"));
  });

  it("shows the step body again after leaving a canceled step", async () => {
    const user = userEvent.setup();
    let finish: () => void = () => undefined;
    const onAdvance = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    const onStageChange = jest.fn();
    const config: SetupFlowConfig<Stage> = {
      labels: { title: "Storyboard" },
      stage: "genre",
      onStageChange,
      steps: steps.map((entry) =>
        entry.stage === "genre" ? { ...entry, onAdvance } : entry
      )
    };
    const { rerender } = render(flow(config));
    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("heading", { name: "This step was canceled" })
    ).toBeInTheDocument();
    finish();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Back" })).toBeEnabled()
    );

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(onStageChange).toHaveBeenCalledWith("idea");
    rerender(flow({ ...config, stage: "idea" }));
    rerender(flow({ ...config, stage: "genre" }));

    expect(screen.getByText("genre body")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "This step was canceled" })
    ).not.toBeInTheDocument();
  });

  it("clears canceled pending state when the document changes stage", async () => {
    const user = userEvent.setup();
    let finish: () => void = () => {};
    const onAdvance = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    const config: SetupFlowConfig<Stage> = {
      labels: { title: "Storyboard" },
      stage: "genre",
      onStageChange: jest.fn(),
      steps: steps.map((entry) =>
        entry.stage === "genre" ? { ...entry, onAdvance } : entry
      )
    };
    const { rerender } = render(flow(config));
    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    rerender(flow({ ...config, stage: "review" }));
    finish();
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: "Continue to storyboard"
        })
      ).toBeEnabled()
    );
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled();
  });

  it("names the wait generically when a step gives no label", () => {
    const waiting = steps.map((entry) =>
      entry.stage === "idea" ? { ...entry, pending: true } : entry
    );
    renderFlow({ steps: waiting });

    expect(screen.getByRole("status")).toHaveTextContent("Working");
  });

  // Entering a step is new content: it starts at its own top, and the keyboard
  // lands on its heading rather than on the footer button that left the last
  // step.
  it("focuses the new step's heading on a stage change", () => {
    const withHeading = steps.map((entry) =>
      entry.stage === "review"
        ? { ...entry, render: () => <h2>Review your screenplay</h2> }
        : entry
    );
    const onStageChange = jest.fn();
    const labels = { title: "What's your story?" };
    const { rerender } = render(
      flow({ labels, steps: withHeading, stage: "genre", onStageChange })
    );

    rerender(
      flow({ labels, steps: withHeading, stage: "review", onStageChange })
    );

    expect(
      screen.getByRole("heading", { name: "Review your screenplay" })
    ).toHaveFocus();
  });

  // The first step's own field takes focus, so the shell leaves it alone.
  it("leaves focus alone on the step it opens on", () => {
    const withHeading = steps.map((entry) =>
      entry.stage === "idea"
        ? { ...entry, render: () => <h2>Describe your idea</h2> }
        : entry
    );
    renderFlow({ steps: withHeading });

    expect(
      screen.getByRole("heading", { name: "Describe your idea" })
    ).not.toHaveFocus();
  });

  // Picking the wrong entry card must not mean leaving the guided surface.
  // The way back stands where `Back` is dead, and only when a host can act on
  // it — an enabled control that does nothing is the defect it would replace.
  it("offers Change flow on the first step when a host can perform it", () => {
    renderFlow({}, jest.fn());
    expect(
      screen.getByRole("button", { name: "Change flow" })
    ).toBeInTheDocument();
  });

  it("offers no Change flow without a handler", () => {
    renderFlow();
    expect(screen.queryByRole("button", { name: "Change flow" })).toBeNull();
  });

  it("offers no Change flow once Back has somewhere to go", () => {
    renderFlow({ stage: "genre" }, jest.fn());
    expect(screen.queryByRole("button", { name: "Change flow" })).toBeNull();
  });

  it("asks what happens to the draft before it changes flow", async () => {
    const user = userEvent.setup();
    const onChangeFlow = jest.fn();
    renderFlow({}, onChangeFlow);

    await user.click(screen.getByRole("button", { name: "Change flow" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(
      "come with you to the flow you pick next"
    );
    expect(dialog).toHaveTextContent("creative context, imported files");
    expect(dialog).toHaveTextContent("storyboard draft is discarded");
    expect(onChangeFlow).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Discard and choose" })
    );
    expect(onChangeFlow).toHaveBeenCalledTimes(1);
  });

  // German nouns are capitalized, so the flow's name is not lowercased there.
  it("keeps the flow noun capitalized in the German question", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider theme={mockTheme}>
        <I18nextProvider i18n={createAppI18n("de")}>
          <SetupFlow<Stage>
            config={{
              labels: { title: "Spiel", subline: "" },
              steps,
              stage: "idea",
              onStageChange: jest.fn()
            }}
            onChangeFlow={jest.fn()}
          />
        </I18nextProvider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole("button", { name: "Ablauf ändern" }));

    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Dieser Spiel-Entwurf wird"
    );
  });

  it("keeps the draft when the question is declined", async () => {
    const user = userEvent.setup();
    const onChangeFlow = jest.fn();
    renderFlow({}, onChangeFlow);

    await user.click(screen.getByRole("button", { name: "Change flow" }));
    await user.click(screen.getByRole("button", { name: "Keep this draft" }));

    expect(onChangeFlow).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  // A run already read the step. A pick made while it runs would be answered
  // for the old choice, or dropped, so the body locks until it settles (F3).
  it("locks the step body while the step is pending", () => {
    const render = jest.fn(({ readOnly }: { readOnly: boolean }) => (
      <input aria-label="Genre" data-locked={String(readOnly)} />
    ));
    const waiting = steps.map((entry) =>
      entry.stage === "genre"
        ? { ...entry, pending: true, render: render as SetupStep<Stage>["render"] }
        : entry
    );
    renderFlow({ stage: "genre", steps: waiting });

    expect(screen.getByRole("textbox", { name: "Genre" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Genre" })).toHaveAttribute(
      "data-locked",
      "true"
    );
    expect(screen.getByText("Changes are paused")).toBeInTheDocument();
  });

  it("locks the step body while the shell's own run is pending", async () => {
    const user = userEvent.setup();
    const onAdvance = jest.fn(() => new Promise<void>(() => undefined));
    const running = steps.map((entry) =>
      entry.stage === "genre"
        ? { ...entry, onAdvance, render: () => <input aria-label="Genre" /> }
        : entry
    );
    renderFlow({ stage: "genre", steps: running });

    expect(screen.getByRole("textbox", { name: "Genre" })).toBeEnabled();
    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    expect(screen.getByRole("textbox", { name: "Genre" })).toBeDisabled();
  });

  // Cancel promises the run stops. A wait the shell cannot abort, with no
  // `onCancel` to stop it, offers no Cancel (O2).
  it("offers no Cancel for an outside wait it cannot stop", () => {
    const waiting = steps.map((entry) =>
      entry.stage === "review" ? { ...entry, pending: true } : entry
    );
    renderFlow({ stage: "review", steps: waiting });

    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("offers Cancel for an outside wait the step can stop", () => {
    const waiting = steps.map((entry) =>
      entry.stage === "review"
        ? { ...entry, pending: true, onCancel: jest.fn() }
        : entry
    );
    renderFlow({ stage: "review", steps: waiting });

    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  // A Re-plan pressed in the body is not the step's own action. Retrying it
  // from the footer would run the step's advance and leave the review, so the
  // way on after canceling it is back to the review (O2).
  it("returns to the review after canceling a run it did not start", async () => {
    const user = userEvent.setup();
    const onAdvance = jest.fn();
    const Host = () => {
      const [pending, setPending] = React.useState(true);
      return flow({
        labels: { title: "Video" },
        stage: "review",
        onStageChange: jest.fn(),
        steps: steps.map((entry) =>
          entry.stage === "review"
            ? {
                ...entry,
                pending,
                onAdvance,
                onCancel: () => setPending(false)
              }
            : entry
        )
      });
    };
    render(<Host />);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    const back = await screen.findByRole("button", { name: "Back to review" });
    await waitFor(() => expect(back).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    await user.click(back);

    expect(onAdvance).not.toHaveBeenCalled();
    expect(screen.getByText("review body")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Continue to storyboard" })
    ).toBeEnabled();
  });

  it("keeps Retry where the step owns its canceled state", async () => {
    const user = userEvent.setup();
    const Host = () => {
      const [canceled, setCanceled] = React.useState(false);
      return flow({
        labels: { title: "Workflow" },
        stage: "review",
        onStageChange: jest.fn(),
        steps: steps.map((entry) =>
          entry.stage === "review"
            ? {
                ...entry,
                pending: !canceled,
                canceled,
                onCancel: () => setCanceled(true)
              }
            : entry
        )
      });
    };
    render(<Host />);

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(
      await screen.findByRole("button", { name: "Retry" })
    ).toBeInTheDocument();
  });

  it("shows the change of flow as pending while the host performs it", async () => {
    const user = userEvent.setup();
    let finish: () => void = () => undefined;
    const onChangeFlow = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    renderFlow({}, onChangeFlow);

    await user.click(screen.getByRole("button", { name: "Change flow" }));
    await user.click(
      screen.getByRole("button", { name: "Discard and choose" })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Change flow" })).toBeDisabled();
    expect(screen.getByText("Discarding this draft")).toBeInTheDocument();
    finish();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled()
    );
  });

  // The step's own "Try again" runs the step, so a failed discard must not
  // share its error: pressing it would advance instead of retrying.
  it("reports a failed change of flow apart from the step's own error", async () => {
    const user = userEvent.setup();
    const onChangeFlow = jest.fn().mockRejectedValue(new Error("offline"));
    renderFlow({}, onChangeFlow);

    await user.click(screen.getByRole("button", { name: "Change flow" }));
    await user.click(
      screen.getByRole("button", { name: "Discard and choose" })
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      await screen.findByText("We couldn't discard this draft")
    ).toBeInTheDocument();
    expect(screen.getByText(/offline/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Try again" })
    ).not.toBeInTheDocument();
  });

  // The dialog hands focus back to Change flow while the discard has it
  // disabled, so a keyboard creator was left on the page after a failure.
  it("returns focus to Change flow after a failed discard", async () => {
    const user = userEvent.setup();
    let fail: (error: Error) => void = () => undefined;
    const onChangeFlow = jest.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        })
    );
    renderFlow({}, onChangeFlow);

    await user.click(screen.getByRole("button", { name: "Change flow" }));
    await user.click(
      screen.getByRole("button", { name: "Discard and choose" })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // A browser drops focus to the page from the disabled button; jsdom
    // keeps it there, so the test drops it the same way.
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(document.body).toHaveFocus();
    await act(async () => {
      fail(new Error("offline"));
    });

    expect(
      await screen.findByText("We couldn't discard this draft")
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Change flow" })).toHaveFocus()
    );
  });

  // A browser drops focus to the page when the focused button is disabled for
  // the run. A run that fails stays on the step, so focus comes back to it.
  it("returns focus to the control that started a run that failed", async () => {
    const user = userEvent.setup();
    let fail: (error: Error) => void = () => undefined;
    const onAdvance = jest.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        })
    );
    const failing = steps.map((entry) =>
      entry.stage === "idea" ? { ...entry, onAdvance } : entry
    );
    renderFlow({ steps: failing });

    const primary = screen.getByRole("button", { name: "Continue" });
    await user.click(primary);
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(document.body).toHaveFocus();
    await act(async () => {
      fail(new Error("refused"));
    });

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus()
    );
  });

  // A failed discard is retried from Change flow on step 1. Leaving step 1
  // and coming back must not bring that old failure back with it.
  it("drops a failed change of flow once the creator moves on", async () => {
    const user = userEvent.setup();
    const onChangeFlow = jest.fn().mockRejectedValue(new Error("offline"));
    const config: SetupFlowConfig<Stage> = {
      labels: { title: "Storyboard" },
      steps,
      stage: "idea",
      onStageChange: jest.fn()
    };
    const { rerender } = render(flow(config, onChangeFlow));

    await user.click(screen.getByRole("button", { name: "Change flow" }));
    await user.click(
      screen.getByRole("button", { name: "Discard and choose" })
    );
    expect(
      await screen.findByText("We couldn't discard this draft")
    ).toBeInTheDocument();

    rerender(flow({ ...config, stage: "genre" }, onChangeFlow));
    rerender(flow({ ...config, stage: "idea" }, onChangeFlow));

    expect(
      screen.queryByText("We couldn't discard this draft")
    ).not.toBeInTheDocument();
  });

  // A step can leave its stage without the shell's buttons (an import that
  // jumps ahead, a second host). The failure belongs to the step it came
  // from: the new step must not read it, or call its own first run "Try again".
  it("drops a step's failure when the document moves to another stage", async () => {
    const user = userEvent.setup();
    const config: SetupFlowConfig<Stage> = {
      labels: { title: "Storyboard" },
      stage: "genre",
      onStageChange: jest.fn(),
      steps: steps.map((entry) =>
        entry.stage === "genre"
          ? {
              ...entry,
              onAdvance: jest
                .fn()
                .mockRejectedValue(new Error("Director unavailable"))
            }
          : entry
      )
    };
    const { rerender } = render(flow(config));

    await user.click(
      screen.getByRole("button", { name: "Review your screenplay" })
    );
    await screen.findByText("Director unavailable");

    rerender(flow({ ...config, stage: "look" }));

    expect(screen.queryByText("Director unavailable")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Generate your storyboard" })
    ).toBeEnabled();
  });

  // Cancel disappears once pressed. A wait the shell did not start has no
  // control to hand focus back to, so it goes to the button that replaces it.
  it("keeps keyboard focus after canceling a run it did not start", async () => {
    const user = userEvent.setup();
    const Host = () => {
      const [pending, setPending] = React.useState(true);
      return flow({
        labels: { title: "Video" },
        stage: "review",
        onStageChange: jest.fn(),
        steps: steps.map((entry) =>
          entry.stage === "review"
            ? { ...entry, pending, onCancel: () => setPending(false) }
            : entry
        )
      });
    };
    render(<Host />);

    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Back to review" })
      ).toHaveFocus()
    );
  });

  // The agent can move the document on while "Change flow?" is open. The
  // dialog promises nothing has been generated, so it must not stay up to
  // discard a draft that now holds a paid plan.
  it("closes Change flow's question when the document leaves the first step", async () => {
    const user = userEvent.setup();
    const onChangeFlow = jest.fn();
    const config: SetupFlowConfig<Stage> = {
      labels: { title: "Storyboard" },
      steps,
      stage: "idea",
      onStageChange: jest.fn()
    };
    const { rerender } = render(flow(config, onChangeFlow));

    await user.click(screen.getByRole("button", { name: "Change flow" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    rerender(flow({ ...config, stage: "review" }, onChangeFlow));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    rerender(flow({ ...config, stage: "idea" }, onChangeFlow));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChangeFlow).not.toHaveBeenCalled();
  });

  it("closes Change flow's question when a run starts on the step", async () => {
    const user = userEvent.setup();
    const onChangeFlow = jest.fn();
    const config: SetupFlowConfig<Stage> = {
      labels: { title: "Storyboard" },
      steps,
      stage: "idea",
      onStageChange: jest.fn()
    };
    const { rerender } = render(flow(config, onChangeFlow));

    await user.click(screen.getByRole("button", { name: "Change flow" }));
    rerender(
      flow(
        {
          ...config,
          steps: steps.map((entry) =>
            entry.stage === "idea" ? { ...entry, pending: true } : entry
          )
        },
        onChangeFlow
      )
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onChangeFlow).not.toHaveBeenCalled();
  });

  // The banner sits at the top of the scrolled body, and the button that
  // failed is in the footer. A creator scrolled down a long review would see
  // only "Try again".
  it("scrolls a step's failure into view", async () => {
    const user = userEvent.setup();
    const scrollIntoView = jest.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      renderFlow({
        stage: "review",
        steps: steps.map((entry) =>
          entry.stage === "review"
            ? {
                ...entry,
                onAdvance: jest.fn().mockRejectedValue(new Error("refused"))
              }
            : entry
        )
      });

      await user.click(
        screen.getByRole("button", { name: "Continue to storyboard" })
      );
      const banner = await screen.findByRole("alert");
      expect(banner).toHaveTextContent("refused");
      expect(scrollIntoView.mock.contexts).toContain(banner);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("scrolls a failed change of flow into view", async () => {
    const user = userEvent.setup();
    const scrollIntoView = jest.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      renderFlow({}, jest.fn().mockRejectedValue(new Error("offline")));

      await user.click(screen.getByRole("button", { name: "Change flow" }));
      await user.click(
        screen.getByRole("button", { name: "Discard and choose" })
      );
      const banner = await screen.findByRole("alert");
      expect(banner).toHaveTextContent("We couldn't discard this draft");
      await waitFor(() =>
        expect(scrollIntoView.mock.contexts).toContain(banner)
      );
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("renders nothing for a stage outside the flow", () => {
    const { container } = render(
      <ThemeProvider theme={mockTheme}>
        <SetupFlow<Stage>
          config={{
            labels: { title: "What's your story?" },
            steps,
            stage: "done" as Stage,
            onStageChange: jest.fn()
          }}
        />
      </ThemeProvider>
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("holds Skip while the step it leads to has nothing to work from", () => {
    const onSkip = jest.fn();
    renderFlow({
      steps: steps.map((entry) =>
        entry.stage === "idea"
          ? {
              ...entry,
              canAdvance: false,
              blockedReason: "Describe the image",
              skipLabel: "Refine step by step",
              onSkip,
              canSkip: false
            }
          : entry
      )
    });

    const skip = screen.getByRole("button", { name: "Refine step by step" });
    expect(skip).toBeDisabled();
    expect(skip).toHaveAccessibleDescription("Describe the image");
  });

  it("says what a stopped run kept when the step names it", async () => {
    const user = userEvent.setup();
    renderFlow({
      stage: "look",
      steps: steps.map((entry) =>
        entry.stage === "look"
          ? {
              ...entry,
              pending: true,
              onCancel: jest.fn(),
              canceledDescription: "The game it started stays in your project."
            }
          : entry
      )
    });

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(
      screen.getByText("The game it started stays in your project.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Your draft is unchanged/)
    ).not.toBeInTheDocument();
  });
});
