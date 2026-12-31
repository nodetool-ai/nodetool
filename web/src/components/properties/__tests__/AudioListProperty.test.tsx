import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";
import AudioListProperty from "../AudioListProperty";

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
jest.mock("../../../serverState/useAsset", () => ({
  useAsset: ({ audio }: { audio?: { uri?: string } }) => ({
    uri: audio?.uri
  })
}));

const defaultProps = {
  property: {
    name: "audio_files",
    type: { type: "audio_list", optional: false, type_args: [] }
  } as any,
  propertyIndex: "0",
  value: [],
  onChange: jest.fn(),
  nodeId: "node1",
  nodeType: "test.node"
};

describe("AudioListProperty", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders property label and empty dropzone", () => {
    render(
      <ThemeRoot>
        <AudioListProperty {...defaultProps} />
      </ThemeRoot>
    );
    
    expect(screen.getByText("Audio Files")).toBeInTheDocument();
    expect(screen.getByText("Click or drop audio files here")).toBeInTheDocument();
  });

  it("renders audio files when value is provided", () => {
    const audiosValue = [
      { uri: "http://example.com/audio1.mp3", type: "audio" },
      { uri: "http://example.com/audio2.wav", type: "audio" }
    ];
    
    render(
      <ThemeRoot>
        <AudioListProperty {...defaultProps} value={audiosValue} />
      </ThemeRoot>
    );
    
    // Audio items are rendered, check for remove buttons
    const removeButtons = screen.getAllByRole("button", { name: /remove audio/i });
    expect(removeButtons).toHaveLength(2);
  });

  it("calls onChange when removing an audio file", () => {
    const onChange = jest.fn();
    const audiosValue = [
      { uri: "http://example.com/audio1.mp3", type: "audio" },
      { uri: "http://example.com/audio2.wav", type: "audio" }
    ];
    
    render(
      <ThemeRoot>
        <AudioListProperty 
          {...defaultProps} 
          value={audiosValue} 
          onChange={onChange} 
        />
      </ThemeRoot>
    );
    
    // Find the first remove button by tooltip
    const removeButtons = screen.getAllByRole("button", { name: /remove audio/i });
    fireEvent.click(removeButtons[0]);
    
    expect(onChange).toHaveBeenCalledWith([
      { uri: "http://example.com/audio2.wav", type: "audio" }
    ]);
  });

  it("handles empty value gracefully", () => {
    render(
      <ThemeRoot>
        <AudioListProperty {...defaultProps} value={null} />
      </ThemeRoot>
    );
    
    expect(screen.getByText("Click or drop audio files here")).toBeInTheDocument();
  });

  it("handles drag over and drag leave events", () => {
    const { container } = render(
      <ThemeRoot>
        <AudioListProperty {...defaultProps} />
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
});
