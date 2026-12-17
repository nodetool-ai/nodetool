// Browser replacement for @nodetool-ai/runtime/media. The real module shells
// out to the ffmpeg CLI via Node's child_process, which no browser bundle can
// run. The browser runner reaches it only through server paths it never calls,
// such as a provider's frame sampling.
export {};
