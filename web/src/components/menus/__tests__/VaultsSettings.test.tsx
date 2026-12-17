import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import VaultsSettings from "../VaultsSettings";

type VaultsBridge = NonNullable<NonNullable<Window["api"]>["vaults"]>;

const DEFAULT_VAULT = {
  id: "default",
  name: "Default",
  dbPath: "/tmp/default.db",
  assetPath: null,
  vectorPath: null
};

const WORK_VAULT = {
  id: "work",
  name: "Client work",
  dbPath: "/tmp/work.db",
  assetPath: null,
  vectorPath: null
};

function installVaultsBridge() {
  const bridge: VaultsBridge = {
    list: jest.fn(async () => ({
      vaults: [DEFAULT_VAULT, WORK_VAULT],
      activeVaultId: "default"
    })),
    create: jest.fn(async (name: string) => ({
      vaults: [
        DEFAULT_VAULT,
        WORK_VAULT,
        { id: "new-vault", name, dbPath: null, assetPath: null, vectorPath: null }
      ],
      activeVaultId: "default"
    })),
    switch: jest.fn(async (id: string) => ({
      vaults: [DEFAULT_VAULT, WORK_VAULT],
      activeVaultId: id
    })),
    rename: jest.fn(async (id: string, name: string) => ({
      vaults: [
        DEFAULT_VAULT,
        id === "work" ? { ...WORK_VAULT, name } : WORK_VAULT
      ],
      activeVaultId: "default"
    })),
    delete: jest.fn(async () => ({
      vaults: [DEFAULT_VAULT],
      activeVaultId: "default"
    }))
  };
  (window as unknown as { api: unknown }).api = { vaults: bridge };
  return bridge;
}

function renderSection() {
  return render(
    <ThemeProvider theme={mockTheme}>
      <VaultsSettings />
    </ThemeProvider>
  );
}

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api;
});

describe("VaultsSettings", () => {
  it("renders nothing when the desktop vaults bridge is absent", () => {
    const { container } = renderSection();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders #vaults heading, switch-impact explanation, active badge, and vault actions", async () => {
    const bridge = installVaultsBridge();
    const user = userEvent.setup();
    renderSection();

    expect(await screen.findByText("Default")).toBeInTheDocument();
    expect(screen.getByText("Client work")).toBeInTheDocument();

    const heading = document.getElementById("vaults");
    expect(heading).toBeInTheDocument();
    expect(heading).toHaveClass("settings-heading");
    expect(
      screen.getByText(/leaves files in other vaults untouched/i)
    ).toBeInTheDocument();
    expect(screen.getByText("active")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Switch to Client work" })
    );
    await waitFor(() => expect(bridge.switch).toHaveBeenCalledWith("work"));

    const input = screen.getByLabelText("New vault name");
    await user.type(input, "Sandbox");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(bridge.create).toHaveBeenCalledWith("Sandbox"));
  });
});
