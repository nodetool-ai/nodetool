/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import mockTheme from "../../../__mocks__/themeMock";
import useOnboardingStore from "../../../stores/OnboardingStore";
import useGlobalChatStore from "../../../stores/GlobalChatStore";

const mockStatus = jest.fn();
const mockInstall = jest.fn();
const mockModels = jest.fn();
const mockOAuthConnect = jest.fn();
const mockOpenSettingsTab = jest.fn();

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    mcpConfig: {
      status: { query: (...args: unknown[]) => mockStatus(...args) },
      install: { mutate: (...args: unknown[]) => mockInstall(...args) }
    },
    models: {
      llmByProvider: { query: (...args: unknown[]) => mockModels(...args) }
    }
  }
}));

const mockCloudProfile = jest.fn(() => false);
jest.mock("../../../lib/runtimeConfig", () => ({
  isCloudProfile: () => mockCloudProfile()
}));

jest.mock("../../../hooks/useOAuthConnection", () => ({
  useOAuthConnection: () => ({
    label: "OpenAI",
    isConnected: false,
    isConnecting: false,
    connect: mockOAuthConnect,
    manualPrompt: null,
    isSubmittingManual: false,
    submitManualCode: jest.fn(),
    cancelManual: jest.fn(),
    error: null
  })
}));

jest.mock("../../workspace/openPageTab", () => ({
  openSettingsTab: (...args: unknown[]) => mockOpenSettingsTab(...args)
}));

import LocalAgentsDialog from "../LocalAgentsDialog";

const modelsFor =
  (signedOut: string[] = []) =>
  async ({ provider }: { provider: string }) =>
    signedOut.includes(provider)
      ? []
      : [
          {
            type: "language_model",
            provider,
            id: `${provider}-model`,
            name: `${provider} model`
          }
        ];

const statusWith = (
  targets: Array<{
    target: string;
    label: string;
    present: boolean;
    installed: boolean;
  }>
) => ({
  targets: targets.map((t) => ({
    ...t,
    url: null,
    command: null,
    configPath: null
  })),
  defaultUrl: "http://127.0.0.1:7777/mcp",
  defaultLaunch: "http://127.0.0.1:7777/mcp"
});

const renderDialog = (open = true, onClose = jest.fn()) => {
  const result = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ThemeProvider theme={mockTheme}>
        <LocalAgentsDialog open={open} onClose={onClose} />
      </ThemeProvider>
    </QueryClientProvider>
  );
  return { ...result, onClose };
};

describe("LocalAgentsDialog", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile.mockReturnValue(false);
    useOnboardingStore.setState({ localAgentsDismissed: false });
    useGlobalChatStore.setState({ selectedModel: undefined });
    mockModels.mockImplementation(modelsFor());
  });

  it("does not query local agents while closed", () => {
    const { container } = renderDialog(false);
    expect(container).toBeEmptyDOMElement();
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it("connects detected local agents and shows a concise confirmation prompt", async () => {
    const user = userEvent.setup();
    mockStatus.mockResolvedValue(
      statusWith([
        { target: "claude", label: "Claude Code", present: true, installed: false },
        { target: "codex", label: "Codex", present: true, installed: false }
      ])
    );
    mockInstall.mockResolvedValue({
      results: [
        { target: "claude", label: "Claude Code", success: true, configPath: "a" },
        { target: "codex", label: "Codex", success: true, configPath: "b" }
      ],
      launch: "nodetool-mcp serve"
    });

    renderDialog(true);

    const connectBtn = await screen.findByRole("button", {
      name: "Connect Claude Code and Codex"
    });
    await user.click(connectBtn);

    expect(mockInstall).toHaveBeenCalledWith({ targets: ["claude", "codex"] });
    expect(
      await screen.findByText("Claude Code and Codex can now use NodeTool")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Use NodeTool to list my workflows.")
    ).toBeInTheDocument();
    // Prompt-copy wall stays trimmed to the single starter prompt.
    expect(
      screen.queryByText(/nodetool dsl push/)
    ).not.toBeInTheDocument();
  });

  it("stays visible even when dismissed and already connected, exposing chat model and Codex sign-in", async () => {
    const user = userEvent.setup();
    useOnboardingStore.setState({ localAgentsDismissed: true });
    mockModels.mockImplementation(modelsFor(["codex"]));
    mockStatus.mockResolvedValue(
      statusWith([
        { target: "claude", label: "Claude Code", present: true, installed: true },
        { target: "codex", label: "Codex", present: true, installed: true }
      ])
    );

    renderDialog(true);

    expect(await screen.findAllByText("MCP · Connected")).toHaveLength(2);
    await user.click(
      await screen.findByRole("button", { name: "Chat with Claude Code" })
    );
    expect(useGlobalChatStore.getState().selectedModel).toMatchObject({
      provider: "claude_agent_sdk",
      id: "claude_agent_sdk-model"
    });

    await user.click(
      screen.getByRole("button", { name: "Sign in with ChatGPT" })
    );
    expect(mockOAuthConnect).toHaveBeenCalled();
  });

  it("shows terminal MCP install instructions and Settings shortcut when no local agents are detected", async () => {
    const user = userEvent.setup();
    mockStatus.mockResolvedValue(
      statusWith([
        { target: "claude", label: "Claude Code", present: false, installed: false }
      ])
    );

    const { onClose } = renderDialog(true);

    expect(
      await screen.findByText("npx -y --package=@nodetool-ai/cli nodetool mcp install")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Set up in Settings" }));
    expect(onClose).toHaveBeenCalled();
    expect(mockOpenSettingsTab).toHaveBeenCalledWith(
      "agents",
      "mcp-integration"
    );
  });

  it("shows terminal MCP install instructions on cloud profile without querying localhost MCP", async () => {
    mockCloudProfile.mockReturnValue(true);

    renderDialog(true);

    expect(
      await screen.findByText("npx -y --package=@nodetool-ai/cli nodetool mcp install")
    ).toBeInTheDocument();
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it("falls back to terminal MCP instructions when localhost MCP status is refused", async () => {
    mockStatus.mockRejectedValue(
      new Error("MCP configuration is not available in production")
    );

    renderDialog(true);

    expect(
      await screen.findByText("npx -y --package=@nodetool-ai/cli nodetool mcp install")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Set up in Settings" })
    ).toBeInTheDocument();
  });

  it("reports connection errors with retry and closes on Done", async () => {
    const user = userEvent.setup();
    mockStatus.mockResolvedValue(
      statusWith([
        { target: "codex", label: "Codex", present: true, installed: false }
      ])
    );
    mockInstall.mockResolvedValue({
      results: [{ target: "codex", label: "Codex", success: false, error: "EACCES" }],
      launch: "nodetool-mcp serve"
    });

    const { onClose } = renderDialog(true);

    await user.click(await screen.findByRole("button", { name: "Connect Codex" }));
    expect(
      await screen.findByText(
        "Could not connect. Check that the agent's config file is writable, then try again."
      )
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
