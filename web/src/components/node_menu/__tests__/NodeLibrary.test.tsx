/**
 * NodeLibrary — the header count and the "All" rail count must agree.
 *
 * Hidden nodes stay registered but never appear in the palette, so neither
 * count may include them. Nodes whose provider has no API key are left out
 * the same way until the user chooses to see them.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";

import NodeLibrary from "../NodeLibrary";
import mockTheme from "../../../__mocks__/themeMock";
import useMetadataStore from "../../../stores/MetadataStore";
import { useFavoriteNodesStore } from "../../../stores/FavoriteNodesStore";
import { useRecentNodesStore } from "../../../stores/RecentNodesStore";
import {
  defaultSettings,
  useSettingsStore
} from "../../../stores/SettingsStore";
import type { NodeMetadata } from "../../../stores/ApiTypes";

jest.mock("../NodeInfo", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

jest.mock("../SearchResultsPanel", () => ({
  __esModule: true,
  default: ({ searchNodes }: { searchNodes: NodeMetadata[] }) => (
    <div data-testid="search-results-panel">
      {searchNodes.map((n) => (
        <div key={n.node_type}>{n.title}</div>
      ))}
    </div>
  )
}));

jest.mock("../../../hooks/useSecrets", () => ({
  useSecrets: () => ({
    isApiKeySet: (key: string) =>
      key === "OPENAI_API_KEY" || key === "KIE_API_KEY"
  })
}));

jest.mock("../../../hooks/useProviders", () => ({
  useProviders: () => ({ providers: [], isLoading: false })
}));

const renderLibrary = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <NodeLibrary activeSubcategory="all" onSubcategoryChange={jest.fn()} />
    </ThemeProvider>
  );

const makeNode = (nodeType: string, hidden = false): NodeMetadata =>
  ({
    node_type: nodeType,
    title: nodeType.split(".").pop() ?? nodeType,
    namespace: nodeType.split(".").slice(0, -1).join("."),
    description: "",
    properties: [],
    outputs: [],
    hidden
  }) as unknown as NodeMetadata;

const categoryAllTab = () =>
  within(
    screen.getByRole("tablist", { name: "Node categories" })
  ).getByRole("tab", { name: /All/ });

describe("NodeLibrary counts", () => {
  beforeEach(() => {
    const nodes = [
      makeNode("nodetool.text.Concat"),
      makeNode("nodetool.text.Split"),
      makeNode("nodetool.control.If"),
      makeNode("blender.timeline.BakeTimelineClip", true)
    ];
    useMetadataStore.setState({
      metadata: Object.fromEntries(nodes.map((n) => [n.node_type, n]))
    });
  });

  it("does not count hidden nodes in the All rail count", () => {
    renderLibrary();

    const allTab = categoryAllTab();
    expect(allTab).toHaveTextContent("3");
    expect(allTab).not.toHaveTextContent("4");
  });
});

describe("NodeLibrary view sub-tabs (All / Favorites / Recent)", () => {
  beforeEach(() => {
    const nodes = [
      makeNode("nodetool.text.Concat"),
      makeNode("nodetool.text.Split")
    ];
    useMetadataStore.setState({
      metadata: Object.fromEntries(nodes.map((n) => [n.node_type, n]))
    });
    act(() => {
      useFavoriteNodesStore.setState({
        favorites: [{ nodeType: "nodetool.text.Concat", timestamp: 1 }]
      });
      useRecentNodesStore.setState({
        recentNodes: [
          {
            nodeType: "nodetool.text.Split",
            timestamp: 1
          }
        ]
      });
    });
  });

  it("switches between All, Favorites, and Recent sub-tabs inside Nodes", () => {
    renderLibrary();

    const viewTabs = screen.getByRole("tablist", { name: "Node views" });
    expect(within(viewTabs).getByRole("tab", { name: /^All$/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );

    fireEvent.click(within(viewTabs).getByRole("tab", { name: /Favorites/ }));
    expect(screen.getByText("Concat")).toBeInTheDocument();

    fireEvent.click(within(viewTabs).getByRole("tab", { name: /Recent/ }));
    expect(screen.getByText("Split")).toBeInTheDocument();

    fireEvent.click(within(viewTabs).getByRole("tab", { name: /^All$/ }));
    expect(
      screen.getByRole("tablist", { name: "Node categories" })
    ).toBeInTheDocument();
  });
});

describe("NodeLibrary nodes that need a missing API key", () => {
  beforeEach(() => {
    act(() => {
      useSettingsStore.setState({ settings: { ...defaultSettings } });
    });
    const nodes = [
      makeNode("nodetool.text.Concat"),
      makeNode("openai.text.Chat"),
      makeNode("fal.image.FluxDev"),
      makeNode("replicate.image.Upscale")
    ];
    useMetadataStore.setState({
      metadata: Object.fromEntries(nodes.map((n) => [n.node_type, n]))
    });
  });

  it("leaves out nodes whose provider key is not set", () => {
    renderLibrary();

    expect(categoryAllTab()).toHaveTextContent("2");
    expect(
      screen.getByText("2 nodes need an API key you have not added.")
    ).toBeInTheDocument();
  });

  it("shows them after the user asks, and hides them again", () => {
    renderLibrary();

    fireEvent.click(screen.getByRole("button", { name: "Show them" }));
    expect(categoryAllTab()).toHaveTextContent("4");
    expect(useSettingsStore.getState().settings.showNodesWithoutKey).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Hide them" }));
    expect(categoryAllTab()).toHaveTextContent("2");
  });
});

describe("NodeLibrary provider filter", () => {
  beforeEach(() => {
    act(() => {
      useSettingsStore.setState({ settings: { ...defaultSettings } });
    });
    const nodes = [
      makeNode("nodetool.text.Concat"),
      makeNode("nodetool.text.Split"),
      makeNode("openai.text.Chat"),
      makeNode("kie.image.Seedream"),
      makeNode("fal.image.FluxDev")
    ];
    useMetadataStore.setState({
      metadata: Object.fromEntries(nodes.map((n) => [n.node_type, n]))
    });
  });

  it("lists local first, then providers with a key, and filters the library", () => {
    renderLibrary();

    fireEvent.click(
      screen.getByRole("button", { name: "Filter by provider: All providers" })
    );
    const options = screen
      .getAllByRole("menuitemradio")
      .map((item) => item.textContent);
    expect(options).toEqual(["All providers4", "Local2", "Kie1", "OpenAI1"]);

    fireEvent.click(screen.getByRole("menuitemradio", { name: /Kie/ }));

    expect(
      screen.getByRole("button", { name: "Filter by provider: Kie" })
    ).toBeInTheDocument();
    expect(categoryAllTab()).toHaveTextContent("1");

    fireEvent.click(
      screen.getByRole("button", { name: "Filter by provider: Kie" })
    );
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: /All providers/ })
    );
    expect(categoryAllTab()).toHaveTextContent("4");
  });
});
