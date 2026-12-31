import { ThemeRoot } from "@nodetool-ai/ui";
import { render } from "@testing-library/react";
import { VideoPlayer } from "../VideoPlayer";

const renderPlayer = (seekToSeconds?: number) =>
  render(
    <ThemeRoot>
      <VideoPlayer seekToSeconds={seekToSeconds} />
    </ThemeRoot>
  );

describe("VideoPlayer seekToSeconds", () => {
  it("parks the video at the requested time and follows changes", () => {
    const { container, rerender } = renderPlayer(4.5);
    const video = container.querySelector("video") as HTMLVideoElement;
    expect(video.currentTime).toBe(4.5);
    rerender(
      <ThemeRoot>
        <VideoPlayer seekToSeconds={9} />
      </ThemeRoot>
    );
    expect(video.currentTime).toBe(9);
  });

  it("leaves the time alone without a request", () => {
    const { container } = renderPlayer();
    expect((container.querySelector("video") as HTMLVideoElement).currentTime).toBe(0);
  });
});
