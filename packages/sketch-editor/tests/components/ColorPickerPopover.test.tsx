// @vitest-environment jsdom
import { useState } from "react";
import { render, screen } from "../render.js";
import { userEvent } from "@testing-library/user-event";
import { EditorThemeScope } from "@nodetool-ai/ui";
import ColorPickerPopover from "../../src/components/ColorPickerPopover.js";

const Harness = ({ onChange }: { onChange: (color: string) => void }) => {
  const [color, setColor] = useState("#ffffff");
  return (
    <EditorThemeScope>
      <ColorPickerPopover
        anchorEl={document.body}
        color={color}
        initialColor="#ffffff"
        onColorChange={(next) => {
          setColor(next);
          onChange(next);
        }}
        onClose={vi.fn()}
      />
    </EditorThemeScope>
  );
};

it("applies a hex value typed one character at a time", async () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  const field = screen.getByLabelText("Hex color");

  await userEvent.clear(field);
  await userEvent.type(field, "#ff0000");

  expect(field).toHaveValue("#ff0000");
  expect(onChange).toHaveBeenLastCalledWith(
    expect.stringMatching(/^(#ff0000|rgba?\(255, ?0, ?0(, ?1)?\))$/i)
  );
});
