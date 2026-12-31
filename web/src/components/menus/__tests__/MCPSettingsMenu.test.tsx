import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const mcpStatus = jest.fn();
const mcpConnection = jest.fn();
const listTokens = jest.fn();
const listOauthGrants = jest.fn();
const listExternalMcp = jest.fn();

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    mcpConfig: {
      status: { query: (...args: unknown[]) => mcpStatus(...args) },
      install: { mutate: jest.fn() },
      uninstall: { mutate: jest.fn() }
    },
    agentAccess: {
      mcpConnection: { query: (...args: unknown[]) => mcpConnection(...args) },
      listTokens: { query: (...args: unknown[]) => listTokens(...args) },
      createToken: { mutate: jest.fn() },
      revokeToken: { mutate: jest.fn() },
      listOauthGrants: {
        query: (...args: unknown[]) => listOauthGrants(...args)
      },
      revokeOauthGrant: { mutate: jest.fn() }
    },
    externalMcp: {
      list: { query: (...args: unknown[]) => listExternalMcp(...args) },
      listConnections: { query: jest.fn(async () => ({ connections: [] })) },
      updateConnectionConsent: { mutate: jest.fn() },
      testConnection: { mutate: jest.fn() },
      disconnectConnection: { mutate: jest.fn() },
      upsert: { mutate: jest.fn() },
      remove: { mutate: jest.fn() },
      probe: { mutate: jest.fn() }
    },
    models: {
      llmByProvider: {
        query: jest.fn(async () => [
          {
            type: "language_model",
            provider: "claude_agent_sdk",
            id: "claude-sonnet",
            name: "Claude Sonnet"
          }
        ])
      }
    }
  }
}));

jest.mock("../../../lib/env", () => ({
  isLocalhost: true,
  isElectron: false
}));
jest.mock("../../../lib/runtimeConfig", () => ({
  isCloudProfile: () => false
}));

jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ) => selector({ addNotification: jest.fn() })
}));

import MCPSettingsMenu from "../MCPSettingsMenu";

function renderMenu() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <MCPSettingsMenu />
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe("MCPSettingsMenu", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mcpStatus.mockResolvedValue({
      targets: [
        {
          target: "claude",
          label: "Claude Code",
          present: true,
          installed: false,
          url: null,
          command: "nodetool mcp",
          configPath: "~/.claude.json"
        }
      ],
      defaultUrl: "http://127.0.0.1:7777/mcp",
      defaultLaunch: "nodetool mcp"
    });
    mcpConnection.mockResolvedValue({
      enabled: true,
      url: null,
      auth_mode: "token",
      enable_flag: null
    });
    listTokens.mockResolvedValue({ tokens: [] });
    listOauthGrants.mockResolvedValue({ grants: [] });
    listExternalMcp.mockResolvedValue({ servers: [] });
  });

  it("renders unified local coding-agent setup, folds Install on this machine when agents are detected, and preserves anchors", async () => {
    const user = userEvent.setup();
    const { container } = renderMenu();

    // Only one Claude Code row is visible upfront (from LocalAgentsSection).
    expect(await screen.findAllByText("Claude Code")).toHaveLength(1);
    const connectButton = await screen.findByRole("button", {
      name: "Connect Claude Code"
    });
    expect(connectButton).toHaveClass("MuiButton-contained");
    expect(
      await screen.findByRole("button", { name: "Chat with Claude Code" })
    ).toBeInTheDocument();
    // Raw per-client machine install card stays collapsed behind its disclosure.
    expect(
      screen.queryByRole("button", { name: /install all/i })
    ).not.toBeInTheDocument();

    // Expanding Install on this machine reveals per-target controls with demoted outlined Install all.
    await user.click(
      screen.getByRole("button", { name: /install on this machine/i })
    );
    const installAllButton = await screen.findByRole("button", {
      name: /install all/i
    });
    expect(installAllButton).toHaveClass("MuiButton-outlined");

    expect(
      await screen.findByRole("button", { name: /create token/i })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /add server/i })
    ).toBeInTheDocument();

    const agentAccessHeading = container.querySelector("#agent-access");
    const externalMcpHeading = container.querySelector("#external-mcp-servers");
    expect(agentAccessHeading).not.toBeNull();
    expect(externalMcpHeading).not.toBeNull();
    expect(agentAccessHeading).toHaveClass("settings-heading");
    expect(externalMcpHeading).toHaveClass("settings-heading");
    expect(externalMcpHeading?.parentElement).toHaveClass("external-mcp-section");
    expect(
      Boolean(
        agentAccessHeading &&
          externalMcpHeading &&
          agentAccessHeading.compareDocumentPosition(externalMcpHeading) &
            Node.DOCUMENT_POSITION_FOLLOWING
      )
    ).toBe(true);
  });

  it("keeps Install on this machine expanded with primary Install all when zero local agents are detected", async () => {
    mcpStatus.mockResolvedValue({
      targets: [
        {
          target: "claude",
          label: "Claude Code",
          present: false,
          installed: false,
          url: null,
          command: "nodetool mcp",
          configPath: "~/.claude.json"
        }
      ],
      defaultUrl: "http://127.0.0.1:7777/mcp",
      defaultLaunch: "nodetool mcp"
    });

    renderMenu();

    expect(await screen.findByText("Claude Code")).toBeInTheDocument();
    const installAllButton = await screen.findByRole("button", {
      name: /install all/i
    });
    expect(installAllButton).toHaveClass("MuiButton-contained");
  });
});
