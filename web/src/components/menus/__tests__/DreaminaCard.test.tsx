import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import "@testing-library/jest-dom";
import mockTheme from "../../../__mocks__/themeMock";
import { createAppI18n } from "../../../i18n/i18n";
import type { Locale } from "../../../i18n/locales";
import DreaminaCard from "../DreaminaCard";

const mockStatus = jest.fn();
const mockInstall = jest.fn();
const mockStartLogin = jest.fn();
const mockCancelLogin = jest.fn();
const mockLogout = jest.fn();

jest.mock("../../../lib/trpc", () => ({
  trpc: {
    dreamina: {
      status: { query: (input?: unknown) => mockStatus(input) },
      install: { mutate: () => mockInstall() },
      startLogin: { mutate: () => mockStartLogin() },
      cancelLogin: { mutate: () => mockCancelLogin() },
      logout: { mutate: () => mockLogout() }
    }
  }
}));

jest.mock("../../support/ErrorBanner", () => ({
  __esModule: true,
  default: ({
    children,
    report,
    onRetry
  }: {
    children: React.ReactNode;
    report: { summary: string };
    onRetry: () => void;
  }) => (
    <div role="alert" data-summary={report.summary}>
      {children}
      <button onClick={onRetry}>Try again</button>
    </div>
  )
}));

const missing = {
  available: true,
  canInstall: true,
  installed: false,
  installing: false,
  loggedIn: false,
  signingIn: false,
  version: null,
  account: null,
  pendingLogin: null,
  loginError: null,
  reason: null
};

function setup(locale?: Locale) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  });
  const invalidate = jest.spyOn(client, "invalidateQueries");
  const tree = (
    <QueryClientProvider client={client}>
      <ThemeProvider theme={mockTheme}>
        <DreaminaCard />
      </ThemeProvider>
    </QueryClientProvider>
  );
  render(
    locale ? (
      <I18nextProvider i18n={createAppI18n(locale)}>{tree}</I18nextProvider>
    ) : (
      tree
    )
  );
  return { client, invalidate };
}

beforeEach(() => {
  jest.resetAllMocks();
  mockStatus.mockResolvedValue(missing);
  mockInstall.mockResolvedValue({ installed: true, version: "1.6.0" });
  mockStartLogin.mockResolvedValue({
    status: "pending",
    userCode: "7SZY-8RF9",
    verificationUrl: "https://dreamina.capcut.com/device?code=7SZY-8RF9",
    expiresAt: "2026-12-24T16:00:00Z"
  });
  mockCancelLogin.mockResolvedValue({ cancelled: true });
  mockLogout.mockResolvedValue({ loggedOut: true });
  jest.spyOn(window, "open").mockReturnValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
});

it("installs the CLI with one click and then runs the browser device sign-in flow", async () => {
  setup();
  const installBtn = await screen.findByRole("button", {
    name: "Install Dreamina CLI"
  });
  await waitFor(() => expect(installBtn).toBeEnabled());

  mockStatus.mockResolvedValue({ ...missing, installed: true, version: "1.6.0" });
  await userEvent.click(installBtn);
  expect(mockInstall).toHaveBeenCalledTimes(1);

  const signInBtn = await screen.findByRole("button", {
    name: "Sign in to Dreamina"
  });
  mockStatus.mockResolvedValue({
    ...missing,
    installed: true,
    signingIn: true,
    version: "1.6.0",
    pendingLogin: {
      userCode: "7SZY-8RF9",
      verificationUrl: "https://dreamina.capcut.com/device?code=7SZY-8RF9",
      expiresAt: "2026-12-24T16:00:00Z"
    }
  });
  await userEvent.click(signInBtn);
  expect(mockStartLogin).toHaveBeenCalledTimes(1);

  expect(await screen.findByText("7SZY-8RF9")).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: /Open Dreamina sign-in/i })
  ).toHaveAttribute("href", "https://dreamina.capcut.com/device?code=7SZY-8RF9");

  mockStatus.mockResolvedValue({ ...missing, installed: true, version: "1.6.0" });
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(mockCancelLogin).toHaveBeenCalledTimes(1);
});

it("shows connected account info, refresh, and sign out when signed in", async () => {
  mockStatus.mockResolvedValue({
    ...missing,
    installed: true,
    loggedIn: true,
    version: "1.6.0",
    account: { displayName: "Matti", availableCredits: "25258", isVip: true }
  });
  const { invalidate } = setup();

  expect(await screen.findByText(/Matti · 25258 available · v1\.6\.0/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(mockStatus).toHaveBeenCalledWith({ refresh: true }));
  expect(invalidate).toHaveBeenCalled();

  mockStatus.mockResolvedValue({ ...missing, installed: true, loggedIn: false, version: "1.6.0" });
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(mockLogout).toHaveBeenCalledTimes(1);
});

it("displays install failures and lets the user retry", async () => {
  mockInstall.mockRejectedValueOnce(new Error("SHA-256 checksum mismatch"));
  setup();
  const installBtn = await screen.findByRole("button", {
    name: "Install Dreamina CLI"
  });
  await waitFor(() => expect(installBtn).toBeEnabled());
  await userEvent.click(installBtn);

  expect(await screen.findByRole("alert")).toHaveTextContent("SHA-256 checksum mismatch");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(mockInstall).toHaveBeenCalledTimes(2));
});

it("disables install and explains why when unavailable", async () => {
  mockStatus.mockResolvedValue({
    ...missing,
    available: false,
    canInstall: false,
    reason: "Dreamina CLI setup is available only in a local NodeTool instance."
  });
  setup();
  expect(
    await screen.findByText(
      "Dreamina CLI setup is available only in a local NodeTool instance."
    )
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Install Dreamina CLI" })
  ).toBeDisabled();
});

it("ignores a slow refresh response that resolves after sign out", async () => {
  const signedIn = {
    ...missing,
    installed: true,
    loggedIn: true,
    version: "1.6.0",
    account: { displayName: "Matti", availableCredits: "25258", isVip: true }
  };
  const signedOut = {
    ...missing,
    installed: true,
    loggedIn: false,
    version: "1.6.0"
  };
  let resolveRefresh: ((value: typeof signedIn) => void) | undefined;
  mockStatus.mockImplementation((input?: { refresh?: boolean }) => {
    if (input?.refresh) {
      return new Promise<typeof signedIn>((resolve) => {
        resolveRefresh = resolve;
      });
    }
    return Promise.resolve(signedIn);
  });
  const { invalidate } = setup();

  expect(
    await screen.findByText(/Matti · 25258 available · v1\.6\.0/)
  ).toBeInTheDocument();

  const refreshBtn = screen.getByRole("button", { name: "Refresh" });
  await userEvent.click(refreshBtn);
  await waitFor(() => expect(resolveRefresh).toBeDefined());
  expect(refreshBtn).toBeDisabled();

  mockStatus.mockImplementation((input?: { refresh?: boolean }) => {
    if (input?.refresh) {
      return Promise.resolve(signedIn);
    }
    return Promise.resolve(signedOut);
  });
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(mockLogout).toHaveBeenCalledTimes(1);
  expect(
    await screen.findByRole("button", { name: "Sign in to Dreamina" })
  ).toBeInTheDocument();

  const invalidationsAfterLogout = invalidate.mock.calls.length;

  await act(async () => {
    resolveRefresh?.({
      ...signedIn,
      account: { displayName: "Matti", availableCredits: "99999", isVip: true }
    });
    await Promise.resolve();
  });

  expect(
    screen.getByRole("button", { name: "Sign in to Dreamina" })
  ).toBeInTheDocument();
  expect(screen.queryByText(/Matti/)).not.toBeInTheDocument();
  expect(invalidate).toHaveBeenCalledTimes(invalidationsAfterLogout);
});

it("clears refresh errors and ignores late refresh rejections after sign out", async () => {
  const signedIn = {
    ...missing,
    installed: true,
    loggedIn: true,
    version: "1.6.0",
    account: { displayName: "Matti", availableCredits: "25258", isVip: true }
  };
  const signedOut = {
    ...missing,
    installed: true,
    loggedIn: false,
    version: "1.6.0"
  };
  let rejectRefresh: ((err: Error) => void) | undefined;
  mockStatus.mockImplementation((input?: { refresh?: boolean }) => {
    if (input?.refresh) {
      return new Promise<typeof signedIn>((_resolve, reject) => {
        rejectRefresh = reject;
      });
    }
    return Promise.resolve(signedIn);
  });
  setup();

  expect(
    await screen.findByText(/Matti · 25258 available · v1\.6\.0/)
  ).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(rejectRefresh).toBeDefined());

  mockStatus.mockResolvedValue(signedOut);
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(
    await screen.findByRole("button", { name: "Sign in to Dreamina" })
  ).toBeInTheDocument();

  await act(async () => {
    rejectRefresh?.(new Error("Stale refresh failure"));
    await Promise.resolve();
  });

  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("displays refresh failures in ErrorBanner and retries forced refresh", async () => {
  const signedIn = {
    ...missing,
    installed: true,
    loggedIn: true,
    version: "1.6.0",
    account: { displayName: "Matti", availableCredits: "25258", isVip: true }
  };
  const refreshed = {
    ...signedIn,
    account: { displayName: "Matti", availableCredits: "30000", isVip: true }
  };
  let refreshAttempts = 0;
  mockStatus.mockImplementation((input?: { refresh?: boolean }) => {
    if (input?.refresh) {
      refreshAttempts += 1;
      if (refreshAttempts === 1) {
        return Promise.reject(new Error("Dreamina account service timed out"));
      }
      return Promise.resolve(refreshed);
    }
    return Promise.resolve(signedIn);
  });
  setup();

  expect(
    await screen.findByText(/Matti · 25258 available · v1\.6\.0/)
  ).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Dreamina account service timed out");
  expect(alert).toHaveAttribute("data-summary", "Dreamina setup failed");

  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByText(/Matti · 30000 available · v1\.6\.0/)
  ).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(refreshAttempts).toBe(2);
});

it("uses the localized error summary in ErrorBanner", async () => {
  mockInstall.mockRejectedValueOnce(new Error("Network error"));
  setup("de");

  const installBtn = await screen.findByRole("button", {
    name: "Dreamina-CLI installieren"
  });
  await waitFor(() => expect(installBtn).toBeEnabled());
  await userEvent.click(installBtn);

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveAttribute(
    "data-summary",
    "Dreamina-Einrichtung fehlgeschlagen"
  );
});
