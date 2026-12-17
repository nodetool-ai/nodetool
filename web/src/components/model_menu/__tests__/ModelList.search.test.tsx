import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import ModelList from "../ModelList";
import type { ModelSelectorModel } from "../../../utils/modelNormalization";
import { useModelDownloadStore } from "../../../stores/ModelDownloadStore";
import { stubElementSize } from "../../../test-utils/elementSize";

jest.mock("../../../hooks/useModelAvailability", () => ({
  useModelAvailability: () => () => ({
    available: false,
    providerEnabled: true,
    hasKey: true
  })
}));

const bark = {
  type: "tts_model",
  id: "suno/bark",
  name: "Bark (small)",
  provider: "huggingface-local",
  execution: {
    kind: "server",
    state: "download_required",
    label: "Server",
    execution_site: "nodetool_host"
  },
  adapter: {
    state: "installed",
    artifact_ref: { source: "huggingface", repo_id: "suno/bark" }
  }
} as unknown as ModelSelectorModel;

const renderList = (searchTerm: string) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ModelList models={[bark]} onSelect={jest.fn()} searchTerm={searchTerm} />
    </ThemeProvider>
  );

stubElementSize();

beforeEach(() => {
  useModelDownloadStore.setState({ downloads: {} });
});

describe("ModelList — search highlighting", () => {
  it.each(["bark (", "(small", "[x"])(
    "renders when the search term %s is not a valid pattern",
    (term) => {
      expect(() => renderList(term)).not.toThrow();
      expect(screen.getByText(/Bark/)).toBeInTheDocument();
    }
  );

  it("highlights a term that contains regex characters", () => {
    renderList("k (s");
    expect(screen.getByText("k (s")).toBeInTheDocument();
  });
});
