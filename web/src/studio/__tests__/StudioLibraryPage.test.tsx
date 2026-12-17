import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../__mocks__/themeMock";

const navigate = jest.fn();
const assetsListQuery = jest.fn();

jest.mock("react-router-dom", () => ({
  __esModule: true,
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: "/studio/library", state: null })
}));

jest.mock("../StudioShell", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}));

jest.mock("../useStudioProjects", () => ({
  __esModule: true,
  useStudioProjects: () => ({
    loading: false,
    previewByProjectKey: {},
    projects: [
      {
        key: "p1",
        name: "Fox in the snow",
        updatedAt: "2026-01-05T00:00:00.000Z",
        documents: [
          {
            kind: "timeline",
            id: "t1",
            name: "Fox cut",
            updatedAt: "2026-01-05T00:00:00.000Z"
          }
        ]
      },
      {
        key: "p2",
        name: "Bakery plan",
        updatedAt: "2026-01-04T00:00:00.000Z",
        documents: [
          {
            kind: "storyboard",
            id: "b1",
            name: "Bakery plan",
            updatedAt: "2026-01-04T00:00:00.000Z",
            shotCount: 6
          }
        ]
      }
    ]
  })
}));

jest.mock("../../trpc/client", () => ({
  __esModule: true,
  trpcClient: {
    assets: {
      list: {
        query: (input: unknown) => assetsListQuery(input)
      }
    }
  }
}));

import StudioLibraryPage from "../StudioLibraryPage";

const renderLibrary = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <StudioLibraryPage />
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe("StudioLibraryPage", () => {
  beforeEach(() => {
    navigate.mockReset();
    assetsListQuery.mockReset();
    assetsListQuery.mockResolvedValue({ assets: [], next: null });
  });

  it("lists projects with shot counts and filters by type and search query", async () => {
    const user = userEvent.setup();
    renderLibrary();

    expect(screen.getByText("Fox in the snow")).toBeInTheDocument();
    expect(screen.getByText("Bakery plan")).toBeInTheDocument();
    expect(screen.getByText(/6 shots/)).toBeInTheDocument();

    await user.click(screen.getByText("Videos"));
    expect(screen.getByText("Fox in the snow")).toBeInTheDocument();
    expect(screen.queryByText("Bakery plan")).not.toBeInTheDocument();

    await user.click(screen.getByText("Everything"));
    const search = screen.getByPlaceholderText("Filter by name");
    await user.type(search, "bakery");
    expect(screen.getByText("Bakery plan")).toBeInTheDocument();
    expect(screen.queryByText("Fox in the snow")).not.toBeInTheDocument();
  });

  it("opens the primary document route when a project tile is clicked", async () => {
    const user = userEvent.setup();
    renderLibrary();

    await user.click(screen.getByText("Fox in the snow"));
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith("/studio/timeline/t1");
    });
  });

  it("paginates older images via Load more images (F5)", async () => {
    assetsListQuery.mockImplementation(
      async (input: { content_type?: string; cursor?: string }) => {
        if (input.content_type === "video") {
          return { assets: [], next: null };
        }
        if (input.cursor === "cursor-2") {
          return {
            assets: [
              {
                id: "a2",
                name: "older.png",
                created_at: "2026-01-01T00:00:00.000Z",
                workflow_id: "w1",
                get_url: "http://example.com/2.png"
              }
            ],
            next: null
          };
        }
        return {
          assets: [
            {
              id: "a1",
              name: "first.png",
              created_at: "2026-01-03T00:00:00.000Z",
              workflow_id: "w1",
              get_url: "http://example.com/1.png"
            }
          ],
          next: "cursor-2"
        };
      }
    );

    const user = userEvent.setup();
    renderLibrary();

    expect(await screen.findByText("first.png")).toBeInTheDocument();
    const loadMore = screen.getByRole("button", { name: "Load more images" });
    await user.click(loadMore);

    expect(await screen.findByText("older.png")).toBeInTheDocument();
    expect(assetsListQuery).toHaveBeenCalledWith(
      expect.objectContaining({ content_type: "image", cursor: "cursor-2" })
    );
  });

  it("shows an error banner with Retry instead of empty state when image loading fails (F5)", async () => {
    assetsListQuery.mockImplementation(
      async (input: { content_type?: string }) => {
        if (input.content_type === "image") {
          throw new Error("Network error");
        }
        return { assets: [], next: null };
      }
    );
    const user = userEvent.setup();
    renderLibrary();

    await user.click(screen.getByText("Images"));
    expect(await screen.findByText("Could not load images.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(
      screen.queryByText("Nothing of this kind yet.")
    ).not.toBeInTheDocument();
  });
});
