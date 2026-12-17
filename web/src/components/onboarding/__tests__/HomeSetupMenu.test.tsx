/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import mockTheme from "../../../__mocks__/themeMock";

const mockOpenProviderOnboarding = jest.fn();
let mockProviders: Array<{ provider: string; capabilities: string[] }> = [];
let mockAgents: Array<{ target: "claude" | "codex" | "antigravity"; label: string; connected: boolean }> = [];
let mockIsLocalhost = true;
let mockIsElectron = false;
let mockCloudProfile = false;

jest.mock("../../../stores/ProviderOnboardingStore", () => ({
  openProviderOnboarding: (...args: unknown[]) =>
    mockOpenProviderOnboarding(...args)
}));

jest.mock("../../../hooks/useProviders", () => ({
  useProviders: () => ({
    providers: mockProviders,
    isLoading: false,
    isFetching: false,
    error: null
  })
}));

jest.mock("../useLocalAgents", () => ({
  useLocalAgents: () => ({
    agents: mockAgents,
    isLoading: false,
    connect: jest.fn(),
    connecting: false
  })
}));

jest.mock("../../../lib/env", () => ({
  get isLocalhost() {
    return mockIsLocalhost;
  },
  get isElectron() {
    return mockIsElectron;
  }
}));

jest.mock("../../../lib/runtimeConfig", () => ({
  isCloudProfile: () => mockCloudProfile
}));

jest.mock("../LocalAgentsDialog", () => ({
  __esModule: true,
  default: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
    open ? (
      <div data-testid="local-agents-dialog">
        <button type="button" onClick={onClose}>
          Close local agents
        </button>
      </div>
    ) : null
}));

import HomeSetupMenu from "../HomeSetupMenu";

const renderMenu = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider theme={mockTheme}>
        <HomeSetupMenu />
      </ThemeProvider>
    </QueryClientProvider>
  );

describe("HomeSetupMenu", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockProviders = [];
    mockAgents = [
      { target: "claude", label: "Claude Code", connected: false },
      { target: "codex", label: "Codex", connected: false }
    ];
    mockIsLocalhost = true;
    mockIsElectron = false;
    mockCloudProfile = false;
  });

  it("opens unfiltered provider onboarding and omits the removed Starters submenu", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "Set up" }));
    expect(
      screen.queryByRole("menuitem", { name: /Start with a result/i })
    ).not.toBeInTheDocument();

    const providersItem = await screen.findByRole("menuitem", {
      name: /Connect an AI provider/i
    });
    await user.click(providersItem);

    expect(mockOpenProviderOnboarding).toHaveBeenCalledTimes(1);
    expect(mockOpenProviderOnboarding).toHaveBeenCalledWith();
  });

  it("shows detected local coding agents under a plain label and opens LocalAgentsDialog", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: "Set up" }));
    await user.click(
      await screen.findByRole("menuitem", {
        name: /Use NodeTool from Claude Code or Codex/i
      })
    );

    expect(await screen.findByTestId("local-agents-dialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close local agents" }));
    await waitFor(() =>
      expect(screen.queryByTestId("local-agents-dialog")).not.toBeInTheDocument()
    );
  });

  it("hides Providers once a provider is connected and hides Set up completely when no agents are detected", async () => {
    const user = userEvent.setup();
    mockProviders = [{ provider: "openai", capabilities: ["generate_message"] }];

    // With detected local agents still present, Set up shows only the agents row.
    const { rerender } = renderMenu();
    await user.click(screen.getByRole("button", { name: "Set up" }));
    expect(
      screen.queryByRole("menuitem", { name: /Connect an AI provider/i })
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("menuitem", {
        name: /Use NodeTool from Claude Code or Codex/i
      })
    ).toBeInTheDocument();

    // When no local agents are detected and a provider is connected, Set up disappears.
    mockAgents = [];
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider theme={mockTheme}>
          <HomeSetupMenu />
        </ThemeProvider>
      </QueryClientProvider>
    );
    expect(screen.queryByRole("button", { name: "Set up" })).not.toBeInTheDocument();
  });

  it("never shows the local coding-agents row on Cloud", async () => {
    const user = userEvent.setup();
    mockCloudProfile = true;
    renderMenu();

    await user.click(screen.getByRole("button", { name: "Set up" }));
    expect(
      await screen.findByRole("menuitem", { name: /Connect an AI provider/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", {
        name: /Use NodeTool from Claude Code or Codex/i
      })
    ).not.toBeInTheDocument();
  });
});
