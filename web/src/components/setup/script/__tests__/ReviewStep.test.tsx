/**
 * The review step (PRD § 9.2, D4): the script as the editor shows it, editable
 * in place, and nothing spent. Every edit goes through the same handler the
 * `ui_script_set_line_text` and `ui_script_set_speaker` tools call, which is
 * what keeps the two paths from drifting (criterion 6).
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../../__mocks__/themeMock";

import {
  setScriptAgentHandler,
  type ScriptAgentHandler
} from "../../../../editor_host/script/scriptAgentBridge";
import { useScriptStore } from "../../../../editor_host/script/ScriptStore";
import { ReviewStep } from "../ReviewStep";
import { generationEstimate } from "../../generationEstimate";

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

// Pass-through, so a test can read what the estimate priced.
jest.mock("../../generationEstimate", () => {
  const actual = jest.requireActual("../../generationEstimate");
  return {
    ...actual,
    generationEstimate: jest.fn(actual.generationEstimate)
  };
});

jest.mock("../../../../hooks/useModelsByProvider", () => ({
  __esModule: true,
  useLanguageModelsByProvider: () => ({ models: [], isLoading: false }),
  useProviderModelLookup: () => undefined
}));

const SCRIPT_ID = "s-review";
const setLineText = jest.fn();
const setLineSpeaker = jest.fn();

const seed = (): void => {
  const store = useScriptStore.getState();
  store.ensureScript(SCRIPT_ID);
  store.setSetup(SCRIPT_ID, { stage: "review", brief: "an interview", pace: "slow" });
  store.applyWrittenScript(SCRIPT_ID, {
    cast: [
      { id: "spk_host", name: "Host" },
      { id: "spk_guest", name: "Guest" }
    ],
    sections: [
      {
        id: "sec_1",
        title: "Intro",
        lines: [
          {
            id: "line_1",
            speakerId: "spk_host",
            text: "Welcome back.",
            direction: "warm"
          },
          {
            id: "line_2",
            speakerId: "spk_guest",
            text: "Glad to be here.",
            targetDurationMs: 2750
          }
        ]
      }
    ]
  });
};

const renderStep = (onRewrite = jest.fn(), onOpenEditor = jest.fn()) => {
  render(
    <ThemeProvider theme={mockTheme}>
      <ReviewStep
        scriptId={SCRIPT_ID}
        onRewrite={onRewrite}
        onOpenEditor={onOpenEditor}
      />
    </ThemeProvider>
  );
  return { onRewrite, onOpenEditor };
};

beforeEach(() => {
  setLineText.mockClear();
  setLineSpeaker.mockClear();
  useScriptStore.setState({ scripts: {}, history: {} } as never);
  seed();
  setScriptAgentHandler(SCRIPT_ID, {
    setLineText,
    setLineSpeaker
  } as unknown as ScriptAgentHandler);
});

afterEach(() => {
  setScriptAgentHandler(SCRIPT_ID, null);
});

describe("script ReviewStep", () => {
  it("shows each line's speaker, words and direction", () => {
    renderStep();
    expect(screen.getByDisplayValue("Welcome back.")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Glad to be here.")).toBeInTheDocument();
    expect(screen.getByDisplayValue("warm")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Host, change speaker" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Guest, change speaker" })
    ).toBeInTheDocument();
  });

  it("shows the timing a subtitle import brought with it", () => {
    renderStep();
    expect(screen.getByText("Target 2.8s")).toBeInTheDocument();
  });

  it("counts the words and states the spoken length at the flow's pace", () => {
    // Six words at the slow rate of 110 wpm is a little over three seconds.
    renderStep();
    expect(
      screen.getByText("6 words · about 3s spoken at a slow read")
    ).toBeInTheDocument();
  });

  it("writes a text edit through the line-text tool's handler", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.type(screen.getByDisplayValue("Welcome back."), "!");

    expect(setLineText).toHaveBeenCalledWith("line_1", "Welcome back.!");
  });

  it("writes a speaker change through the speaker tool's handler", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Host, change speaker" })
    );
    await user.click(screen.getByRole("menuitem", { name: "Guest" }));

    expect(setLineSpeaker).toHaveBeenCalledWith("line_1", "spk_guest");
  });

  it("writes the picked model onto the document, for this rewrite and the next", async () => {
    const user = userEvent.setup();
    renderStep();

    // Untouched, the picker names the chat model — the one the writer has
    // always used — and its provider, rather than showing an empty control.
    await user.click(screen.getByRole("button", { name: /^gpt-oss:20b/ }));
    await user.click(screen.getByRole("button", { name: "pick gemini" }));

    expect(useScriptStore.getState().scripts[SCRIPT_ID].setup?.writer_model).toEqual({
      provider: "gemini",
      id: "gemini-3.6-flash"
    });
  });

  it("says what a rewrite will cost before it is pressed (F23)", () => {
    renderStep();
    expect(
      screen.getByRole("group", { name: "Before you generate" })
    ).toHaveAttribute("title", expect.stringContaining("Rewrite 6 words"));
  });

  it("prices the script a rewrite sends, not only the brief (F7)", () => {
    (generationEstimate as jest.Mock).mockClear();
    renderStep();
    const brief = (generationEstimate as jest.Mock).mock.calls.at(-1)?.[1];
    expect(brief).toContain("an interview");
    expect(brief).toContain("Welcome back.");
    expect(brief).toContain("Glad to be here.");
  });

  it("changes nothing in a view-mode tab (F14)", () => {
    const onRewrite = jest.fn();
    const onOpenEditor = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewStep
          scriptId={SCRIPT_ID}
          onRewrite={onRewrite}
          onOpenEditor={onOpenEditor}
          readOnly
        />
      </ThemeProvider>
    );
    expect(screen.getByRole("button", { name: "Rewrite" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Add a line to Intro" })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Open the editor without voicing" })
    ).toBeDisabled();
    expect(screen.getByDisplayValue("Welcome back.")).toHaveAttribute("readonly");
  });

  it("adds a line, and clears the empty ones it left behind (F20)", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Add a line to Intro" })
    );
    const linesOf = () =>
      useScriptStore
        .getState()
        .scripts[SCRIPT_ID].sections.flatMap((section) => section.lines);
    expect(linesOf()).toHaveLength(3);

    await user.click(
      screen.getByRole("button", { name: "Delete 1 empty line" })
    );
    expect(linesOf()).toHaveLength(2);
  });

  it("names a line with no speaker as unassigned (F7)", async () => {
    const user = userEvent.setup();
    useScriptStore
      .getState()
      .patchLine(SCRIPT_ID, "line_2", { speakerId: null });
    renderStep();

    expect(
      screen.getByRole("button", { name: "Assign speaker" })
    ).toHaveTextContent("No speaker");
    await user.click(
      screen.getByRole("button", { name: "Host, change speaker" })
    );
    await user.click(screen.getByRole("menuitem", { name: "No speaker" }));
    expect(setLineSpeaker).toHaveBeenCalledWith("line_1", null);
  });

  it("locks the lines while a rewrite replaces them (F8)", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewStep
          scriptId={SCRIPT_ID}
          onRewrite={jest.fn()}
          onOpenEditor={jest.fn()}
          rewriting
        />
      </ThemeProvider>
    );

    expect(screen.getByDisplayValue("Welcome back.")).toHaveAttribute(
      "readonly"
    );
    expect(
      screen.getByRole("button", { name: "Host, change speaker" })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Add a line to Intro" })
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /^Delete “/ })
    ).not.toBeInTheDocument();
  });

  it("shows why the last rewrite failed (F6)", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <ReviewStep
          scriptId={SCRIPT_ID}
          onRewrite={jest.fn()}
          onOpenEditor={jest.fn()}
          error="The writer timed out."
        />
      </ThemeProvider>
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The writer timed out."
    );
  });

  it("offers the text-only finish (F16)", async () => {
    const user = userEvent.setup();
    const { onOpenEditor } = renderStep();

    await user.click(
      screen.getByRole("button", { name: "Open the editor without voicing" })
    );

    expect(onOpenEditor).toHaveBeenCalledTimes(1);
  });

  it("offers a rewrite and spends nothing on its own", async () => {
    const user = userEvent.setup();
    const onRewrite = jest.fn();
    renderStep(onRewrite);

    await user.click(screen.getByRole("button", { name: "Rewrite" }));

    expect(onRewrite).toHaveBeenCalledTimes(1);
    expect(
      useScriptStore
        .getState()
        .scripts[SCRIPT_ID].sections.flatMap((section) => section.lines)
        .every((line) => line.takes.length === 0)
    ).toBe(true);
  });

  it("gives a new line the speaker its section ended on", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Add a line to Intro" })
    );

    const added = useScriptStore
      .getState()
      .scripts[SCRIPT_ID].sections[0].lines.at(-1);
    expect(setLineSpeaker).toHaveBeenCalledWith(added?.id, "spk_guest");
  });

  it("edits a line's direction in place, as the editor does", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.type(screen.getByDisplayValue("warm"), "ly");

    expect(
      useScriptStore.getState().scripts[SCRIPT_ID].sections[0].lines[0]
        .direction
    ).toBe("warmly");
  });

  it("adds a direction to a line that has none", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Add direction to “Glad to be here.”" })
    );
    const directions = screen.getAllByRole("textbox", { name: "Direction" });
    expect(directions).toHaveLength(2);
    await user.type(directions[1], "dry");

    expect(
      useScriptStore.getState().scripts[SCRIPT_ID].sections[0].lines[1]
        .direction
    ).toBe("dry");
  });

  it("removes one line", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.click(
      screen.getByRole("button", { name: "Delete “Welcome back.”" })
    );

    expect(
      useScriptStore
        .getState()
        .scripts[SCRIPT_ID].sections[0].lines.map((line) => line.id)
    ).toEqual(["line_2"]);
  });
});
