import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const mockSetConsent = jest.fn();
const mockResetIdentity = jest.fn();
const mockGrantProductAnalytics = jest.fn();

const mockAnalyticsState: {
  client: { setConsent: jest.Mock; resetIdentity: jest.Mock } | null;
  consent: { productAnalytics: "granted" | "denied" | "unset" } | null;
  recentEvents: unknown[];
} = {
  client: { setConsent: mockSetConsent, resetIdentity: mockResetIdentity },
  consent: { productAnalytics: "denied" },
  recentEvents: []
};

jest.mock("../../../hooks/useProductAnalytics", () => ({
  useProductAnalytics: () => mockAnalyticsState
}));

jest.mock("../../../lib/analytics", () => ({
  grantProductAnalytics: (...args: unknown[]) =>
    mockGrantProductAnalytics(...args),
  resolveWebClientType: () => "local_web"
}));

const mockAuthState: { session: { user: Record<string, unknown> } | null } = {
  session: null
};

jest.mock("../../../stores/useAuth", () => ({
  __esModule: true,
  default: <T,>(selector: (state: typeof mockAuthState) => T): T =>
    selector(mockAuthState)
}));

import PrivacyMenu from "../PrivacyMenu";
import MarketingEmailSettings from "../../settings/MarketingEmailSettings";

const renderPrivacy = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <MarketingEmailSettings />
      <PrivacyMenu />
    </ThemeProvider>
  );

describe("PrivacyMenu and MarketingEmailSettings", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAnalyticsState.client = {
      setConsent: mockSetConsent,
      resetIdentity: mockResetIdentity
    };
    mockAnalyticsState.consent = { productAnalytics: "denied" };
    mockAnalyticsState.recentEvents = [];
    mockAuthState.session = null;
  });

  it("marks every privacy section heading with settings-heading and expected IDs", () => {
    mockAuthState.session = {
      user: { id: "u1", user_metadata: {} }
    };
    renderPrivacy();

    for (const id of [
      "marketing-emails",
      "product-analytics",
      "what-is-collected",
      "diagnostics",
      "recent-events"
    ]) {
      const heading = document.getElementById(id);
      expect(heading).not.toBeNull();
      expect(heading).toHaveClass("settings-heading");
    }
  });

  it("toggles analytics consent and allows resetting the anonymous ID when enabled", async () => {
    const user = userEvent.setup();
    const { rerender } = renderPrivacy();

    await user.click(
      screen.getByRole("switch", { name: /Share anonymous usage statistics/i })
    );
    expect(mockGrantProductAnalytics).toHaveBeenCalledWith("settings");

    mockAnalyticsState.consent = { productAnalytics: "granted" };
    rerender(
      <ThemeProvider theme={mockTheme}>
        <PrivacyMenu />
      </ThemeProvider>
    );

    await user.click(
      screen.getByRole("button", { name: "Reset anonymous ID" })
    );
    expect(mockResetIdentity).toHaveBeenCalledTimes(1);
  });
});
