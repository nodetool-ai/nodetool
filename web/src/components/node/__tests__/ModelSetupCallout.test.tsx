import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import ModelSetupCallout from "../ModelSetupCallout";
import { useProviders } from "../../../hooks/useProviders";
import useProviderOnboardingStore from "../../../stores/ProviderOnboardingStore";
import type { ProviderInfo } from "../../../stores/ApiTypes";
import { stub } from "../../../test-utils/doubles";

jest.mock("../../../hooks/useProviders");

const mockUseProviders = jest.mocked(useProviders);
const onDismiss = jest.fn();

const providersState = (
  overrides: Partial<ReturnType<typeof useProviders>> = {}
): ReturnType<typeof useProviders> => ({
  providers: [],
  isLoading: false,
  isFetching: false,
  error: null,
  ...overrides
});

const renderCallout = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ModelSetupCallout onDismiss={onDismiss} />
    </ThemeProvider>
  );

beforeEach(() => {
  jest.clearAllMocks();
  useProviderOnboardingStore.getState().dismiss();
});

describe("ModelSetupCallout", () => {
  it("opens the connect dialog when no provider is configured", async () => {
    mockUseProviders.mockReturnValue(providersState());
    renderCallout();
    expect(screen.getByText(/Connect an AI provider to use models/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Connect an AI provider" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(useProviderOnboardingStore.getState()).toMatchObject({
      open: true,
      reason: "This node needs an AI model. Connect a provider to run it."
    });
  });

  it("points at the model selector when a provider is configured", () => {
    mockUseProviders.mockReturnValue(
      providersState({ providers: [stub<ProviderInfo>({ provider: "openai" })] })
    );
    renderCallout();
    expect(screen.getByText("Pick a model here before running this workflow.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect an AI provider" })).toBeNull();
  });

  it.each([
    ["while the providers load", providersState({ isLoading: true })],
    ["when the providers could not be read", providersState({ error: new Error("offline") })]
  ])("does not claim that no provider is configured %s", (_case, state) => {
    mockUseProviders.mockReturnValue(state);
    renderCallout();
    expect(screen.queryByRole("button", { name: "Connect an AI provider" })).toBeNull();
  });

  it("closes from its dismiss button", async () => {
    mockUseProviders.mockReturnValue(providersState());
    renderCallout();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(useProviderOnboardingStore.getState().open).toBe(false);
  });
});
