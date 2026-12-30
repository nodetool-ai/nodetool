import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Asset } from "../../../stores/ApiTypes";
import VideoViewer from "../VideoViewer";

const renderViewer = (asset?: Asset) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeRoot>
        <VideoViewer asset={asset} url="https://example.com/clip.mp4" />
      </ThemeRoot>
    </QueryClientProvider>
  );

describe("VideoViewer", () => {
  it("names the video after the asset", () => {
    const { container } = renderViewer({
      name: "intro.mp4",
      get_url: "https://example.com/intro.mp4"
    } as Asset);
    expect(container.querySelector("video")).toHaveAttribute(
      "aria-label",
      "intro.mp4"
    );
  });

  it("leaves the visible name to the document bar", () => {
    renderViewer({
      name: "intro.mp4",
      get_url: "https://example.com/intro.mp4"
    } as Asset);
    expect(screen.queryByText("intro.mp4")).not.toBeInTheDocument();
  });

  it("falls back to a generic name without an asset", () => {
    const { container } = renderViewer();
    expect(container.querySelector("video")).toHaveAttribute(
      "aria-label",
      "Video"
    );
  });
});
