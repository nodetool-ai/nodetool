import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { I18nextProvider } from "react-i18next";
import mockTheme from "../../../__mocks__/themeMock";
import { createAppI18n } from "../../../i18n/i18n";
import { useSecrets } from "../../../hooks/useSecrets";
import ExampleNeedsPill from "../ExampleNeedsPill";
import type { ExampleNeeds } from "../../../utils/exampleNeeds";

jest.mock("../../../hooks/useSecrets");
const mockUseSecrets = useSecrets as jest.MockedFunction<typeof useSecrets>;

const withKeys = (keys: string[]) =>
  mockUseSecrets.mockReturnValue({
    secrets: [],
    isLoading: false,
    isSuccess: true,
    isApiKeySet: (key: string) => keys.includes(key)
  });

const renderPill = (
  needs: ExampleNeeds,
  locale: Parameters<typeof createAppI18n>[0] = "en"
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <I18nextProvider i18n={createAppI18n(locale)}>
        <ExampleNeedsPill needs={needs} />
      </I18nextProvider>
    </ThemeProvider>
  );

const imageNeeds: ExampleNeeds = { modelKinds: ["image_model"], requiredSettings: [] };

beforeEach(() => withKeys([]));

it.each([
  ["en", "Needs an image model from OpenAI or Hugging Face"],
  ["de", "Bild-Modell von OpenAI oder Hugging Face erforderlich"],
  ["zh-CN", "需要来自 OpenAI或Hugging Face 的图像模型"]
] as const)("names two providers for the model in %s", (locale, label) => {
  renderPill(imageNeeds, locale);
  expect(screen.getByTestId("example-needs")).toHaveTextContent(label);
});

// Review F7: a connected provider that can run the example is named.
it("names the connected provider that runs the example", () => {
  withKeys(["FAL_API_KEY"]);
  renderPill(imageNeeds);
  expect(screen.getByText("Runs with your FAL account")).toBeInTheDocument();
});

it("keeps the generic label when the example needs several kinds", () => {
  renderPill({ modelKinds: ["image_model", "video_model"], requiredSettings: [] });
  expect(screen.getByText("Needs models")).toBeInTheDocument();
});
