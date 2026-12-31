/**
 * @jest-environment jsdom
 */
import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { useNotificationStore } from "../../../stores/NotificationStore";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";

jest.mock("../../../lib/appNavigation", () => ({
  navigateTo: jest.fn()
}));

import NotificationButton from "../NotificationButton";

const renderBell = () =>
  render(
    <ThemeRoot>
      <NotificationButton />
    </ThemeRoot>
  );

describe("NotificationButton", () => {
  beforeEach(() => {
    useNotificationStore.setState({
      notifications: [],
      lastDisplayedTimestamp: null
    });
    useSettingsPageStore.setState({
      section: "general",
      anchor: null,
      anchorRequestId: 0
    });
  });

  it("renders a clickable Browser extension action on Chrome extension error notifications and closes on click", async () => {
    const user = userEvent.setup();
    useNotificationStore.getState().addNotification({
      type: "error",
      content:
        "The NodeTool browser extension is not connected. Set it up in Settings → Integrations → Browser extension."
    });

    renderBell();

    await user.click(screen.getByRole("button", { name: /1 unread/i }));
    const actionBtn = await screen.findByRole("button", {
      name: "Browser extension"
    });
    await user.click(actionBtn);

    expect(useSettingsPageStore.getState()).toMatchObject({
      section: "integrations",
      anchor: "browser-extension"
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Notifications" })
      ).not.toBeInTheDocument()
    );
  });
});
