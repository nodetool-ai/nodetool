import {
  BatchedColorInput,
  type BatchedColorInputProps
} from "@nodetool-ai/ui";
import { useTimelineHistoryBatch } from "../../stores/useTimelineHistoryBatch.js";

export function TimelineBatchedColorInput(props: BatchedColorInputProps) {
  const history = useTimelineHistoryBatch();
  return <BatchedColorInput history={history} {...props} />;
}
