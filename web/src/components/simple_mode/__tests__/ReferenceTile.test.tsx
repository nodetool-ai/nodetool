/**
 * @jest-environment jsdom
 */
import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Entity } from "@nodetool-ai/protocol";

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
      <ThemeRoot>
        <ReferenceTile entity={marta} onEdit={jest.fn()} onRemove={jest.fn()} />
      </ThemeRoot>
    );

    const img = screen.getByRole("img", { name: "Marta" });
    expect(img).toHaveClass("nt-responsive-image__img");
    expect(img).not.toHaveClass("nt-responsive-image__img--fit-contain");
    expect(img.closest(".nt-web-reference-tile-thumb")).not.toHaveClass(
      "nt-web-reference-tile-thumb--portrait"
    );

    Object.defineProperty(img, "naturalWidth", {
      configurable: true,
      value: 720
    });
    Object.defineProperty(img, "naturalHeight", {
      configurable: true,
      value: 1280
    });
    fireEvent.load(img);

    expect(img).toHaveClass("nt-responsive-image__img--fit-contain");
    expect(img.closest(".nt-web-reference-tile-thumb")).toHaveClass(
      "nt-web-reference-tile-thumb--portrait"
    );
  });
});
