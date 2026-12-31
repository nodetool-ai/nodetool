import { memo, useCallback, useState, useRef, useMemo, ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { PropertyProps } from "../node/PropertyInput";
import PropertyLabel from "../node/PropertyLabel";
import { Tooltip, CloseButton } from "../ui_primitives";
import isEqual from "../../utils/isEqual";
import { useAssetUpload } from "../../serverState/useAssetUpload";
import { useNotificationStore } from "../../stores/NotificationStore";
import { settleUploads } from "./shared/settleUploads";
import { readNativeFile, uploadMediaFile } from "./shared/uploadMediaFile";
import ImageDimensions from "../node/ImageDimensions";
import { isElectron } from "../../utils/browser";
import {
  deserializeDragData,
  hasExternalFiles,
  resolveAssetsMultiple
} from "../../lib/dragdrop";
import { useAssetGridStore } from "../../stores/AssetGridStore";
import { useUpstreamValue } from "../../hooks/nodes/useNodeIO";
import { useAppendsStaticInput } from "../../hooks/nodes/useAppendsStaticInput";
import { useIsConnectedSelector } from "../../hooks/nodes/useIsConnected";
import { useOptionalNodes } from "../../contexts/NodeContext";
import { mediaRefFromAsset } from "../../utils/mediaRef";
import { ListImageThumb } from "./PropertyListThumb";
import "./shared/listDropzone.css";
import "./ImageListProperty.css";

interface ImageItem {
  uri: string;
  type: string;
  asset_id?: string;
}

const EMPTY_IMAGES: ImageItem[] = [];

// Helper to flatten potentially nested arrays of items (handles constants + lists)
const flattenImageItems = (items: unknown): ImageItem[] => {
  if (!items) {
    return [];
  }
  if (!Array.isArray(items)) {
    if (typeof items === "object" && items !== null && "uri" in items) {
      return [items as ImageItem];
    }
    return [];
  }

  const result: ImageItem[] = [];
  for (const item of items) {
    if (Array.isArray(item)) {
      result.push(...flattenImageItems(item));
    } else if (typeof item === "object" && item !== null && "uri" in item) {
      result.push(item as ImageItem);
    }
  }
  return result;
};

const ImageListProperty = (props: PropertyProps<ImageItem[] | null>) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next47" });
  const id = `image-list-${props.property.name}-${props.propertyIndex}`;
  const uploadAsset = useAssetUpload((state) => state.uploadAsset);

  const filteredAssets = useAssetGridStore((state) => state.filteredAssets);
  const globalSearchResults = useAssetGridStore((state) => state.globalSearchResults);
  const selectedAssets = useAssetGridStore((state) => state.selectedAssets);

  // Resolve upstream value for connected handle preview
  const upstreamValue = useUpstreamValue(
    props.workflowId ?? "",
    props.nodeId,
    props.property.name
  );
  const upstreamImages: ImageItem[] = useMemo(
    () => flattenImageItems(upstreamValue),
    [upstreamValue]
  );

  // A node that appends its static images keeps them editable while
  // connected, and shows the connected images ahead of them.
  const appendsStatic = useAppendsStaticInput(
    props.nodeType,
    props.property.name
  );
  const isConnectedSelector = useIsConnectedSelector(
    props.nodeId,
    props.property.name
  );
  const hasEdge = useOptionalNodes(isConnectedSelector, false);
  const leadingUpstreamImages =
    appendsStatic && hasEdge ? upstreamImages : EMPTY_IMAGES;

  // Convert value to array of ImageItem, flattening nested arrays
  const images: ImageItem[] = useMemo(
    () => flattenImageItems(props.value),
    [props.value]
  );
  // Read at upload completion: the list may have changed while files uploaded.
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const addNotification = useNotificationStore((state) => state.addNotification);

  const [isDragOver, setIsDragOver] = useState(false);
  const [imageDimensions, setImageDimensions] = useState<Record<string, { width: number; height: number }>>({});
  const imageRefs = useRef<Record<string, HTMLImageElement>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleAddImages = useCallback(
    (newImages: ImageItem[]) => {
      const updatedImages = [...imagesRef.current, ...newImages];
      imagesRef.current = updatedImages;
      props.onChange(updatedImages);
    },
    [props]
  );

  const handleRemoveImage = useCallback(
    (index: number) => {
      const updatedImages = images.filter((_, i) => i !== index);
      imagesRef.current = updatedImages;
      // Clean up dimensions and refs for removed image
      const removedImageUri = images[index]?.uri;
      if (removedImageUri) {
        setImageDimensions(prev => {
          const next = { ...prev };
          delete next[removedImageUri];
          return next;
        });
        delete imageRefs.current[removedImageUri];
      }
      props.onChange(updatedImages);
    },
    [images, props]
  );

  const removeHandlers = useMemo(() => {
    const handlers: Record<number, () => void> = {};
    for (let i = 0; i < images.length; i++) {
      handlers[i] = () => handleRemoveImage(i);
    }
    return handlers;
  }, [images, handleRemoveImage]);

  const handleImageLoad = useCallback((uri: string) => {
    const img = imageRefs.current[uri];
    if (img) {
      setImageDimensions(prev => ({
        ...prev,
        [uri]: {
          width: img.naturalWidth,
          height: img.naturalHeight
        }
      }));
    }
  }, []);

  const loadHandlers = useMemo(() => {
    const handlers: Record<string, () => void> = {};
    for (const image of images) {
      handlers[image.uri] = () => handleImageLoad(image.uri);
    }
    return handlers;
  }, [images, handleImageLoad]);

  // Handle file drops (both internal nodetool assets and external files)
  const onDrop = useCallback(
    async (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setIsDragOver(false);

      // First, try to handle internal nodetool asset drops
      const dragData = deserializeDragData(event.dataTransfer);
      if (dragData) {
        const droppedImages: ImageItem[] = [];

        // Handle multiple assets
        if (dragData.type === "assets-multiple") {
          const selectedIds = dragData.payload;
          const uniqueAssets = resolveAssetsMultiple(
            selectedIds,
            dragData.metadata?.assets,
            [...filteredAssets, ...globalSearchResults, ...(selectedAssets || [])]
          );

          uniqueAssets.forEach(asset => {
            if (asset.id && asset.content_type?.startsWith("image/")) {
              droppedImages.push(mediaRefFromAsset(asset, "image"));
            }
          });
        }

        // Handle single asset
        if (droppedImages.length === 0 && dragData.type === "asset") {
          const asset = dragData.payload;
          if (asset.id && asset.content_type?.startsWith("image/")) {
            droppedImages.push(mediaRefFromAsset(asset, "image"));
          }
        }

        if (droppedImages.length > 0) {
          handleAddImages(droppedImages);
          return;
        }
      }

      // Fall back to handling external file drops
      if (!hasExternalFiles(event.dataTransfer)) {
        return;
      }

      const files = Array.from(event.dataTransfer.files).filter((file) =>
        file.type.startsWith("image/")
      );

      if (files.length === 0) {
        return;
      }

      // Upload all files and collect their assets
      const uploadPromises = files.map(
        (file) =>
          uploadMediaFile(uploadAsset, file, "image")
      );

      try {
        const newImages = await settleUploads(uploadPromises, "images", addNotification);
        handleAddImages(newImages);
      } catch (error) {
        console.error("Failed to upload images:", error);
      }
    },
    [uploadAsset, addNotification, handleAddImages, filteredAssets, globalSearchResults, selectedAssets]
  );

  const onDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  // Native file picker for Electron
  const handleNativeFilePicker = useCallback(async () => {
    if (!window.api?.dialog?.openFile) {
      return;
    }

    try {
      const result = await window.api.dialog.openFile({
        title: t("image.selectFiles"),
        filters: [
          { name: t("image.fileType"), extensions: ["jpg", "jpeg", "png", "gif", "bmp", "webp", "svg"] }
        ],
        multiSelections: true
      });

      if (!result.canceled && result.filePaths.length > 0) {
        const uploadPromises = result.filePaths.map(async (filePath: string) =>
          uploadMediaFile(uploadAsset, await readNativeFile(filePath, "image.png"), "image")
        );

        const newImages = await settleUploads(uploadPromises, "images", addNotification);
        handleAddImages(newImages);
      }
    } catch (error) {
      console.error("Error opening file picker:", error);
    }
  }, [uploadAsset, addNotification, handleAddImages, t]);

  // Handle files from browser file input
  const handleBrowserFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  // Handle file input change (browser fallback)
  const handleFileInputChange = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).filter((file) =>
      file.type.startsWith("image/")
    );
    if (files.length === 0) {
      return;
    }

    const uploadPromises = files.map(
      (file) =>
        uploadMediaFile(uploadAsset, file, "image")
    );

    try {
      const newImages = await settleUploads(uploadPromises, "images", addNotification);
      handleAddImages(newImages);
    } catch (error) {
      console.error("Failed to upload images:", error);
    }

    // Reset input so same file can be selected again
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, [uploadAsset, addNotification, handleAddImages]);

  // Handle dropzone click - use native dialog in Electron, file input in browser
  const handleDropzoneClick = useCallback(() => {
    if (isElectron && window.api?.dialog?.openFile) {
      handleNativeFilePicker();
    } else {
      handleBrowserFilePicker();
    }
  }, [handleNativeFilePicker, handleBrowserFilePicker]);

  if (props.isConnected && !appendsStatic) {
    return (
      <div className="image-list-property">
        <PropertyLabel
          name={props.property.name}
          description={props.property.description}
          id={id}
        />
        {upstreamImages.length > 0 ? (
          <div className="image-grid">
            {upstreamImages.map((image, index) => (
              <div key={image.uri} className="image-item">
                <div className="image-content">
                  <ListImageThumb
                    item={image}
                    alt={t("image.item", { count: index + 1 })}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div
            className="nt-web-image-list-property-e9d8b5-inline-1"
          >
            {t("image.awaitingUpstream")}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="image-list-property">
      {/* Hidden file input for browser fallback */}
      <input
        ref={fileInputRef}
        type="file"
        hidden
        multiple
        accept="image/*,.jpg,.jpeg,.png,.gif,.bmp,.webp,.svg"
        onChange={handleFileInputChange}
      />

      <PropertyLabel
        name={props.property.name}
        description={props.property.description}
        id={id}
      />

      {/* Image Grid */}
      {(images.length > 0 || leadingUpstreamImages.length > 0) && (
        <div className="image-grid">
          {leadingUpstreamImages.map((image, index) => (
            <Tooltip
              key={`upstream-${index}-${image.uri}`}
              title={t("image.fromConnectedInput")}
            >
              <div className="image-item is-upstream">
                <div className="image-content">
                  <ListImageThumb
                    item={image}
                    alt={t("image.connectedItem", { count: index + 1 })}
                  />
                </div>
              </div>
            </Tooltip>
          ))}
          {images.map((image, index) => (
            <div key={image.uri} className="image-item">
              <div className="image-content">
                <ListImageThumb
                  item={image}
                  alt={t("image.item", { count: index + 1 })}
                  imgRef={(el) => {
                    if (el) {
                      imageRefs.current[image.uri] = el;
                    }
                  }}
                  onLoad={loadHandlers[image.uri]}
                />
                {imageDimensions[image.uri] && (
                  <ImageDimensions
                    width={imageDimensions[image.uri].width}
                    height={imageDimensions[image.uri].height}
                  />
                )}
              </div>
              <CloseButton
                className="remove-button"
                onClick={removeHandlers[index]}
                buttonSize="small"
                tooltip={t("image.remove")}
              />
            </div>
          ))}
        </div>
      )}

      {/* Dropzone */}
      <Tooltip title={t("image.dropzoneTooltip")}>
        <div
          role="button"
          tabIndex={0}
          className={`dropzone ${isDragOver ? "drag-over" : ""}`}
          onClick={handleDropzoneClick}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleDropzoneClick(); } }}
          onDragOver={onDragOver}
          onDragLeave={handleDragLeave}
          onDrop={onDrop}
        >
          <p>{t("image.dropzonePrompt")}</p>
        </div>
      </Tooltip>
    </div>
  );
};

export default memo(ImageListProperty, isEqual);
