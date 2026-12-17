import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import ThemeNodetool from "../../../components/themes/ThemeNodetool";
import TriggerFireButton from "../TriggerFireButton";
import {
  parseWebhookBody,
  parseWebhookJsonObject
} from "../TriggerTestDialog";

const mockRun = jest.fn();
const mockGetState = jest.fn();

jest.mock("../../../contexts/NodeContext", () => ({
  useNodeStoreRef: () => ({
    getState: mockGetState
  })
}));

jest.mock("../../../stores/WorkflowRunner", () => ({
  useWebsocketRunner: (selector: (state: { run: typeof mockRun }) => unknown) =>
    selector({ run: mockRun })
}));

describe("TriggerFireButton", () => {
  beforeEach(() => {
    mockRun.mockReset();
    mockGetState.mockReturnValue({
      workflow: { id: "wf-1", name: "Manual Job" },
      nodes: [
        {
          id: "start",
          type: "nodetool.triggers.ManualTrigger",
          position: { x: 0, y: 0 },
          data: { name: "run_button" }
        },
        {
          id: "watch",
          type: "nodetool.triggers.FileWatchTrigger",
          position: { x: 0, y: 0 },
          data: { properties: { path: "/data/inbox" } }
        }
      ],
      edges: []
    });
  });

  it("fires ManualTrigger immediately with a triggerEvent targeting the node", () => {
    render(
      <ThemeProvider theme={ThemeNodetool}>
        <TriggerFireButton
          id="start"
          nodeType="nodetool.triggers.ManualTrigger"
        />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole("button"));

    expect(mockRun).toHaveBeenCalledTimes(1);
    const args = mockRun.mock.calls[0];
    expect(args[1]).toEqual({ id: "wf-1", name: "Manual Job" });
    expect(args[8]).toEqual({
      triggerEvent: expect.objectContaining({
        node_id: "start",
        payload: {},
        input_id: expect.stringMatching(/^start-\d+$/)
      })
    });
  });

  it("opens the test payload dialog for WebhookTrigger, validates JSON, and fires the envelope", () => {
    render(
      <ThemeProvider theme={ThemeNodetool}>
        <TriggerFireButton
          id="hook"
          nodeType="nodetool.triggers.WebhookTrigger"
        />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockRun).not.toHaveBeenCalled();
    expect(screen.getByText("Test webhook payload")).toBeInTheDocument();

    const bodyInput = screen.getByLabelText("Body (JSON or text)");
    const headersInput = screen.getByLabelText("Headers (JSON)");
    const queryInput = screen.getByLabelText("Query (JSON)");
    const pathInput = screen.getByLabelText("Path");

    // Malformed JSON body shows an error and refuses to fire.
    fireEvent.change(bodyInput, { target: { value: "{bad" } });
    const fireButtons = screen.getAllByRole("button", {
      name: /fireNow|Fire now/i
    });
    const dialogConfirmButton = fireButtons[fireButtons.length - 1]!;
    fireEvent.click(dialogConfirmButton);
    expect(mockRun).not.toHaveBeenCalled();
    expect(screen.getByText(/Body is not valid JSON/i)).toBeInTheDocument();

    // Valid JSON envelope fires through run() with triggerEvent.payload.
    fireEvent.change(pathInput, { target: { value: "/orders" } });
    fireEvent.change(bodyInput, {
      target: { value: '{"order_id": 42, "status": "paid"}' }
    });
    fireEvent.change(headersInput, {
      target: { value: '{"x-sig": "abc"}' }
    });
    fireEvent.change(queryInput, {
      target: { value: '{"env": "staging"}' }
    });
    fireEvent.click(dialogConfirmButton);

    expect(mockRun).toHaveBeenCalledTimes(1);
    const args = mockRun.mock.calls[0];
    expect(args[8]).toEqual({
      triggerEvent: expect.objectContaining({
        node_id: "hook",
        input_id: expect.stringMatching(/^hook-\d+$/),
        payload: {
          method: "POST",
          path: "/orders",
          body: { order_id: 42, status: "paid" },
          headers: { "x-sig": "abc" },
          query: { env: "staging" }
        }
      })
    });
  });

  it("opens the test email dialog for EmailTrigger and emits { source: 'email', email }", () => {
    render(
      <ThemeProvider theme={ThemeNodetool}>
        <TriggerFireButton id="mail" nodeType="lib.mail.EmailTrigger" />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockRun).not.toHaveBeenCalled();
    expect(screen.getByText("Test email payload")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("From"), {
      target: { value: "alice@example.com" }
    });
    fireEvent.change(screen.getByLabelText("Subject"), {
      target: { value: "Invoice #9" }
    });
    fireEvent.change(screen.getByLabelText("Body"), {
      target: { value: "Please find attached." }
    });
    fireEvent.change(screen.getByLabelText("Message ID (optional)"), {
      target: { value: "msg-9" }
    });

    const fireButtons = screen.getAllByRole("button", {
      name: /fireNow|Fire now/i
    });
    fireEvent.click(fireButtons[fireButtons.length - 1]!);

    expect(mockRun).toHaveBeenCalledTimes(1);
    const args = mockRun.mock.calls[0];
    expect(args[8]).toEqual({
      triggerEvent: expect.objectContaining({
        node_id: "mail",
        payload: expect.objectContaining({
          source: "email",
          email: expect.objectContaining({
            from: "alice@example.com",
            subject: "Invoice #9",
            body: "Please find attached.",
            message_id: "msg-9",
            date: expect.any(String)
          })
        })
      })
    });
  });

  it("opens the test file watch dialog for FileWatchTrigger prefilled from node.data.path", () => {
    render(
      <ThemeProvider theme={ThemeNodetool}>
        <TriggerFireButton
          id="watch"
          nodeType="nodetool.triggers.FileWatchTrigger"
        />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockRun).not.toHaveBeenCalled();
    expect(screen.getByText("Test file watch event")).toBeInTheDocument();

    const pathInput = screen.getByLabelText("Path") as HTMLInputElement;
    expect(pathInput.value).toBe("/data/inbox/sample.txt");

    fireEvent.change(pathInput, { target: { value: "/data/inbox/report.pdf" } });
    const fireButtons = screen.getAllByRole("button", {
      name: /fireNow|Fire now/i
    });
    fireEvent.click(fireButtons[fireButtons.length - 1]!);

    expect(mockRun).toHaveBeenCalledTimes(1);
    const args = mockRun.mock.calls[0];
    expect(args[8]).toEqual({
      triggerEvent: expect.objectContaining({
        node_id: "watch",
        payload: {
          event: "created",
          path: "/data/inbox/report.pdf",
          dest_path: "",
          is_directory: false
        }
      })
    });
  });
});

describe("TriggerTestDialog payload parsers", () => {
  it("parses JSON, plain text, and rejects broken JSON objects", () => {
    expect(parseWebhookBody("")).toEqual({ ok: true, value: {} });
    expect(parseWebhookBody('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseWebhookBody("plain text")).toEqual({
      ok: true,
      value: "plain text"
    });
    expect(parseWebhookBody("{broken").ok).toBe(false);
    expect(parseWebhookJsonObject("[]", "Headers").ok).toBe(false);
    expect(parseWebhookJsonObject('{"x":"1"}', "Headers")).toEqual({
      ok: true,
      value: { x: "1" }
    });
  });
});
