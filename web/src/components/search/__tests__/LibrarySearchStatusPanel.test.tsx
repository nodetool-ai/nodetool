import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import type { StatusOutput } from "@nodetool-ai/protocol/api-schemas/search.js";

import LibrarySearchStatusPanel from "../LibrarySearchStatusPanel";
import { trpc } from "../../../trpc/client";

jest.mock("../../support/ErrorBanner", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div role="alert">{children}</div>
}));

const statusHook = trpc.search.status.useQuery as unknown as jest.Mock;
const rebuildHook = trpc.search.rebuild.useMutation as unknown as jest.Mock;

const status: StatusOutput = {
  items: { ready: 4, pending: 0, failed: 1, skipped: 0, total: 5 },
  chunks: 20,
  semantic: {
    space: "transformers_js:Xenova/all-MiniLM-L6-v2",
    choice: "on",
    embedded: 18,
    remaining: 2,
    collections: ["a"],
    images: {
      space: "transformers_js:Xenova/clip-vit-base-patch32",
      embedded: 6,
      remaining: 1
    }
  },
  failures: [{ item_id: "i1", title: "scan.pdf", error: "The PDF is encrypted." }],
  can_set_up: true,
  local_model: { provider: "transformers_js", model: "Xenova/all-MiniLM-L6-v2", download_megabytes: 91 }
};

beforeEach(() => {
  jest.clearAllMocks();
  statusHook.mockReturnValue({ data: status, isLoading: false, isError: false });
  rebuildHook.mockReturnValue({ mutateAsync: jest.fn(), isPending: false });
});

it("renders one calm semantic status line with human-readable local model name and rebuild actions", async () => {
  const mutateAsync = jest.fn(async () => ({ items: 5 }));
  rebuildHook.mockReturnValue({ mutateAsync, isPending: false });
  render(
    <ThemeProvider theme={mockTheme}>
      <LibrarySearchStatusPanel />
    </ThemeProvider>
  );
  expect(
    screen.getByText(
      "Search by meaning active (Built-in local model) · 4 of 5 items indexed"
    )
  ).toBeInTheDocument();
  expect(screen.getByText("scan.pdf: The PDF is encrypted.")).toBeInTheDocument();
  expect(screen.queryByText(/transformers_js:Xenova/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Passages sent to that provider/i)).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Embed again" }));
  expect(mutateAsync).toHaveBeenCalledWith({ scope: "vectors" });
  await userEvent.click(screen.getByRole("button", { name: "Rebuild index" }));
  expect(mutateAsync).toHaveBeenCalledWith({ scope: "all" });
});

it("renders one calm keyword status line and one primary action when semantic search is off", () => {
  statusHook.mockReturnValue({
    data: {
      ...status,
      items: { ready: 35, pending: 46, failed: 0, skipped: 0, total: 81 },
      chunks: 111,
      failures: [],
      semantic: {
        space: null,
        choice: "unset",
        embedded: 0,
        remaining: 0,
        collections: [],
        images: { space: null, embedded: 0, remaining: 0 }
      }
    },
    isLoading: false,
    isError: false
  });
  render(
    <ThemeProvider theme={mockTheme}>
      <LibrarySearchStatusPanel />
    </ThemeProvider>
  );

  expect(
    screen.getByText("Keyword search active · 35 of 81 items indexed")
  ).toBeInTheDocument();
  expect(screen.queryByText(/Waiting to be indexed/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/Passages sent to that provider/i)).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /Download the local model \(91 MB\)/i })
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Rebuild index" })
  ).toBeInTheDocument();
});

it("reports passages sent to a remote provider only when cloud semantic embedding is active", () => {
  statusHook.mockReturnValue({
    data: {
      ...status,
      items: { ready: 81, pending: 0, failed: 0, skipped: 0, total: 81 },
      failures: [],
      semantic: {
        ...status.semantic,
        space: "openai:text-embedding-3-small",
        embedded: 18,
        images: { space: null, embedded: 0, remaining: 0 }
      }
    },
    isLoading: false,
    isError: false
  });
  render(
    <ThemeProvider theme={mockTheme}>
      <LibrarySearchStatusPanel />
    </ThemeProvider>
  );

  expect(
    screen.getByText(
      "Search by meaning active (OpenAI (text-embedding-3-small)) · 81 items indexed"
    )
  ).toBeInTheDocument();
  expect(screen.getByText("Passages sent to that provider: 18")).toBeInTheDocument();
});

it("reports a status that failed to load", () => {
  statusHook.mockReturnValue({ data: undefined, isLoading: false, isError: true });
  render(
    <ThemeProvider theme={mockTheme}>
      <LibrarySearchStatusPanel />
    </ThemeProvider>
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Could not read the library search status.");
});
