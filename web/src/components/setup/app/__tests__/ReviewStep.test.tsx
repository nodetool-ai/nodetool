/** The design review's Re-design, when there is no model to write with. */
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import type { AppSpec } from "../../../../utils/applicationBuild";

import mockTheme from "../../../../__mocks__/themeMock";
import { AppReviewStep } from "../ReviewStep";

const SPEC = {
  title: "Product blurb",
  operations: [],
  variables: [],
  widgets: [],
  interactions: []
} as unknown as AppSpec;

const renderStep = (redesignBlockedReason?: string) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <AppReviewStep
        spec={SPEC}
        onSpecChange={jest.fn()}
        onRedesign={jest.fn()}
        redesignBlockedReason={redesignBlockedReason}
        redesignPending={false}
        onCancelRedesign={jest.fn()}
        error={null}
      />
    </ThemeProvider>
  );

describe("AppReviewStep Re-design", () => {
  // The button used to stay live with no model, and a press did nothing.
  it("is off and says why when there is no model to write with", () => {
    renderStep("Connect a provider to pick a model");
    const redesign = screen.getByRole("button", { name: /Re-design/ });
    expect(redesign).toBeDisabled();
    expect(redesign).toHaveAccessibleDescription(
      "Connect a provider to pick a model"
    );
  });

  it("is live when a model can write the design", () => {
    renderStep();
    expect(screen.getByRole("button", { name: /Re-design/ })).toBeEnabled();
  });
});
