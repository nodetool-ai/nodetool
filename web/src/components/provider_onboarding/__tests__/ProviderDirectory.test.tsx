import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import ProviderDirectory from "../ProviderDirectory";
import type { OnboardingProvider } from "../providerOnboardingCatalog";

jest.mock("../ProviderOnboardingCard", () => ({
  __esModule: true,
  default: ({ provider, configured }: { provider: OnboardingProvider; configured: boolean }) => (
    <article aria-label={provider.name} data-configured={configured} />
  )
}));

const provider = (name: string, extra: Partial<OnboardingProvider> = {}): OnboardingProvider => ({
  id: name.toLowerCase(),
  name,
  secretKey: `${name.toUpperCase()}_API_KEY`,
  tagline: `${name} models`,
  capabilities: [],
  keyUrl: "https://example.com",
  ...extra
});

const providers = [
  provider("DeepSeek"),
  provider("Groq"),
  provider("Alibaba", { aliases: ["百炼"] })
];
const onOpenSettings = jest.fn();

const renderDirectory = (props: Partial<React.ComponentProps<typeof ProviderDirectory>> = {}) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ProviderDirectory
        providers={providers}
        configuredKeys={new Set(["GROQ_API_KEY"])}
        onOpenSettings={onOpenSettings}
        {...props}
      />
    </ThemeProvider>
  );

const open = () => userEvent.click(screen.getByRole("button", { name: "More providers (3)" }));

beforeEach(() => jest.clearAllMocks());

describe("ProviderDirectory", () => {
  it("renders nothing with no providers", () => {
    const { container } = renderDirectory({ providers: [] });
    expect(container).toBeEmptyDOMElement();
  });

  it("starts collapsed behind one button that counts the providers", () => {
    renderDirectory();
    expect(screen.getByRole("button", { name: "More providers (3)" })).toBeInTheDocument();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("lists every provider once opened and marks the configured ones", async () => {
    renderDirectory({ note: "Not every provider here offers images." });
    await open();
    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect(screen.getByRole("article", { name: "Groq" })).toHaveAttribute("data-configured", "true");
    expect(screen.getByRole("article", { name: "DeepSeek" })).toHaveAttribute("data-configured", "false");
    expect(screen.getByText("Not every provider here offers images.")).toBeInTheDocument();
  });

  it("filters by name, description and alias", async () => {
    renderDirectory();
    await open();
    const search = screen.getByRole("textbox", { name: "Search providers" });
    await userEvent.type(search, "deep");
    expect(screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"))).toEqual(["DeepSeek"]);
    await userEvent.clear(search);
    await userEvent.type(search, "百炼");
    expect(screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"))).toEqual(["Alibaba"]);
  });

  it("says what it searched and leads to Settings when nothing matches", async () => {
    renderDirectory();
    await open();
    await userEvent.type(screen.getByRole("textbox", { name: "Search providers" }), "zzzz");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("None of these 3 providers matches “zzzz”");
    await userEvent.click(within(status).getByRole("button", { name: "See all providers in settings" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
