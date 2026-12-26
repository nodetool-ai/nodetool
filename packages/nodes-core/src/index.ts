import { trace } from '@opentelemetry/api';
import { Graph, WorkflowRunner, type NodeExecutor, type ProcessingContext, type ResolvedNodeType, type RunJobRequest, type RunResult } from '@nodetool-ai/execution-core';
import type { NodeDescriptor, ProcessingMessage } from '@nodetool-ai/protocol';
import { validateCoreGraph } from './validation.js';
import { isText, hasModelId } from './values.js';
import { safeFetch, type TextProvider, type TextUsage, type Workspace } from '@nodetool-ai/runtime-core';

/** A saved graph as received. `validateCoreGraph` is the parse boundary: it reports `INVALID_GRAPH` for any shape `Graph.fromDict` rejects. */
export type SavedGraph = Parameters<typeof Graph.fromDict>[0];
/** The values a node receives, keyed by input handle. */
export type NodeInputs = Parameters<NodeExecutor['process']>[0];
/** The values a node produces, keyed by output handle. */
export type NodeOutputs = Awaited<ReturnType<NodeExecutor['process']>>;
type PropertyTypes = NonNullable<ResolvedNodeType['propertyTypes']>;

export interface CoreRunRequest {
  readonly graph: SavedGraph;
  readonly workspace?: Workspace;
  readonly params?: RunJobRequest['params'];
  readonly signal: AbortSignal;
  readonly userId: string;
  readonly jobId: string;
  readonly emit: (message: ProcessingMessage) => void;
  readonly recordUsage?: (usage: TextUsage) => void;
}
export interface CoreNodeDefinition {
  readonly type: ResolvedNodeType;
  readonly required?: readonly string[];
  readonly dynamicOutputs?: boolean;
  readonly create: (node: NodeDescriptor, request: CoreRunRequest) => NodeExecutor;
}
export interface CoreExecutionOptions {
  readonly nodeFeatures?: Readonly<Record<string, readonly string[]>>;
  readonly workspace?: (userId: string, jobId: string) => Workspace | Promise<Workspace>;
  readonly provider?: TextProvider | ((userId: string) => TextProvider | Promise<TextProvider>);
}
export interface ValidationIssue { readonly nodeId?: string; readonly nodeType?: string; readonly message: string; readonly code?: string; readonly featureIds?: readonly string[] }

export interface CoreNodeDescription {
  readonly nodeType: string;
  readonly properties: PropertyTypes;
  readonly outputs: PropertyTypes;
  readonly required: readonly string[];
  readonly dynamicInputs: boolean;
}
export interface CoreExecutionHost {
  register(definition: CoreNodeDefinition): void;
  validate(graph: SavedGraph): ValidationIssue[];
  run(request: CoreRunRequest): Promise<RunResult['outputs']>;
  /** Describe registered node types so clients can author graphs without the full catalog. */
  describe(): readonly CoreNodeDescription[];
  nodeTypes(): readonly string[];
}

/** Composes audited nodes with the existing actor engine and wire graph format. */
export function createCoreExecutionHost(options: CoreExecutionOptions = {}): CoreExecutionHost {
  const definitions = new Map<string, CoreNodeDefinition>();
  const register = (definition: CoreNodeDefinition): void => {
    if (definitions.has(definition.type.nodeType)) { throw new Error(`Duplicate node type: ${definition.type.nodeType}`); }
    definitions.set(definition.type.nodeType, definition);
  };
  const simple = (nodeType: string, process: (inputs: NodeInputs, request: CoreRunRequest) => Promise<NodeOutputs>, outputs: PropertyTypes = {output:'any'}): void => {
    const propertyTypes: PropertyTypes = {value:'any',name:'str',description:'str'};
    if ((nodeType.endsWith('.String') || nodeType.endsWith('.StringInput')) || nodeType === 'nodetool.text.Template') { propertyTypes.value = 'str'; }
    if (nodeType.endsWith('.Integer') || nodeType.endsWith('.IntegerInput')) { propertyTypes.value = 'int'; }
    if (nodeType.endsWith('.Float') || nodeType.endsWith('.FloatInput')) { propertyTypes.value = 'float'; }
    if (nodeType.endsWith('.Bool') || nodeType.endsWith('.BooleanInput')) { propertyTypes.value = 'bool'; }
    if (nodeType.endsWith('.List')) { propertyTypes.value = 'list[any]'; }
    if (nodeType.endsWith('.TextList') || nodeType.endsWith('.StringListInput') || nodeType.endsWith('.TextListInput')) { propertyTypes.value = 'list[str]'; }
    if (nodeType.endsWith('.Dict')) { propertyTypes.value = 'dict[str,any]'; }
    if (nodeType.startsWith('nodetool.input.')) { Object.assign(propertyTypes,{min:'float',max:'float',max_length:'int'}); }
    if (nodeType === 'nodetool.control.If') { propertyTypes.condition='bool'; }
    if (nodeType === 'nodetool.text.Template') { propertyTypes.string='str'; }
    if (nodeType === 'nodetool.json.Parse') { propertyTypes.text='str'; }
    if (nodeType === 'nodetool.http.Request') { Object.assign(propertyTypes,{url:'str',method:'str',body:'str'}); }
    const required = nodeType === 'nodetool.http.Request' ? ['url'] : [];
    const outputTypes = Object.keys(outputs).length === 1 && outputs.output === 'any' && nodeType.startsWith('nodetool.constant.') ? {output:propertyTypes.value} : outputs;
    register({required,type: {nodeType, propertyTypes, outputs:outputTypes, supportsDynamicInputs: nodeType === 'nodetool.text.Concat' || nodeType === 'nodetool.text.Template', descriptorDefaults: {input_mode:'buffered', retry_safe:false}}, create: (node, request) => ({appendStaticInputs:nodeType === 'nodetool.constant.List' || nodeType === 'nodetool.constant.TextList' ? ['value'] : undefined,process: inputs => process({...(node.properties ?? {}), ...(node.dynamic_properties ?? {}), ...inputs}, request)})});
  };
  const constants = {Bool:false,Integer:0,Float:0,String:'',List:[],TextList:[],Dict:{},JSON:{}};
  for (const [name,fallback] of Object.entries(constants)) {
    simple(`nodetool.constant.${name}`, async inputs => ({output: inputs.value ?? fallback}));
  }
  for (const name of ['StringInput','IntegerInput','FloatInput','BooleanInput','StringListInput','TextListInput','ValueInput']) {
    simple(`nodetool.input.${name}`, async inputs => {
      if (name === 'IntegerInput' || name === 'FloatInput') {
        const value = Math.min(Math.max(Number(inputs.value ?? 0),Number(inputs.min ?? 0)),Number(inputs.max ?? 99999));
        return {output:name === 'IntegerInput' ? Math.trunc(value) : value};
      }
      if (name === 'StringInput') {
        const value = String(inputs.value ?? '');
        const max = Number(inputs.max_length ?? 0);
        return {output:max > 0 ? value.slice(0,max) : value};
      }
      return {output:inputs.value ?? (name === 'BooleanInput' ? false : name === 'ValueInput' ? null : [])};
    });
  }
  simple('nodetool.output.Output', async inputs => ({output: inputs.value ?? inputs.input ?? null}));
  simple('nodetool.control.If', async inputs => inputs.condition ? {if_true: inputs.value ?? null} : {if_false: inputs.value ?? null}, {if_true:'any',if_false:'any'});
  simple('nodetool.text.Concat', async inputs => ({output: Object.values(inputs).flatMap(value => Array.isArray(value) ? value : [value]).map(value => String(value ?? '')).join('')}));
  simple('nodetool.text.Template', async inputs => {
    const template = String(inputs.string ?? '');
    const values = new Map<string, string>();
    for (const [key, value] of Object.entries(inputs)) {
      if (key === 'string') { continue; }
      values.set(key, String(value ?? ''));
    }
    if (values.size === 0) { return { output: template }; }
    const result = template.replace(
      /\{\{([^{}]*)\}\}|(?<!\{)\{([^{}]*)\}(?!\})/g,
      (match, doubleRaw: string | undefined, singleRaw: string | undefined) => {
        if (doubleRaw !== undefined) {
          const exact = values.get(doubleRaw);
          if (exact !== undefined) { return exact; }
          const trimmed = values.get(doubleRaw.trim());
          if (trimmed !== undefined) { return trimmed; }
          return match;
        }
        if (singleRaw !== undefined) {
          const exact = values.get(singleRaw);
          if (exact !== undefined) { return exact; }
        }
        return match;
      }
    );
    return { output: result };
  });
  simple('nodetool.json.Parse', async inputs => ({output: JSON.parse(String(inputs.text ?? inputs.value ?? ''))}));
  simple('nodetool.json.Stringify', async inputs => ({output: JSON.stringify(inputs.value)}));
  simple('nodetool.http.Request', async (inputs,request) => {
    const method = (String(inputs.method ?? '').trim() || 'GET').toUpperCase();
    const init: RequestInit = {method,signal:request.signal};
    if (isText(inputs.body) && method !== 'GET' && method !== 'HEAD') { init.body = inputs.body; }
    const response = await safeFetch(String(inputs.url), init);
    return {output:await response.text(), status:response.status};
  }, {output:'str',status:'int'});
  register({required:['model','prompt'],type:{nodeType:'openai.text.ChatComplete', propertyTypes:{model:'any',prompt:'str',text:'str'}, supportsDynamicInputs:false, outputs:{output:'str'}, descriptorDefaults:{input_mode:'buffered',is_streaming_output:true}}, create:(_node,request) => ({
    process: async () => { throw new Error('Remote text nodes require streaming execution'); },
    async *genProcess(inputs,context) {
      const provider = isProviderFactory(options.provider) ? await options.provider(request.userId) : options.provider;
      if (!provider) { throw new Error('Remote text provider is not configured'); }
      let output = '';
      const model = hasModelId(inputs.model) ? String(inputs.model.id) : String(inputs.model ?? '');
      for await (const chunk of provider.stream({model,messages:[{role:'user',content:String(inputs.prompt ?? inputs.text ?? '')}],signal:context?.signal ?? request.signal})) {
        if (!chunk.done) { output += chunk.text; yield {output}; }
        else {
          request.recordUsage?.(chunk.usage);
          trace.getActiveSpan()?.setAttributes({'gen_ai.usage.input_tokens':chunk.usage.inputTokens,'gen_ai.usage.output_tokens':chunk.usage.outputTokens});
        }
      }
    }
  })});
  function validate(graph: SavedGraph): ValidationIssue[] {
    return validateCoreGraph(graph,definitions,options.nodeFeatures);
  }
  async function run(request: CoreRunRequest): Promise<RunResult['outputs']> {
    request.signal.throwIfAborted();
    const issues = validate(request.graph);
    if (issues.length) { throw new Error(issues.map(issue => issue.message).join('\n')); }
    const workspace = options.workspace ? await options.workspace(request.userId,request.jobId) : request.workspace;
    const executionRequest: CoreRunRequest = workspace ? {...request,workspace} : request;
    request.signal.throwIfAborted();
    const graph = await Graph.loadFromDict(request.graph, {skipErrors:false,allowUndefinedProperties:true,resolver:type => definitions.get(type)?.type ?? null});
    const context: ProcessingContext = {signal:request.signal, emit:request.emit};
    const runner = new WorkflowRunner(request.jobId, {executionContext:context,resolveExecutor:node => {
      const definition = definitions.get(node.type);
      if (!definition) { throw new Error(`Node type is unavailable: ${node.type}`); }
      return definition.create(node, executionRequest);
    }});
    const cancel = (): void => { runner.cancel(); };
    request.signal.addEventListener('abort',cancel,{once:true});
    try {
      if (request.signal.aborted) { runner.cancel(); }
      const result = await runner.run({job_id:request.jobId,params:request.params},{nodes:[...graph.nodes],edges:[...graph.edges]});
      if (result.status === 'cancelled') { throw new DOMException('Workflow cancelled','AbortError'); }
      if (result.status === 'failed') { throw new Error(result.error ?? 'Workflow failed'); }
      return result.outputs;
    } finally { request.signal.removeEventListener('abort',cancel); }
  }
  function describe(): readonly CoreNodeDescription[] {
    return [...definitions.values()].map(definition => ({
      nodeType: definition.type.nodeType,
      properties: {...definition.type.propertyTypes},
      outputs: {...definition.type.outputs},
      required: [...(definition.required ?? [])],
      dynamicInputs: definition.type.supportsDynamicInputs ?? false
    }));
  }
  return {register,validate,run,describe,nodeTypes:(): readonly string[] => [...definitions.keys()]};
}

function isProviderFactory(provider: CoreExecutionOptions['provider']): provider is Extract<CoreExecutionOptions['provider'], Function> {
  return typeof provider === 'function';
}
