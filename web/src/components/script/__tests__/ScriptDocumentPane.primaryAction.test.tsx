/**
 * The document bar's primary action follows the document: *Voice all* while
 * any line still needs voicing, then *Send to timeline*. A line with a take
 * is not done when the take is stale, so a script whose every line has a take
 * but one of them is out of date still offers *Voice all*.
 */
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import {
  useScriptStore,
  type ScriptTake,
  type VoiceBinding
} from "../../../editor_host/script/ScriptStore";
import type { DocumentBarRender } from "../../ui_primitives";

jest.mock("../../../trpc/client", () => ({
  trpc: {
    storyboards: { get: { useQuery: jest.fn(() => ({ data: undefined })) } }
  },
  trpcClient: {}
}));

jest.mock("../../../editor_host/script/StoryboardLinkControl", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

import ScriptDocumentPane from "../../../editor_host/script/ScriptDocumentPane";

const SCRIPT_ID = "script-primary-action";
const VOICE: VoiceBinding = {
  provider: "openai",
  model: "tts-1",
  voice: "alloy"
};

const take = (textSnapshot: string): ScriptTake => ({
  id: "take-a",
  assetId: "voice-a",
  durationMs: 2000,
  words: [],
  textSnapshot,
  voiceSnapshot: VOICE,
  createdAt: "2026-01-01T00:00:00.000Z"
});

const seed = (text: string): void => {
  useScriptStore.setState({ scripts: {}, history: {}, saveStatus: {} });
  useScriptStore.getState().loadScript(SCRIPT_ID, {
    title: "My script",
    cast: [{ id: "sp-1", name: "Mara", voice: VOICE }],
    sections: [
      {
        id: "s1",
        lines: [
          {
            id: "line-a",
            speakerId: "sp-1",
            text,
            takes: [take("Hello")],
            currentTakeId: "take-a"
          }
        ]
      }
    ],
    timelineId: null,
    storyboardId: null
  });
};

const documentBar: DocumentBarRender = (slots) => (
  <div data-testid="bar">{slots.actions}</div>
);

const renderPane = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ScriptDocumentPane
        scriptId={SCRIPT_ID}
        readOnly={false}
        documentBar={documentBar}
      />
    </ThemeProvider>
  );

describe("ScriptDocumentPane document bar primary action", () => {
  it("offers Send to timeline once every line is voiced and current", () => {
    seed("Hello");
    renderPane();
    expect(
      screen.getByRole("button", { name: "Send to timeline" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Voice all/ })).toBeNull();
  });

  it("keeps Voice all while a line's take is stale", () => {
    // The line was edited after it was voiced: its take is stale.
    seed("Hello there");
    renderPane();
    expect(
      screen.getByRole("button", { name: /Voice all/ })
    ).toBeInTheDocument();
  });
});
