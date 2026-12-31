// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { TestProviders } from "./TestProviders.js";
import { FigureTextField } from "../src/PropertiesPanel.js";

/** Stores the text trimmed, as a figure's label and cast id are stored. */
const Harness = ({ initial = "" }: { initial?: string }) => {
  const [stored, setStored] = useState(initial);
  return (
    <TestProviders>
      <FigureTextField
        label="Label"
        value={stored}
        onChange={(text) => setStored(text.trim())}
      />
      <button type="button" onClick={() => setStored("Undone")}>
        undo
      </button>
      <output data-testid="stored">{stored}</output>
    </TestProviders>
  );
};

describe("FigureTextField", () => {
  it("keeps a space typed between two words", () => {
    render(<Harness />);
    const input = screen.getByRole("textbox", {
      name: "Label"
    }) as HTMLInputElement;
    for (const text of ["M", "Ma", "Mary", "Mary ", "Mary J", "Mary Jane"]) {
      fireEvent.change(input, { target: { value: text } });
    }
    expect(input.value).toBe("Mary Jane");
    expect(screen.getByTestId("stored").textContent).toBe("Mary Jane");
  });

  it("shows the stored text when an undo changes it", () => {
    render(<Harness initial="Ann" />);
    const input = screen.getByRole("textbox", {
      name: "Label"
    }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Ann " } });
    expect(input.value).toBe("Ann ");
    fireEvent.click(screen.getByText("undo"));
    expect(input.value).toBe("Undone");
  });
});

afterEach(cleanup);
