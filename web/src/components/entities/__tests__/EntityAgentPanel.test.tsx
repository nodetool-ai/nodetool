/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import type { ChatSource, UiDocumentRef } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";
import type { AssistantStarterPrompt } from "../../chat/assistant/AssistantChatPanel";

interface CapturedAssistantProps {
  chatSource: ChatSource;
  focused?: UiDocumentRef | null;
  workflowId?: string | null;
  headerTitle?: React.ReactNode;
  compactHeaderHost?: HTMLElement | null;
  welcomeTitle: string;
  welcomeBody: string;
  hideWelcomeTitle?: boolean;
  composerPlaceholder?: string;
  beforeSend?: () => Promise<void>;
  starterPrompts?: readonly AssistantStarterPrompt[];
}

let capturedProps: CapturedAssistantProps | null = null;

jest.mock("../../chat/assistant/AssistantChatPanel", () => ({
  __esModule: true,
  default: (props: CapturedAssistantProps) => {
    capturedProps = props;
    return (
      <div data-testid="assistant-chat-panel">
        <div>{props.headerTitle}</div>
        <div>{props.welcomeBody}</div>
        {props.starterPrompts?.map((starter) => (
          <button
            key={starter.label}
            type="button"
            data-mode={starter.mode ?? "send"}
          >
            {starter.label}
          </button>
        ))}
      </div>
    );
  }
}));

import EntityAgentPanel from "../EntityAgentPanel";

describe("EntityAgentPanel", () => {
  beforeEach(() => {
    capturedProps = null;
  });

  it("wires entity_assistant chatSource, headerTitle without duplicate welcome title, personalized subtitle, and transparent starters", () => {
    const beforeSend = jest.fn().mockResolvedValue(undefined);
    const host = document.createElement("div");
    render(
      <ThemeProvider theme={mockTheme}>
        <EntityAgentPanel
          entityId="entity-42"
          name="Marta"
          onBeforeSend={beforeSend}
          compactHeaderHost={host}
        />
      </ThemeProvider>
    );

    expect(capturedProps).not.toBeNull();
    expect(capturedProps?.chatSource).toBe("entity_assistant");
    expect(capturedProps?.headerTitle).toBe("Reference assistant");
    expect(capturedProps?.hideWelcomeTitle).toBe(true);
    expect(capturedProps?.compactHeaderHost).toBe(host);
    expect(capturedProps?.focused).toEqual({
      type: "entity",
      id: "entity-42",
      title: "Marta"
    });
    expect(capturedProps?.workflowId).toBeUndefined();
    expect(capturedProps?.beforeSend).toBe(beforeSend);

    expect(screen.getByText("Reference assistant")).toBeInTheDocument();
    expect(
      screen.getByText("Ask anything about Marta, or start with:")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Describe this image" })
    ).toHaveAttribute("data-mode", "send");
    expect(
      screen.getByRole("button", { name: "Refine prompt description" })
    ).toHaveAttribute("data-mode", "draft");
    expect(
      screen.getByRole("button", { name: "Generate & replace image" })
    ).toHaveAttribute("data-mode", "draft");
    expect(
      screen.getByRole("button", { name: "Extract & apply palette & tags" })
    ).toHaveAttribute("data-mode", "draft");
  });
});
