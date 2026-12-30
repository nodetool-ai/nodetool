import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import ScriptLineRow from "../../../editor_host/script/ScriptLineRow";
import {
  useScriptStore,
  type ScriptLine,
  type ScriptSpeaker,
  type ScriptTake
} from "../../../editor_host/script/ScriptStore";

jest.mock("@nodetool-ai/timeline-editor/components/Tracks/useAssetUrl", () => ({
  useAssetUrl: () => undefined
}));

const mockVoiceLine = jest.fn((_scriptId: string, _lineId: string) =>
  Promise.resolve()
);
jest.mock("../../../editor_host/script/scriptVoicing", () => ({
  ...jest.requireActual("../../../editor_host/script/scriptVoicing"),
  voiceLine: (scriptId: string, lineId: string) =>
    mockVoiceLine(scriptId, lineId)
}));

const SCRIPT_ID = "script-1";
const VOICE = { provider: "elevenlabs", model: "turbo", voice: "Rachel" };
const SPEAKER: ScriptSpeaker = {
  id: "mia",
  name: "Mia",
  color: "#60a5fa",
  voice: VOICE
};

const take = (id: string, text: string): ScriptTake => ({
  id,
  assetId: `asset-${id}`,
  durationMs: 1800,
  words: [],
  textSnapshot: text,
  voiceSnapshot: VOICE,
  createdAt: new Date(0).toISOString()
});

const renderRow = (line: ScriptLine) => {
  useScriptStore.getState().loadScript(SCRIPT_ID, {
    title: "T",
    cast: [SPEAKER],
    sections: [{ id: "s1", lines: [line] }],
    timelineId: null,
    storyboardId: null
  });
  return render(
    <ThemeProvider theme={mockTheme}>
      <ScriptLineRow
        scriptId={SCRIPT_ID}
        line={line}
        cast={[SPEAKER]}
        highlighted={false}
        readOnly={false}
      />
    </ThemeProvider>
  );
};

describe("ScriptLineRow take column", () => {
  beforeEach(() => {
    useScriptStore.setState({ scripts: {}, history: {}, saveStatus: {} });
    mockVoiceLine.mockClear();
  });

  it("numbers the current take and shows its length", () => {
    const text = "Hello?";
    renderRow({
      id: "l1",
      speakerId: "mia",
      text,
      takes: [take("t1", text), take("t2", text)],
      currentTakeId: "t2"
    });

    expect(screen.getByText("Take 2")).toBeInTheDocument();
    expect(screen.getByText("1.8 s")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Play take" })
    ).toBeInTheDocument();
  });

  it("marks a take whose text changed as stale", () => {
    renderRow({
      id: "l1",
      speakerId: "mia",
      text: "Hello again?",
      takes: [take("t1", "Hello?")],
      currentTakeId: "t1"
    });

    expect(screen.getByText("Stale")).toBeInTheDocument();
    expect(screen.queryByText(/^Take/)).toBeNull();
  });

  it("shows no waveform strip for a line not voiced yet", () => {
    renderRow({ id: "l1", speakerId: "mia", text: "Hi.", takes: [] });

    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(screen.queryByTestId("script-take-waveform")).toBeNull();
    expect(screen.queryByText("Not voiced yet")).toBeNull();
    expect(screen.getByRole("button", { name: "Voice line" })).toBeEnabled();
  });

  it("disables voicing a line with no text", () => {
    renderRow({ id: "l1", speakerId: "mia", text: "  ", takes: [] });

    expect(screen.getByRole("button", { name: "Voice line" })).toBeDisabled();
  });

  it("voices the line on Ctrl+Enter in its text", () => {
    renderRow({ id: "l1", speakerId: "mia", text: "Hi.", takes: [] });

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Line text" }), {
      key: "Enter",
      ctrlKey: true
    });

    expect(mockVoiceLine).toHaveBeenCalledWith(SCRIPT_ID, "l1");
  });

  it("does not voice an empty line on Ctrl+Enter", () => {
    renderRow({ id: "l1", speakerId: "mia", text: "", takes: [] });

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Line text" }), {
      key: "Enter",
      ctrlKey: true
    });

    expect(mockVoiceLine).not.toHaveBeenCalled();
  });
});
