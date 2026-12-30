import { useMemo, useRef } from "react";
import {
  BatchedColorInput as ColorInput,
  type BatchedColorInputProps as UiBatchedColorInputProps,
  type GestureHistory
} from "@nodetool-ai/ui-mui-compat";

export interface BatchedColorInputProps extends UiBatchedColorInputProps {
  onGestureStart?: () => void;
  onGestureMark?: () => void;
  onGestureEnd?: () => void;
}

export function BatchedColorInput({
  history,
  onGestureStart,
  onGestureMark,
  onGestureEnd,
  ...props
}: BatchedColorInputProps) {
  const callbacksRef = useRef({ onGestureStart, onGestureMark, onGestureEnd });
  callbacksRef.current = { onGestureStart, onGestureMark, onGestureEnd };

  const hasCallbacks =
    onGestureStart !== undefined ||
    onGestureMark !== undefined ||
    onGestureEnd !== undefined;

  const callbackHistory = useMemo<GestureHistory | undefined>(() => {
    if (!hasCallbacks) {
      return undefined;
    }
    return {
      begin: () => callbacksRef.current.onGestureStart?.(),
      mark: () => callbacksRef.current.onGestureMark?.(),
      end: () => callbacksRef.current.onGestureEnd?.()
    };
  }, [hasCallbacks]);

  return <ColorInput history={history ?? callbackHistory} {...props} />;
}
