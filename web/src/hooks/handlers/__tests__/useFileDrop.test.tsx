import { renderHook, act, waitFor } from "@testing-library/react";
import { asMock, stub, type PartialMembers } from "../../../test-utils/doubles";
import type { Asset } from "../../../stores/ApiTypes";
import { useFileDrop } from "../useFileDrop";

const mockAddNotification = jest.fn();
const mockUploadAsset = jest.fn();

jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: (
    selector: (state: { addNotification: typeof mockAddNotification }) => unknown
  ) => selector({ addNotification: mockAddNotification })
}));

jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: (
    selector?: (state: { uploadAsset: typeof mockUploadAsset; isUploading: boolean }) => unknown
  ) => {
    const state = {
      uploadAsset: mockUploadAsset,
      isUploading: false
    };
    return selector ? selector(state) : state;
  }
}));

jest.mock("../../../lib/dragdrop", () => ({
  deserializeDragData: jest.fn(),
  hasExternalFiles: jest.fn(() => false),
  extractFiles: jest.fn(() => []),
  resolveAssetsMultiple: jest.requireActual("../../../lib/dragdrop/serialization")
    .resolveAssetsMultiple
}));

import {
  deserializeDragData,
  hasExternalFiles,
  extractFiles
} from "../../../lib/dragdrop";

const mockDeserialize = asMock(deserializeDragData);
const mockHasExternalFiles = asMock(hasExternalFiles);
const mockExtractFiles = asMock(extractFiles);

beforeEach(() => {
  jest.clearAllMocks();
});

/** The hook indexes `items` and reads `length`, as it would on an array. */
function itemList(
  ...items: PartialMembers<DataTransferItem>[]
): DataTransferItemList {
  return Object.assign(
    items.map((item) => stub<DataTransferItem>(item)),
    { add: jest.fn(), clear: jest.fn(), remove: jest.fn() }
  );
}

function createMockDragEvent(
  overrides?: { dataTransfer?: PartialMembers<DataTransfer> }
) {
  return stub<React.DragEvent<HTMLDivElement>>({
    preventDefault: jest.fn(),
    stopPropagation: jest.fn(),
    dataTransfer: overrides?.dataTransfer ?? {
      items: [],
      files: { length: 0 },
      getData: jest.fn(() => "")
    }
  });
}

describe("useFileDrop", () => {
  it("returns drag handlers and upload state", () => {
    const { result } = renderHook(() =>
      useFileDrop({ type: "image" })
    );

    expect(result.current.onDragOver).toEqual(expect.any(Function));
    expect(result.current.onDrop).toEqual(expect.any(Function));
    expect(result.current.filename).toBe("");
    expect(result.current.uploading).toBe(false);
  });

  it("onDragOver prevents default", () => {
    const { result } = renderHook(() =>
      useFileDrop({ type: "image" })
    );

    const event = createMockDragEvent();
    act(() => {
      result.current.onDragOver(event);
    });

    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("handles asset drop with matching type", () => {
    const onChange = jest.fn();
    const onChangeAsset = jest.fn();

    mockDeserialize.mockReturnValue({
      type: "asset",
      payload: stub<Asset>({
        id: "123",
        name: "photo.png",
        content_type: "image/png",
        get_url: "http://example.com/photo.png"
      })
    });

    const { result } = renderHook(() =>
      useFileDrop({
        type: "image",
        onChange,
        onChangeAsset
      })
    );

    act(() => {
      result.current.onDrop(createMockDragEvent());
    });

    expect(onChangeAsset).toHaveBeenCalledWith(
      expect.objectContaining({ id: "123" })
    );
    expect(onChange).toHaveBeenCalledWith("http://example.com/photo.png");
  });

  it("rejects asset drop with wrong type", () => {
    const onChangeAsset = jest.fn();

    mockDeserialize.mockReturnValue({
      type: "asset",
      payload: stub<Asset>({
        id: "456",
        name: "song.mp3",
        content_type: "audio/mp3",
        get_url: "http://example.com/song.mp3"
      })
    });

    const { result } = renderHook(() =>
      useFileDrop({
        type: "image",
        onChangeAsset
      })
    );

    act(() => {
      result.current.onDrop(createMockDragEvent());
    });

    expect(onChangeAsset).not.toHaveBeenCalled();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        content: expect.stringContaining("image")
      })
    );
  });

  it("accepts any asset type when type is 'all'", () => {
    const onChangeAsset = jest.fn();

    mockDeserialize.mockReturnValue({
      type: "asset",
      payload: stub<Asset>({
        id: "789",
        name: "video.mp4",
        content_type: "video/mp4",
        get_url: "http://example.com/video.mp4"
      })
    });

    const { result } = renderHook(() =>
      useFileDrop({
        type: "all",
        onChangeAsset
      })
    );

    act(() => {
      result.current.onDrop(createMockDragEvent());
    });

    expect(onChangeAsset).toHaveBeenCalled();
  });

  it("rejects PDF assets on a document dropzone", () => {
    const onChangeAsset = jest.fn();

    mockDeserialize.mockReturnValue({
      type: "asset",
      payload: stub<Asset>({
        id: "doc1",
        name: "doc.pdf",
        content_type: "application/pdf",
        get_url: "http://example.com/doc.pdf"
      })
    });

    const { result } = renderHook(() =>
      useFileDrop({
        type: "document",
        onChangeAsset
      })
    );

    act(() => {
      result.current.onDrop(createMockDragEvent());
    });

    expect(onChangeAsset).not.toHaveBeenCalled();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        content: expect.stringContaining("document")
      })
    );
  });

  it("handles external file drops with uploadAsset", () => {
    mockDeserialize.mockReturnValue(null);
    mockHasExternalFiles.mockReturnValue(true);
    const mockFile = new File(["content"], "test.png", { type: "image/png" });
    mockExtractFiles.mockReturnValue([mockFile]);

    const { result } = renderHook(() =>
      useFileDrop({
        type: "image",
        uploadAsset: true
      })
    );

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: [],
            files: { length: 1 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    expect(mockUploadAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        file: mockFile,
        source: "drop"
      })
    );
  });

  it("rejects external file with wrong type", () => {
    mockDeserialize.mockReturnValue(null);
    mockHasExternalFiles.mockReturnValue(true);
    const mockFile = new File(["content"], "song.mp3", { type: "audio/mpeg" });
    mockExtractFiles.mockReturnValue([mockFile]);

    const { result } = renderHook(() =>
      useFileDrop({ type: "image" })
    );

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: [],
            files: { length: 1 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        content: expect.stringContaining("image")
      })
    );
  });

  it("accepts markdown document assets", () => {
    const onChangeAsset = jest.fn();

    mockDeserialize.mockReturnValue({
      type: "asset",
      payload: stub<Asset>({
        id: "doc2",
        name: "notes.md",
        content_type: "text/markdown",
        get_url: "http://example.com/notes.md"
      })
    });

    const { result } = renderHook(() =>
      useFileDrop({ type: "document", onChangeAsset })
    );

    act(() => {
      result.current.onDrop(createMockDragEvent());
    });

    expect(onChangeAsset).toHaveBeenCalled();
  });

  it("rejects an example instead of pasting its drag data as text", () => {
    const onChange = jest.fn();
    mockDeserialize.mockReturnValue({
      type: "example-sketch",
      payload: { slug: "moonlit-tide", name: "Moonlit Tide" }
    });

    const { result } = renderHook(() =>
      useFileDrop({ type: "image", onChange })
    );

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: itemList({
              kind: "string",
              getAsString: (cb: (s: string) => void) => cb("{}")
            }),
            files: { length: 0 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    expect(onChange).not.toHaveBeenCalled();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" })
    );
  });

  it("passes dropped string items to onChange", () => {
    const onChange = jest.fn();
    mockDeserialize.mockReturnValue(null);

    const { result } = renderHook(() => useFileDrop({ type: "all", onChange }));

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: itemList(
              {
                kind: "string",
                getAsString: (cb: (s: string) => void) => cb("dropped text")
              },
              { kind: "file", getAsString: jest.fn() }
            ),
            files: { length: 0 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("dropped text");
    expect(mockHasExternalFiles).not.toHaveBeenCalled();
  });

  it("reads the file as a data URL when uploadAsset is off", async () => {
    const onChange = jest.fn();
    mockDeserialize.mockReturnValue(null);
    mockHasExternalFiles.mockReturnValue(true);
    const mockFile = new File(["content"], "test.png", { type: "image/png" });
    mockExtractFiles.mockReturnValue([mockFile]);

    const { result } = renderHook(() =>
      useFileDrop({ type: "image", onChange })
    );

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: [],
            files: { length: 1 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.stringMatching(/^data:image\/png/)
      );
    });
    expect(mockUploadAsset).not.toHaveBeenCalled();
    expect(result.current.filename).toBe("test.png");
  });

  it("rejects a pdf dropped onto a document dropzone", () => {
    mockDeserialize.mockReturnValue(null);
    mockHasExternalFiles.mockReturnValue(true);
    const mockFile = new File(["content"], "doc.pdf", {
      type: "application/pdf"
    });
    mockExtractFiles.mockReturnValue([mockFile]);

    const { result } = renderHook(() =>
      useFileDrop({ type: "document", uploadAsset: true })
    );

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: [],
            files: { length: 1 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    expect(mockUploadAsset).not.toHaveBeenCalled();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        content: expect.stringContaining("document")
      })
    );
  });

  it.each([
    ["readme.md", "text/markdown"],
    ["notes.markdown", "text/plain"],
    ["draft.md", ""]
  ])("accepts %s dropped onto a document dropzone", (name, type) => {
    mockDeserialize.mockReturnValue(null);
    mockHasExternalFiles.mockReturnValue(true);
    const mockFile = new File(["content"], name, { type });
    mockExtractFiles.mockReturnValue([mockFile]);

    const { result } = renderHook(() =>
      useFileDrop({ type: "document", uploadAsset: true })
    );

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: [],
            files: { length: 1 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    expect(mockUploadAsset).toHaveBeenCalledWith(
      expect.objectContaining({ file: mockFile })
    );
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it.each([
    ["report.pdf", "application/pdf"],
    ["brief.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["page.html", "text/html"],
    ["notes.txt", "text/plain"],
    ["readme.md", "text/markdown"]
  ])(
    "accepts %s when acceptDocumentImport is enabled",
    (name, type) => {
      mockDeserialize.mockReturnValue(null);
      mockHasExternalFiles.mockReturnValue(true);
      const mockFile = new File(["content"], name, { type });
      mockExtractFiles.mockReturnValue([mockFile]);

      const { result } = renderHook(() =>
        useFileDrop({
          type: "document",
          acceptDocumentImport: true,
          uploadAsset: true
        })
      );

      act(() => {
        result.current.onDrop(
          createMockDragEvent({
            dataTransfer: {
              items: [],
              files: { length: 1 },
              getData: jest.fn(() => "")
            }
          })
        );
      });

      expect(mockUploadAsset).toHaveBeenCalledWith(
        expect.objectContaining({ file: mockFile })
      );
      expect(mockAddNotification).not.toHaveBeenCalled();
    }
  );

  it("accepts PDF assets when acceptDocumentImport is enabled and rejects unrelated files", () => {
    const onChangeAsset = jest.fn();
    mockDeserialize.mockReturnValue({
      type: "asset",
      payload: stub<Asset>({
        id: "pdf1",
        name: "doc.pdf",
        content_type: "application/pdf",
        get_url: "http://example.com/doc.pdf"
      })
    });

    const { result } = renderHook(() =>
      useFileDrop({
        type: "document",
        acceptDocumentImport: true,
        onChangeAsset
      })
    );

    act(() => {
      result.current.onDrop(createMockDragEvent());
    });
    expect(onChangeAsset).toHaveBeenCalledWith(
      expect.objectContaining({ id: "pdf1" })
    );

    onChangeAsset.mockClear();
    mockDeserialize.mockReturnValue({
      type: "asset",
      payload: stub<Asset>({
        id: "zip1",
        name: "archive.zip",
        content_type: "application/zip",
        get_url: "http://example.com/archive.zip"
      })
    });

    act(() => {
      result.current.onDrop(createMockDragEvent());
    });
    expect(onChangeAsset).not.toHaveBeenCalled();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" })
    );
  });

  it("forwards the uploaded asset and upload failures", () => {
    const onChangeAsset = jest.fn();
    mockDeserialize.mockReturnValue(null);
    mockHasExternalFiles.mockReturnValue(true);
    const mockFile = new File(["content"], "test.png", { type: "image/png" });
    mockExtractFiles.mockReturnValue([mockFile]);

    const { result } = renderHook(() =>
      useFileDrop({ type: "image", uploadAsset: true, onChangeAsset })
    );

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: [],
            files: { length: 1 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    const call = mockUploadAsset.mock.calls[0][0];
    call.onCompleted({ id: "uploaded" });
    expect(onChangeAsset).toHaveBeenCalledWith({ id: "uploaded" });

    call.onFailed("upload exploded");
    expect(mockAddNotification).toHaveBeenCalledWith({
      type: "error",
      alert: true,
      content: "upload exploded"
    });
  });

  it("does nothing when the drop carries no extractable file", () => {
    mockDeserialize.mockReturnValue(null);
    mockHasExternalFiles.mockReturnValue(true);
    mockExtractFiles.mockReturnValue([]);

    const { result } = renderHook(() =>
      useFileDrop({ type: "image", uploadAsset: true })
    );

    act(() => {
      result.current.onDrop(
        createMockDragEvent({
          dataTransfer: {
            items: [],
            files: { length: 1 },
            getData: jest.fn(() => "")
          }
        })
      );
    });

    expect(mockUploadAsset).not.toHaveBeenCalled();
    expect(mockAddNotification).not.toHaveBeenCalled();
    expect(result.current.filename).toBe("");
  });

  it("uses the first accepted asset of a multi-selection drag", () => {
    const onChange = jest.fn();
    const onChangeAsset = jest.fn();
    mockDeserialize.mockReturnValue({
      type: "assets-multiple",
      payload: ["doc", "img-1", "img-2"],
      metadata: {
        count: 3,
        assets: stub<Asset[]>([
          { id: "img-2", content_type: "image/png", get_url: "/img-2.png" },
          { id: "doc", content_type: "application/pdf", get_url: "/doc.pdf" },
          { id: "img-1", content_type: "image/jpeg", get_url: "/img-1.jpg" }
        ])
      }
    });

    const { result } = renderHook(() =>
      useFileDrop({ type: "image", onChange, onChangeAsset })
    );
    act(() => {
      result.current.onDrop(createMockDragEvent());
    });

    expect(onChangeAsset).toHaveBeenCalledTimes(1);
    expect(onChangeAsset).toHaveBeenCalledWith(
      expect.objectContaining({ id: "img-1" })
    );
    expect(onChange).toHaveBeenCalledWith("/img-1.jpg");
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it("rejects a multi-selection drag with no accepted asset", () => {
    const onChangeAsset = jest.fn();
    mockDeserialize.mockReturnValue({
      type: "assets-multiple",
      payload: ["doc"],
      metadata: {
        count: 1,
        assets: stub<Asset[]>([
          { id: "doc", content_type: "application/pdf", get_url: "/doc.pdf" }
        ])
      }
    });

    const { result } = renderHook(() =>
      useFileDrop({ type: "image", onChangeAsset })
    );
    act(() => {
      result.current.onDrop(createMockDragEvent());
    });

    expect(onChangeAsset).not.toHaveBeenCalled();
    expect(mockAddNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error" })
    );
  });
});
