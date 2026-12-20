import { useCallback, useEffect, useMemo } from "react";
import useSessionStateStore from "../../stores/SessionStateStore";
import { copyAssetToClipboard } from "../../utils/clipboardUtils";
import type {} from "../../window.d";
import { isObjectLike } from "../../utils/typePredicates";

interface UseClipboardResult {
  clipboardData: string | null;
  readClipboard: () => Promise<{ data: string | null; isValid: boolean }>;
  writeClipboard: (data: string, allowArbitrary?: boolean, formatJson?: boolean) => Promise<void>;
  isClipboardValid: boolean;
  copyAssetToClipboard: typeof copyAssetToClipboard;
}

export const useClipboard = (): UseClipboardResult => {
  const clipboardData = useSessionStateStore((state) => state.clipboardData);
  const setClipboardData = useSessionStateStore((state) => state.setClipboardData);
  const isClipboardValid = useSessionStateStore((state) => state.isClipboardValid);
  const setIsClipboardValid = useSessionStateStore((state) => state.setIsClipboardValid);
  const isFirefox = useMemo(
    () => navigator.userAgent.toLowerCase().includes("firefox"),
    []
  );

  const hasElectronApi = useMemo(
    () => typeof window !== "undefined" && !!window.api,
    []
  );

  useEffect(() => {
    if (isFirefox) {
      setClipboardData(null);
    }
  }, [isFirefox, setClipboardData]);

  const validateData = useCallback((data: string): boolean => {
    try {
      const parsedData: unknown = JSON.parse(data);
      if (!isObjectLike(parsedData)) return false;
      const obj = parsedData as Record<string, unknown>;
      const hasNodes =
        "nodes" in obj &&
        Array.isArray(obj.nodes) &&
        obj.nodes.length > 0;
      const hasValidEdges =
        "edges" in obj &&
        Array.isArray(obj.edges);
      return hasNodes && hasValidEdges;
    } catch {
      return false;
    }
  }, []);

  const readClipboard = useCallback(async (): Promise<{
    data: string | null;
    isValid: boolean;
  }> => {
    console.info("Attempting to read from clipboard.");
    let data = "";

    if (isFirefox && clipboardData) {
      data = clipboardData;
    } else if (hasElectronApi && window.api?.clipboard?.readText) {
      // Prefer new Electron API when available
      try {
        data = await window.api.clipboard.readText();
        console.info("Clipboard read via Electron clipboard API.");
      } catch {
        if (document.hasFocus() && navigator.clipboard) {
          try {
            data = await navigator.clipboard.readText();
          } catch (err) {
            console.warn("Clipboard read failed:", err);
          }
        }
      }
    } else if (hasElectronApi && !window.api?.clipboard?.readText) {
      // Fallback to web API if Electron API exists but readText doesn't (should be rare/impossible with types)
      if (document.hasFocus() && navigator.clipboard) {
        try {
          data = await navigator.clipboard.readText();
        } catch (err) {
          console.warn("Clipboard read failed:", err);
        }
      }
    } else {
      if (document.hasFocus() && navigator.clipboard) {
        try {
          data = await navigator.clipboard.readText();
          console.info("Clipboard read successfully.");
        } catch (err) {
          console.warn("Clipboard read failed:", err);
        }
      }
    }

    const isValid = validateData(data);
    setIsClipboardValid(isValid);
    setClipboardData(isValid ? data : null);
    return { data: isValid ? data : null, isValid };
  }, [
    clipboardData,
    hasElectronApi,
    isFirefox,
    setClipboardData,
    setIsClipboardValid,
    validateData
  ]);

  const writeClipboard = useCallback(
    async (
      data: string,
      allowArbitrary: boolean = false,
      formatJson: boolean = false
    ) => {
      const isValid = allowArbitrary ? true : validateData(data);

      setIsClipboardValid(isValid);
      if (isValid) {
        console.info("Attempting to write to clipboard.");
        let outputData = data;
        if (formatJson) {
          try {
            outputData = JSON.stringify(JSON.parse(data), null, 2);
          } catch (err) {
            console.warn("Failed to format clipboard JSON:", err);
            outputData = data;
          }
        }

        setClipboardData(outputData);

        try {
          // Prefer new Electron API when available
          if (window.api?.clipboard?.writeText) {
            await window.api.clipboard.writeText(outputData);
            console.info("Clipboard written via Electron clipboard API.");
          } else if (navigator.clipboard) {
            await navigator.clipboard.writeText(outputData);
            console.info("Clipboard written via navigator API.");
          }
        } catch (err) {
          console.warn("Clipboard write failed:", err);
        }
      }
    },
    [isFirefox, setClipboardData, setIsClipboardValid, validateData]
  );

  return {
    clipboardData,
    readClipboard,
    writeClipboard,
    isClipboardValid,
    copyAssetToClipboard
  };
};
