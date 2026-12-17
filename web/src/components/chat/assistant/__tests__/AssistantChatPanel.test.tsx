/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../../__mocks__/themeMock";
import { useChatDraftStore } from "../../../../stores/ChatDraftStore";

const mockOpenProviderOnboarding = jest.fn();
jest.mock("../../../../stores/ProviderOnboardingStore", () => ({
  openProviderOnboarding: (...args: unknown[]) =>
    mockOpenProviderOnboarding(...args)
}));

let mockProviders: Array<{ provider: string; capabilities: string[] }> = [];
jest.mock("../../../../hooks/useProviders", () => ({
  useLanguageModelProviders: () => ({
    providers: mockProviders,
    isLoading: false,
    isFetching: false,
    error: null
  })
}));

jest.mock("../../../../hooks/chat/useChatViewThread", () => ({
  useChatViewThread: () => ({
    threadId: "thread-1",
    messages: [],
    isLoadingThread: false,
    runtime: {
      status: "idle",
      progress: { current: 0, total: 0 },
      statusMessage: "",
      planningUpdate: null,
      taskUpdate: null,
      logUpdate: null,
      runningToolCallId: null
    },
    selectThread: jest.fn(),
    createThread: jest.fn().mockResolvedValue("thread-1"),
    sendMessage: jest.fn(),
    stopGeneration: jest.fn()
  })
}));

jest.mock("../../../../hooks/chat/useThreadModel", () => ({
  __esModule: true,
  default: () => ({
    model: {
      type: "language_model",
      id: "gpt-4o",
      name: "GPT-4o",
      provider: "openai"
    },
    setModel: jest.fn()
  })
}));

jest.mock("../../../../stores/GlobalChatStore", () => ({
  __esModule: true,
  default: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        connect: jest.fn().mockResolvedValue(undefined),
        loadMessages: jest.fn().mockResolvedValue(undefined)
      }),
    {
      getState: () => ({
        messageCache: {},
        messageCursors: {}
      })
    }
  )
}));

jest.mock("../../containers/ChatPanelHeader", () => ({
  __esModule: true,
  default: ({ title }: { title?: React.ReactNode }) => (
    <div data-testid="chat-panel-header">{title}</div>
  )
}));

jest.mock("../../containers/ChatView", () => ({
  __esModule: true,
  default: ({
    noMessagesPlaceholder
  }: {
    noMessagesPlaceholder?: React.ReactNode;
  }) => <div data-testid="chat-view">{noMessagesPlaceholder}</div>
}));

import AssistantChatPanel from "../AssistantChatPanel";

const STARTERS = [
  { label: "Describe this image", prompt: "Describe it.", mode: "send" as const },
  {
    label: "Generate & replace image",
    prompt: "Generate and replace.",
    mode: "draft" as const
  }
];

describe("AssistantChatPanel", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockProviders = [];
    useChatDraftStore.setState({ drafts: {} });
  });

  it("shows a Connect a provider state instead of starter cards when zero language-model providers are configured", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider theme={mockTheme}>
        <AssistantChatPanel
          chatSource="entity_assistant"
          headerTitle="Reference assistant"
          welcomeTitle="Reference assistant"
          welcomeBody="Ask anything about Marta, or start with:"
          hideWelcomeTitle
          starterPrompts={STARTERS}
        />
      </ThemeProvider>
    );

    expect(screen.getByTestId("chat-panel-header")).toHaveTextContent(
      "Reference assistant"
    );
    expect(screen.getByTestId("chat-panel-header")).not.toHaveTextContent(
      "GPT-4o"
    );
    expect(
      screen.queryByRole("button", { name: "Describe this image" })
    ).not.toBeInTheDocument();

    const connectButton = screen.getByRole("button", {
      name: /Connect/i
    });
    await user.click(connectButton);
    expect(mockOpenProviderOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "generate_message"
      })
    );
  });

  it("shows starter cards without a repeated welcome title when a language-model provider is configured, and drafts mutating starters", async () => {
    const user = userEvent.setup();
    mockProviders = [{ provider: "openai", capabilities: ["generate_message"] }];

    render(
      <ThemeProvider theme={mockTheme}>
        <AssistantChatPanel
          chatSource="entity_assistant"
          headerTitle="Reference assistant"
          welcomeTitle="Reference assistant"
          welcomeBody="Ask anything about Marta, or start with:"
          hideWelcomeTitle
          starterPrompts={STARTERS}
        />
      </ThemeProvider>
    );

    expect(screen.getAllByText("Reference assistant")).toHaveLength(1);
    expect(
      screen.getByText("Ask anything about Marta, or start with:")
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Generate & replace image" })
    );
    expect(useChatDraftStore.getState().drafts["thread-1"]).toBe(
      "Generate and replace."
    );
  });
});
