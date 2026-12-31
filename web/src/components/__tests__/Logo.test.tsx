import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";

// Mock data types to avoid svg imports
jest.mock("../../config/data_types", () => ({
  __esModule: true,
  DATA_TYPES: [{ color: "#000", textColor: "#fff" }]
}));

import Logo from "../Logo";

jest.spyOn(global.Math, "random").mockReturnValue(0);

afterAll(() => {
  jest.mocked(Math.random).mockRestore();
});

describe("Logo", () => {
  it("renders image when small is true", () => {
    render(
      <ThemeRoot>
        <Logo
          width="20px"
          height="20px"
          fontSize="10px"
          borderRadius="0"
          small
          enableText
        />
      </ThemeRoot>
    );
    expect(screen.getByAltText("NodeTool")).toBeInTheDocument();
  });

  it("renders text when enableText is true", () => {
    render(
      <ThemeRoot>
        <Logo
          width="20px"
          height="20px"
          fontSize="10px"
          borderRadius="0"
          small={false}
          enableText
        />
      </ThemeRoot>
    );
    const text = screen.getByText(/NODE/);
    expect(text).toBeInTheDocument();
  });
});
