// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { createNode } from "../core.js";
function wait(inputs, options) {
  return createNode("nodetool.triggers.Wait", inputs, { id: options?.id, outputNames: ["data", "resumed_at", "waited_seconds"], outputTypes: { "data": "any", "resumed_at": "str", "waited_seconds": "float" } });
}
function manualTrigger(inputs, options) {
  return createNode("nodetool.triggers.ManualTrigger", inputs, { id: options?.id, outputNames: ["data", "timestamp", "source", "event_type"], outputTypes: { "data": "any", "timestamp": "str", "source": "str", "event_type": "str" }, streaming: true, streamingInput: true, outputCorrelation: { "data": { "kind": "iteration", "source": "__execution__", "group": "events" }, "timestamp": { "kind": "iteration", "source": "__execution__", "group": "events" }, "source": { "kind": "iteration", "source": "__execution__", "group": "events" }, "event_type": { "kind": "iteration", "source": "__execution__", "group": "events" } } });
}
function intervalTrigger(inputs, options) {
  return createNode("nodetool.triggers.IntervalTrigger", inputs, { id: options?.id, outputNames: ["tick", "elapsed_seconds", "interval_seconds", "timestamp", "source", "event_type"], outputTypes: { "tick": "int", "elapsed_seconds": "float", "interval_seconds": "float", "timestamp": "str", "source": "str", "event_type": "str" }, streaming: true, outputCorrelation: { "tick": { "kind": "iteration", "source": "__execution__", "group": "events" }, "elapsed_seconds": { "kind": "iteration", "source": "__execution__", "group": "events" }, "interval_seconds": { "kind": "iteration", "source": "__execution__", "group": "events" }, "timestamp": { "kind": "iteration", "source": "__execution__", "group": "events" }, "source": { "kind": "iteration", "source": "__execution__", "group": "events" }, "event_type": { "kind": "iteration", "source": "__execution__", "group": "events" } } });
}
function scheduleTrigger(inputs, options) {
  return createNode("nodetool.triggers.ScheduleTrigger", inputs, { id: options?.id, outputNames: ["scheduled_at", "timestamp", "source", "event_type"], outputTypes: { "scheduled_at": "str", "timestamp": "str", "source": "str", "event_type": "str" }, streaming: true, outputCorrelation: { "scheduled_at": { "kind": "iteration", "source": "__execution__", "group": "events" }, "timestamp": { "kind": "iteration", "source": "__execution__", "group": "events" }, "source": { "kind": "iteration", "source": "__execution__", "group": "events" }, "event_type": { "kind": "iteration", "source": "__execution__", "group": "events" } } });
}
function webhookTrigger(inputs, options) {
  return createNode("nodetool.triggers.WebhookTrigger", inputs ?? {}, { id: options?.id, outputNames: ["body", "headers", "query", "method", "path", "timestamp", "source", "event_type"], outputTypes: { "body": "any", "headers": "dict[str, any]", "query": "dict[str, any]", "method": "str", "path": "str", "timestamp": "str", "source": "str", "event_type": "str" } });
}
function fileWatchTrigger(inputs, options) {
  return createNode("nodetool.triggers.FileWatchTrigger", inputs, { id: options?.id, outputNames: ["event", "path", "dest_path", "is_directory", "timestamp"], outputTypes: { "event": "str", "path": "str", "dest_path": "str", "is_directory": "bool", "timestamp": "str" }, streaming: true, outputCorrelation: { "event": { "kind": "iteration", "source": "__execution__", "group": "events" }, "path": { "kind": "iteration", "source": "__execution__", "group": "events" }, "dest_path": { "kind": "iteration", "source": "__execution__", "group": "events" }, "is_directory": { "kind": "iteration", "source": "__execution__", "group": "events" }, "timestamp": { "kind": "iteration", "source": "__execution__", "group": "events" } } });
}
export {
  fileWatchTrigger,
  intervalTrigger,
  manualTrigger,
  scheduleTrigger,
  wait,
  webhookTrigger
};
