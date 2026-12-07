import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../../__mocks__/themeMock";
import VoiceChip from "../VoiceChip";
import { audioModelPatch } from "../modelSelection";

const renderChip = (voices: string[], value = "", onChange = jest.fn()) => {
  render(
    <ThemeProvider theme={mockTheme}>
      <VoiceChip header="Voice" value={value} voices={voices} onChange={onChange} />
    </ThemeProvider>
  );
  return onChange;
};

describe("VoiceChip", () => {
  it("picks a preset voice", () => {
    const onChange = renderChip(["Elara", "Talia"], "Elara");
    fireEvent.click(screen.getByRole("button", { name: /elara/i }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Talia" }));
    expect(onChange).toHaveBeenCalledWith("Talia");
  });

  it("takes a typed voice id for a model with no presets", () => {
    const onChange = renderChip([]);
    fireEvent.click(screen.getByRole("button", { name: /voice/i }));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: " myClonedVoiceId01 " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("myClonedVoiceId01");
  });
});

describe("audioModelPatch", () => {
  const model = (voices: string[]) => ({
    type: "tts_model" as const,
    id: "m",
    provider: "kie" as const,
    name: "M",
    voices
  });

  it("keeps a typed voice id across a model change when the old presets are known", () => {
    expect(audioModelPatch(model(["Elara"]), "custom1", ["alloy"]).voice).toBe("custom1");
    expect(audioModelPatch(model(["Elara"]), "alloy", ["alloy"]).voice).toBe("Elara");
  });

  it("takes the new model's first preset when the old presets are not given", () => {
    expect(audioModelPatch(model(["Elara"]), "alloy").voice).toBe("Elara");
    expect(audioModelPatch(model([]), "alloy").voice).toBe("alloy");
  });
});
