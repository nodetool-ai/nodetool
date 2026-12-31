// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import { TestProviders } from "./TestProviders.js";
import ShotFrameOverlay from "../src/ShotFrameOverlay.js";

describe("ShotFrameOverlay", () => {
  const originalObserver = globalThis.ResizeObserver;
  let disconnect: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    disconnect = vi.fn();
    globalThis.ResizeObserver = vi.fn(function () {
      return {
        observe: vi.fn(),
        disconnect
      };
    }) as unknown as typeof ResizeObserver;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1600);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalObserver;
    vi.restoreAllMocks();
  });

  it("draws the frame of a portrait shot centred in a wide viewport", () => {
    const { unmount } = render(
      <TestProviders>
        <ShotFrameOverlay
          shot={{ aspect: "9:16", lens: 50 }}
          label="9:16 · 50 mm"
        />
      </TestProviders>
    );

    const frame = screen.getByText("9:16 · 50 mm").parentElement;
    expect(frame).toHaveStyle({
      left: "547px",
      top: "0px",
      width: "506px",
      height: "900px"
    });
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it("frames the whole viewport when the shot uses it", () => {
    render(
      <TestProviders>
        <ShotFrameOverlay
          shot={{ aspect: "viewport", lens: "free" }}
          label="Whole viewport · Free"
        />
      </TestProviders>
    );

    const frame = screen.getByText("Whole viewport · Free").parentElement;
    expect(frame).toHaveStyle({
      left: "0px",
      top: "0px",
      width: "1600px",
      height: "900px"
    });
  });
});

afterEach(cleanup);
