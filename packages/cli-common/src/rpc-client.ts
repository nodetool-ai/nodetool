import { createTRPCUntypedClient, httpBatchLink } from "@trpc/client";
import { TRPC_MAX_BATCH_SIZE } from "@nodetool-ai/protocol";

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}

/** Share the existing tRPC transport while each domain validates its own response contract. */
export function createRpcClient(
  apiUrl: string
): ReturnType<typeof createTRPCUntypedClient> {
  const baseUrl = trimTrailingSlashes(apiUrl);
  return createTRPCUntypedClient({
    links: [
      httpBatchLink({
        url: `${baseUrl}/trpc`,
        maxItems: TRPC_MAX_BATCH_SIZE,
        methodOverride: "POST"
      })
    ]
  });
}
