import { BUILTIN_NODE_PACKS, type BuiltinNodePack } from "@nodetool-ai/protocol";
import { builtinPackUnavailableReason, isCallable, type BuiltinPackPolicy, type NodeRegistry } from "@nodetool-ai/node-sdk";
import {
  catalogPackIdsForBuiltin,
  importPack,
  NotNodePackError,
  readCatalogNodes,
  readCatalogIndex,
  registerAvailablePacks,
  registerCatalogPack,
  setBundledPackModules
} from "@nodetool-ai/node-catalog";
import { configureFeatures, type FeatureHost, type FeatureDescriptor } from "@nodetool-ai/server-features";
import { z } from "zod";

export interface PackSource {
  readonly explicitSelection?: boolean;
  readonly configuredFeatures?: () => readonly FeatureDescriptor[];
  readonly register: (
    registry: NodeRegistry,
    policy: BuiltinPackPolicy,
    onSkipped?: (pack: BuiltinNodePack, reason: string) => void
  ) => void | Promise<void>;
  readonly setEnabled: (
    registry: NodeRegistry,
    id: string,
    enabled: boolean
  ) => void | Promise<void>;
  readonly unavailableReason: (
    pack: BuiltinNodePack,
    policy: BuiltinPackPolicy
  ) => string | undefined;
  readonly registerProviders: (policy: BuiltinPackPolicy) => void | Promise<void>;
  /** Pack modules compiled into the host, by `importPack` target specifier. */
  readonly modules?: Readonly<Record<string, () => Promise<object>>>;
}

let hostSource: PackSource | undefined;

/** Share the host's source with headless services that create their own registry. */
export function setDefaultPackSource(source: PackSource): void {
  hostSource = source;
  setBundledPackModules(source.modules ?? {});
}

export interface CatalogPackSourceOptions {
  readonly configuredPackIds?: readonly string[];
  readonly registerProviders?: (policy: BuiltinPackPolicy) => void | Promise<void>;
}

/** Standalone servers load resolvable packs. Bundled servers inject their source. */
export function createCatalogPackSource(options: CatalogPackSourceOptions = {}): PackSource {
  const configured = options.configuredPackIds;
  const configuredSet = configured ? new Set(configured) : undefined;
  let features: FeatureHost | undefined;
  let activeFeatures = new Map<string, FeatureDescriptor>();
  const descriptors = (): FeatureDescriptor[] => {
    const nodeTypes = new Map<string, string[]>();
    for (const node of readCatalogNodes()) {
      const types = nodeTypes.get(node.pack) ?? [];
      types.push(node.node_type);
      nodeTypes.set(node.pack, types);
    }
    return readCatalogIndex().packs
      .filter((pack) => pack.kind !== "cli-feature")
      .map((pack) => ({
        id: pack.id,
        apiVersion: 1,
        packageName: pack.npm.name,
        packId: pack.id,
        requires: pack.requires,
        capabilities: [`nodes:${pack.id}`],
        nodeTypes: nodeTypes.get(pack.id) ?? []
      }));
  };
  const missing = new Set<string>();
  const updateMissing = (
    registry: NodeRegistry,
    inspectedPackIds?: ReadonlySet<string>
  ): void => {
    const catalogPacks = new Set<string>();
    const executablePacks = new Set<string>();
    for (const entry of readCatalogNodes()) {
      if (inspectedPackIds && !inspectedPackIds.has(entry.pack)) {
        continue;
      }
      const status = registry.availability(entry.node_type);
      if (status === "catalog") {
        catalogPacks.add(entry.pack);
      } else if (status === "executable") {
        executablePacks.add(entry.pack);
      }
    }
    for (const packId of catalogPacks) {
      if (!executablePacks.has(packId)) {
        missing.add(packId);
      }
    }
    for (const packId of executablePacks) {
      missing.delete(packId);
    }
  };
  return {
    explicitSelection: configured !== undefined,
    configuredFeatures: (): readonly FeatureDescriptor[] => {
      if (!configuredSet) {
        return [];
      }
      return [...configuredSet].flatMap((id) => {
        const descriptor = activeFeatures.get(id);
        return descriptor ? [descriptor] : [];
      });
    },
    register: async (registry, policy, onSkipped): Promise<void> => {
      if (configured && configuredSet) {
        const packs = readCatalogIndex().packs;
        for (const id of configured) {
          const pack = packs.find((entry) => entry.id === id);
          if (pack?.kind === "cli-feature") {
            throw new NotNodePackError(pack.id);
          }
        }
        const catalog = descriptors();
        const nextFeatures = await configureFeatures(configured.map((id) => ({
          id,
          load: async () => {
            const pack = packs.find((entry) => entry.id === id);
            const descriptor = catalog.find((entry) => entry.id === id);
            if (!pack || !descriptor) {
              throw new Error(`Unknown configured node pack: ${id}`);
            }
            const module = await importPack(id);
            const registrar = z.object({ [pack.registrar]: z.custom<(target: NodeRegistry) => void>(isCallable) }).parse(module)[pack.registrar];
            return {
              descriptor,
              activate: (target: NodeRegistry): (() => void) => {
                const registeredBefore = new Set(target.list());
                const added = new Set<string>();
                const captureAdded = (): void => {
                  for (const nodeType of target.list()) {
                    if (!registeredBefore.has(nodeType)) {
                      added.add(nodeType);
                    }
                  }
                };
                const rollback = (): void => {
                  for (const nodeType of added) {
                    target.unregister(nodeType);
                  }
                };
                try {
                  target.registerPackage(id, registrar);
                  captureAdded();
                } catch (error) {
                  captureAdded();
                  rollback();
                  throw error;
                }
                return rollback;
              }
            };
          }
        })), registry, catalog);
        features = nextFeatures;
        activeFeatures = new Map(nextFeatures.features.map((feature) => [feature.id, feature]));
        registry.loadCatalog(readCatalogNodes().filter((node) => !configuredSet.has(node.pack)), packs);
        for (const id of configuredSet) {
          missing.delete(id);
        }
        return;
      }
      for (const pack of BUILTIN_NODE_PACKS) {
        const reason = builtinPackUnavailableReason(pack, policy);
        if (reason) onSkipped?.(pack, reason);
      }
      await registerAvailablePacks(registry, policy);
      updateMissing(registry);
    },
    setEnabled: async (registry, id, enabled): Promise<void> => {
      const ids = new Set(catalogPackIdsForBuiltin(id));
      if (configuredSet && enabled && [...ids].some((packId) => !configuredSet.has(packId))) {
        throw new Error(`Node pack ${id} is not in the administrator configuration`);
      }
      if (enabled) {
        for (const packId of ids) {
          await registerCatalogPack(registry, packId);
        }
        updateMissing(registry, ids);
        if (configuredSet) {
          const catalogDescriptors = features ? undefined : descriptors();
          for (const packId of ids) {
            if (missing.has(packId)) {
              activeFeatures.delete(packId);
              continue;
            }
            const descriptor =
              features?.features.find((feature) => feature.id === packId) ??
              catalogDescriptors?.find((feature) => feature.id === packId);
            if (descriptor) {
              activeFeatures.set(packId, descriptor);
            }
          }
        }
      } else {
        for (const metadata of registry.listMetadata()) {
          const packageId = registry.getNodePackageId(metadata.node_type);
          if (packageId && ids.has(packageId) && (!configuredSet || configuredSet.has(packageId))) {
            registry.unregister(metadata.node_type);
          }
        }
        if (configuredSet) {
          for (const packId of ids) {
            if (configuredSet.has(packId)) {
              activeFeatures.delete(packId);
            }
          }
        }
      }
    },
    unavailableReason: (pack, policy): string | undefined => {
      const packIds = catalogPackIdsForBuiltin(pack.id);
      if (configuredSet) {
        if (packIds.some((id) => !configuredSet.has(id))) {
          return "not in the administrator configuration";
        }
        if (policy.production && pack.id === "transformers-js") {
          return "unavailable in production";
        }
        return packIds.some((id) => missing.has(id)) ? "node pack is not installed" : undefined;
      }
      return (
        builtinPackUnavailableReason(pack, policy) ??
        (packIds.some((id) => missing.has(id)) ? "node pack is not installed" : undefined)
      );
    },
    registerProviders: async (policy): Promise<void> => { await options.registerProviders?.(policy); }
  };
}

/** Retained public name for hosts that request the default source. */
export function loadBundledPackSource(fallback: () => PackSource = createCatalogPackSource): Promise<PackSource> {
  return Promise.resolve(hostSource ?? fallback());
}
