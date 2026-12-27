/**
 * Hook for handling file attachments in chat.
 * Adapted from web/src/components/chat/hooks/useFileHandling.ts
 */

import { useState, useCallback } from 'react';
import { MessageContent } from '../types/ApiTypes';
import { DroppedFile, DOC_TYPES_REGEX } from '../types/chat.types';

/**
 * Converts a DroppedFile to MessageContent format.
 * Extracted outside the hook to prevent recreation on every render.
 * Supports both dataUri (web) and uri (native) file sources.
 */
export const makeMessageContent = (file: DroppedFile): MessageContent => {
  // Use dataUri if available, otherwise fall back to uri
  const fileUri = file.dataUri || file.uri || '';
  
  if (file.type.startsWith('image/')) {
    return {
      type: 'image_url',
      image: {
        type: 'image',
        uri: fileUri,
      },
    };
  } else if (file.type.startsWith('audio/')) {
    return {
      type: 'audio',
      audio: {
        type: 'audio',
        uri: fileUri,
      },
    };
  } else if (file.type.startsWith('video/')) {
    return {
      type: 'video',
      video: {
        type: 'video',
        uri: fileUri,
      },
    };
  } else if (file.type.match(DOC_TYPES_REGEX)) {
    return {
      type: 'document',
      document: {
        type: 'document',
        uri: fileUri,
        title: file.name,
      },
    };
  } else {
    return {
      type: 'text',
      text: file.name,
    };
  }
};

export const useFileHandling = () => {
  const [droppedFiles, setDroppedFiles] = useState<DroppedFile[]>([]);

  /**
   * Add files from a native file picker or similar source
   * Files should already be converted to data URIs
   */
  const addDroppedFiles = useCallback((files: DroppedFile[]) => {
    setDroppedFiles((prev) => [...prev, ...files]);
  }, []);

  /**
   * Remove a file by index
   */
  const removeFile = useCallback((index: number) => {
    setDroppedFiles((files) => files.filter((_, i) => i !== index));
  }, []);

  /**
   * Clear all attached files
   */
  const clearFiles = useCallback(() => {
    setDroppedFiles([]);
  }, []);

  /**
   * Get all attached files as MessageContent array
   */
  const getFileContents = useCallback((): MessageContent[] => {
    return droppedFiles.map(makeMessageContent);
  }, [droppedFiles]);

  return {
    droppedFiles,
    addDroppedFiles,
    removeFile,
    clearFiles,
    getFileContents,
  };
};
