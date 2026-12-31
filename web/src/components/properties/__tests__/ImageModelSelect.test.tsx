import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen } from "@testing-library/react";
import ImageModelSelect from "../ImageModelSelect";

const models = [
  { id: "shared", provider: "first", name: "First provider model" },
  { id: "shared", provider: "second", name: "Second provider model" }
];

// The field reads only the selected provider's listing.
const lookup = jest.fn(
  (_kind: string, provider?: string | null, id?: string | null) =>
    models.find((m) => m.provider === provider && m.id === id)
);
jest.mock("../../../hooks/useModelsByProvider", () => ({
  useProviderModelLookup: (
    kind: string,
    provider?: string | null,
    id?: string | null
  ) => lookup(kind, provider, id)
}));
jest.mock("../../model_menu/ImageModelMenuDialog", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../../studio/StudioContext", () => ({
  useInStudio: () => false
}));

it("shows the selected provider when two image models share an ID", () => {
  render(
    <ThemeRoot>
      <ImageModelSelect
        value="shared"
        provider="second"
        onChange={jest.fn()}
      />
    </ThemeRoot>
  );

  expect(
    screen.getByRole("button", { name: /second provider model/i })
  ).toBeInTheDocument();
  expect(screen.queryByText("First provider model")).not.toBeInTheDocument();
  expect(lookup).toHaveBeenCalledWith("image", "second", "shared");
});
