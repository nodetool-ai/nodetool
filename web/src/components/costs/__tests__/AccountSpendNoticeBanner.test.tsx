import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { AccountSpendNoticeBanner } from "../AccountSpendNoticeBanner";

describe("AccountSpendNoticeBanner", () => {
  it("shows account label, request count, credit estimate, and balance without USD symbols", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <AccountSpendNoticeBanner
          notice={{
            service: "Kling AI",
            accountLabel: "studio@example.com",
            requestCount: 3,
            estimate: { amount: 15, unit: "credits" },
            balance: { amount: 120, unit: "credits" }
          }}
        />
      </ThemeProvider>
    );

    expect(
      screen.getByText("Billed to your Kling AI account (studio@example.com)")
    ).toBeInTheDocument();
    expect(screen.getByText("3 requests")).toBeInTheDocument();
    expect(screen.getByText("Estimated cost: 15 credits")).toBeInTheDocument();
    expect(screen.getByText("Balance: 120 credits")).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });

  it("explicitly reports when a service does not publish a cost", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <AccountSpendNoticeBanner
          notice={{
            service: "Kling AI",
            accountLabel: null,
            requestCount: 1,
            estimate: null,
            balance: null
          }}
        />
      </ThemeProvider>
    );

    expect(
      screen.getByText("Billed to your Kling AI account")
    ).toBeInTheDocument();
    expect(screen.getByText("1 request")).toBeInTheDocument();
    expect(screen.getByText("Cost not published by Kling AI")).toBeInTheDocument();
  });

  it("renders compact inline text when compact is enabled", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <AccountSpendNoticeBanner
          compact
          notice={{
            service: "ElevenLabs",
            accountLabel: "Studio Workspace",
            requestCount: 1,
            estimate: null,
            balance: { amount: 5000, unit: "characters" }
          }}
        />
      </ThemeProvider>
    );

    expect(
      screen.getByText("Cost not published by ElevenLabs")
    ).toBeInTheDocument();
  });
});
