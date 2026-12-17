/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";

const mockMarkPrompted = jest.fn(async () => undefined);
const mockSetConsent = jest.fn(async () => undefined);
const mockGrantProductAnalytics = jest.fn<Promise<void>, [string]>(
  async () => undefined
);
const mockNoteConsentPromptShown = jest.fn();
const mockOpenSettingsTab = jest.fn<void, [string]>();

let mockRequested = true;
let mockConsent: {
  productAnalytics: "unset" | "granted" | "denied";
  promptedAt: string | null;
} = {
  productAnalytics: "unset",
  promptedAt: null
};

jest.mock("../../../hooks/useProductAnalytics", () => ({
  useProductAnalytics: () => ({
    client: {
      markPrompted: mockMarkPrompted,
      setConsent: mockSetConsent
    },
    consent: mockConsent
  })
}));

jest.mock("../../../lib/analytics", () => ({
  grantProductAnalytics: (source: string) => mockGrantProductAnalytics(source),
  isConsentPromptRequested: () => mockRequested,
  noteConsentPromptShown: () => mockNoteConsentPromptShown(),
  subscribeConsentPrompt: () => () => undefined
}));

jest.mock("../../workspace/openPageTab", () => ({
  openSettingsTab: (section: string) => mockOpenSettingsTab(section)
}));

import AnalyticsConsentPrompt from "../AnalyticsConsentPrompt";

const renderPrompt = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <AnalyticsConsentPrompt />
    </ThemeProvider>
  );

describe("AnalyticsConsentPrompt", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRequested = true;
    mockConsent = { productAnalytics: "unset", promptedAt: null };
  });

  it("renders anchored top-right below the header instead of covering bottom-right actions", () => {
    renderPrompt();

    const region = screen.getByRole("region", { name: "Usage statistics" });
    expect(region).toBeInTheDocument();
    expect(screen.getByText("Help improve NodeTool?")).toBeInTheDocument();
    expect(mockMarkPrompted).toHaveBeenCalledTimes(1);
    expect(mockNoteConsentPromptShown).toHaveBeenCalledTimes(1);
    expect(region).not.toHaveStyle({ bottom: "16px" });
  });

  it("dismisses when No thanks is clicked and records denial", async () => {
    const user = userEvent.setup();
    renderPrompt();

    await user.click(screen.getByRole("button", { name: "No thanks" }));

    expect(mockSetConsent).toHaveBeenCalledWith("productAnalytics", "denied");
    expect(
      screen.queryByRole("region", { name: "Usage statistics" })
    ).not.toBeInTheDocument();
  });

  it("grants analytics and closes when Share statistics is clicked", async () => {
    const user = userEvent.setup();
    renderPrompt();

    await user.click(screen.getByRole("button", { name: "Share statistics" }));

    expect(mockGrantProductAnalytics).toHaveBeenCalledWith("prompt");
    expect(
      screen.queryByRole("region", { name: "Usage statistics" })
    ).not.toBeInTheDocument();
  });

  it("opens Privacy settings when See exactly what is sent is clicked", async () => {
    const user = userEvent.setup();
    renderPrompt();

    await user.click(
      screen.getByRole("button", { name: "See exactly what is sent" })
    );

    expect(mockOpenSettingsTab).toHaveBeenCalledWith("privacy");
  });

  it("stays hidden when consent has already been prompted", () => {
    mockConsent = {
      productAnalytics: "unset",
      promptedAt: "2026-12-14T00:00:00Z"
    };
    renderPrompt();

    expect(
      screen.queryByRole("region", { name: "Usage statistics" })
    ).not.toBeInTheDocument();
  });
});
