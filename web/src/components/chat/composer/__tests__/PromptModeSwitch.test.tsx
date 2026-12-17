import "@testing-library/jest-dom";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import PromptModeSwitch, { type PromptMode } from "../PromptModeSwitch";
import mockTheme from "../../../../__mocks__/themeMock";

const renderSwitch = (props: {
  mode: PromptMode;
  allowChat?: boolean;
  hasVideoAttachment?: boolean;
  onKindChange?: jest.Mock;
  onModeChange?: jest.Mock;
}) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <PromptModeSwitch
        mode={props.mode}
        allowChat={props.allowChat ?? true}
        hasVideoAttachment={props.hasVideoAttachment}
        onKindChange={props.onKindChange ?? jest.fn()}
        onModeChange={props.onModeChange ?? jest.fn()}
      />
    </ThemeProvider>
  );

describe("PromptModeSwitch", () => {
  it("renders Chat, Image, Video, Audio when allowChat is true and hides Chat otherwise", () => {
    const { unmount } = renderSwitch({ mode: "chat", allowChat: true });
    const kinds = screen.getByRole("group", { name: "What to create" });
    expect(within(kinds).getByRole("button", { name: "Chat" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(within(kinds).getByRole("button", { name: "Image" })).toBeVisible();
    expect(within(kinds).getByRole("button", { name: "Video" })).toBeVisible();
    expect(within(kinds).getByRole("button", { name: "Audio" })).toBeVisible();
    expect(
      screen.queryByRole("group", { name: "How to create it" })
    ).not.toBeInTheDocument();
    unmount();

    renderSwitch({ mode: "image", allowChat: false });
    const createKinds = screen.getByRole("group", { name: "What to create" });
    expect(
      within(createKinds).queryByRole("button", { name: "Chat" })
    ).not.toBeInTheDocument();
    expect(within(createKinds).getByRole("button", { name: "Image" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("omits the sub-mode strip for Image and for Video without a video attachment", () => {
    for (const mode of [
      "image",
      "image_edit",
      "video",
      "image_to_video",
      "reference_to_video"
    ] as const) {
      const { unmount } = renderSwitch({ mode, hasVideoAttachment: false });
      expect(
        screen.queryByRole("group", { name: "How to create it" })
      ).not.toBeInTheDocument();
      unmount();
    }
  });

  it("shows only the compact Change / Extend toggle in Video when a video is attached", async () => {
    const user = userEvent.setup();
    const onModeChange = jest.fn();
    renderSwitch({
      mode: "retake",
      hasVideoAttachment: true,
      onModeChange
    });

    const modes = screen.getByRole("group", { name: "How to create it" });
    const buttons = within(modes).getAllByRole("button");
    expect(buttons.map((btn) => btn.textContent)).toEqual(["Change", "Extend"]);
    expect(within(modes).getByRole("button", { name: "Change" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await user.click(within(modes).getByRole("button", { name: "Extend" }));
    expect(onModeChange).toHaveBeenCalledWith("extend");
  });

  it("shows the Speech / Music toggle in Audio", async () => {
    const user = userEvent.setup();
    const onModeChange = jest.fn();
    renderSwitch({ mode: "audio", onModeChange });

    const modes = screen.getByRole("group", { name: "How to create it" });
    const buttons = within(modes).getAllByRole("button");
    expect(buttons.map((btn) => btn.textContent)).toEqual(["Speech", "Music"]);
    expect(within(modes).getByRole("button", { name: "Speech" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await user.click(within(modes).getByRole("button", { name: "Music" }));
    expect(onModeChange).toHaveBeenCalledWith("music");
  });
});
