/**
 * @jest-environment jsdom
 */
import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen } from "@testing-library/react";
import type { Entity } from "@nodetool-ai/protocol";

// The image ladder eventually mounts AssetViewer (react-router `useNavigate`),
// which is irrelevant here — stub the preview.
jest.mock("../../node/ImageRefPreview", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

import EntityCard from "../EntityCard";

const renderWithTheme = (ui: React.ReactElement) =>
  render(<ThemeRoot>{ui}</ThemeRoot>);

const entity: Entity = {
  type: "entity",
  id: "asset-1",
  kind: "character",
  name: "Mara",
  descriptor: "a tall woman with red hair and a green coat",
  reference_images: [
    { type: "image", asset_id: "asset-1", uri: "http://example/a.png" }
  ]
};

describe("EntityCard", () => {
  it("renders the name, kind, and descriptor", () => {
    renderWithTheme(<EntityCard entity={entity} />);
    expect(screen.getByText("Mara")).toBeInTheDocument();
    expect(screen.getByText("Character")).toBeInTheDocument();
    expect(
      screen.getByText("a tall woman with red hair and a green coat")
    ).toBeInTheDocument();
  });
});
