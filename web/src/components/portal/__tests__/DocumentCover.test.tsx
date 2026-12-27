/**
 * The cover on a Documents card. Drawing one can cost a download and a render,
 * so nothing starts before the card is on screen, and a file that cannot be
 * drawn leaves its type's icon.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import mockTheme from "../../../__mocks__/themeMock";
import { useAssetStore } from "../../../stores/AssetStore";
import type { ProjectDocument } from "../../projects/projectStatus";
import DocumentCover, { type CoverSource } from "../DocumentCover";

let show: (() => void) | null = null;

class FakeIntersectionObserver {
  constructor(callback: IntersectionObserverCallback) {
    show = () =>
      callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver
      );
  }
  observe = jest.fn();
  disconnect = jest.fn();
}

const textDocument = (name: string): ProjectDocument => ({
  type: "text",
  ref: "t1",
  name,
  updatedAt: "2026-12-14T05:00:00Z",
  status: null,
  spendUsd: 0,
  unpricedCount: 0,
  thumbnails: [],
  preview: null
});

const renderCover = (source: CoverSource) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })}
    >
      <ThemeProvider theme={mockTheme}>
        <DocumentCover source={source} icon={<svg data-testid="type-icon" />} />
      </ThemeProvider>
    </QueryClientProvider>
  );

describe("DocumentCover", () => {
  const originalFetch = global.fetch;
  const originalObserver = global.IntersectionObserver;
  const mockGet = jest.fn();
  const mockFetch = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    show = null;
    global.IntersectionObserver =
      FakeIntersectionObserver as unknown as typeof IntersectionObserver;
    global.fetch = mockFetch as unknown as typeof fetch;
    mockGet.mockResolvedValue({ id: "t1", get_url: "/api/storage/t1.md" });
    useAssetStore.setState({ get: mockGet });
  });

  afterAll(() => {
    global.fetch = originalFetch;
    global.IntersectionObserver = originalObserver;
  });

  const answer = (text: string, ok = true) =>
    mockFetch.mockResolvedValue({
      ok,
      status: ok ? 200 : 404,
      body: null,
      text: async () => text
    });

  it("reads a text file only once the card is on screen", async () => {
    answer("# Launch notes\n\nShip the **teaser** first.\n");
    renderCover({ type: "document", document: textDocument("Notes.md") });
    expect(mockFetch).not.toHaveBeenCalled();

    act(() => show?.());
    expect(await screen.findByText("Launch notes")).toBeInTheDocument();
    expect(screen.getByText("Ship the teaser first.")).toBeInTheDocument();
  });

  it("keeps the source of a file that is not prose", async () => {
    answer('{\n  "a": 1\n}');
    const { container } = renderCover({
      type: "document",
      document: textDocument("data.json")
    });
    act(() => show?.());
    await waitFor(() =>
      expect(container.querySelector("pre")?.textContent).toBe(
        '{\n  "a": 1\n}'
      )
    );
  });

  it("shows the type's icon for a file it cannot read", async () => {
    answer("", false);
    renderCover({ type: "document", document: textDocument("Gone.md") });
    act(() => show?.());
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(await screen.findByTestId("type-icon")).toBeInTheDocument();
  });
});
