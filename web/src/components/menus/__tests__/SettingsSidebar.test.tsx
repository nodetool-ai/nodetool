import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SettingsSidebar, { type SidebarDestination } from "../SettingsSidebar";

const sections = [
  {
    category: "Workspace",
    items: [
      { id: "editor", label: "Editor" },
      { id: "appearance", label: "Appearance" }
    ]
  },
  {
    category: "Workflow",
    items: [{ id: "execution", label: "Execution" }]
  }
];

const destinations: SidebarDestination[] = [
  {
    id: "providers",
    label: "Models & providers",
    items: [
      { id: "connected-providers", label: "Connected providers" },
      { id: "default-models", label: "Default models" }
    ]
  },
  {
    id: "general",
    label: "General",
    items: []
  }
];

describe("SettingsSidebar", () => {
  it("lists sections as buttons, not collapsible folders", () => {
    render(
      <SettingsSidebar
        activeSection="editor"
        sections={sections}
        onSectionClick={jest.fn()}
      />
    );

    expect(
      screen.getByRole("navigation", { name: "Settings sections" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Editor" })).toHaveAttribute(
      "aria-current",
      "true"
    );
    expect(
      screen.queryByRole("button", { name: /workspace/i })
    ).not.toBeInTheDocument();
    expect(screen.getByText("Workspace")).toBeInTheDocument();
  });

  it("calls onSectionClick with the section id", async () => {
    const user = userEvent.setup();
    const onSectionClick = jest.fn();
    render(
      <SettingsSidebar
        activeSection="editor"
        sections={sections}
        onSectionClick={onSectionClick}
      />
    );

    await user.click(screen.getByRole("button", { name: "Appearance" }));
    expect(onSectionClick).toHaveBeenCalledWith("appearance");
  });

  it("renders unified destinations as nav items with nested active section anchors", async () => {
    const user = userEvent.setup();
    const onDestinationClick = jest.fn();
    const onSectionClick = jest.fn();
    render(
      <SettingsSidebar
        activeSection="default-models"
        destinations={destinations}
        activeDestination="providers"
        onDestinationClick={onDestinationClick}
        onSectionClick={onSectionClick}
      />
    );

    const providersButton = screen.getByRole("button", {
      name: "Models & providers"
    });
    const generalButton = screen.getByRole("button", { name: "General" });
    expect(providersButton).toHaveAttribute("aria-current", "page");
    expect(generalButton).not.toHaveAttribute("aria-current");

    const defaultModelsButton = screen.getByRole("button", {
      name: "Default models"
    });
    expect(defaultModelsButton).toHaveAttribute("aria-current", "true");

    await user.click(
      screen.getByRole("button", { name: "Connected providers" })
    );
    expect(onSectionClick).toHaveBeenCalledWith("connected-providers");

    await user.click(generalButton);
    expect(onDestinationClick).toHaveBeenCalledWith("general");
  });

  it("uses Web search label for the search-provider anchor", () => {
    render(
      <SettingsSidebar
        activeSection="search-provider"
        destinations={[
          {
            id: "integrations",
            label: "Connections & services",
            items: [{ id: "search-provider", label: "Search provider" }]
          }
        ]}
        activeDestination="integrations"
        onDestinationClick={jest.fn()}
        onSectionClick={jest.fn()}
      />
    );

    expect(
      screen.getByRole("button", { name: "Web search" })
    ).toBeInTheDocument();
  });

  it("visually groups developer destinations under a labeled group and preserves keyboard navigation", async () => {
    const user = userEvent.setup();
    const onDestinationClick = jest.fn();
    render(
      <SettingsSidebar
        activeSection="connected-providers"
        destinations={[
          {
            id: "providers",
            label: "Models & providers",
            items: []
          },
          {
            id: "agents",
            label: "Agents & tools",
            items: [],
            group: "Developer"
          },
          {
            id: "general",
            label: "General",
            items: []
          }
        ]}
        activeDestination="providers"
        onDestinationClick={onDestinationClick}
        onSectionClick={jest.fn()}
      />
    );

    const developerGroup = screen.getByRole("group", { name: "Developer" });
    expect(within(developerGroup).getByText("Developer")).toBeInTheDocument();
    const agentsButton = within(developerGroup).getByRole("button", {
      name: "Agents & tools"
    });
    expect(agentsButton).toHaveAttribute("id", "settings-nav-agents");

    const generalButton = screen.getByRole("button", { name: "General" });
    generalButton.focus();
    await user.keyboard("{ArrowDown}");
    expect(onDestinationClick).toHaveBeenCalledWith("agents");
  });
});
