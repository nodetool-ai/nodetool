import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen } from "@testing-library/react";
import EntityStillModelWarning from "../../../editor_host/storyboard/EntityStillModelWarning";

const models = [
  { id: "shared", provider: "editor", supported_tasks: ["image_to_image"] },
  { id: "shared", provider: "text-only", supported_tasks: ["text_to_image"] }
];

jest.mock("../../../hooks/useModelsByProvider", () => ({
  useImageModelsByProvider: () => ({ models })
}));

it("warns when the selected provider cannot edit reference images", () => {
  render(
    <ThemeRoot>
      <EntityStillModelWarning modelId="shared" provider="text-only" />
    </ThemeRoot>
  );
  expect(screen.getByText(/only takes text/i)).toBeInTheDocument();
});

it("does not warn when the selected provider supports image editing", () => {
  render(
    <ThemeRoot>
      <EntityStillModelWarning modelId="shared" provider="editor" />
    </ThemeRoot>
  );
  expect(screen.queryByText(/only takes text/i)).not.toBeInTheDocument();
});

it("does not warn when no model is picked or the model is not listed yet", () => {
  render(
    <ThemeRoot>
      <EntityStillModelWarning modelId={undefined} provider={undefined} />
      <EntityStillModelWarning modelId="loading" provider="editor" />
    </ThemeRoot>
  );
  expect(screen.queryByText(/only takes text/i)).not.toBeInTheDocument();
});
