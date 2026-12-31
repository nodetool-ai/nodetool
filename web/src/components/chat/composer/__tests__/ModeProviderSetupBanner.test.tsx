import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import ModeProviderSetupBanner from "../ModeProviderSetupBanner";

describe("ModeProviderSetupBanner", () => {
  it("says why the mode is blocked and offers the connect dialog", async () => {
    const onConnect = jest.fn();
    render(
      <ThemeRoot>
        <ModeProviderSetupBanner
          reason="Video generation needs a provider."
          onConnect={onConnect}
        />
      </ThemeRoot>
    );
    expect(screen.getByText("Video generation needs a provider.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button"));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });
});
