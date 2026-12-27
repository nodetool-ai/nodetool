import type {
  GraphData,
  HydratedGraphData,
  NodeDescriptor,
  Platform
} from "@nodetool-ai/protocol";
import { supportsPlatform } from "@nodetool-ai/protocol";
import { mergeDerivedSlots } from "@nodetool-ai/kernel";
import type { NodeExecutor, ResolvedNodeType } from "@nodetool-ai/kernel";
import type { NodeClass } from "./base-node.js";
import { hasStreamingOutput } from "./base-node.js";
import type {
  NodeMetadata,
  PythonMetadataLoadOptions,
  PythonMetadataLoadResult
} from "./metadata.js";
import { loadPythonPackageMetadata } from "./metadata.js";
import { getNodeMetadata } from "./node-metadata.js";
import { validateNodeProperties, type NodePropertyValidationIssue } from "./validation.js";
import type { ScoredNode, ScoreOptions } from "./search.js";
import { NodeSearchIndex } from "./search.js";

export interface NodeRegistryOptions {
  metadataByType?: Map<string, NodeMetadata>;
  strictMetadata?: boolean;
}

export type NodeMetadataSource =
  | "typescript"
  | "python-package"
  | "python-bridge"
  | "loaded-metadata"
  | "catalog";

export type NodeAvailability = "executable" | "catalog" | "python" | "unknown";

export type { NodeCatalogEntry } from "@nodetool-ai/pack-core/metadata";
import type { NodeCatalogEntry } from "@nodetool-ai/pack-core/metadata";

export interface NodeCatalogPackMetadata {
  readonly id: string;
  readonly installBytes: number;
  readonly installCommand?: string | null;
}

export interface RegisterNodeOptions {
  metadata?: NodeMetadata;
  source?: NodeMetadataSource;
  packageId?: string;
}

export interface LoadMetadataOptions {
  source?: NodeMetadataSource;
  packageId?: string;
}

export interface RegistryGraphResolverOptions {
  loadNamespace?: (
    namespace: string,
    registry: NodeRegistry
  ) => Promise<void> | void;
}

export class NodeRegistry {
  private _classes = new Map<string, NodeClass>();
  private _catalogEntries = new Map<string, NodeCatalogEntry>();
  private _catalogPacks = new Map<string, NodeCatalogPackMetadata>();
  private _loadedMetadataByType = new Map<string, NodeMetadata>();
  private _registeredMetadataByType = new Map<string, NodeMetadata>();
  private _loadedMetadataSourceByType = new Map<string, NodeMetadataSource>();
  private _registeredMetadataSourceByType = new Map<
    string,
    NodeMetadataSource
  >();
  private _loadedPackageIdByType = new Map<string, string>();
  private _registeredPackageIdByType = new Map<string, string>();
  private _activePackageId: string | undefined;
  private _strictMetadata: boolean;
  private _revision = 0;

  // Memoized derived views of the metadata maps above. Both are O(n) to build,
  // and `listMetadata`/`searchMetadata` are called many times per graph build
  // (the planner searches the same registry 5–10× per attempt). They are
  // rebuilt lazily and invalidated by every mutation (`register`, `unregister`,
  // `clear`, `loadMetadata`, `loadPythonMetadata`).
  private _mergedMetadataCache: NodeMetadata[] | null = null;
  private _searchIndexCache: NodeSearchIndex | null = null;

  constructor(options: NodeRegistryOptions = {}) {
    // Stryker disable next-line LogicalOperator,BooleanLiteral: _strictMetadata only gated the (unreachable) strict-throw branch, so its value has no observable effect — the default is inert (equivalent).
    this._strictMetadata = options.strictMetadata ?? false;
    if (options.metadataByType) {
      for (const [nodeType, metadata] of options.metadataByType.entries()) {
        this._loadedMetadataByType.set(nodeType, metadata);
        this._loadedMetadataSourceByType.set(nodeType, "loaded-metadata");
      }
    }
  }

  register(nodeClass: NodeClass, options: RegisterNodeOptions = {}): void {
    if (!nodeClass.nodeType) {
      throw new Error(
        `Cannot register node class without nodeType: ${nodeClass.name}`
      );
    }
    // Last write wins (needed for hot reload), but warn so accidental node
    // type collisions between packages don't go unnoticed.
    const existing = this._classes.get(nodeClass.nodeType);
    if (existing && existing !== nodeClass) {
      console.warn(
        // Stryker disable next-line StringLiteral: operator diagnostic text only.
        `[NodeRegistry] Replacing existing registration for node type: ${nodeClass.nodeType}`
      );
    }
    // TS class definitions are the source of truth for TS nodes.
    // Python metadata is NOT merged — it is only used for Python-only
    // node packs (huggingface, mlx, etc.) that have no TS class.
    const metadata = options.metadata ?? getNodeMetadata(nodeClass);

    // Stryker disable ConditionalExpression,BlockStatement,StringLiteral: getNodeMetadata always returns a populated object for a valid class, so `metadata` is always truthy and the strict-mode else branch is unreachable dead defensive code.
    if (metadata) {
      this._registeredMetadataByType.set(nodeClass.nodeType, metadata);
      this._registeredMetadataSourceByType.set(
        nodeClass.nodeType,
        options.source ?? "typescript"
      );
      const packageId = options.packageId ?? this._activePackageId;
      if (packageId?.trim()) {
        this._registeredPackageIdByType.set(
          nodeClass.nodeType,
          packageId.trim()
        );
      } else {
        this._registeredPackageIdByType.delete(nodeClass.nodeType);
      }
    } else if (this._strictMetadata) {
      throw new Error(
        `Missing resolved metadata for node type: ${nodeClass.nodeType}`
      );
    }
    // Stryker restore ConditionalExpression,BlockStatement,StringLiteral
    this._classes.set(nodeClass.nodeType, nodeClass);
    this.invalidateMetadataCaches();
  }

  /**
   * Drop the memoized metadata array and search index. Called by every
   * mutation so the next read rebuilds from the current maps.
   */
  private invalidateMetadataCaches(): void {
    this._mergedMetadataCache = null;
    this._searchIndexCache = null;
    this._revision++;
  }

  /**
   * Attribute synchronous registrar calls to an explicit package identity.
   * Package registration functions are synchronous by contract.
   */
  registerPackage(
    packageId: string,
    registrar: (registry: NodeRegistry) => void
  ): void {
    const previous = this._activePackageId;
    this._activePackageId = packageId.trim() || undefined;
    try {
      registrar(this);
    } finally {
      this._activePackageId = previous;
    }
  }

  /** Monotonic metadata revision used to invalidate derived contract caches. */
  get revision(): number {
    return this._revision;
  }

  /**
   * Merged metadata for every node (loaded Python metadata first, registered TS
   * metadata last so a TS class wins on a node_type collision). Built once and
   * memoized; callers that mutate the result must copy it first.
   */
  private mergedMetadata(): NodeMetadata[] {
    if (this._mergedMetadataCache === null) {
      const merged = new Map<string, NodeMetadata>();
      for (const [nodeType, metadata] of this._loadedMetadataByType.entries()) {
        merged.set(nodeType, metadata);
      }
      for (const [
        nodeType,
        metadata
      ] of this._registeredMetadataByType.entries()) {
        merged.set(nodeType, metadata);
      }
      this._mergedMetadataCache = [...merged.values()];
    }
    return this._mergedMetadataCache;
  }

  /**
   * Validate a node descriptor against executable or catalog @prop metadata.
   *
   * Returns an empty array when:
   *   - neither an executable class nor catalog schema is known, or
   *   - all required/model fields are populated.
   */
  validateNode(
    descriptor: NodeDescriptor,
    connectedHandles?: ReadonlySet<string> | ReadonlyArray<string>
  ): NodePropertyValidationIssue[] {
    const NodeClass = this._classes.get(descriptor.type);
    const properties = descriptor.properties ?? {};
    if (!NodeClass) {
      const entry = this.catalogEntry(descriptor.type);
      if (!entry) {
        return [];
      }
      let dynamicValues = descriptor.dynamic_properties;
      if (descriptor.dynamic_inputs && !dynamicValues) {
        const declaredNames = new Set(entry.declared.map((property) => property.name));
        dynamicValues = Object.fromEntries(
          Object.keys(descriptor.dynamic_inputs)
            .filter(
              (name) => !declaredNames.has(name) && Object.hasOwn(properties, name)
            )
            .map((name) => [name, properties[name]])
        );
      }
      return validateNodeProperties(entry.declared, properties, {
        connectedHandles,
        nodeId: descriptor.id,
        nodeType: descriptor.type,
        dynamicSlots: descriptor.dynamic_inputs,
        dynamicValues
      });
    }
    return NodeClass.validateProperties(properties, {
      connectedHandles,
      nodeId: descriptor.id,
      dynamicSlots: descriptor.dynamic_inputs,
      dynamicValues: descriptor.dynamic_properties
    });
  }

  /**
   * Create a validator function compatible with WorkflowRunnerOptions.validateNode.
   * Bound to this registry, so the runner can call it without holding a
   * reference to the registry itself.
   */
  createNodeValidator(): (
    descriptor: NodeDescriptor,
    connectedHandles: ReadonlySet<string>
  ) => NodePropertyValidationIssue[] {
    return (descriptor, connectedHandles) =>
      this.validateNode(descriptor, connectedHandles);
  }

  /**
   * Return a new NodeRegistry containing only the node classes that declare
   * support for `target`. Loaded (Python) metadata is copied across when the
   * matching class is included.
   *
   * Used at bundle / deployment time to construct a registry tailored to the
   * active platform — the workflow runner then naturally fails on any graph
   * referencing an unsupported node type.
   */
  forPlatform(target: Platform): NodeRegistry {
    // Stryker disable next-line ObjectLiteral: _strictMetadata only gated the unreachable strict-throw, so propagating it (vs {}) has no observable effect (equivalent).
    const filtered = new NodeRegistry({
      strictMetadata: this._strictMetadata
    });
    for (const [nodeType, nodeClass] of this._classes) {
      if (!supportsPlatform(nodeClass.platforms, target)) continue;
      const metadata = this._registeredMetadataByType.get(nodeType);
      const source =
        this._registeredMetadataSourceByType.get(nodeType) ?? "typescript";
      const packageId = this._registeredPackageIdByType.get(nodeType);
      const registration: RegisterNodeOptions = { source };
      if (metadata) {
        registration.metadata = metadata;
      }
      if (packageId) {
        registration.packageId = packageId;
      }
      filtered.register(nodeClass, registration);
      const loaded = this._loadedMetadataByType.get(nodeType);
      // Stryker disable next-line ConditionalExpression: every kept node is re-registered with derived metadata above (which getMetadata returns first), so copying the loaded entry is unobservable (equivalent).
      if (loaded) {
        filtered._loadedMetadataByType.set(nodeType, loaded);
        filtered._loadedMetadataSourceByType.set(
          nodeType,
          this._loadedMetadataSourceByType.get(nodeType) ?? "loaded-metadata"
        );
        const loadedPackageId = this._loadedPackageIdByType.get(nodeType);
        if (loadedPackageId) {
          filtered._loadedPackageIdByType.set(nodeType, loadedPackageId);
        }
      }
    }
    filtered.loadCatalog(
      [...this._catalogEntries.values()].filter((entry) => supportsPlatform(entry.metadata.platforms, target)),
      this._catalogPacks.values()
    );
    return filtered;
  }

  /**
   * Validator that rejects nodes not supporting `target`. Compose with
   * {@link createNodeValidator} when enforcing platform constraints in a
   * registry that contains nodes for multiple platforms.
   */
  createPlatformValidator(
    target: Platform
  ): (
    descriptor: NodeDescriptor,
    connectedHandles: ReadonlySet<string>
  ) => NodePropertyValidationIssue[] {
    return (descriptor) => {
      const nodeClass = this._classes.get(descriptor.type);
      const platforms =
        nodeClass?.platforms ??
        this.resolveMetadata(descriptor.type)?.platforms;
      if (supportsPlatform(platforms, target)) return [];
      const supported =
        platforms && platforms.length > 0 ? platforms.join(", ") : "node";
      return [
        {
          nodeId: descriptor.id,
          nodeType: descriptor.type,
          property: "*",
          code: "unsupported_platform",
          message: `Node ${descriptor.type} is not supported on platform '${target}' (supports: ${supported})`
        }
      ];
    };
  }

  resolve(descriptor: NodeDescriptor): NodeExecutor {
    const NodeClass = this._classes.get(descriptor.type);
    if (!NodeClass) {
      throw new Error(`Unknown node type: ${descriptor.type}`);
    }
    const properties = descriptor.dynamic_properties
      ? { ...(descriptor.properties ?? {}), ...descriptor.dynamic_properties }
      : (descriptor.properties ?? {});
    // Slot declarations must be visible to `assign()` before it stores the
    // dynamic values, so they can be coerced against their declared type.
    // Place `_dynamic_inputs` last so a stale entry in `properties` or
    // `dynamic_properties` cannot override `descriptor.dynamic_inputs`.
    const instance = new NodeClass(
      descriptor.dynamic_inputs
        ? { ...properties, _dynamic_inputs: descriptor.dynamic_inputs }
        : properties
    );
    instance.__node_id = descriptor.id;
    instance.__node_name = descriptor.name ?? descriptor.type;
    // Stryker disable next-line ConditionalExpression: forcing this true assigns _dynamic_outputs = undefined, which reads back identically to leaving it unset (equivalent).
    if (descriptor.dynamic_outputs) {
      Reflect.set(instance, "_dynamic_outputs", descriptor.dynamic_outputs);
    }
    if (descriptor.dynamic_inputs) {
      Reflect.set(instance, "_dynamic_inputs", descriptor.dynamic_inputs);
    }
    return instance.toExecutor();
  }

  getClass(nodeType: string): NodeClass | undefined {
    return this._classes.get(nodeType);
  }

  has(nodeType: string): boolean {
    return this._classes.has(nodeType);
  }

  availability(nodeType: string): NodeAvailability {
    if (this.has(nodeType)) {
      return "executable";
    }
    const source = this._loadedMetadataSourceByType.get(nodeType);
    if (source === "catalog") {
      return "catalog";
    }
    if (source === "python-package" || source === "python-bridge") {
      return "python";
    }
    return "unknown";
  }

  catalogEntry(nodeType: string): NodeCatalogEntry | undefined {
    return this._catalogEntries.get(nodeType);
  }

  catalogPack(nodeType: string): NodeCatalogPackMetadata | undefined {
    const entry = this.catalogEntry(nodeType);
    return entry ? this._catalogPacks.get(entry.pack) : undefined;
  }

  loadCatalog(
    entries: Iterable<NodeCatalogEntry>,
    packs: Iterable<NodeCatalogPackMetadata> = []
  ): void {
    for (const pack of packs) {
      this._catalogPacks.set(pack.id, pack);
    }
    for (const entry of entries) {
      this._catalogEntries.set(entry.node_type, entry);
      this._loadedMetadataByType.set(entry.node_type, entry.metadata);
      this._loadedMetadataSourceByType.set(entry.node_type, "catalog");
      this._loadedPackageIdByType.set(entry.node_type, entry.pack);
    }
    this.invalidateMetadataCaches();
  }


  list(): string[] {
    return [...this._classes.keys()];
  }

  getMetadata(nodeType: string): NodeMetadata | undefined {
    return (
      this._registeredMetadataByType.get(nodeType) ??
      this._loadedMetadataByType.get(nodeType)
    );
  }

  getMetadataSource(nodeType: string): NodeMetadataSource | undefined {
    return (
      this._registeredMetadataSourceByType.get(nodeType) ??
      this._loadedMetadataSourceByType.get(nodeType)
    );
  }

  /**
   * Exact package identity recorded by the loader or registrar for this node.
   * Undefined means package provenance is not authoritative.
   */
  getNodePackageId(nodeType: string): string | undefined {
    if (this._registeredMetadataByType.has(nodeType)) {
      return this._registeredPackageIdByType.get(nodeType);
    }
    return this._loadedPackageIdByType.get(nodeType);
  }

  /** Exact package identities represented by the current registry. */
  listNodePackageIds(): string[] {
    const ids = new Set<string>();
    for (const nodeType of this._registeredMetadataByType.keys()) {
      const id = this._registeredPackageIdByType.get(nodeType);
      if (id) ids.add(id);
    }
    for (const nodeType of this._loadedMetadataByType.keys()) {
      if (this._registeredMetadataByType.has(nodeType)) continue;
      const id = this._loadedPackageIdByType.get(nodeType);
      if (id) ids.add(id);
    }
    return [...ids].sort();
  }

  resolveMetadata(nodeType: string): NodeMetadata | undefined {
    const exact = this.getMetadata(nodeType);
    if (exact) return exact;
    if (nodeType.endsWith("Node")) {
      return this.getMetadata(nodeType.slice(0, -4));
    }
    return undefined;
  }

  listMetadata(): NodeMetadata[] {
    // Fresh copy each call: some callers (http-api, tRPC nodes router) sort the
    // result in place, which must not reorder the shared cache.
    return [...this.mergedMetadata()];
  }

  /**
   * Rank registered nodes against `terms` using a memoized search index.
   *
   * Equivalent to `rankNodeMetadata(this.listMetadata(), terms, options)` but
   * reuses a precomputed index across calls — the planner's inner loop. The
   * index is invalidated whenever the registry changes.
   */
  searchMetadata(
    terms: readonly string[],
    options: ScoreOptions = {}
  ): ScoredNode[] {
    if (this._searchIndexCache === null) {
      this._searchIndexCache = new NodeSearchIndex(this.mergedMetadata());
    }
    return this._searchIndexCache.rank(terms, options);
  }

  listRegisteredNodeTypesWithoutMetadata(): string[] {
    // Stryker disable next-line ArrowFunction,ConditionalExpression: register() always stores derived metadata, so getMetadata is never undefined for a registered type — this filter always yields [] regardless of the predicate (equivalent).
    return this.list().filter(
      (nodeType) => this.getMetadata(nodeType) === undefined
    );
  }

  /** Add or replace metadata for a node type (e.g. from Python bridge). */
  loadMetadata(
    nodeType: string,
    metadata: NodeMetadata,
    options: LoadMetadataOptions = {}
  ): void {
    this._catalogEntries.delete(nodeType);
    this._loadedMetadataByType.set(nodeType, metadata);
    this._loadedMetadataSourceByType.set(
      nodeType,
      options.source ?? "loaded-metadata"
    );
    if (options.packageId?.trim()) {
      this._loadedPackageIdByType.set(nodeType, options.packageId.trim());
    } else {
      this._loadedPackageIdByType.delete(nodeType);
    }
    this.invalidateMetadataCaches();
  }

  loadPythonMetadata(
    options: PythonMetadataLoadOptions = {}
  ): PythonMetadataLoadResult {
    const loaded = loadPythonPackageMetadata(options);
    const packageIdByType = new Map<string, string>();
    for (const pkg of loaded.packages) {
      for (const node of pkg.nodes ?? []) {
        if (node?.node_type) packageIdByType.set(node.node_type, pkg.name);
      }
    }
    for (const [nodeType, metadata] of loaded.nodesByType.entries()) {
      this._catalogEntries.delete(nodeType);
      this._loadedMetadataByType.set(nodeType, metadata);
      this._loadedMetadataSourceByType.set(nodeType, "python-package");
      const packageId = packageIdByType.get(nodeType);
      if (packageId) {
        this._loadedPackageIdByType.set(nodeType, packageId);
      } else {
        this._loadedPackageIdByType.delete(nodeType);
      }
    }
    this.invalidateMetadataCaches();
    return loaded;
  }

  /**
   * Remove a node type from the registry.
   * Returns true if the node type was present and removed.
   */
  unregister(nodeType: string): boolean {
    const hadClass = this._classes.delete(nodeType);
    this._catalogEntries.delete(nodeType);
    this._loadedMetadataByType.delete(nodeType);
    this._registeredMetadataByType.delete(nodeType);
    this._loadedMetadataSourceByType.delete(nodeType);
    this._registeredMetadataSourceByType.delete(nodeType);
    this._loadedPackageIdByType.delete(nodeType);
    this._registeredPackageIdByType.delete(nodeType);
    this.invalidateMetadataCaches();
    return hadClass;
  }

  clear(): void {
    this._classes.clear();
    this._catalogEntries.clear();
    this._catalogPacks.clear();
    this._loadedMetadataByType.clear();
    this._registeredMetadataByType.clear();
    this._loadedMetadataSourceByType.clear();
    this._registeredMetadataSourceByType.clear();
    this._loadedPackageIdByType.clear();
    this._registeredPackageIdByType.clear();
    this.invalidateMetadataCaches();
  }

  static readonly global = new NodeRegistry();
}

export function register(nodeClass: NodeClass): void {
  NodeRegistry.global.register(nodeClass);
}

function typeMetadataToString(
  typeMeta:
    | NodeMetadata["properties"][number]["type"]
    | NodeMetadata["outputs"][number]["type"]
): string {
  // Stryker disable next-line MethodExpression: .filter(Boolean) only drops empty renderings, which valid type metadata never produces (equivalent).
  const args = (typeMeta.type_args ?? [])
    .map(typeMetadataToString)
    .filter(Boolean);
  return args.length > 0
    ? `${typeMeta.type}[${args.join(", ")}]`
    : typeMeta.type;
}

/**
 * Stamp streaming/control flags from the registry onto graph descriptors.
 * Graphs arriving from a client carry only `type` and `properties`, and the
 * kernel actor trusts `node.is_streaming_input` to pick run() over a one-shot
 * process() — without this every streaming node "completes" instantly with
 * empty outputs. The full-fat equivalent (which also resolves property/output
 * types and drops unknown node types) is `Graph.loadFromDict` with
 * `createGraphNodeTypeResolver`; this is the lightweight synchronous version
 * for runners that only need correct execution semantics.
 *
 * Flags are resolved from the node's registered TS class when present, else
 * from its loaded metadata (Python nodes have no TS class — they live only as
 * metadata loaded from the worker's `package_metadata`, so `getClass` returns
 * undefined and we must consult `resolveMetadata` or a streaming Python node
 * read from a saved graph silently runs one-shot). This mirrors
 * `Graph.loadFromDict`, which already reads the Python flag from metadata.
 * `is_streaming_output` is derived from a TS class via `hasStreamingOutput`
 * (purely structural: a `genProcess` override or iteration/forward/chunk
 * correlation — ForEach, Collection, RepeatCount), and from the metadata's
 * already-resolved boolean otherwise. Node types the registry doesn't know at
 * all keep their own flags, defaulted to false (resolveExecutor reports
 * unknown types loudly).
 */
export function hydrateGraphNodeFlags(
  graph: GraphData,
  registry: Pick<NodeRegistry, "getClass" | "resolveMetadata">
): HydratedGraphData {
  const nodes = graph.nodes.map((node) => {
    let cls = registry.getClass(node.type);
    // Fall back to loaded metadata for class-less (Python) nodes and legacy
    // `...Node` suffixes whose canonical class is registered under `meta.node_type`.
    const meta = cls ? undefined : registry.resolveMetadata(node.type);
    if (!cls && meta?.node_type && meta.node_type !== node.type) {
      cls = registry.getClass(meta.node_type);
    }
    const derivedSlots = cls?.resolveDynamicSlots?.(node);
    const dynamicInputs = mergeDerivedSlots(
      derivedSlots?.dynamic_inputs,
      node.dynamic_inputs
    );
    const dynamicOutputs = mergeDerivedSlots(
      derivedSlots?.dynamic_outputs,
      node.dynamic_outputs
    );
    return {
      ...node,
      ...(dynamicInputs && { dynamic_inputs: dynamicInputs }),
      ...(dynamicOutputs && { dynamic_outputs: dynamicOutputs }),
      // `??`, not `||`: a registered class always carries explicit booleans
      // (BaseNode defaults them to false), so the registry corrects a stale
      // saved `true` when a node type migrates away from streaming/control.
      // OR let the saved value win forever. Saved flags apply only when the
      // registry has no opinion (unknown type, or metadata omitting the flag).
      // A class may also decide streaming input per instance, from the node's
      // own properties (`resolveStreamingInput` — the Code node, where the body
      // decides). It is consulted ahead of the static and re-read on every
      // hydration, so it cannot go stale.
      is_streaming_input:
        (cls
          ? (cls.resolveStreamingInput?.(node) ?? cls.isStreamingInput)
          : meta?.is_streaming_input) ??
        node.is_streaming_input ??
        false,
      is_streaming_output:
        (cls ? hasStreamingOutput(cls) : meta?.is_streaming_output) ??
        node.is_streaming_output ??
        false,
      is_controlled:
        (cls ? cls.isControlled : meta?.is_controlled) ??
        node.is_controlled ??
        false,
      is_join_node:
        (cls ? cls.isJoinNode : meta?.is_join_node) ??
        node.is_join_node ??
        false,
      is_trigger:
        (cls ? cls.isTrigger : meta?.is_trigger) ?? node.is_trigger ?? false,
      // No `?? node.retry_safe` here, unlike every flag around it: whether
      // re-running a node duplicates a payment or a publish is a property of
      // its implementation, not of a saved file. A graph asserting
      // `retry_safe: true` for a node nobody classified would hand the
      // supervisor a retry on a side-effecting node — the asymmetric failure
      // docs/workflow-supervisor-design.md §5.3 exists to prevent.
      retry_safe: (cls ? cls.retrySafe : meta?.retry_safe) ?? false,
      audio_sink: cls ? cls.audioSink : meta?.audio_sink,
      always_emit_output_updates:
        (cls
          ? cls.alwaysEmitOutputUpdates
          : meta?.always_emit_output_updates) ??
        node.always_emit_output_updates ??
        false,
      input_mode: (cls ? cls.inputMode : meta?.input_mode) ?? node.input_mode,
      output_correlation:
        (cls ? cls.outputCorrelation : meta?.output_correlation) ??
        node.output_correlation
    };
  });
  return { nodes, edges: [...graph.edges] };
}

function deriveNamespace(nodeType: string): string {
  const lastDot = nodeType.lastIndexOf(".");
  // Stryker disable next-line EqualityOperator: at lastDot === 0 both arms yield "" (slice(0,0) === the else ""), so > 0 vs >= 0 are indistinguishable (equivalent).
  return lastDot > 0 ? nodeType.slice(0, lastDot) : "";
}

/**
 * The declared input types of one node type, as a `propertyTypes`-shaped map
 * (`{[property]: "list[image]" | "str" | …}`). This is the kernel's authority
 * on list-ness — correlation analysis and multi-edge fan-in read it — so
 * hydration paths that do not go through `Graph.loadFromDict` stamp it from
 * here rather than re-deriving the rendering.
 */
export function propertyTypesForMetadata(
  metadata: NodeMetadata
): Record<string, string> {
  return Object.fromEntries(
    (metadata.properties ?? []).map((prop) => [
      prop.name,
      typeMetadataToString(prop.type)
    ])
  );
}

export function createGraphNodeTypeResolver(
  registry: NodeRegistry,
  options: RegistryGraphResolverOptions = {}
) {
  return {
    resolveNodeType: async (
      nodeType: string
    ): Promise<ResolvedNodeType | null> => {
      let metadata = registry.resolveMetadata(nodeType);

      if (!metadata) {
        const namespace = deriveNamespace(nodeType);
        if (namespace && options.loadNamespace) {
          await options.loadNamespace(namespace, registry);
          metadata = registry.resolveMetadata(nodeType);
        }
      }

      if (!metadata) return null;

      // Per-instance streaming-input resolution, when the class declares it.
      // Metadata carries one boolean per type and cannot answer for a node
      // whose mode lives in its own properties, so the closure travels to the
      // merge site instead. Absent for every class without the hook, which
      // keeps `Graph.loadFromDict` on exactly today's path.
      const cls =
        registry.getClass(nodeType) ?? registry.getClass(metadata.node_type);
      const resolveStreamingInput = cls?.resolveStreamingInput;
      const resolveDynamicSlots = cls?.resolveDynamicSlots;

      const propertyTypes = propertyTypesForMetadata(metadata);
      const propertyMeta = Object.fromEntries(
        // Stryker disable next-line ArrayDeclaration: a bogus seed element lacks description/min/max, so the .filter below drops it — the result is unchanged (equivalent).
        (metadata.properties ?? [])
          .filter((p) => p.description || p.min != null || p.max != null)
          .map((p) => {
            type MetaFields = {
              description?: string;
              min?: number;
              max?: number;
            };
            const meta: MetaFields = {};
            if (p.description) {
              meta.description = p.description;
            }
            if (p.min != null) {
              meta.min = p.min;
            }
            if (p.max != null) {
              meta.max = p.max;
            }
            return [p.name, meta];
          })
      );
      const outputs = Object.fromEntries(
        (metadata.outputs ?? []).map((output) => [
          output.name,
          typeMetadataToString(output.type)
        ])
      );
      return {
        nodeType: metadata.node_type,
        propertyTypes,
        outputs,
        supportsDynamicInputs: metadata.supports_dynamic_inputs ?? false,
        ...(resolveStreamingInput && {
          resolveInstanceFlags: (node: {
            properties?: Record<string, unknown>;
          }) => ({ is_streaming_input: resolveStreamingInput(node) })
        }),
        ...(resolveDynamicSlots && {
          resolveInstanceSlots: resolveDynamicSlots
        }),
        descriptorDefaults: {
          name: metadata.title,
          audio_sink: metadata.audio_sink,
          // Explicit booleans, never omitted: Graph.loadFromDict resolves each
          // flag as `descriptorDefaults.flag ?? saved ?? false`, so an omitted
          // false here would let a stale saved `true` survive a node type's
          // migration away from streaming/control. Metadata is built from the
          // class statics (BaseNode defaults false), so absent means false.
          is_streaming_input: metadata.is_streaming_input ?? false,
          is_streaming_output: metadata.is_streaming_output ?? false,
          is_controlled: metadata.is_controlled ?? false,
          is_join_node: metadata.is_join_node ?? false,
          // Same reason as the flags above, and the one that was missing:
          // `actor.ts` gates the trigger entry point on this, and saved
          // workflow JSON never carries it. Omitted here, every
          // resolver-hydrated graph read `is_trigger: false`, so a delivered
          // webhook/manual/file-watch event was accepted and silently
          // dropped — the node fell through to `genProcess()` and emitted
          // nothing.
          is_trigger: metadata.is_trigger ?? false,
          retry_safe: metadata.retry_safe ?? false,
          ...(metadata.input_mode && { input_mode: metadata.input_mode }),
          ...(metadata.output_correlation && {
            output_correlation: metadata.output_correlation
          }),
          ...(metadata.always_emit_output_updates && {
            always_emit_output_updates: true
          }),
          ...(Object.keys(propertyMeta).length > 0 && { propertyMeta })
        }
      };
    }
  };
}
