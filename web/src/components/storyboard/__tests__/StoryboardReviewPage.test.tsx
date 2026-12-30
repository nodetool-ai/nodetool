/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import mockTheme from "../../../__mocks__/themeMock";

const mockQuery: { data: unknown; isLoading: boolean; isError: boolean } = {
  data: undefined,
  isLoading: false,
  isError: false
};
jest.mock("../../../serverState/useDocumentSharing", () => ({
  usePublicSharedStoryboard: () => mockQuery,
  publicShotMediaUrl: (token: string, shotId: string, slot: string) =>
    `/api/shared-storyboards/${token}/shots/${shotId}/${slot}`
}));

jest.mock("../../ui_primitives/VideoPlayer", () => ({
  VideoPlayer: ({ src, label }: { src: string; label: string }) => (
    <div data-testid="video" data-src={src} aria-label={label} />
  )
}));

import StoryboardReviewPage from "../../../editor_host/storyboard/StoryboardReviewPage";

const board = {
  name: "Trailer",
  aspect_ratio: "16:9",
  shots: [
    {
      id: "s1",
      scene: 1,
      shot: 1,
      action: "A lighthouse at dusk",
      duration_seconds: 2,
      has_still: true,
      has_clip: false
    },
    {
      id: "s2",
      scene: 1,
      shot: 2,
      action: "",
      duration_seconds: null,
      has_still: true,
      has_clip: true
    },
    {
      id: "s3",
      scene: 2,
      shot: 1,
      action: "The keeper climbs",
      duration_seconds: null,
      has_still: false,
      has_clip: false
    }
  ]
};

const renderPage = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <MemoryRouter initialEntries={["/review/tok"]}>
        <Routes>
          <Route path="/review/:token" element={<StoryboardReviewPage />} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>
  );

const stage = () => screen.getByTestId("review-stage");

beforeEach(() => {
  mockQuery.data = board;
  mockQuery.isLoading = false;
  mockQuery.isError = false;
});

afterEach(() => {
  jest.useRealTimers();
});

describe("StoryboardReviewPage", () => {
  it("opens on the first shot with its still, caption and description", () => {
    renderPage();
    expect(screen.getByText("Trailer")).toBeInTheDocument();
    expect(screen.getByText("Scene 1, Shot 1")).toBeInTheDocument();
    expect(screen.getByText("A lighthouse at dusk")).toBeInTheDocument();
    expect(
      stage().querySelector("img")?.getAttribute("src")
    ).toBe("/api/shared-storyboards/tok/shots/s1/still");
  });

  it("pages with the arrows: a clip plays, an unrendered shot says so", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("switch", { name: "Autoplay" }));

    await user.click(screen.getByRole("button", { name: "Next shot" }));
    expect(screen.getByTestId("video")).toHaveAttribute(
      "data-src",
      "/api/shared-storyboards/tok/shots/s2/clip"
    );
    expect(screen.getByText("No description")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next shot" }));
    expect(screen.getByText("Not rendered yet")).toBeInTheDocument();
    expect(screen.getByText("The keeper climbs")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next shot" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Scene 1, Shot 1" }));
    expect(screen.getByText("A lighthouse at dusk")).toBeInTheDocument();
  });

  it("autoplay holds a still for the shot's running time, then advances", () => {
    jest.useFakeTimers();
    renderPage();
    act(() => {
      jest.advanceTimersByTime(1900);
    });
    expect(screen.queryByTestId("video")).not.toBeInTheDocument();
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(screen.getByTestId("video")).toBeInTheDocument();
  });

  it("says the link is unavailable when the read fails", () => {
    mockQuery.data = undefined;
    mockQuery.isError = true;
    renderPage();
    expect(
      screen.getByText("This storyboard is not available")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("review-stage")).not.toBeInTheDocument();
  });

  it("offers nothing that edits the board", () => {
    renderPage();
    expect(
      screen.queryByRole("button", { name: /edit/i })
    ).not.toBeInTheDocument();
  });
});
