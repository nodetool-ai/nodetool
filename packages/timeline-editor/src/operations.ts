import { useCallback } from "react";
import type { TimelineOp, TimelineOpResult } from "@nodetool-ai/timeline/ops";
import { useTimelineBindings } from "./bindings.js";
import { useTimelineInstance } from "./stores/TimelineInstance.js";
import { useStepPatternOps } from "./components/stepSequencer/useStepPatternOps.js";

export type ApplyTimelineOp = (op: TimelineOp) => Promise<TimelineOpResult>;

export function useTimelineOp(): ApplyTimelineOp {
  const { applyOp } = useTimelineBindings();
  const { services } = useTimelineInstance();
  const { run } = useStepPatternOps();
  return useCallback(async op => {
    if (services.readOnly) {
      services.onReadOnlyAttempt?.();
      return {};
    }
    if (applyOp) {
      return applyOp(op);
    }
    const [result] = await run([op]);
    return result;
  }, [applyOp, run, services]);
}
