import type { DualCliCase } from "./harness.js";

export const DUAL_CLI_WORKFLOW_CASES: DualCliCase[] = [
  {
    name: "params override and default fallback",
    params: { n: 42 },
    graph: {
      nodes: [
        { id: "in_n", type: "nodetool.input.IntegerInput", properties: { name: "n", value: 1 } },
        { id: "in_label", type: "nodetool.input.StringInput", properties: { name: "label", value: "default" } },
        { id: "out_n", type: "nodetool.output.Output", properties: { name: "n" } },
        { id: "out_label", type: "nodetool.output.Output", properties: { name: "label" } }
      ],
      edges: [
        { id: "e1", source: "in_n", sourceHandle: "output", target: "out_n", targetHandle: "value" },
        { id: "e2", source: "in_label", sourceHandle: "output", target: "out_label", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { n: [42], label: ["default"] }
  },
  {
    name: "text template with dynamic inputs",
    params: { recipient: "Ada", topic: "NodeTool" },
    graph: {
      nodes: [
        { id: "in_recipient", type: "nodetool.input.StringInput", properties: { name: "recipient", value: "World" } },
        { id: "in_topic", type: "nodetool.input.StringInput", properties: { name: "topic", value: "Graphs" } },
        {
          id: "tpl",
          type: "nodetool.text.Template",
          properties: { string: "Hello, {{ recipient }}! Welcome to {{ topic }}." },
          dynamic_properties: { recipient: "", topic: "" }
        },
        { id: "out", type: "nodetool.output.Output", properties: { name: "greeting" } }
      ],
      edges: [
        { id: "e1", source: "in_recipient", sourceHandle: "output", target: "tpl", targetHandle: "recipient" },
        { id: "e2", source: "in_topic", sourceHandle: "output", target: "tpl", targetHandle: "topic" },
        { id: "e3", source: "tpl", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { greeting: ["Hello, Ada! Welcome to NodeTool."] }
  },
  {
    name: "repeat stream and collect",
    graph: {
      nodes: [
        { id: "count", type: "nodetool.constant.Integer", properties: { value: 3 } },
        { id: "repeat", type: "nodetool.control.RepeatCount", properties: { count: 1 } },
        { id: "collect", type: "nodetool.control.Collect", properties: {} },
        { id: "out", type: "nodetool.output.Output", properties: { name: "items" } }
      ],
      edges: [
        { id: "e1", source: "count", sourceHandle: "output", target: "repeat", targetHandle: "count" },
        { id: "e2", source: "repeat", sourceHandle: "index", target: "collect", targetHandle: "input_item" },
        { id: "e3", source: "collect", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { items: [[0, 1, 2]] }
  },
  {
    name: "foreach fan-out through template and collect",
    graph: {
      nodes: [
        { id: "names", type: "nodetool.constant.List", properties: { value: ["alpha", "beta", "gamma"] } },
        { id: "each", type: "nodetool.control.ForEach", properties: {} },
        {
          id: "fmt",
          type: "nodetool.text.Template",
          properties: { string: "item:{{ name }}" },
          dynamic_properties: { name: "" }
        },
        { id: "collect", type: "nodetool.control.Collect", properties: {} },
        { id: "out", type: "nodetool.output.Output", properties: { name: "formatted" } }
      ],
      edges: [
        { id: "e1", source: "names", sourceHandle: "output", target: "each", targetHandle: "input_list" },
        { id: "e2", source: "each", sourceHandle: "output", target: "fmt", targetHandle: "name" },
        { id: "e3", source: "fmt", sourceHandle: "output", target: "collect", targetHandle: "input_item" },
        { id: "e4", source: "collect", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { formatted: [["item:alpha", "item:beta", "item:gamma"]] }
  },
  {
    name: "conditional if routing",
    graph: {
      nodes: [
        { id: "cond", type: "nodetool.constant.Bool", properties: { value: true } },
        { id: "payload", type: "nodetool.constant.String", properties: { value: "routed" } },
        { id: "branch", type: "nodetool.control.If", properties: {} },
        { id: "out_true", type: "nodetool.output.Output", properties: { name: "taken" } },
        { id: "out_false", type: "nodetool.output.Output", properties: { name: "skipped" } }
      ],
      edges: [
        { id: "e1", source: "cond", sourceHandle: "output", target: "branch", targetHandle: "condition" },
        { id: "e2", source: "payload", sourceHandle: "output", target: "branch", targetHandle: "value" },
        { id: "e3", source: "branch", sourceHandle: "if_true", target: "out_true", targetHandle: "value" },
        { id: "e4", source: "branch", sourceHandle: "if_false", target: "out_false", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { taken: ["routed"], skipped: [] }
  },
  {
    name: "switch multi-way routing",
    graph: {
      nodes: [
        { id: "key", type: "nodetool.constant.String", properties: { value: "b" } },
        { id: "cases", type: "nodetool.constant.List", properties: { value: ["a", "b", "c"] } },
        { id: "payload", type: "nodetool.constant.Integer", properties: { value: 99 } },
        { id: "sw", type: "nodetool.control.Switch", properties: {} },
        { id: "out_matched", type: "nodetool.output.Output", properties: { name: "matched" } },
        { id: "out_default", type: "nodetool.output.Output", properties: { name: "default" } },
        { id: "out_index", type: "nodetool.output.Output", properties: { name: "index" } }
      ],
      edges: [
        { id: "e1", source: "key", sourceHandle: "output", target: "sw", targetHandle: "value" },
        { id: "e2", source: "cases", sourceHandle: "output", target: "sw", targetHandle: "cases" },
        { id: "e3", source: "payload", sourceHandle: "output", target: "sw", targetHandle: "input" },
        { id: "e4", source: "sw", sourceHandle: "matched", target: "out_matched", targetHandle: "value" },
        { id: "e5", source: "sw", sourceHandle: "default", target: "out_default", targetHandle: "value" },
        { id: "e6", source: "sw", sourceHandle: "index", target: "out_index", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { matched: [99], default: [], index: [1] }
  },
  {
    name: "stateful feedback loop",
    graph: {
      nodes: [
        { id: "loop", type: "nodetool.control.Loop", properties: { initial: 7, max_iterations: 3 } },
        { id: "body", type: "nodetool.constant.Integer", properties: {} },
        { id: "out", type: "nodetool.output.Output", properties: { name: "done" } }
      ],
      edges: [
        { id: "body-in", source: "loop", sourceHandle: "value", target: "body", targetHandle: "value" },
        { id: "feedback", source: "body", sourceHandle: "output", target: "loop", targetHandle: "next" },
        { id: "done", source: "loop", sourceHandle: "done", target: "out", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { done: [7] }
  },
  {
    name: "bypassed node and editor-only node normalization",
    graph: {
      nodes: [
        { id: "note", type: "nodetool.workflows.base_node.Comment", data: { comment: ["Ignored note"] }, ui_properties: { position: { x: 0, y: 0 } } },
        { id: "group", type: "nodetool.workflows.base_node.Group", data: {}, ui_properties: { position: { x: 100, y: 0 } } },
        { id: "source", type: "nodetool.constant.Integer", parent_id: "group", data: { value: 7 }, ui_properties: { position: { x: 10, y: 10 } } },
        { id: "pass", type: "nodetool.control.Reroute", parent_id: "group", data: {}, ui_properties: { position: { x: 120, y: 10 } } },
        { id: "bypass", type: "nodetool.constant.Integer", data: { value: 99 }, ui_properties: { bypassed: true } },
        { id: "out", type: "nodetool.output.Output", data: { name: "result" }, ui_properties: { position: { x: 400, y: 0 } } }
      ],
      edges: [
        { id: "e1", source: "source", sourceHandle: "output", target: "pass", targetHandle: "input_value" },
        { id: "e2", source: "pass", sourceHandle: "output", target: "bypass", targetHandle: "value" },
        { id: "e3", source: "bypass", sourceHandle: "output", target: "out", targetHandle: "value" },
        { id: "e4", source: "note", sourceHandle: "output", target: "out", targetHandle: "value" },
        { id: "e5", source: "group", sourceHandle: "output", target: "pass", targetHandle: "input_value", type: "control" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { result: [7] }
  },
  {
    name: "workspace file read and write",
    seedWorkspace: { "in/seed.txt": "hello workspace" },
    graph: {
      nodes: [
        {
          id: "io",
          type: "nodetool.code.Code",
          properties: {
            code: 'const src = await workspace.read("in/seed.txt");\nconst upper = src.toUpperCase();\nawait workspace.write("out/greeting.txt", upper);\nreturn { text: upper };',
            timeout: 30,
            max_response_mb: 1,
            allow_local_network: false,
            allow_host_filesystem: false
          },
          dynamic_properties: {},
          dynamic_outputs: {
            text: { type: "str", type_args: [], optional: false }
          }
        },
        { id: "out", type: "nodetool.output.Output", properties: { name: "text" } }
      ],
      edges: [
        { id: "e1", source: "io", sourceHandle: "text", target: "out", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { text: ["HELLO WORKSPACE"] },
    expectedWorkspaceFiles: { "out/greeting.txt": "HELLO WORKSPACE" }
  },
  {
    name: "code node sandbox execution",
    params: { factor: 6 },
    graph: {
      nodes: [
        { id: "in_factor", type: "nodetool.input.IntegerInput", properties: { name: "factor", value: 2 } },
        {
          id: "code",
          type: "nodetool.code.Code",
          properties: {
            code: "const values = [1, 2, 3].map((n) => n * inputs.factor);\nreturn { summary: { count: values.length, sum: values.reduce((a, b) => a + b, 0), values } };",
            timeout: 30,
            max_response_mb: 1,
            allow_local_network: false,
            allow_host_filesystem: false
          },
          dynamic_properties: { factor: 0 },
          dynamic_outputs: {
            summary: { type: "any", type_args: [], optional: false }
          }
        },
        { id: "out", type: "nodetool.output.Output", properties: { name: "summary" } }
      ],
      edges: [
        { id: "e1", source: "in_factor", sourceHandle: "output", target: "code", targetHandle: "factor" },
        { id: "e2", source: "code", sourceHandle: "summary", target: "out", targetHandle: "value" }
      ]
    },
    expectedStatus: "completed",
    expectedExitCode: 0,
    expectedOutputs: { summary: [{ count: 3, sum: 36, values: [6, 12, 18] }] }
  },
  {
    name: "failing node error reporting",
    graph: {
      nodes: [
        { id: "pick", type: "nodetool.constant.Select", properties: { value: "c", options: ["a", "b"] } },
        { id: "out", type: "nodetool.output.Output", properties: { name: "picked" } }
      ],
      edges: [
        { id: "e1", source: "pick", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    },
    expectedStatus: "failed",
    expectedExitCode: 1,
    expectedOutputs: { picked: [] },
    expectedErrorIncludes: 'Node "pick" failed: Select value "c" is not one of the allowed options: a, b'
  }
];
