/**
 * @jest-environment jsdom
 *
 * A model list that failed to load offers a way to ask again (V6): without
 * one the format step was stuck until a reload.
 */
import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { DirectorModelPicker } from "../DirectorModelPicker";

const mockRefetch = jest.fn(async () => undefined);

jest.mock("../../../../hooks/useModelsByProvider", () => ({
  __esModule: true,
  useLanguageModelsByProvider: () => ({
    models: [],
    providers: [],
    isLoading: false,
    isFetching: false,
    error: new Error("network down"),
    refetch: mockRefetch
  })
}));
jest.mock("../../../properties/LanguageModelSelect", () =>
  jest.requireActual("../../../../test-utils/nullComponentMock").nullComponentMock()
);

beforeEach(() => {
  mockRefetch.mockClear();
  useTimelineStore.getState().reset();
});

describe("DirectorModelPicker", () => {
  it("offers Try again when the model list could not be read", async () => {
    const user = userEvent.setup();
    render(
      <ThemeRoot>
        <DirectorModelPicker />
      </ThemeRoot>
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The model list could not be read: network down"
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("offers Report when the model list could not be read (V4)", () => {
    render(
      <ThemeRoot>
        <DirectorModelPicker />
      </ThemeRoot>
    );
    expect(screen.getByRole("button", { name: "Report" })).toBeInTheDocument();
  });

  it("names the stored model Plan will still use", () => {
    useTimelineStore.getState().setSetup({
      directorModel: { id: "gpt-x", provider: "openai", name: "GPT X" }
    });
    render(
      <ThemeRoot>
        <DirectorModelPicker />
      </ThemeRoot>
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Plan still uses GPT X, the model picked before."
    );
  });
});
