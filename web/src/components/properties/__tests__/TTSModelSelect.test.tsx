import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../../__mocks__/themeMock";
import TTSModelSelect from "../TTSModelSelect";
import { voiceForNewModel } from "../../../utils/ttsVoice";
import type { TTSModelValue } from "../../../stores/ApiTypes";

jest.mock("../../../lib/trpc", () => ({
  trpc: { models: { tts: { query: () => Promise.resolve([]) } } }
}));
jest.mock("../../model_menu/TTSModelMenuDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../../studio/StudioContext", () => ({
  useInStudio: () => false
}));

const renderSelect = (value: TTSModelValue, onChange = jest.fn()) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider theme={mockTheme}>
        <TTSModelSelect value={value} onChange={onChange} />
      </ThemeProvider>
    </QueryClientProvider>
  );
  return onChange;
};

const model = (voices: string[], selected = ""): TTSModelValue => ({
  type: "tts_model",
  provider: "kie",
  id: "elevenlabs/text-to-speech-turbo-2-5",
  name: "ElevenLabs Turbo",
  voices,
  selected_voice: selected
});

describe("TTSModelSelect", () => {
  it("offers a voice field for a model with no preset voices", () => {
    renderSelect(model([]));
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("commits a typed voice id", () => {
    const onChange = renderSelect(model(["Elara"], "Elara"));
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "myClonedVoiceId01" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ selected_voice: "myClonedVoiceId01" })
    );
  });
});

describe("voiceForNewModel", () => {
  it("keeps a voice the new model lists", () => {
    expect(voiceForNewModel("Kore", ["Kore", "Puck"], ["Puck", "Kore"])).toBe("Kore");
  });

  it("keeps a typed voice id across a model change", () => {
    expect(voiceForNewModel("custom123", ["Kore"], ["Elara"])).toBe("custom123");
    expect(voiceForNewModel("custom123", [], [])).toBe("custom123");
  });

  it("falls back to the new model's first preset for another model's preset", () => {
    expect(voiceForNewModel("Kore", ["Kore"], ["Elara", "Talia"])).toBe("Elara");
    expect(voiceForNewModel("Kore", ["Kore"], [])).toBe("");
  });
});
