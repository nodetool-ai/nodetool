import { ThemeRoot } from "@nodetool-ai/ui";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Model3DModelSelect from "../Model3DModelSelect";

jest.mock("../../../hooks/useModelProviderSetup", () => ({
  useModelProviderSetup: () => ({ openSetup: jest.fn() })
}));

const mockModel3d = jest.fn();
jest.mock("../../../lib/trpc", () => ({
  trpc: { models: { model3d: { query: () => mockModel3d() } } }
}));

it("lists the 3D models the server's models.model3d procedure returns", async () => {
  mockModel3d.mockResolvedValue([
    { id: "meshy-4", name: "Meshy-4 Text-to-3D", provider: "meshy", supported_tasks: ["text_to_3d"] }
  ]);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeRoot>
        <Model3DModelSelect onChange={jest.fn()} value="meshy-4" provider="meshy" />
      </ThemeRoot>
    </QueryClientProvider>
  );
  expect(await screen.findByText("Meshy-4 Text-to-3D")).toBeInTheDocument();
  expect(mockModel3d).toHaveBeenCalledTimes(1);
});

it("ticks only the selected provider's model when two providers share an id", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } }
  });
  queryClient.setQueryData(
    ["3d-models"],
    [
      { id: "shared", name: "Shared A", provider: "alpha" },
      { id: "shared", name: "Shared B", provider: "beta" }
    ]
  );
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <ThemeRoot>
        <Model3DModelSelect onChange={jest.fn()} value="shared" provider="beta" />
      </ThemeRoot>
    </QueryClientProvider>
  );

  fireEvent.click(screen.getByText("Shared B"));
  await act(async () => {
    await Promise.resolve();
  });

  const selected = screen
    .getAllByRole("menuitem")
    .filter((item) => item.classList.contains("nt-menu-item--selected"));
  expect(selected.map((item) => item.textContent)).toEqual(["Shared B"]);
  unmount();
  await act(async () => {
    await Promise.resolve();
  });
});
