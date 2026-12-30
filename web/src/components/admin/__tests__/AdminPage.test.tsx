/**
 * @jest-environment jsdom
 */
import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";

let mockStatus: "loading" | "admin" | "denied" = "denied";

jest.mock("../../../serverState/useAdminUsers", () => ({
  useIsAdminStatus: () => mockStatus
}));
jest.mock("../UsersAdmin", () => () => <div>users-tab</div>);

import AdminPage from "../AdminPage";

const renderPage = () =>
  render(
    <ThemeRoot>
      <AdminPage />
    </ThemeRoot>
  );

describe("AdminPage", () => {
  it("tells a non-admin they need admin access", () => {
    mockStatus = "denied";
    renderPage();
    expect(screen.getByText("Admin access required")).toBeInTheDocument();
    expect(screen.queryByText("users-tab")).toBeNull();
  });

  it("shows the users tab to an admin", () => {
    mockStatus = "admin";
    renderPage();
    expect(screen.getByText("users-tab")).toBeInTheDocument();
  });
});
