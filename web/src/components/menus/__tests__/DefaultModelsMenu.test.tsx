import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import DefaultModelsMenu from "../DefaultModelsMenu";
import { useModelPreferencesStore } from "../../../stores/ModelPreferencesStore";

interface StubSelectProps {
  onChange: (value: unknown) => void;
  value: string;
  placeholder?: string;
  requireToolSupport?: boolean;
  task?: string;
}

function makeStub(testId: string) {
  const Stub = ({ value, placeholder, requireToolSupport, task }: StubSelectProps) => (
    <div
      data-testid={testId}
      data-task={task ?? ""}
      data-value={value}
      data-placeholder={placeholder ?? ""}
      data-require-tool-support={requireToolSupport ? "true" : "false"}
    >
      {value || placeholder || "Select Model"}
    </div>
  );
  return { __esModule: true, default: Stub };
}

jest.mock("../../properties/LanguageModelSelect", () =>
  makeStub("language-model-select")
);
jest.mock("../../properties/ImageModelSelect", () =>
  makeStub("image-model-select")
);
jest.mock("../../properties/EmbeddingModelSelect", () =>
  makeStub("embedding-model-select")
);
jest.mock("../../properties/TTSModelSelect", () => makeStub("tts-model-select"));
jest.mock("../../properties/ASRModelSelect", () => makeStub("asr-model-select"));
jest.mock("../../properties/VideoModelSelect", () =>
  makeStub("video-model-select")
);

const renderMenu = (props: React.ComponentProps<typeof DefaultModelsMenu> = {}) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <DefaultModelsMenu {...props} />
    </ThemeProvider>
  );

describe("DefaultModelsMenu", () => {
  beforeEach(() => {
    useModelPreferencesStore.setState({ defaults: {} });
  });

  it("renders a Code Generation row that falls back to the chat model", () => {
    const { container } = renderMenu();

    expect(screen.getByText("Code generation")).toBeInTheDocument();

    const row = container.querySelector("#default-model-code_model");
    const select = row?.querySelector("[data-testid='language-model-select']");
    expect(select).toHaveAttribute("data-placeholder", "Use chat model");
    expect(select).toHaveAttribute("data-require-tool-support", "true");
  });

  it("shows the stored code_model default", () => {
    useModelPreferencesStore.setState({
      defaults: {
        code_model: { provider: "openai", id: "gpt-tools", name: "GPT Tools" }
      }
    });

    const { container } = renderMenu();

    const row = container.querySelector("#default-model-code_model");
    expect(
      row?.querySelector("[data-testid='language-model-select']")
    ).toHaveAttribute("data-value", "gpt-tools");
  });

  it("leaves the language model row unfiltered", () => {
    const { container } = renderMenu();

    const row = container.querySelector("#default-model-language_model");
    expect(
      row?.querySelector("[data-testid='language-model-select']")
    ).toHaveAttribute("data-require-tool-support", "false");
  });

  it("offers Upscale and Remove Background defaults filtered to their task", () => {
    useModelPreferencesStore.setState({
      defaults: {
        "image_model:upscale": { provider: "fal_ai", id: "clarity", name: "Clarity" }
      }
    });
    renderMenu();

    expect(screen.getByText("Upscale model")).toBeInTheDocument();
    expect(screen.getByText("Remove background model")).toBeInTheDocument();
    const upscale = document.getElementById("default-model-image_model:upscale");
    const cutout = document.getElementById("default-model-image_model:remove_background");
    expect(upscale?.querySelector("[data-task='upscale']")).toHaveAttribute("data-value", "clarity");
    expect(cutout?.querySelector("[data-task='remove_background']")).toHaveAttribute("data-value", "");
  });

  it("explains defaults and lets the user clear a default back to fallback", async () => {
    const user = userEvent.setup();
    useModelPreferencesStore.setState({
      defaults: {
        language_model: { provider: "openai", id: "gpt-5", name: "GPT-5" }
      }
    });
    const { rerender } = renderMenu();
    expect(
      screen.getByText(/clear a default anytime to return to the app fallback/i)
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(useModelPreferencesStore.getState().defaults.language_model).toBeUndefined();

    rerender(
      <ThemeProvider theme={mockTheme}>
        <DefaultModelsMenu showHeading={false} showDescription={false} />
      </ThemeProvider>
    );
    expect(
      screen.queryByText(/clear a default anytime to return to the app fallback/i)
    ).not.toBeInTheDocument();
  });
});
