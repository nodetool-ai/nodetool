import {
  createContext, useCallback, useContext, useEffect, useRef,
  type ComponentType, type ReactElement, type ReactNode
} from "react";
import { useHost } from "@nodetool-ai/editor-kit/host";
import { getErrorMessage } from "@nodetool-ai/editor-kit/saveErrors";
import type { ScriptSpeaker, ScriptTake, VoiceBinding } from "./ScriptStore.js";
import type { ScriptTakeWaveformProps } from "./ScriptTakeWaveform.js";
import type { ScriptLineRowProps } from "./ScriptLineRow.js";

export interface ScriptTools {
  readonly defaultVoice?: VoiceBinding;
  readonly voiceLine?: (scriptId: string, lineId: string) => Promise<unknown>;
  readonly playTake?: (assetId: string) => Promise<void>;
  readonly onTakeChanged?: (scriptId: string, lineId: string, take: ScriptTake | null) => Promise<unknown>;
  readonly takeActions?: ComponentType<{ take: ScriptTake; tooltip: string }>;
  readonly speakerAvatar?: ComponentType<{ speaker: ScriptSpeaker | null; size: number }>;
  readonly waveform?: ComponentType<ScriptTakeWaveformProps>;
  readonly linkedLine?: ComponentType<ScriptLineRowProps>;
}

const Context = createContext<ScriptTools>({});

export function ScriptToolsProvider({ tools, children }: {
  readonly tools: ScriptTools;
  readonly children?: ReactNode;
}): ReactElement {
  return <Context.Provider value={tools}>{children}</Context.Provider>;
}

export function useScriptTools(): ScriptTools {
  return useContext(Context);
}

/** Keep both playback and the resolved object URL local to this mounted row. */
export function useTakePlayer(): (id: string) => Promise<void> {
  const { media, notify } = useHost();
  const { playTake } = useScriptTools();
  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => release.current?.(), [media, playTake]);
  return useCallback(async (id: string) => {
    release.current?.();
    const controller = new AbortController();
    release.current = () => controller.abort();
    try {
      if (playTake) {
        await playTake(id);
        return;
      }
      const url = await media.resolve({ asset_id: id }, { signal: controller.signal });
      if (!url) {
        throw new Error("The audio take could not be loaded.");
      }
      if (controller.signal.aborted) {
        media.release?.(url);
        return;
      }
      const player = new Audio(url);
      const stop = (): void => {
        if (controller.signal.aborted) {
          return;
        }
        controller.abort();
        player.pause();
        player.removeAttribute("src");
        media.release?.(url);
      };
      release.current = stop;
      player.addEventListener("ended", stop, { once: true });
      player.addEventListener("error", stop, { once: true });
      await player.play();
    } catch (error) {
      if (!controller.signal.aborted) {
        release.current?.();
        notify.reportError(new Error(getErrorMessage(error)), "Play take");
      }
    }
  }, [media, notify, playTake]);
}
