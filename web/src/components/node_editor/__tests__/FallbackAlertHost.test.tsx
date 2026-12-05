import React from "react";
import { render, screen, act } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { useNotificationStore } from "../../../stores/NotificationStore";
import {
  FallbackAlertHost,
  useRegisterAlertHost
} from "../FallbackAlertHost";

const ShellHost: React.FC = () => {
  useRegisterAlertHost();
  return null;
};

const toast = (content: string) =>
  act(() => {
    useNotificationStore.getState().addNotification({
      type: "error",
      content,
      alert: true
    });
  });

beforeEach(() => {
  useNotificationStore.setState({ notifications: [] });
});

it("shows a toast on a route with no workspace shell", async () => {
  render(
    <ThemeProvider theme={mockTheme}>
      <FallbackAlertHost />
    </ThemeProvider>
  );
  toast("Could not start the tutorial.");

  expect(
    // The popups load lazily, and the first load in a suite is slow.
    await screen.findByText("Could not start the tutorial.", undefined, {
      timeout: 5000
    })
  ).toBeInTheDocument();
});

it("stands down while a workspace shell hosts the popups", async () => {
  const { rerender } = render(
    <ThemeProvider theme={mockTheme}>
      <ShellHost />
      <FallbackAlertHost />
    </ThemeProvider>
  );
  toast("Shown by the shell.");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.queryByText("Shown by the shell.")).toBeNull();

  rerender(
    <ThemeProvider theme={mockTheme}>
      <FallbackAlertHost />
    </ThemeProvider>
  );
  expect(await screen.findByText("Shown by the shell.")).toBeInTheDocument();
});
