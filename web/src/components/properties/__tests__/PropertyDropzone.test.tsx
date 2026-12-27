import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const mockUploadAsset = jest.fn();

jest.mock("../../../hooks/handlers/useFileDrop", () => ({
  useFileDrop: () => ({
    onDrop: jest.fn(),
    onDragOver: jest.fn(),
    filename: "test.jpg",
    uploading: false,
  }),
}));

jest.mock("../../../serverState/useAssetUpload", () => {
  const state = { uploadAsset: mockUploadAsset, isUploading: false };
  return {
    useAssetUpload: (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state,
  };
});

const mockAddNotification = jest.fn();
jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: (
    selector: (s: { addNotification: jest.Mock }) => unknown
  ) => selector({ addNotification: mockAddNotification }),
}));

// Mock browser utils - this needs to be done before importing the component
let mockIsElectron = false;
jest.mock("../../../utils/browser", () => ({
  get isElectron() {
    return mockIsElectron;
  },
}));

// The viewer is a whole asset browser behind a router and a query client;
// these tests are about the dropzone itself.
jest.mock("../../assets/AssetViewer", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

// Import after mocks are set up
import PropertyDropzone from "../PropertyDropzone";

const renderWithTheme = (component: React.ReactNode) => {
  return render(<ThemeProvider theme={mockTheme}>{component}</ThemeProvider>);
};

describe("PropertyDropzone", () => {
  const mockOnChange = jest.fn();
  const mockProps = {
    property: {
      name: "test_image",
      type: { type: "image" },
      default: null,
      title: "Test Image",
      description: "A test image property",
      required: false,
    },
    nodeType: "nodetool.input.ImageInput",
    nodeId: "test-node",
    propertyIndex: "0",
    onChange: mockOnChange,
  };

  beforeEach(() => {
    mockOnChange.mockClear();
    mockUploadAsset.mockReset();
    mockAddNotification.mockReset();
    mockIsElectron = false;
    // Reset window.api
    delete (window as any).api;
  });

  it("should render dropzone with click instruction", () => {
    renderWithTheme(
      <PropertyDropzone
        asset={undefined}
        uri={undefined}
        onChange={mockOnChange}
        contentType="image"
        props={mockProps as any}
      />
    );
    expect(screen.getByText("Click or drop image")).toBeInTheDocument();
  });

  it("should render dropzone in browser mode", () => {
    mockIsElectron = false;
    renderWithTheme(
      <PropertyDropzone
        asset={undefined}
        uri={undefined}
        onChange={mockOnChange}
        contentType="image"
        props={mockProps as any}
      />
    );
    // Dropzone should still be clickable and show instructions
    expect(screen.getByText("Click or drop image")).toBeInTheDocument();
  });

  it("should render dropzone in Electron mode", () => {
    mockIsElectron = true;
    
    // Mock window.api
    (window as any).api = {
      dialog: {
        openFile: jest.fn(),
      },
      clipboard: {
        readFileAsDataURL: jest.fn(),
        readFileBuffer: jest.fn(),
      },
    };

    renderWithTheme(
      <PropertyDropzone
        asset={undefined}
        uri={undefined}
        onChange={mockOnChange}
        contentType="image"
        props={mockProps as any}
      />
    );

    // Dropzone should be clickable in Electron too
    expect(screen.getByText("Click or drop image")).toBeInTheDocument();
  });

  // The property kind ("image") is not a MIME type. An asset stored as
  // `image` fails every `image/` check downstream, such as create_entity.
  it("uploads a native-dialog file with the MIME type the file read returns", async () => {
    mockIsElectron = true;
    (window as any).api = {
      dialog: {
        openFile: jest.fn().mockResolvedValue({
          canceled: false,
          filePaths: ["/Users/me/Desktop/product.png"]
        })
      },
      clipboard: {
        readFileBuffer: jest.fn().mockResolvedValue({
          buffer: new Uint8Array([1, 2, 3]),
          mimeType: "image/png"
        })
      }
    };

    renderWithTheme(
      <PropertyDropzone
        asset={undefined}
        uri={undefined}
        onChange={mockOnChange}
        contentType="image"
        props={mockProps as any}
      />
    );

    fireEvent.click(screen.getByRole("button"));

    await waitFor(() => expect(mockUploadAsset).toHaveBeenCalled());
    const { file } = mockUploadAsset.mock.calls[0][0];
    expect(file.name).toBe("product.png");
    expect(file.type).toBe("image/png");
  });

  it("writes asset:// and asset_id when an upload completes", () => {
    mockUploadAsset.mockImplementation(({ onCompleted }) => {
      onCompleted({
        id: "87c6124bc9684facabb8cb3575dcb8ad",
        get_url: "/api/storage/1/87c6124bc9684facabb8cb3575dcb8ad.bin"
      });
    });

    renderWithTheme(
      <PropertyDropzone
        asset={undefined}
        uri={undefined}
        onChange={mockOnChange}
        contentType="image"
        props={mockProps as any}
      />
    );

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["bytes"], "clip.mp4", { type: "video/mp4" });
    fireEvent.change(input, { target: { files: [file] } });

    expect(mockOnChange).toHaveBeenCalledWith({
      type: "image",
      uri: "asset://87c6124bc9684facabb8cb3575dcb8ad",
      asset_id: "87c6124bc9684facabb8cb3575dcb8ad"
    });
  });

  it("shows the upload in progress and reports a failed picker upload", () => {
    let fail: ((error: string) => void) | undefined;
    mockUploadAsset.mockImplementation(({ onFailed }) => {
      fail = onFailed;
    });

    renderWithTheme(
      <PropertyDropzone
        asset={undefined}
        uri={undefined}
        onChange={mockOnChange}
        contentType="image"
        props={mockProps as any}
      />
    );

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["bytes"], "big.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });

    expect(screen.getByText("Uploading…")).toBeInTheDocument();

    act(() => fail?.("File too large"));

    expect(mockAddNotification).toHaveBeenCalledWith({
      type: "error",
      alert: true,
      content: "File too large"
    });
    expect(screen.queryByText("Uploading…")).toBeNull();
    expect(mockOnChange).not.toHaveBeenCalled();
  });

  // A source the backend refuses (a dropped file outside the allowed roots, a
  // stale asset URL) used to render as a bare broken-image glyph, which is how
  // nodetool-ai/nodetool#4999 read as "an empty image node".
  it("says so when the image source fails to load", () => {
    const { container } = renderWithTheme(
      <PropertyDropzone
        asset={undefined}
        uri="/api/files/local?path=%2Fprojects%2FplayingTag.png"
        onChange={mockOnChange}
        contentType="image"
        props={mockProps as any}
      />
    );

    const image = container.querySelector("img") as HTMLImageElement;
    expect(screen.queryByText("Image could not be loaded")).toBeNull();

    fireEvent.error(image);

    expect(screen.getByText("Image could not be loaded")).toBeInTheDocument();
    expect(image.style.display).toBe("none");

    fireEvent.load(image);

    expect(screen.queryByText("Image could not be loaded")).toBeNull();
  });
});
