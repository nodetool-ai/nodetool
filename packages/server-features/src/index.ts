export const FEATURE_API_VERSION = 1;

export interface FeatureDescriptor {
  readonly id: string;
  readonly apiVersion: number;
  readonly packageName?: string;
  readonly packId?: string | null;
  readonly requires?: readonly string[];
  readonly capabilities?: readonly string[];
  readonly nodeTypes?: readonly string[];
}

export interface ServerFeature<Host> {
  readonly descriptor: FeatureDescriptor;
  readonly activate: (host: Host) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
}

export interface ConfiguredFeature<Host> {
  readonly id: string;
  readonly load: () => Promise<ServerFeature<Host>>;
}

export class FeatureConfigurationError extends Error {
  override readonly name = "FeatureConfigurationError";
}

export type FeatureFailureCode = "FEATURE_NOT_INSTALLED" | "FEATURE_NOT_CONFIGURED" | "FEATURE_INITIALIZATION_FAILED";

export interface FeatureRecovery {
  readonly featureId: string;
  readonly packId: string | null;
  readonly packageName: string;
  readonly installCommand: string;
  readonly adapterInstallCommand?: string;
  readonly configuration: string;
  readonly restart: string;
  readonly authorizationRequired: true;
}

export function featureRecovery(featureId: string, packageName = "@nodetool-ai/server-feature-packs", packId: string | null = featureId): FeatureRecovery {
  const scoped = featureId === "automation" || featureId === "transformers-js";
  const configuration = featureId === "automation"
    ? 'Import createInstalledPackFeature and isolatedBrowserService from @nodetool-ai/server-feature-packs, import the installed @nodetool-ai/browser module as browser, then configure createInstalledPackFeature({packId:"automation",nodeTypes:["lib.browser.Screenshot"],openBrowser:isolatedBrowserService(browser)}) in the server features option.'
    : featureId === "transformers-js"
      ? 'Import createInstalledPackFeature and localTransformersService from @nodetool-ai/server-feature-packs, import the explicitly installed @huggingface/transformers runtime as transformers, then configure createInstalledPackFeature({packId:"transformers-js",nodeTypes:["transformers.TextGeneration"],openLocalGeneration:localTransformersService(transformers,{small:"/approved/local/model/path"})}) in the server features option. Provision an approved local model and select model ID small in the workflow.'
      : `Explicitly configure feature ${featureId} in the server features option. Installation alone does not activate it.`;
  const recovery: FeatureRecovery = {
    featureId, packId, packageName,
    installCommand: packId === null ? `npm install ${packageName}` : `nodetool packs add ${packId} --yes`,
    configuration,
    restart: "Restart the server with the updated feature configuration, then retry the original workflow.",
    authorizationRequired: true
  };
  if (scoped) { return { ...recovery, adapterInstallCommand: "npm install @nodetool-ai/server-feature-packs" }; }
  return recovery;
}

export class FeatureNotInstalledError extends Error {
  override readonly name = "FeatureNotInstalledError";
  readonly recovery: readonly FeatureRecovery[];

  constructor(
    readonly nodeType: string,
    readonly featureIds: readonly string[],
    readonly code: FeatureFailureCode = "FEATURE_NOT_INSTALLED",
    packages: ReadonlyMap<string, string> = new Map(),
    packIds: ReadonlyMap<string, string | null> = new Map()
  ) {
    const recovery = featureIds.map(id => featureRecovery(id, packages.get(id), packIds.has(id) ? packIds.get(id) : id));
    super(`Node ${nodeType} requires feature ${featureIds.join(", ")}. ${recovery.map(item => `Authorize installation using ${item.installCommand}.${item.adapterInstallCommand ? ` Then explicitly run ${item.adapterInstallCommand}.` : ""} ${item.configuration} ${item.restart}`).join(" ")}`);
    this.recovery = recovery;
  }
}

export class FeatureInitializationError extends FeatureConfigurationError {
  readonly code = "FEATURE_INITIALIZATION_FAILED";
  readonly featureIds: readonly string[];
  readonly recovery: readonly FeatureRecovery[];
  constructor(featureId: string, message: string, cause: unknown, descriptor?: FeatureDescriptor) {
    const recovery = featureRecovery(featureId, descriptor?.packageName, descriptor?.packId);
    super(`${message}. ${recovery.configuration} ${recovery.restart}`, {cause});
    this.featureIds = [featureId];
    this.recovery = [recovery];
  }
}

export interface FeatureHost {
  readonly features: readonly FeatureDescriptor[];
  readonly capabilities: readonly string[];
  readonly requireNode: (nodeType: string) => void;
  readonly close: () => Promise<void>;
}

function isPlainObject<T>(value: T): value is NonNullable<T> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString<T>(value: T): value is T & string {
  return typeof value === "string";
}

function isCallable<Args extends readonly never[], Return>(
  value: ((...args: Args) => Return) | void
): value is (...args: Args) => Return {
  return typeof value === "function";
}

function checkDescriptor(descriptor: FeatureDescriptor, expectedId?: string): void {
  if (!isPlainObject(descriptor)) {
    throw new FeatureConfigurationError(
      expectedId ? `Feature ${expectedId} loaded an invalid descriptor` : "Feature descriptor must be an object"
    );
  }
  if (!isString(descriptor.id) || descriptor.id.length === 0) {
    throw new FeatureConfigurationError(
      expectedId
        ? `Feature ${expectedId} loaded descriptor ${String(descriptor.id)}`
        : `Feature ${String(descriptor.id)} requires unsupported API ${String(descriptor.apiVersion)}`
    );
  }
  if (descriptor.apiVersion !== FEATURE_API_VERSION) {
    throw new FeatureConfigurationError(`Feature ${descriptor.id} requires unsupported API ${String(descriptor.apiVersion)}`);
  }
  if (descriptor.packageName !== undefined && (!isString(descriptor.packageName) || descriptor.packageName.length === 0)) {
    throw new FeatureConfigurationError(`Feature ${descriptor.id} contains an invalid packageName`);
  }
  if (descriptor.packId !== undefined && descriptor.packId !== null && (!isString(descriptor.packId) || descriptor.packId.length === 0)) {
    throw new FeatureConfigurationError(`Feature ${descriptor.id} contains an invalid packId`);
  }
  for (const values of [descriptor.requires, descriptor.capabilities, descriptor.nodeTypes]) {
    if (values === undefined) {
      continue;
    }
    if (!Array.isArray(values)) {
      throw new FeatureConfigurationError(`Feature ${descriptor.id} contains invalid declarations`);
    }
    if (values.some((value) => !isString(value) || value.length === 0) || new Set(values).size !== values.length) {
      throw new FeatureConfigurationError(`Feature ${descriptor.id} contains empty or duplicate declarations`);
    }
  }
}

function snapshot(descriptor: FeatureDescriptor): FeatureDescriptor {
  return Object.freeze({
    id: descriptor.id,
    apiVersion: descriptor.apiVersion,
    packageName: descriptor.packageName,
    packId: descriptor.packId,
    requires: Object.freeze([...(descriptor.requires ?? [])]),
    capabilities: Object.freeze([...(descriptor.capabilities ?? [])]),
    nodeTypes: Object.freeze([...(descriptor.nodeTypes ?? [])])
  });
}

/** Load only administrator-configured features, then activate prerequisites first. */
export async function configureFeatures<Host>(
  configured: readonly ConfiguredFeature<Host>[],
  host: Host,
  catalog: readonly FeatureDescriptor[] = []
): Promise<FeatureHost> {
  const catalogDescriptors = new Map<string, FeatureDescriptor>();
  const nodeOwners = new Map<string, string>();
  const installedNodes = new Set<string>();
  for (const descriptor of catalog) {
    checkDescriptor(descriptor);
    if (catalogDescriptors.has(descriptor.id)) {
      throw new FeatureConfigurationError(`Feature ${descriptor.id} appears more than once in the catalog`);
    }
    catalogDescriptors.set(descriptor.id, descriptor);
    for (const nodeType of descriptor.nodeTypes ?? []) {
      const owner = nodeOwners.get(nodeType);
      if (owner !== undefined) {
        throw new FeatureConfigurationError(`Node ${nodeType} is declared by both ${owner} and ${descriptor.id}`);
      }
      nodeOwners.set(nodeType, descriptor.id);
    }
  }
  const configuredIds = new Set<string>();
  for (const entry of configured) {
    if (!isPlainObject(entry) || !isString(entry.id) || entry.id.length === 0) {
      throw new FeatureConfigurationError("Configured feature entry must have a non-empty id");
    }
    if (configuredIds.has(entry.id)) {
      throw new FeatureConfigurationError(`Feature ${entry.id} is configured more than once`);
    }
    if (!isCallable(entry.load)) {
      throw new FeatureConfigurationError(`Configured feature ${entry.id} is missing a load function`);
    }
    configuredIds.add(entry.id);
  }
  const modules = new Map<string, ServerFeature<Host>>();
  const descriptors = new Map<string, FeatureDescriptor>();
  for (const entry of configured) {
    let feature: ServerFeature<Host>;
    try {
      feature = await entry.load();
    } catch (cause) {
      throw new FeatureInitializationError(entry.id, `Loading configured feature ${entry.id} failed`, cause, catalogDescriptors.get(entry.id));
    }
    if (!isPlainObject(feature)) {
      throw new FeatureConfigurationError(`Feature ${entry.id} loader did not return a feature object`);
    }
    checkDescriptor(feature.descriptor, entry.id);
    if (feature.descriptor.id !== entry.id) {
      throw new FeatureConfigurationError(`Feature ${entry.id} loaded descriptor ${feature.descriptor.id}`);
    }
    if (!isCallable(feature.activate)) {
      throw new FeatureConfigurationError(`Feature ${entry.id} is missing an activate function`);
    }
    modules.set(entry.id, feature);
    const catalogDescriptor = catalogDescriptors.get(entry.id);
    descriptors.set(entry.id, snapshot({
      id: feature.descriptor.id,
      apiVersion: feature.descriptor.apiVersion,
      packageName: feature.descriptor.packageName ?? catalogDescriptor?.packageName,
      packId: feature.descriptor.packId !== undefined ? feature.descriptor.packId : catalogDescriptor?.packId,
      requires: feature.descriptor.requires,
      capabilities: feature.descriptor.capabilities,
      nodeTypes: feature.descriptor.nodeTypes
    }));
  }
  const remaining = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const ordered: string[] = [];
  for (const descriptor of descriptors.values()) {
    const dependencies = descriptor.requires ?? [];
    remaining.set(descriptor.id, dependencies.length);
    if (dependencies.length === 0) {
      ordered.push(descriptor.id);
    }
    for (const dependency of dependencies) {
      if (!descriptors.has(dependency)) {
        throw new FeatureConfigurationError(`Required feature ${dependency} is not configured`);
      }
      const entries = dependents.get(dependency) ?? [];
      entries.push(descriptor.id);
      dependents.set(dependency, entries);
    }
  }
  for (let index = 0; index < ordered.length; index++) {
    const id = ordered[index];
    if (id === undefined) {
      throw new Error("Missing feature in activation order");
    }
    for (const dependent of dependents.get(id) ?? []) {
      const count = (remaining.get(dependent) ?? 0) - 1;
      remaining.set(dependent, count);
      if (count === 0) {
        ordered.push(dependent);
      }
    }
  }
  if (ordered.length !== descriptors.size) {
    throw new FeatureConfigurationError("Feature prerequisites contain a cycle");
  }
  for (const descriptor of descriptors.values()) {
    for (const nodeType of descriptor.nodeTypes ?? []) {
      const owner = nodeOwners.get(nodeType);
      if (owner !== undefined && owner !== descriptor.id) {
        throw new FeatureConfigurationError(`Node ${nodeType} is declared by both ${owner} and ${descriptor.id}`);
      }
      nodeOwners.set(nodeType, descriptor.id);
      installedNodes.add(nodeType);
    }
  }
  const cleanup: Array<() => void | Promise<void>> = [];
  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (!closePromise) {
      closePromise = (async (): Promise<void> => {
        const errors: unknown[] = [];
        while (cleanup.length > 0) {
          try {
            await cleanup.pop()?.();
          } catch (error) {
            errors.push(error);
          }
        }
        if (errors.length > 0) {
          throw new AggregateError(errors, "Closing server features failed");
        }
      })();
    }
    return closePromise;
  };
  for (const id of ordered) {
    try {
      const dispose = await modules.get(id)?.activate(host);
      if (isCallable(dispose)) {
        cleanup.push(dispose);
      } else if (dispose !== undefined) {
        throw new FeatureConfigurationError(`Feature ${id} returned a non-function disposer`);
      }
    } catch (cause) {
      try {
        await close();
      } catch (cleanupError) {
        throw new FeatureInitializationError(id, `Activating configured feature ${id} failed`,
          new AggregateError([cause, cleanupError], "Feature activation and rollback failed"), descriptors.get(id));
      }
      if (cause instanceof FeatureNotInstalledError) { throw cause; }
      throw new FeatureInitializationError(id, `Activating configured feature ${id} failed`, cause, descriptors.get(id));
    }
  }
  const features = Object.freeze([...descriptors.values()]);
  const recoveryDescriptors = [...catalogDescriptors.values(), ...features];
  const recoveryPackages = new Map(recoveryDescriptors.flatMap(entry => entry.packageName ? [[entry.id, entry.packageName] as const] : []));
  const recoveryPackIds = new Map(recoveryDescriptors.flatMap(entry => entry.packId !== undefined ? [[entry.id, entry.packId] as const] : []));
  return {
    features,
    capabilities: Object.freeze([...new Set(features.flatMap((descriptor) => descriptor.capabilities ?? []))].sort()),
    requireNode: (nodeType): void => {
      if (installedNodes.has(nodeType)) {
        return;
      }
      const owner = nodeOwners.get(nodeType);
      if (owner) {
        throw new FeatureNotInstalledError(nodeType, [owner], descriptors.has(owner) ? "FEATURE_NOT_CONFIGURED" : "FEATURE_NOT_INSTALLED", recoveryPackages, recoveryPackIds);
      }
      throw new Error(`Unknown node type ${nodeType}`);
    },
    close
  };
}
