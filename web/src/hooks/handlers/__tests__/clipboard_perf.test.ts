import { renderHook, act } from "@testing-library/react";
import { asMock } from "../../../test-utils/doubles";
import { useClipboardContentPaste } from "../useClipboardContentPaste";
import { useReactFlow } from "@xyflow/react";
import { useNodes } from "../../../contexts/NodeContext";
import { useAssetUpload } from "../../../serverState/useAssetUpload";
import useAuth from "../../../stores/useAuth";
import useMetadataStore from "../../../stores/MetadataStore";

// Mock dependencies
jest.mock("@xyflow/react", () => ({
  useReactFlow: jest.fn()
}));
jest.mock("../../../contexts/NodeContext");
jest.mock("../../../serverState/useAssetUpload");
jest.mock("../../../stores/useAuth");
jest.mock("../../../stores/MetadataStore");
jest.mock("../../../utils/MousePosition", () => ({
  getMousePosition: jest.fn()
}));
jest.mock("../../../utils/browser", () => ({
  isTextInputActive: jest.fn()
}));

describe("useClipboardContentPaste Performance", () => {
  const mockScreenToFlowPosition = jest.fn();
  const mockCreateNode = jest.fn();
  const mockAddNode = jest.fn();
  const mockUploadAsset = jest.fn();
  const mockGetMetadata = jest.fn();

  // Mocks setup (similar to existing test)
  beforeEach(() => {
    jest.clearAllMocks();
    asMock(useReactFlow).mockReturnValue({ screenToFlowPosition: mockScreenToFlowPosition });
    asMock(useNodes).mockReturnValue({ createNode: mockCreateNode, addNode: mockAddNode, workflow: { id: "1" } });
    asMock(useAssetUpload).mockImplementation((selector) => {
      const state = { uploadAsset: mockUploadAsset };
      return typeof selector === "function" ? selector(state) : state;
    });
    asMock(useAuth).mockImplementation((selector) => {
      const state = { user: { id: "1" } };
      return typeof selector === "function" ? selector(state) : state;
    });
    asMock(useMetadataStore).mockReturnValue({ getMetadata: mockGetMetadata });
  });

  it("measures performance of sequential reads when first item fails", async () => {
    // Mock navigator.clipboard
    const originalClipboard = navigator.clipboard;

    const readMock = jest.fn().mockResolvedValue([
      {
        types: ["image/png"],
        getType: jest.fn().mockImplementation(() => new Promise((_, reject) => {
            setTimeout(() => reject(new Error("Failed")), 100);
        }))
      },
      {
        types: ["image/jpeg"],
        getType: jest.fn().mockImplementation(() => new Promise((resolve) => {
            setTimeout(() => resolve(new Blob(["data"], { type: "image/jpeg" })), 50);
        }))
      }
    ]);

    Object.defineProperty(navigator, "clipboard", {
      value: { read: readMock },
      writable: true,
      configurable: true
    });

    const { result } = renderHook(() => useClipboardContentPaste());

    await act(async () => {
      const content = await result.current.readClipboardContent();
      expect(content.type).toBe("image");
      expect(content.mimeType).toBe("image/jpeg");
    });

    // Restore clipboard
    if (originalClipboard) {
       Object.defineProperty(navigator, "clipboard", { value: originalClipboard, writable: true });
    } else {
       // @ts-expect-error - clipboard is read-only but we are mocking it
       delete navigator.clipboard;
    }
  });
});
