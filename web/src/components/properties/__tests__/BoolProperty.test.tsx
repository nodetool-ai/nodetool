import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";

jest.mock("../../../config/data_types", () => ({}));

import BoolProperty from "../BoolProperty";

const defaultProps = {
  property: {
    name: "enabled",
    type: { type: "bool", optional: false, type_args: [] }
  } as any,
  propertyIndex: "0",
  value: false,
  onChange: jest.fn(),
  nodeId: "node1",
  nodeType: "test.node"
};

describe("BoolProperty", () => {
  it("renders a switch and label", () => {
    render(
      <ThemeRoot>
        <BoolProperty {...defaultProps} />
      </ThemeRoot>
    );
    expect(screen.getByRole("switch", { name: "Enabled" })).toBeInTheDocument();
    expect(screen.getByText("Enabled")).toBeInTheDocument();
  });

  it("calls onChange when toggled", () => {
    const onChange = jest.fn();
    render(
      <ThemeRoot>
        <BoolProperty {...defaultProps} onChange={onChange} />
      </ThemeRoot>
    );
    fireEvent.click(screen.getByRole("switch", { name: "Enabled" }));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});
