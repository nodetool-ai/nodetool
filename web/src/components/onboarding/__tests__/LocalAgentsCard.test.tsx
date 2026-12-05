import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../__mocks__/themeMock";

const mockStatus = jest.fn();
const mockInstall = jest.fn();
const mockModels = jest.fn();
const mockOAuthConnect = jest.fn();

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

import LocalAgentsCard from "../LocalAgentsCard";
import useOnboardingStore from "../../../stores/OnboardingStore";
import useGlobalChatStore from "../../../stores/GlobalChatStore";

/** Every agent's provider serves one model, unless named in `signedOut`. */
const modelsFor =
  (signedOut: string[] = []) =>
  async ({ provider }: { provider: string }) =>
    signedOut.includes(provider)
      ? []
      : [{ type: "language_model", provider, id: `${provider}-model`, name: `${provider} model` }];

interface TargetFixture {
  target: string;
  label: string;
  present: boolean;
  installed: boolean;
}

const target = (
  id: string,
  label: string,
  present: boolean,
  installed = false
): TargetFixture => ({ target: id, label, present, installed });

const statusWith = (targets: TargetFixture[]) => ({
  targets: targets.map((t) => ({ ...t, url: null, command: null, configPath: null })),
  defaultUrl: "http://127.0.0.1:7777/mcp",
  defaultLaunch: "http://127.0.0.1:7777/mcp"
});

const renderCard = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ThemeProvider theme={mockTheme}>
        <LocalAgentsCard />
      </ThemeProvider>
    </QueryClientProvider>
  );

describe("LocalAgentsCard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCloudProfile.mockReturnValue(false);
    useOnboardingStore.setState({ localAgentsDismissed: false });
    mockModels.mockImplementation(modelsFor());
  });

  it("offers to connect only the agents installed on this machine", async () => {
    mockStatus.mockResolvedValue(
      statusWith([
        target("claude", "Claude Code", true),
        target("codex", "Codex", false),
        target("opencode", "OpenCode", true),
        target("antigravity", "Antigravity", true)
      ])
    );
    renderCard();

    const connect = await screen.findByRole("button", {
      name: "Connect Claude Code and Antigravity"
    });
    expect(screen.queryByText("Codex")).not.toBeInTheDocument();
    expect(screen.queryByText("OpenCode")).not.toBeInTheDocument();

    mockInstall.mockResolvedValue({
      results: [
        { target: "claude", label: "Claude Code", success: true, configPath: "a" },
        { target: "antigravity", label: "Antigravity", success: true, configPath: "b" }
      ],
      launch: "nodetool-mcp serve"
    });
    await userEvent.click(connect);

    expect(mockInstall).toHaveBeenCalledWith({ targets: ["claude", "antigravity"] });
    expect(
      await screen.findByText("Claude Code and Antigravity can now use NodeTool")
    ).toBeInTheDocument();
    expect(screen.getByText("Use NodeTool to list my workflows.")).toBeInTheDocument();
    expect(
      screen.getByText(/build a workflow as a TypeScript file.*nodetool dsl push/)
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(useOnboardingStore.getState().localAgentsDismissed).toBe(true);
  });

  it("connects only the agents that are not connected yet", async () => {
    mockStatus.mockResolvedValue(
      statusWith([
        target("claude", "Claude Code", true, true),
        target("codex", "Codex", true)
      ])
    );
    renderCard();

    await userEvent.click(await screen.findByRole("button", { name: "Connect Codex" }));
    expect(mockInstall).toHaveBeenCalledWith({ targets: ["codex"] });
  });

  it("picks an agent's model for chat in one click", async () => {
    mockStatus.mockResolvedValue(
      statusWith([target("claude", "Claude Code", true)])
    );
    renderCard();

    await userEvent.click(
      await screen.findByRole("button", { name: "Chat with Claude Code" })
    );
    expect(useGlobalChatStore.getState().selectedModel).toMatchObject({
      provider: "claude_agent_sdk",
      id: "claude_agent_sdk-model"
    });
    expect(await screen.findByText("Selected for chat")).toBeInTheDocument();
  });

  it("offers the ChatGPT sign-in while Codex serves no models, even when connected over MCP", async () => {
    mockModels.mockImplementation(modelsFor(["codex"]));
    mockStatus.mockResolvedValue(
      statusWith([target("codex", "Codex", true, true)])
    );
    renderCard();

    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in with ChatGPT" })
    );
    expect(mockOAuthConnect).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Connect/ })).not.toBeInTheDocument();
  });

  it("renders nothing when every installed agent is already connected", async () => {
    mockStatus.mockResolvedValue(
      statusWith([target("claude", "Claude Code", true, true)])
    );
    const { container } = renderCard();
    await waitFor(() => expect(mockModels).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing on a hosted server, where the status is refused", async () => {
    mockStatus.mockRejectedValue(new Error("MCP configuration is not available in production"));
    const { container } = renderCard();
    await waitFor(() => expect(mockStatus).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("does not ask a cloud-profile server, which refuses the status", async () => {
    mockCloudProfile.mockReturnValue(true);
    mockStatus.mockResolvedValue(statusWith([target("codex", "Codex", true)]));
    const { container } = renderCard();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockStatus).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a reportable error when a config file cannot be written", async () => {
    mockStatus.mockResolvedValue(statusWith([target("codex", "Codex", true)]));
    mockInstall.mockResolvedValue({
      results: [{ target: "codex", label: "Codex", success: false, error: "EACCES" }],
      launch: "nodetool-mcp serve"
    });
    renderCard();

    await userEvent.click(await screen.findByRole("button", { name: "Connect Codex" }));
    expect(
      await screen.findByText(
        "Could not connect. Check that the agent's config file is writable, then try again."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect Codex" })).toBeInTheDocument();
  });

  it("stays hidden once dismissed", async () => {
    useOnboardingStore.setState({ localAgentsDismissed: true });
    mockStatus.mockResolvedValue(statusWith([target("codex", "Codex", true)]));
    const { container } = renderCard();
    await waitFor(() => expect(mockStatus).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
