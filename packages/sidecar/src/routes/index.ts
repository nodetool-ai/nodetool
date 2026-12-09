/**
 * The route table of the sidecar's HTTP features: each tRPC procedure of the
 * full server that the sidecar serves (rule R5). To add a feature, write
 * `routes/<area>.ts` with an exported `TrpcRoute[]` and spread it here.
 */
import { comfyRoutes } from "./comfy.js";
import { modelRoutes } from "./models.js";
import { runtimeRoutes } from "./runtimes.js";
import type { TrpcRoute } from "./trpc.js";

export const TRPC_ROUTES: readonly TrpcRoute[] = [...modelRoutes, ...comfyRoutes, ...runtimeRoutes];

/** The routes by name. Two routes with one name are a programming error. */
export function routeTable(routes: readonly TrpcRoute[] = TRPC_ROUTES): ReadonlyMap<string, TrpcRoute> {
  const table = new Map<string, TrpcRoute>();
  for (const route of routes) {
    if (table.has(route.name)) throw new Error(`Two sidecar routes are named ${route.name}`);
    table.set(route.name, route);
  }
  return table;
}

export { isTrpcPath, serveTrpc, TrpcRouteError, type RouteContext, type TrpcErrorCode, type TrpcRoute } from "./trpc.js";
