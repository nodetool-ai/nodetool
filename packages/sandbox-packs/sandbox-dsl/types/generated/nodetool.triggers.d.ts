// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
export type WaitInputs = {
    /** Seconds to wait before continuing (0 = no wait) */
    timeout_seconds?: Connectable<number>;
    /** Input data to pass through to the output after waiting */
    input?: Connectable<unknown>;
};
export interface WaitOutputs {
    data: any;
    resumed_at: string;
    waited_seconds: number;
}
/**
 * Pause workflow execution for a fixed delay, then pass the input through unchanged.
 * wait, delay, sleep, pause, throttle, timer, rate-limit
 *
 * Use cases:
 * - Rate-limit or throttle between steps
 * - Wait a fixed delay before continuing
 * - Space out polling or retry attempts
 */
export declare function wait(inputs: WaitInputs, options?: NodeOptions): NodeWithOutputs<WaitOutputs>;
export type ManualTriggerInputs = {
    /** Events to process before the node stops listening (0 = unlimited). Applies only while the node listens in a running workflow; a fired trigger starts its own run and emits exactly one event. */
    max_events?: Connectable<number>;
    /** Name for this trigger, emitted on the source output */
    name?: Connectable<string>;
    /** How long to wait for the next event before stopping (empty = wait forever). Applies only while the node listens in a running workflow. */
    timeout_seconds?: Connectable<number>;
};
export interface ManualTriggerOutputs {
    data: any;
    timestamp: string;
    source: string;
    event_type: string;
}
/**
 * Wait for manual events pushed via the API to drive interactive workflows.
 * trigger, manual, api, interactive, event, push, chatbot
 *
 * Use cases:
 * - Build chatbot-style workflows
 * - Interactive processing pipelines
 * - Manual batch processing and testing
 */
export declare function manualTrigger(inputs: ManualTriggerInputs, options?: NodeOptions): NodeWithOutputs<ManualTriggerOutputs>;
export type IntervalTriggerInputs = {
    /** Ticks to emit before the node stops (0 = unlimited). Applies only while the node runs in the editor; the scheduler keeps firing an activated trigger regardless. */
    max_events?: Connectable<number>;
    /** Interval between triggers in seconds */
    interval_seconds?: Connectable<number>;
    /** Delay before the first trigger fires */
    initial_delay_seconds?: Connectable<number>;
    /** Whether to emit an event immediately on start */
    emit_on_start?: Connectable<boolean>;
    /** Compensate for execution time to maintain accurate intervals */
    include_drift_compensation?: Connectable<boolean>;
};
export interface IntervalTriggerOutputs {
    tick: number;
    elapsed_seconds: number;
    interval_seconds: number;
    timestamp: string;
    source: string;
    event_type: string;
}
/**
 * Fire events at regular time intervals, like a timer or scheduler.
 * trigger, interval, timer, schedule, cron, periodic, heartbeat
 *
 * Use cases:
 * - Periodic data collection or polling
 * - Scheduled batch processing
 * - Heartbeat or time-based automation
 */
export declare function intervalTrigger(inputs: IntervalTriggerInputs, options?: NodeOptions): NodeWithOutputs<IntervalTriggerOutputs>;
export type ScheduleTriggerInputs = {
    /** Events to emit before the node stops (0 = unlimited). Applies only while the node runs in the editor. The scheduler keeps firing an activated trigger regardless. */
    max_events?: Connectable<number>;
    /** Five fields: minute hour day-of-month month day-of-week. For example 0 8 * * 1-5 is every weekday at 08:00. */
    cron_expr?: Connectable<string>;
    /** IANA timezone the expression is read in, such as Europe/Berlin or America/New_York. */
    cron_tz?: Connectable<string>;
};
export interface ScheduleTriggerOutputs {
    scheduled_at: string;
    timestamp: string;
    source: string;
    event_type: string;
}
/**
 * Fire events at clock times given by a cron expression in a timezone.
 * trigger, schedule, cron, crontab, timezone, daily, weekly, calendar
 *
 * Use cases:
 * - Run a workflow every weekday at 08:00 local time
 * - Produce a report on the first day of each month
 * - Keep the same wall-clock time across daylight saving changes
 *
 * The expression has five fields: minute, hour, day of month, month,
 * day of week. A time that does not exist on a daylight saving night
 * fires at the next valid instant, and a time that occurs twice fires
 * once. After downtime the trigger fires once, then continues.
 */
export declare function scheduleTrigger(inputs: ScheduleTriggerInputs, options?: NodeOptions): NodeWithOutputs<ScheduleTriggerOutputs>;
export type WebhookTriggerInputs = {};
export interface WebhookTriggerOutputs {
    body: any;
    headers: Record<string, any>;
    query: Record<string, any>;
    method: string;
    path: string;
    timestamp: string;
    source: string;
    event_type: string;
}
/**
 * Run the workflow whenever an HTTP request arrives at its webhook URL.
 * trigger, webhook, http, api, request, integration
 *
 * Use cases:
 * - Receive notifications from external services
 * - Build API endpoints that trigger workflows
 * - Integrate with third-party webhook providers
 *
 * The node has nothing to configure: activating the workflow creates the
 * registration that owns the delivery URL and the shared secret. Both are
 * shown in the workflow's trigger panel; send the secret in the
 * x-webhook-secret header.
 */
export declare function webhookTrigger(inputs?: WebhookTriggerInputs, options?: NodeOptions): NodeWithOutputs<WebhookTriggerOutputs>;
export type FileWatchTriggerInputs = {
    /** File events to emit before the node stops (0 = unlimited). Applies only while the node runs in the editor; the file-watch adapter keeps firing an activated trigger regardless. */
    max_events?: Connectable<number>;
    /** Path to watch (file or directory) */
    path?: Connectable<string>;
    /** Watch subdirectories recursively */
    recursive?: Connectable<boolean>;
    /** File patterns to watch (e.g., ['*.txt', '*.json']) */
    patterns?: Connectable<string[]>;
    /** File patterns to ignore */
    ignore_patterns?: Connectable<string[]>;
    /** Types of events to watch for */
    events?: Connectable<string[]>;
    /** Debounce time to avoid duplicate events */
    debounce_seconds?: Connectable<number>;
};
export interface FileWatchTriggerOutputs {
    event: string;
    path: string;
    dest_path: string;
    is_directory: boolean;
    timestamp: string;
}
/**
 * Monitor a directory or file and emit an event whenever a change is detected.
 * trigger, file, watch, filesystem, monitor, change, automation
 *
 * Use cases:
 * - Process files as they arrive in a directory
 * - Trigger workflows on configuration changes
 * - Build file-based automation pipelines
 */
export declare function fileWatchTrigger(inputs: FileWatchTriggerInputs, options?: NodeOptions): NodeWithOutputs<FileWatchTriggerOutputs>;
