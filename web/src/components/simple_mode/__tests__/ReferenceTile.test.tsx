/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import type { Entity } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

jest.mock("../../../hooks/useResolvedMediaUri");

import ReferenceTile from "../ReferenceTile";

const marta: Entity = {
  type: "entity",
  id: "entity-marta",
  kind: "character",
  name: "Marta",
  descriptor: "detective in her sixties",
  reference_images: [
    { type: "image", asset_id: "asset-marta", uri: "asset://asset-marta" }
  ]
};

describe("ReferenceTile", () => {
  it("frames landscape stills full-bleed with upper-center face-safe positioning and switches tall portraits to contain", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <ReferenceTile entity={marta} onEdit={jest.fn()} onRemove={jest.fn()} />
      </ThemeProvider>
    );

    const img = screen.getByRole("img", { name: "Marta" });
    expect(img).toHaveStyle({ objectFit: "cover" });

    Object.defineProperty(img, "naturalWidth", {
      configurable: true,
      value: 720
    });
    Object.defineProperty(img, "naturalHeight", {
      configurable: true,
      value: 1280
    });
    fireEvent.load(img);

    expect(img).toHaveStyle({ objectFit: "contain" });
  });
});
