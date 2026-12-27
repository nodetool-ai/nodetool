/**
 * What the Game flow's steps say when something is missing: Re-design shows
 * what it spends and that it replaces the edits, a review with no design
 * says where to get one, and a style list that failed to load says so and
 * offers a retry.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import {
  NATIVE_GAME_INSPIRATION_CHIPS,
  findNativeGameTemplate
} from "@nodetool-ai/protocol";

import mockTheme from "../../../../__mocks__/themeMock";

jest.mock("../../../properties/ImageModelSelect", () =>
  jest.requireActual("../../../../test-utils/nullComponentMock").nullComponentMock()
);
const openProviderOnboarding = jest.fn();
jest.mock("../../../../stores/ProviderOnboardingStore", () => ({
  openProviderOnboarding: (...args: unknown[]) => openProviderOnboarding(...args)
}));
jest.mock("../../../support/ReportBugButton", () =>
  jest.requireActual("../../../../test-utils/nullComponentMock").nullComponentMock()
);

import { GameDesignMissing, GameReviewStep } from "../ReviewStep";
import { GameLookStep } from "../LookStep";

const slots = findNativeGameTemplate("topdown")!.manifest.slots;
const design = NATIVE_GAME_INSPIRATION_CHIPS[0]!.design;

const wrap = (node: React.ReactElement) =>
  render(<ThemeProvider theme={mockTheme}>{node}</ThemeProvider>);

it("says what Re-design spends and that it replaces the edits", () => {
  wrap(
    <GameReviewStep
      workflowId="w1"
      design={design}
      slots={slots}
      filled={[]}
      onDesignChange={jest.fn()}
      onRedesign={jest.fn()}
      redesignPending={false}
      onCancelRedesign={jest.fn()}
      error={null}
      generation={{
        result: "Re-design writes a new design from your idea",
        next: "It replaces every field above, including your edits.",
        model: { provider: "openai", id: "gpt-5-mini", name: "GPT mini" },
        brief: "a fox collects acorns",
        maxOutputTokens: 4000
      }}
    />
  );

  const estimate = screen.getByRole("region", {
    name: "Re-design writes a new design from your idea"
  });
  expect(estimate).toHaveTextContent(
    "It replaces every field above, including your edits."
  );
  expect(estimate).toHaveTextContent("GPT mini");
});

it("says where a design comes from when the review has none", () => {
  wrap(<GameDesignMissing />);
  expect(screen.getByText("No design yet")).toBeInTheDocument();
  expect(
    screen.getByText("Go back to the template step and write the design.")
  ).toBeInTheDocument();
});

it("says the art styles failed to load and retries", async () => {
  const onRetryPresets = jest.fn();
  wrap(
    <GameLookStep
      presets={[]}
      presetsLoading={false}
      presetsError="Network error"
      onRetryPresets={onRetryPresets}
      workflowId="w1"
      styleEntityId={null}
      onStyleSelect={jest.fn()}
      name="Last Acorn"
      onNameChange={jest.fn()}
      imageSlots={["Player"]}
    />
  );

  expect(screen.getByRole("alert")).toHaveTextContent(
    "The art styles could not be loaded."
  );
  await userEvent.click(screen.getByRole("button", { name: /try again|retry/i }));
  expect(onRetryPresets).toHaveBeenCalledTimes(1);
});

const lookStep = (props: Partial<React.ComponentProps<typeof GameLookStep>>) =>
  wrap(
    <GameLookStep
      presets={[]}
      presetsLoading={false}
      styleEntityId={null}
      onStyleSelect={jest.fn()}
      name="Last Acorn"
      onNameChange={jest.fn()}
      imageSlots={["Player"]}
      {...props}
    />
  );

it("offers to connect an image provider when none draws images", async () => {
  lookStep({ imageProviderMissing: true });
  expect(screen.getByText(/No image provider is connected/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Connect a provider" }));
  expect(openProviderOnboarding).toHaveBeenCalledWith(
    expect.objectContaining({ capability: "text_to_image" })
  );
});

it("shows why a build it was following failed", async () => {
  const onDismissBuildError = jest.fn();
  lookStep({ buildError: "No key for fal_ai", onDismissBuildError });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The build stopped: No key for fal_ai"
  );
  await userEvent.click(screen.getByRole("button", { name: /dismiss/i }));
  expect(onDismissBuildError).toHaveBeenCalledTimes(1);
});
