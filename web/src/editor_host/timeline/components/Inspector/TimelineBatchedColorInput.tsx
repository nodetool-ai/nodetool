import {
  BatchedColorInput,
  type BatchedColorInputProps
} from "../../../../components/ui_primitives";
import { useTimelineHistoryBatch } from "@nodetool-ai/timeline-editor/stores/useTimelineHistoryBatch";

export function TimelineBatchedColorInput(props: BatchedColorInputProps) {
  const history = useTimelineHistoryBatch();
  return (
    <BatchedColorInput
      onGestureStart={history.begin}
      onGestureMark={history.mark}
      onGestureEnd={history.end}
      {...props}
    />
  );
}
