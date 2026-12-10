/**
 * Node-only ComfyUI self-hosted server transport.
 *
 * The implementation lives in `@nodetool-ai/runtime` (`ComfyProvider`);
 * this module remains as a thin compatibility re-export for Node-side callers
 * and is never imported by guest-reachable node files.
 */

export {
  QueuedComfyJob,
  serverTransport
} from "@nodetool-ai/runtime";
