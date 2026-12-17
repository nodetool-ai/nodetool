/**
 * The model that writes the plan, shown in the setup footer. The picker is the way past a provider whose first model refuses — the
 * default is whichever model the provider list returns first, which can be out
 * of quota or retired.
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../../__mocks__/themeMock";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createAppI18n } from "../../../../i18n/i18n";
import {
  PlannerModelFooterField,
  WorkflowCategoryStep
} from "../CategoryStep";

// The picker's dialog, reduced to one selectable model.
jest.mock("../../../model_menu/LanguageModelMenuDialog", () => ({
  __esModule: true,
  default: ({
    open,
    onModelChange
  }: {
    open: boolean;
    onModelChange?: (model: unknown) => void;
  }) =>
    open ? (
      <button
        type="button"
        onClick={() =>
          onModelChange?.({
            id: "gemini-3.6-flash",
            provider: "gemini",
            name: "Gemini 3.6 Flash"
          })
        }
      >
        pick gemini
      </button>
    ) : null
}));

jest.mock("../../../../hooks/useModelsByProvider", () => ({
  __esModule: true,
  useLanguageModelsByProvider: () => ({ models: [], isLoading: false }),
  useProviderModelLookup: () => undefined
}));

const renderStep = (
  props: Partial<React.ComponentProps<typeof PlannerModelFooterField>> = {}
) => {
  const onPlannerModelChange = jest.fn();
  render(
    <ThemeProvider theme={mockTheme}>
      <PlannerModelFooterField
        plannerModel={{ provider: "openai", id: "gpt-4o-mini" }}
        onPlannerModelChange={onPlannerModelChange}
        {...props}
      />
    </ThemeProvider>
  );
  return { onPlannerModelChange };
};

describe("PlannerModelFooterField", () => {
  it("names the model the plan will be written with", () => {
    renderStep();
    expect(screen.getByText("Model")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /gpt-4o-mini/ })
    ).toBeInTheDocument();
  });

  it("reports the model the creator picks", async () => {
    const user = userEvent.setup();
    const { onPlannerModelChange } = renderStep();

    await user.click(screen.getByRole("button", { name: /gpt-4o-mini/ }));
    await user.click(screen.getByRole("button", { name: "pick gemini" }));

    expect(onPlannerModelChange).toHaveBeenCalledWith({
      provider: "gemini",
      id: "gemini-3.6-flash"
    });
  });

  it("prompts for one when no provider offers a model", () => {
    renderStep({ plannerModel: null });
    expect(
      screen.getByRole("button", { name: /planner model/i })
    ).toBeInTheDocument();
  });
});

describe("WorkflowCategoryStep", () => {
  it("names the categories in the creator's language", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider theme={mockTheme}>
          <I18nextProvider i18n={createAppI18n("de")}>
            <WorkflowCategoryStep selectedId={null} onSelect={jest.fn()} />
          </I18nextProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );
    expect(screen.getByText("Datenextraktion")).toBeInTheDocument();
    expect(
      screen.getByText("Ein Agent, der sucht, liest und berichtet.")
    ).toBeInTheDocument();
    expect(screen.queryByText("Data extraction")).toBeNull();
  });
});
