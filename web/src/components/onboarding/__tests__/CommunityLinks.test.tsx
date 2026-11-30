import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import CommunityLinks from "../CommunityLinks";
import {
  DISCORD_INVITE_URL,
  GITHUB_REPO_URL
} from "../../../config/constants";

const renderLinks = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <CommunityLinks />
    </ThemeProvider>
  );

describe("CommunityLinks", () => {
  let openSpy: jest.SpyInstance;

  beforeEach(() => {
    openSpy = jest.spyOn(window, "open").mockImplementation(() => null);
  });

  afterEach(() => {
    openSpy.mockRestore();
  });

  it("says NodeTool is open source, inside a labelled group", () => {
    renderLinks();
    const group = screen.getByRole("group", { name: "Community" });
    expect(group).toHaveTextContent("NodeTool is open source.");
  });

  it("opens the repository from Star on GitHub", async () => {
    renderLinks();
    await userEvent.click(
      screen.getByRole("button", { name: "Star on GitHub" })
    );
    expect(openSpy).toHaveBeenCalledWith(
      GITHUB_REPO_URL,
      "_blank",
      "noopener,noreferrer"
    );
  });

  it("opens the Discord invite from Join the Discord", async () => {
    renderLinks();
    await userEvent.click(
      screen.getByRole("button", { name: "Join the Discord" })
    );
    expect(openSpy).toHaveBeenCalledWith(
      DISCORD_INVITE_URL,
      "_blank",
      "noopener,noreferrer"
    );
    expect(DISCORD_INVITE_URL).toBe("https://discord.gg/WmQTWZRcYE");
  });
});
