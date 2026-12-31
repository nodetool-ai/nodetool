import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";
import TextListProperty from "../TextListProperty";

// Mock dependencies
jest.mock("../../../config/data_types", () => ({}));
jest.mock("../../../serverState/useAssetUpload", () => {
  const state = {
    uploadAsset: jest.fn(),
    isUploading: false
  };
  return {
    useAssetUpload: (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state
  };
});

const mockAssetNames: Record<string, string> = {
  "87c6124bc9684facabb8cb3575dcb8ad": "meeting-notes.txt"
};
jest.mock("../../../serverState/useAsset", () => ({
  useAsset: ({ document }: { document?: { asset_id?: string } }) => {
    const id = document?.asset_id;
    return {
      asset: id && mockAssetNames[id] ? { name: mockAssetNames[id] } : undefined
    };
  }
}));

const defaultProps = {
  property: {
    name: "text_files",
    type: { type: "text_list", optional: false, type_args: [] }
  } as any,
  propertyIndex: "0",
  value: [],
  onChange: jest.fn(),
  nodeId: "node1",
  nodeType: "test.node"
};

describe("TextListProperty", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders property label and empty dropzone", () => {
    render(
      <ThemeRoot>
        <TextListProperty {...defaultProps} />
      </ThemeRoot>
    );
    
    expect(screen.getByText("Text Files")).toBeInTheDocument();
    expect(screen.getByText("Click or drop text files here")).toBeInTheDocument();
  });

  it("renders text files when value is provided", () => {
    const textsValue = [
      { uri: "http://example.com/file1.txt", type: "text" },
      { uri: "http://example.com/file2.md", type: "text" }
    ];
    
    render(
      <ThemeRoot>
        <TextListProperty {...defaultProps} value={textsValue} />
      </ThemeRoot>
    );
    
    // Text items are rendered, check for remove buttons
    const removeButtons = screen.getAllByRole("button", { name: /remove text file/i });
    expect(removeButtons).toHaveLength(2);
  });

  it("calls onChange when removing a text file", () => {
    const onChange = jest.fn();
    const textsValue = [
      { uri: "http://example.com/file1.txt", type: "text" },
      { uri: "http://example.com/file2.md", type: "text" }
    ];
    
    render(
      <ThemeRoot>
        <TextListProperty 
          {...defaultProps} 
          value={textsValue} 
          onChange={onChange} 
        />
      </ThemeRoot>
    );
    
    // Find the first remove button by tooltip
    const removeButtons = screen.getAllByRole("button", { name: /remove text file/i });
    fireEvent.click(removeButtons[0]);
    
    expect(onChange).toHaveBeenCalledWith([
      { uri: "http://example.com/file2.md", type: "text" }
    ]);
  });

  it("handles empty value gracefully", () => {
    render(
      <ThemeRoot>
        <TextListProperty {...defaultProps} value={null} />
      </ThemeRoot>
    );
    
    expect(screen.getByText("Click or drop text files here")).toBeInTheDocument();
  });

  it("handles drag over and drag leave events", () => {
    const { container } = render(
      <ThemeRoot>
        <TextListProperty {...defaultProps} />
      </ThemeRoot>
    );
    
    const dropzone = container.querySelector(".dropzone");
    expect(dropzone).toBeInTheDocument();
    
    if (dropzone) {
      // Simulate drag over
      fireEvent.dragOver(dropzone);
      expect(dropzone).toHaveClass("drag-over");
      
      // Simulate drag leave
      fireEvent.dragLeave(dropzone);
      expect(dropzone).not.toHaveClass("drag-over");
    }
  });

  it("displays filenames from URIs", () => {
    const textsValue = [
      { uri: "http://example.com/path/to/document.txt", type: "text" }
    ];
    
    render(
      <ThemeRoot>
        <TextListProperty {...defaultProps} value={textsValue} />
      </ThemeRoot>
    );
    
    expect(screen.getByText("document.txt")).toBeInTheDocument();
  });

  it("names an asset:// item after its asset", () => {
    const textsValue = [
      {
        uri: "asset://87c6124bc9684facabb8cb3575dcb8ad",
        type: "text",
        asset_id: "87c6124bc9684facabb8cb3575dcb8ad"
      }
    ];

    render(
      <ThemeRoot>
        <TextListProperty {...defaultProps} value={textsValue} />
      </ThemeRoot>
    );

    expect(screen.getByText("meeting-notes.txt")).toBeInTheDocument();
  });
});
