/**
 * The route table of the sidecar's HTTP features: each tRPC procedure of the
 * full server that the sidecar serves (rule R5). Optional feature groups
 * (`comfy.*`, `runtimes.*`/`packs.*`) load lazily on first request so esbuild
 * keeps their SDKs and installers out of the startup chunk.
 */
import { modelRoutes } from "./models.js";
import { TrpcRouteError, type TrpcRoute } from "./trpc.js";

function lazyRoutes(
  specs: readonly Pick<TrpcRoute, "name" | "kind">[],
  load: () => Promise<readonly TrpcRoute[]>
): readonly TrpcRoute[] {
  let loaded: Promise<ReadonlyMap<string, TrpcRoute>> | null = null;
  const resolveTable = (): Promise<ReadonlyMap<string, TrpcRoute>> => {
    loaded ??= load().then((routes) => {
      const map = new Map<string, TrpcRoute>();
      for (const route of routes) map.set(route.name, route);
      return map;
    });
    return loaded;
  };
  return specs.map(({ name, kind }) => ({
    name,
    kind,
    async handle(input, context) {
      const table = await resolveTable();
      const route = table.get(name);
      if (!route) throw new Error(`Lazy sidecar route ${name} was not registered`);
      return route.handle(input, context);
    }
  }));
}

const lazyComfyRoutes = lazyRoutes(
  [
    { name: "comfy.nodes", kind: "query" },
    { name: "comfy.serverStatus", kind: "query" },
    { name: "comfy.importGraph", kind: "mutation" }
  ],
  () => import("./comfy.js").then((m) => m.comfyRoutes)
);

const RUNTIME_ROUTE_SPECS: readonly Pick<TrpcRoute, "name" | "kind">[] = [
  { name: "runtimes.list", kind: "query" },
  { name: "runtimes.install", kind: "mutation" },
  { name: "runtimes.remove", kind: "mutation" },
  { name: "runtimes.job", kind: "query" },
  { name: "runtimes.cancel", kind: "mutation" },
  { name: "packs.runtimeStatuses", kind: "query" },
  { name: "packs.listBuiltins", kind: "query" },
  { name: "packs.setBuiltinEnabled", kind: "mutation" }
];

const lazyRuntimeRoutes = lazyRoutes(
  RUNTIME_ROUTE_SPECS,
  () => import("./runtimes.js").then((m) => m.runtimeRoutes)
);

export const TRPC_ROUTES: readonly TrpcRoute[] = [...modelRoutes, ...lazyComfyRoutes, ...lazyRuntimeRoutes];

/** The routes by name. Two routes with one name are a programming error. */
export function routeTable(routes: readonly TrpcRoute[] = TRPC_ROUTES): ReadonlyMap<string, TrpcRoute> {
  const table = new Map<string, TrpcRoute>();
  for (const route of routes) {
    if (table.has(route.name)) throw new Error(`Two sidecar routes are named ${route.name}`);
    table.set(route.name, route);
  }
  return table;
}

export interface ManagedRuntimeRouteGroup {
  readonly routes: readonly TrpcRoute[];
  cancel(): void;
}

export interface SidecarRouteSet {
  readonly routes: ReadonlyMap<string, TrpcRoute>;
  /** Cancel any active background jobs owned by lazily loaded route groups. */
  close(): Promise<void>;
}

/**
 * Build a per-sidecar route table whose lazily loaded runtime job manager
 * can be cancelled cleanly on shutdown without loading runtime-install eagerly.
 */
export function createSidecarRoutes(
  loadRuntimeGroup: () => Promise<ManagedRuntimeRouteGroup> = () =>
    import("./runtimes.js").then((m) => m.createManagedRuntimeRoutes())
): SidecarRouteSet {
  let closed = false;
  let loaded: Promise<{ table: ReadonlyMap<string, TrpcRoute>; cancel(): void }> | null = null;

  const resolveRuntimeGroup = (): Promise<{ table: ReadonlyMap<string, TrpcRoute>; cancel(): void }> => {
    loaded ??= loadRuntimeGroup().then((group) => {
      const table = new Map<string, TrpcRoute>();
      for (const route of group.routes) table.set(route.name, route);
      return { table, cancel: group.cancel };
    });
    return loaded;
  };

  const runtimeRoutes: readonly TrpcRoute[] = RUNTIME_ROUTE_SPECS.map(({ name, kind }) => ({
    name,
    kind,
    async handle(input, context) {
      if (closed) {
        throw new TrpcRouteError("SERVICE_UNAVAILABLE", "The sidecar is stopping.");
      }
      const group = await resolveRuntimeGroup();
      if (closed) {
        throw new TrpcRouteError("SERVICE_UNAVAILABLE", "The sidecar is stopping.");
      }
      const route = group.table.get(name);
      if (!route) throw new Error(`Lazy sidecar route ${name} was not registered`);
      return route.handle(input, context);
    }
  }));

  return {
    routes: routeTable([...modelRoutes, ...lazyComfyRoutes, ...runtimeRoutes]),
    close: async (): Promise<void> => {
      closed = true;
      if (!loaded) return;
      const group = await loaded.catch(() => null);
      group?.cancel();
    }
  };
}

export { isTrpcPath, serveTrpc, TrpcRouteError, type RouteContext, type TrpcErrorCode, type TrpcRoute } from "./trpc.js";
