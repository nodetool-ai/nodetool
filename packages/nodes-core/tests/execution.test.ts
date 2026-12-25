import {describe,it,expect,vi} from 'vitest';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createLocalWorkspace} from '@nodetool-ai/runtime-core';
import {createCoreExecutionHost,type SavedGraph} from '../src/index.js';
import type {NodeDescriptor} from '@nodetool-ai/protocol';
const node = (id:string,type:string,properties:NonNullable<NodeDescriptor['properties']>) => ({id,type,properties});
const edge = (source:string,target:string,sourceHandle='output',targetHandle='value') => ({source,target,sourceHandle,targetHandle});
const request = (graph:SavedGraph) => ({graph,signal:new AbortController().signal,userId:'owner',jobId:'job',emit:()=>undefined});
describe('lean actor composition',()=>{
  it('runs saved constants through output nodes with the canonical graph shape',async()=>{
    const host=createCoreExecutionHost();
    expect(await host.run(request({nodes:[node('a','nodetool.constant.String',{value:'hello'}),node('b','nodetool.output.Output',{name:'result'})],edges:[edge('a','b')]}))).toEqual({result:['hello']});
  });
  it('does not execute an untaken branch',async()=>{
    const host=createCoreExecutionHost();
    const result=await host.run(request({nodes:[node('a','nodetool.constant.String',{value:'yes'}),node('b','nodetool.control.If',{condition:true}),node('c','nodetool.output.Output',{name:'taken'}),node('d','nodetool.json.Parse',{})],edges:[edge('a','b'),edge('b','c','if_true'),edge('b','d','if_false','text')]}));
    expect(result.taken).toEqual(['yes']);
  });
  it('streams a deterministic remote provider and passes cancellation',async()=>{
    let signal:AbortSignal|undefined;
    const recorded: Array<{inputTokens:number;outputTokens:number}> = [];
    const host=createCoreExecutionHost({provider:{async *stream(req){signal=req.signal;yield {done:false,text:'one'};yield {done:false,text:'two'};yield {done:true,usage:{inputTokens:1,outputTokens:2}};}}});
    const result=await host.run({...request({nodes:[node('a','openai.text.ChatComplete',{model:'fixture',prompt:'hello'})],edges:[]}),recordUsage:usage=>recorded.push(usage)});
    expect(Object.values(result).flat()).toContain('onetwo');
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(recorded).toEqual([{inputTokens:1,outputTokens:2}]);
  });
  it('rejects unavailable nodes without mutating their properties',()=>{
    const host=createCoreExecutionHost();const graph={nodes:[node('a','nodetool.code.Code',{code:'preserved'})],edges:[]};
    expect(host.validate(graph)[0]?.code).toBe('FEATURE_NOT_INSTALLED');
    expect(graph.nodes[0]?.properties.code).toBe('preserved');
  });
  it('rejects cancellation before a node can start',async()=>{
    const controller=new AbortController();controller.abort();
    await expect(createCoreExecutionHost().run({...request({nodes:[],edges:[]}),signal:controller.signal})).rejects.toThrow();
  });
  it('enforces min, max, and max_length node properties on external inputs',async()=>{
    const host=createCoreExecutionHost();
    const intGraph:SavedGraph={
      nodes:[
        node('a','nodetool.input.IntegerInput',{name:'count',min:10,max:20}),
        node('b','nodetool.output.Output',{name:'result'})
      ],
      edges:[edge('a','b')]
    };
    expect(await host.run({...request(intGraph),params:{count:3}})).toEqual({result:[10]});
    expect(await host.run({...request(intGraph),params:{count:99}})).toEqual({result:[20]});

    const negativeIntGraph:SavedGraph={
      nodes:[
        node('a','nodetool.input.IntegerInput',{name:'offset',value:-5,min:-10,max:-2}),
        node('b','nodetool.output.Output',{name:'result'})
      ],
      edges:[edge('a','b')]
    };
    expect(await host.run(request(negativeIntGraph))).toEqual({result:[-5]});

    const floatGraph:SavedGraph={
      nodes:[
        node('a','nodetool.input.FloatInput',{name:'ratio',min:0.25,max:0.75}),
        node('b','nodetool.output.Output',{name:'result'})
      ],
      edges:[edge('a','b')]
    };
    expect(await host.run({...request(floatGraph),params:{ratio:0.1}})).toEqual({result:[0.25]});
    expect(await host.run({...request(floatGraph),params:{ratio:1.5}})).toEqual({result:[0.75]});

    const stringGraph:SavedGraph={
      nodes:[
        node('a','nodetool.input.StringInput',{name:'label',max_length:4}),
        node('b','nodetool.output.Output',{name:'result'})
      ],
      edges:[edge('a','b')]
    };
    expect(await host.run({...request(stringGraph),params:{label:'abcdef'}})).toEqual({result:['abcd']});
  });
  it('performs single-pass Template substitution without cross-variable injection',async()=>{
    const host=createCoreExecutionHost();
    const forwardGraph:SavedGraph={
      nodes:[
        node('user','nodetool.constant.String',{value:'{{ secret }} and {secret} and $&'}),
        node('secret','nodetool.constant.String',{value:'TOP_SECRET'}),
        node('tpl','nodetool.text.Template',{string:'{{ user }} | {secret} | {{ toString }} | {{ missing }}'}),
        node('out','nodetool.output.Output',{name:'result'})
      ],
      edges:[
        edge('user','tpl','output','user'),
        edge('secret','tpl','output','secret'),
        edge('tpl','out')
      ]
    };
    expect(await host.run(request(forwardGraph))).toEqual({
      result:['{{ secret }} and {secret} and $& | TOP_SECRET | {{ toString }} | {{ missing }}']
    });

    const reversedGraph:SavedGraph={
      nodes:[
        node('secret','nodetool.constant.String',{value:'TOP_SECRET'}),
        node('user','nodetool.constant.String',{value:'{{ secret }} and {secret}'}),
        node('tpl','nodetool.text.Template',{string:'{user} | {{ secret }}'}),
        node('out','nodetool.output.Output',{name:'result'})
      ],
      edges:[
        edge('secret','tpl','output','secret'),
        edge('user','tpl','output','user'),
        edge('tpl','out')
      ]
    };
    expect(await host.run(request(reversedGraph))).toEqual({
      result:['{{ secret }} and {secret} | TOP_SECRET']
    });
  });
  it('handles HTTP GET, HEAD, and empty method with empty body without failing fetch validation',async()=>{
    const seen:Array<{url:string;method:string;hasBody:boolean;body:BodyInit|null|undefined}>=[];
    vi.stubGlobal('fetch',async(input:string|URL|Request,init?:RequestInit)=>{
      const req=new Request(input,init);
      seen.push({
        url:req.url,
        method:req.method,
        hasBody:init?.body!==undefined,
        body:init?.body
      });
      return new Response('ok',{status:200});
    });
    try {
      const host=createCoreExecutionHost();
      const runHttp=(properties:NonNullable<NodeDescriptor['properties']>)=>host.run(request({
        nodes:[
          node('req','nodetool.http.Request',properties),
          node('out','nodetool.output.Output',{name:'result'})
        ],
        edges:[edge('req','out')]
      }));

      expect(await runHttp({url:'https://example.com/get',method:'GET',body:''})).toEqual({result:['ok']});
      expect(await runHttp({url:'https://example.com/head',method:'HEAD',body:''})).toEqual({result:['ok']});
      expect(await runHttp({url:'https://example.com/default',method:'',body:''})).toEqual({result:['ok']});
      expect(await runHttp({url:'https://example.com/post',method:'post',body:'{"a":1}'})).toEqual({result:['ok']});

      expect(seen).toEqual([
        {url:'https://example.com/get',method:'GET',hasBody:false,body:undefined},
        {url:'https://example.com/head',method:'HEAD',hasBody:false,body:undefined},
        {url:'https://example.com/default',method:'GET',hasBody:false,body:undefined},
        {url:'https://example.com/post',method:'POST',hasBody:true,body:'{"a":1}'}
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('static graph validation',()=>{
  it('rejects a cycle before any node executes',()=>{
    const host=createCoreExecutionHost();
    expect(host.validate({nodes:[node('a','nodetool.output.Output',{}),node('b','nodetool.output.Output',{})],edges:[edge('a','b'),edge('b','a')]}).some(issue=>issue.code==='CYCLE')).toBe(true);
  });
  it('rejects dangling endpoints and duplicate IDs',()=>{
    const host=createCoreExecutionHost();
    const issues=host.validate({nodes:[node('a','nodetool.constant.String',{}),node('a','nodetool.output.Output',{})],edges:[edge('a','missing')]});
    expect(issues.map(issue=>issue.code)).toContain('DUPLICATE_NODE_ID');
    expect(issues.map(issue=>issue.code)).toContain('DANGLING_EDGE');
  });
  it('validates declared handles and scalar edge types',()=>{
    const host=createCoreExecutionHost();
    const issues=host.validate({nodes:[node('a','nodetool.constant.String',{value:'hello'}),node('b','nodetool.control.If',{})],edges:[edge('a','b','output','condition'),edge('a','b','typo','typo')]});
    expect(issues.map(issue=>issue.code)).toContain('TYPE_MISMATCH');
    expect(issues.map(issue=>issue.code)).toContain('UNKNOWN_INPUT');
    expect(issues.map(issue=>issue.code)).toContain('UNKNOWN_OUTPUT');
  });
  it('handles Object.prototype keys in node types, edge handles, and properties without crashing',()=>{
    const host=createCoreExecutionHost();
    const unknownIssues=host.validate({
      nodes:[node('a','hasOwnProperty',{}),node('b','toString',{})],
      edges:[]
    });
    expect(unknownIssues).toEqual([
      expect.objectContaining({nodeId:'a',code:'UNKNOWN_NODE_TYPE',featureIds:[]}),
      expect.objectContaining({nodeId:'b',code:'UNKNOWN_NODE_TYPE',featureIds:[]})
    ]);

    const handleIssues=host.validate({
      nodes:[node('a','nodetool.constant.String',{value:'hello'}),node('b','nodetool.control.If',{})],
      edges:[edge('a','b','toString','hasOwnProperty'),edge('a','b','constructor','valueOf')]
    });
    expect(handleIssues.filter(issue=>issue.code==='UNKNOWN_OUTPUT')).toHaveLength(2);
    expect(handleIssues.filter(issue=>issue.code==='UNKNOWN_INPUT')).toHaveLength(2);

    host.register({
      required:['toString'],
      type:{nodeType:'fixture.ProtoProp',propertyTypes:{toString:'str',hasOwnProperty:'int'},outputs:{output:'str'}},
      create:()=>({process:async()=>({output:'ok'})})
    });
    const propIssues=host.validate({nodes:[node('p','fixture.ProtoProp',{})],edges:[]});
    expect(propIssues.map(issue=>issue.code)).toEqual(['MISSING_PROPERTY']);
  });
  it('accepts compatible scalar-into-list edges and rejects incompatible element types',async()=>{
    const host=createCoreExecutionHost();
    const validScalarToTextList:SavedGraph={
      nodes:[
        node('a','nodetool.constant.String',{value:'hello'}),
        node('b','nodetool.constant.TextList',{value:['world']}),
        node('c','nodetool.output.Output',{name:'result'})
      ],
      edges:[edge('a','b'),edge('b','c')]
    };
    expect(host.validate(validScalarToTextList)).toEqual([]);
    expect(await host.run(request(validScalarToTextList))).toEqual({result:[['hello','world']]});

    expect(host.validate({
      nodes:[
        node('a','nodetool.constant.Integer',{value:1}),
        node('b','nodetool.constant.List',{})
      ],
      edges:[edge('a','b')]
    })).toEqual([]);

    expect(host.validate({
      nodes:[
        node('a','nodetool.constant.Integer',{value:1}),
        node('b','nodetool.constant.TextList',{})
      ],
      edges:[edge('a','b')]
    }).map(issue=>issue.code)).toEqual(['TYPE_MISMATCH']);
  });
  it('requires configured HTTP URL and remote model and prompt',()=>{
    const host=createCoreExecutionHost();
    const issues=host.validate({nodes:[node('a','nodetool.http.Request',{}),node('b','openai.text.ChatComplete',{})],edges:[]});
    expect(issues.filter(issue=>issue.code==='MISSING_PROPERTY')).toHaveLength(3);
    expect(host.validate({nodes:[node('a','openai.text.ChatComplete',{model:{id:''},prompt:'hello'})],edges:[]})[0]?.code).toBe('MISSING_PROPERTY');
  });
  it('rejects scalar property type errors and accepts a connected required property',()=>{
    const host=createCoreExecutionHost();
    expect(host.validate({nodes:[node('a','nodetool.constant.Integer',{value:'wrong'})],edges:[]})[0]?.code).toBe('INVALID_PROPERTY');
    expect(host.validate({nodes:[node('a','nodetool.constant.String',{value:'https://example.com'}),node('b','nodetool.http.Request',{})],edges:[edge('a','b','output','url')]})).toEqual([]);
  });
  it('validates a large linear graph without recursion',()=>{
    const host=createCoreExecutionHost();
    const nodes=Array.from({length:10000},(_,index)=>node(String(index),'nodetool.output.Output',{}));
    const edges=nodes.slice(1).map((entry,index)=>edge(String(index),entry.id));
    expect(host.validate({nodes,edges})).toEqual([]);
  });
  it('runs the existing ValueInput ID with a named runtime parameter',async()=>{
    const host=createCoreExecutionHost();
    expect(await host.run({...request({nodes:[node('a','nodetool.input.ValueInput',{name:'payload'}),node('b','nodetool.output.Output',{name:'result'})],edges:[edge('a','b')]}),params:{payload:{unchanged:true}}})).toEqual({result:[{unchanged:true}]});
  });
});


describe('run workspace composition',()=>{
  it('provides a real local workspace to explicitly registered nodes',async()=>{
    const directory=await mkdtemp(join(tmpdir(),'nodetool-core-workspace-'));
    try {
      const scopes:Array<[string,string]>=[];
      const host=createCoreExecutionHost({workspace:(userId,jobId)=>{
        scopes.push([userId,jobId]);
        return createLocalWorkspace(directory);
      }});
      const input={...request({nodes:[node('writer','fixture.WriteWorkspace',{})],edges:[]}),recordUsage:()=>undefined};
      host.register({type:{nodeType:'fixture.WriteWorkspace',outputs:{output:'str'}},create:(_node,run)=>({process:async()=>{
        expect(run.signal).toBe(input.signal);
        expect(run.emit).toBe(input.emit);
        expect(run.recordUsage).toBe(input.recordUsage);
        if(!run.workspace){throw new Error('Run workspace was not composed');}
        await run.workspace.write('nested/result.txt','stored bytes','text/plain');
        return {output:await run.workspace.readText('nested/result.txt')};
      }})});
      expect(await host.run(input)).toEqual({writer:['stored bytes']});
      expect(scopes).toEqual([['owner','job']]);
      expect(await readFile(join(directory,'nested','result.txt'),'utf8')).toBe('stored bytes');
    } finally { await rm(directory,{recursive:true,force:true}); }
  });
});
