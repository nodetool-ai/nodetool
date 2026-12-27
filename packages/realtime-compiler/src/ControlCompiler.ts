import type { Edge, NodeDescriptor } from "@nodetool-ai/protocol";
import { PLAN_SCHEMA } from "./generated/PlanSchema.js";
import { compareNames, fail, hash, identity, integer, literalValues, stateKey, values } from "./CompilerSupport.js";
import type { AnalyticOperation, CompileInput, ControlDescriptor, ControlExpression, ControlInstruction, CustomShaderDescriptor, ExpressionBinding, PlanParameter, ShaderDescriptor, ValueBinding } from "./Types.js";

const ARITIES: ReadonlyMap<string, number> = new Map([
  ["time.seconds", 0], ["time.beats", 0], ["time.dt", 0], ["time.frame", 0], ["output.width", 0], ["output.height", 0],
  ["add", 2], ["subtract", 2], ["multiply", 2], ["divide", 2], ["min", 2], ["max", 2], ["less", 2], ["equal", 2],
  ["remap", 5], ["vec2", 2], ["vec3", 3], ["vec4", 4], ["pow", 2], ["tanh", 1],
  ["damp", 2], ["envelope", 3], ["oscillator", 1], ["sample_hold", 1], ["integrator", 1], ["counter", 2],
  ["seq.step", 53]
]);
const STATEFUL = new Set(["damp", "envelope", "oscillator", "sample_hold", "integrator", "counter", "seq.step"]);
function operationWidth(op: string, args: readonly { width: number }[], node: string): number {
  if (ARITIES.get(op) !== args.length) { fail(node, "control_arity", op); }
  const width = Math.max(1, ...args.map((arg) => arg.width));
  if (args.some((arg) => arg.width !== 1 && arg.width !== width)) { fail(node, "control_width", "Incompatible vector widths"); }
  if (op === "vec2" || op === "vec3" || op === "vec4") {
    if (width !== 1) { fail(node, "control_width", "Vector packing requires scalars"); }
    return args.length;
  }
  if (op === "seq.step") {
    if (width !== 1) { fail(node, "control_width", "Operation requires scalars"); }
    return 4;
  }
  if (["oscillator", "sample_hold", "counter"].includes(op) && width !== 1) { fail(node, "control_width", "Operation requires scalars"); }
  return width;
}

const MATH_BUFFER = new ArrayBuffer(8);
const MATH_VIEW = new DataView(MATH_BUFFER);
const LN2 = Math.LN2;

function float64ToBits(value: number): bigint {
  MATH_VIEW.setFloat64(0, value, true);
  return MATH_VIEW.getBigUint64(0, true);
}

function bitsToFloat64(bits: bigint): number {
  MATH_VIEW.setBigUint64(0, bits, true);
  return MATH_VIEW.getFloat64(0, true);
}

// Mirrors `native/realtime/src/math.cpp` deterministically for initial smoothing endpoints.
function nativeLogarithm(value: number): number {
  if (!(value > 0) || !Number.isFinite(value)) { return Number.NaN; }
  let normalized = value;
  let correction = 0;
  if (normalized < 2 ** -1022) { normalized *= 2 ** 52; correction = -52; }
  const bits = float64ToBits(normalized);
  const exponent = Number((bits >> 52n) & 2047n) - 1023 + correction;
  const mantissa = bitsToFloat64((bits & 0x000fffffffffffffn) | 0x3ff0000000000000n);
  const z = (mantissa - 1) / (mantissa + 1);
  const square = z * z;
  let term = z;
  let sum = term;
  for (let divisor = 3; divisor <= 41; divisor += 2) {
    term *= square;
    sum += term / divisor;
  }
  return exponent * LN2 + 2 * sum;
}

function nativeExponential(value: number): number {
  if (Number.isNaN(value)) { return Number.NaN; }
  if (value < -700) { return 0; }
  if (value > 700) { return Number.POSITIVE_INFINITY; }
  const exponent = Math.trunc(value / LN2);
  const remainder = value - exponent * LN2;
  let sum = 1;
  let term = 1;
  for (let n = 1; n <= 18; n++) { term *= remainder / n; sum += term; }
  const scale = bitsToFloat64(BigInt(exponent + 1023) << 52n);
  return sum * scale;
}

function nativePower(base: number, exponent: number): number {
  if (!Number.isFinite(base) || !Number.isFinite(exponent)) { return Number.NaN; }
  if (exponent === 0) { return 1; }
  if (base === 0) { return exponent > 0 ? 0 : Number.POSITIVE_INFINITY; }
  let sign = 1;
  let absBase = base;
  if (absBase < 0) {
    if (exponent < -(2 ** 53) || exponent > 2 ** 53) { return Number.NaN; }
    const truncated = Math.trunc(exponent);
    if (truncated !== exponent) { return Number.NaN; }
    if (truncated % 2 !== 0) { sign = -1; }
    absBase = -absBase;
  }
  return sign * nativeExponential(exponent * nativeLogarithm(absBase));
}

function nativeHyperbolicTangent(value: number): number {
  if (Number.isNaN(value)) { return Number.NaN; }
  if (value > 20) { return 1; }
  if (value < -20) { return -1; }
  const magnitude = value < 0 ? -value : value;
  if (magnitude < 1e-5) { return value * (1 - value * value / 3); }
  const e = nativeExponential(2 * magnitude);
  const result = (e - 1) / (e + 1);
  return value < 0 ? -result : result;
}

// RT-D3: only fold operations whose double arithmetic matches the executor.
// Project transcendental math and tick-context sources remain native instructions.
function fold(op: AnalyticOperation, args: readonly number[][], width: number): number[] | undefined {
  const result: number[] = [];
  for (let lane = 0; lane < width; lane++) {
    const input = (port: number) => args[port][args[port].length === 1 ? 0 : lane];
    let value: number;
    switch (op) {
      case "add": value = input(0) + input(1); break;
      case "subtract": value = input(0) - input(1); break;
      case "multiply": value = input(0) * input(1); break;
      case "divide": value = input(1) === 0 ? 0 : input(0) / input(1); break;
      case "min": value = input(1) < input(0) ? input(1) : input(0); break;
      case "max": value = input(0) < input(1) ? input(1) : input(0); break;
      case "less": value = Number(input(0) < input(1)); break;
      case "equal": value = Number(input(0) === input(1)); break;
      case "remap": {
        const range = input(2) - input(1);
        value = range === 0 ? input(3) : input(3) + (input(0) - input(1)) / range * (input(4) - input(3));
        break;
      }
      case "vec2": case "vec3": case "vec4": value = args[lane][0]; break;
      default: return undefined;
    }
    if (!Number.isFinite(value)) { return undefined; }
    result.push(value);
  }
  return result;
}

export function createControlCompiler(domain: "audio" | "render", input: CompileInput,
  nodes: ReadonlyMap<string, NodeDescriptor>, incoming: ReadonlyMap<string, ReadonlyMap<string, Edge>>) {
  const { session } = input;
  const ops: ControlInstruction[] = []; const stateful: Array<ControlInstruction & { stateVersion: number }> = [];
  const registers = new Map<string, { index: number; width: number }>(); let registerCount = 0;
  const registerHashes = new Map<number, string>();
  const signalVolatile = new Set<number>();
  const loweredNodes = new Set<string>();
  const statefulOutputs = new Map<string, { register: number; width: number; outputs: readonly string[] }>();
  // Property-sourced constant registers. Each becomes a plan param that the session can edit live.
  const constants: { node: string; field: string; index: number; values: number[] }[] = [];
  function synthetic(kind: string, node: string, field: string): string {
    const id = `@${kind}:${encodeURIComponent(node)}:${encodeURIComponent(field)}`;
    if (nodes.has(id)) { fail(node, "identity_collision", id); }
    return id;
  }
  // RT-F48: logical dependencies keep allocation changes out of an audio path's identity.
  function instructionHash(instruction: ControlInstruction): void {
    const dimensions = instruction.op === "output.width" ? session.width : instruction.op === "output.height" ? session.height : null;
    registerHashes.set(instruction.out, hash(["control-path-v1", instruction.domain, instruction.node, instruction.op,
      "stateVersion" in instruction ? instruction.stateVersion : null, session.sampleRate, session.quantum, session.seed, dimensions,
      instruction.in.map((index) => registerHashes.get(index)), instruction.values]));
  }
  const expressionOrders = new Map<ControlExpression, readonly ControlExpression[]>();
  function expressionOrder(root: ControlExpression, node: string): readonly ControlExpression[] {
    const cached = expressionOrders.get(root);
    if (cached) { return cached; }
    const ordered: ControlExpression[] = [];
    const active = new Set<ControlExpression>(); const done = new Set<ControlExpression>();
    const stack = [{ expression: root, finish: false }];
    let visits = 0;
    while (stack.length) {
      const current = stack.pop(); if (!current) { continue; }
      const { expression, finish } = current;
      if (done.has(expression)) { continue; }
      if (finish) { active.delete(expression); done.add(expression); ordered.push(expression); continue; }
      if (active.has(expression)) { fail(node, "expression_cycle", "Uniform expression contains a cycle"); }
      if (++visits > 10000) { fail(node, "expression_limit", "Uniform expression exceeds compiler limits"); }
      active.add(expression); stack.push({ expression, finish: true });
      if (expression.kind === "operation") {
        if (STATEFUL.has(expression.op)) { fail(node, "expression", `Stateful control operation '${expression.op}' is not allowed in expressions`); }
        if (ARITIES.get(expression.op) !== expression.inputs.length) { fail(node, "control_arity", expression.op); }
        for (let index = expression.inputs.length - 1; index >= 0; index--) {
          stack.push({ expression: expression.inputs[index], finish: false });
        }
      }
    }
    expressionOrders.set(root, ordered); return ordered;
  }
  function expressionProperties(root: ControlExpression, node: string): Set<string> {
    const properties = new Set<string>();
    for (const expression of expressionOrder(root, node)) {
      if (expression.kind === "property") {
        if (!expression.property) { fail(node, "descriptor", "Expression property names must be nonempty"); }
        properties.add(expression.property);
      }
    }
    return properties;
  }
  function shaderInputs(descriptor: ShaderDescriptor | CustomShaderDescriptor, node: string): string[] {
    const fields = new Set<string>(); const properties = new Set<string>();
    for (const uniform of descriptor.uniforms) {
      const field = "expression" in uniform ? uniform.field : uniform.property;
      if (!field || fields.has(field)) { fail(node, "descriptor", "Uniform fields must be nonempty and unique"); }
      fields.add(field);
      if ("expression" in uniform) {
        for (const property of expressionProperties(uniform.expression, node)) { properties.add(property); }
      } else { properties.add(uniform.property); }
    }
    return [...Object.keys(descriptor.textureInputs), ...properties];
  }
  function binding(node: NodeDescriptor, field: ValueBinding): { index: number; width: number } {
    const edge = incoming.get(node.id)?.get(field.property);
    if (edge) {
      if (edge.edge_type === "control") { fail(node.id, "unsupported", "Workflow execution-control edges are not control values"); }
      const result = registers.get(identity(edge.source, edge.sourceHandle));
      if (!result) { fail(node.id, "kind", `${field.property} requires a live control value`); }
      return result;
    }
    const literal = values(node, field); const result = { index: registerCount++, width: literal.length };
    ops.push({ node: synthetic("uniform", node.id, field.property), op: "constant", domain, out: result.index, in: [], values: literal });
    constants.push({ node: node.id, field: field.property, index: result.index, values: literal });
    instructionHash(ops[ops.length - 1]);
    return result;
  }
  type EvaluatedExpression = { kind: "literal"; values: number[]; width: number } | { kind: "register"; index: number; width: number };
  function evaluateExpression(node: NodeDescriptor, field: ExpressionBinding): {
    result: EvaluatedExpression;
    materialize: () => { index: number; width: number };
  } {
    const lowered = new Map<ControlExpression, EvaluatedExpression>();
    const order = expressionOrder(field.expression, node.id);
    function materialize(expression: ControlExpression, value: EvaluatedExpression, index: number): { index: number; width: number } {
      if (value.kind === "register") { return value; }
      const result = { kind: "register" as const, index: registerCount++, width: value.width };
      const name = expression === field.expression ? synthetic("uniform", node.id, field.field) : synthetic("expression", node.id, JSON.stringify([field.field, index]));
      ops.push({ node: name, op: "constant", domain, out: result.index, in: [], values: value.values });
      instructionHash(ops[ops.length - 1]);
      lowered.set(expression, result); return result;
    }
    const positions = new Map(order.map((expression, index) => [expression, index]));
    for (let index = 0; index < order.length; index++) {
      const expression = order[index];
      if (expression.kind === "property" && incoming.get(node.id)?.has(expression.property)) {
        lowered.set(expression, { kind: "register", ...binding(node, expression) });
      } else if (expression.kind !== "operation") {
        const literal = expression.kind === "property" ? values(node, expression) : literalValues(expression.value, node.id, field.field);
        lowered.set(expression, { kind: "literal", values: literal, width: literal.length });
      } else {
        const args = expression.inputs.map((argument) => {
          const result = lowered.get(argument); if (!result) { return fail(node.id, "expression", "Missing expression input"); } return result;
        });
        const width = operationWidth(expression.op, args, node.id);
        const literals = args.flatMap((arg) => arg.kind === "literal" ? [arg.values] : []);
        const folded = literals.length === args.length ? fold(expression.op, literals, width) : undefined;
        if (folded) { lowered.set(expression, { kind: "literal", values: folded, width }); continue; }
        const inputs = expression.inputs.map((argument) => {
          const value = lowered.get(argument); const position = positions.get(argument);
          if (!value || position === undefined) { return fail(node.id, "expression", "Missing expression input"); }
          return materialize(argument, value, position).index;
        });
        const out = registerCount++;
        ops.push({ node: synthetic("expression", node.id, JSON.stringify([field.field, index])), op: expression.op, domain, out, in: inputs, values: [] });
        instructionHash(ops[ops.length - 1]);
        if (inputs.some((reg) => signalVolatile.has(reg))) { signalVolatile.add(out); }
        lowered.set(expression, { kind: "register", index: out, width });
      }
    }
    const result = lowered.get(field.expression);
    if (!result) { return fail(node.id, "expression", "Missing uniform expression"); }
    return { result, materialize: () => materialize(field.expression, result, order.length - 1) };
  }
  function expressionBinding(node: NodeDescriptor, field: ExpressionBinding): { index: number; width: number } {
    return evaluateExpression(node, field).materialize();
  }
  function validateControlOutputs(descriptor: ControlDescriptor, node: string): readonly string[] {
    if ("output" in descriptor) {
      if (!descriptor.output) { fail(node, "descriptor", "Control output must be nonempty"); }
      return [descriptor.output];
    }
    if (descriptor.op === "constant") {
      if (descriptor.outputs.length === 0) { fail(node, "descriptor", "Control outputs must be nonempty"); }
      const outNames: string[] = [];
      const propNames = new Set<string>();
      for (const entry of descriptor.outputs) {
        if (!entry.output || !entry.value.property) { fail(node, "descriptor", "Control output and property names must be nonempty"); }
        if (propNames.has(entry.value.property)) { fail(node, "descriptor", "Control output property names must be unique"); }
        propNames.add(entry.value.property);
        outNames.push(entry.output);
      }
      if (new Set(outNames).size !== outNames.length) { fail(node, "descriptor", "Control output names must be unique"); }
      return outNames;
    }
    if (descriptor.outputs.length === 0 || descriptor.outputs.length > 4) {
      fail(node, "descriptor", "Multi-output control op must declare 1 to 4 outputs");
    }
    if (descriptor.outputs.some((out) => !out) || new Set(descriptor.outputs).size !== descriptor.outputs.length) {
      fail(node, "descriptor", "Control output names must be nonempty and unique");
    }
    return descriptor.outputs;
  }
  function emitLaneExtractions(nodeId: string, vecReg: number, outputPorts: readonly string[]): void {
    const isVolatile = signalVolatile.has(vecReg);
    for (let lane = 0; lane < outputPorts.length; lane++) {
      const port = outputPorts[lane];
      const laneReg = registerCount++;
      const laneOp: ControlInstruction = {
        node: synthetic("output", nodeId, port),
        op: "lane",
        domain,
        out: laneReg,
        in: [vecReg],
        values: [lane]
      };
      ops.push(laneOp);
      instructionHash(laneOp);
      if (isVolatile) { signalVolatile.add(laneReg); }
      registers.set(identity(nodeId, port), { index: laneReg, width: 1 });
    }
  }
  function lower(node: NodeDescriptor, descriptor: ControlDescriptor): void {
    const id = node.id;
    validateControlOutputs(descriptor, id);
    if ("outputs" in descriptor && descriptor.op === "constant") {
      for (const entry of descriptor.outputs) {
        const literal = values(node, entry.value);
        const output = registerCount++;
        constants.push({ node: id, field: entry.value.property, index: output, values: literal });
        const instruction: ControlInstruction = {
          node: synthetic("output", id, entry.output),
          op: "constant",
          domain,
          out: output,
          in: [],
          values: literal
        };
        ops.push(instruction);
        instructionHash(instruction);
        registers.set(identity(id, entry.output), { index: output, width: literal.length });
      }
      loweredNodes.add(id);
      return;
    }
    if (STATEFUL.has(descriptor.op) !== ("stateVersion" in descriptor)) { fail(id, "state_version", "State version must match the operation class"); }
    let args: { index: number; width: number }[] = []; let literal: number[] = []; let width: number;
    if (descriptor.op === "constant") { literal = values(node, descriptor.value); width = literal.length; }
    else {
      if (ARITIES.get(descriptor.op) !== descriptor.inputs.length) { fail(id, "control_arity", descriptor.op); }
      args = descriptor.inputs.map((field) => binding(node, field));
      width = operationWidth(descriptor.op, args, id);
    }
    if ("outputs" in descriptor && descriptor.outputs.length !== width) {
      fail(id, "control_width", `Multi-output control op ${descriptor.op} produces width ${width} but declared ${descriptor.outputs.length} outputs`);
    }
    const output = registerCount++;
    if (descriptor.op === "constant") { constants.push({ node: id, field: descriptor.value.property, index: output, values: literal }); }
    const instruction: ControlInstruction = { node: id, op: descriptor.op, domain, out: output, in: args.map((arg) => arg.index), values: literal };
    if ("stateVersion" in descriptor) {
      integer(descriptor.stateVersion, 1, 4294967295, id);
      if (descriptor.stateVersion !== 1) { fail(id, "state_version", "Unsupported built-in control state version"); }
      const operation = { ...instruction, stateVersion: descriptor.stateVersion }; stateful.push(operation); instructionHash(operation);
      statefulOutputs.set(id, {
        register: output,
        width,
        outputs: "outputs" in descriptor ? descriptor.outputs : [descriptor.output]
      });
    } else { ops.push(instruction); instructionHash(instruction); }
    if (instruction.in.some((reg) => signalVolatile.has(reg))) { signalVolatile.add(output); }
    if ("outputs" in descriptor) {
      emitLaneExtractions(id, output, descriptor.outputs);
    } else {
      registers.set(identity(id, descriptor.output), { index: output, width });
    }
    loweredNodes.add(id);
  }
  function lowerSignalRead(nodeId: string, outputPorts: readonly string[], signalId: number, width = 1): void {
    const out = registerCount++;
    const instruction: ControlInstruction = {
      node: nodeId,
      op: "signal.read",
      domain,
      out,
      in: [],
      values: width === 1 ? [signalId] : [signalId, width]
    };
    ops.push(instruction);
    instructionHash(instruction);
    signalVolatile.add(out);
    if (outputPorts.length === 1) {
      registers.set(identity(nodeId, outputPorts[0]), { index: out, width });
    } else {
      emitLaneExtractions(nodeId, out, outputPorts);
    }
    loweredNodes.add(nodeId);
  }
  function inputPorts(descriptor: ControlDescriptor | ShaderDescriptor | CustomShaderDescriptor, node: string): string[] {
    if (descriptor.kind === "control") { validateControlOutputs(descriptor, node); }
    const ports = (descriptor.kind === "shader" || descriptor.kind === "custom-shader") ? shaderInputs(descriptor, node) : descriptor.op === "constant" ? [] : descriptor.inputs.map((field) => field.property);
    if (ports.some((port) => !port) || new Set(ports).size !== ports.length) { fail(node, "descriptor", "Descriptor input names overlap or are empty"); }
    return ports;
  }
  function lowerRegion(seeds: readonly string[]): void {
    const region = new Map<string, ControlDescriptor>(); const pending = [...seeds];
    while (pending.length) {
      const id = pending.pop(); if (id === undefined || region.has(id)) { continue; }
      const node = nodes.get(id); const descriptor = node && input.descriptors.get(node.type);
      if (!node || descriptor?.kind !== "control") { fail(id, "kind", "Audio parameters require live control producers"); }
      const allowed = new Set(inputPorts(descriptor, id));
      for (const [port, edge] of incoming.get(id) ?? []) {
        if (!allowed.has(port)) { fail(id, "port", port); }
        if (edge.edge_type === "control") { fail(id, "unsupported", "Workflow execution-control edges are not control values"); }
        pending.push(edge.source);
      }
      region.set(id, descriptor);
    }
    const degree = new Map<string, number>(); const consumers = new Map<string, string[]>();
    for (const id of [...region.keys()].sort(compareNames)) { degree.set(id, 0); consumers.set(id, []); }
    for (const id of degree.keys()) {
      for (const edge of incoming.get(id)?.values() ?? []) {
        degree.set(id, (degree.get(id) ?? 0) + 1); consumers.get(edge.source)?.push(id);
      }
    }
    const queue = [...degree.keys()].filter((id) => degree.get(id) === 0); let count = 0;
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const id = queue[cursor]; const node = nodes.get(id); const descriptor = region.get(id);
      if (!node || !descriptor) { fail(id, "descriptor", id); }
      lower(node, descriptor); count++;
      for (const target of consumers.get(id) ?? []) {
        const remaining = (degree.get(target) ?? 0) - 1; degree.set(target, remaining);
        if (remaining === 0) { queue.push(target); }
      }
    }
    if (count !== region.size) { fail([...degree.keys()].find((id) => (degree.get(id) ?? 0) > 0) ?? "$control", "cycle", "Control graph contains a cycle"); }
  }
  function initialExpressionScalar(
    node: NodeDescriptor,
    field: ExpressionBinding,
    skipConnectedProperties = false
  ): number | undefined {
    const evaluated = new Map<ControlExpression, number[]>();
    const order = expressionOrder(field.expression, node.id);
    for (const expression of order) {
      if (expression.kind === "literal") {
        evaluated.set(expression, literalValues(expression.value, node.id, field.field));
        continue;
      }
      if (expression.kind === "property") {
        if (skipConnectedProperties && incoming.get(node.id)?.has(expression.property)) {
          return undefined;
        }
        evaluated.set(expression, values(node, expression));
        continue;
      }
      const args: number[][] = [];
      for (const argument of expression.inputs) {
        const value = evaluated.get(argument);
        if (!value) { return undefined; }
        args.push(value);
      }
      const width = operationWidth(expression.op, args.map((arg) => ({ width: arg.length })), node.id);
      const lanes: number[] = [];
      for (let lane = 0; lane < width; lane++) {
        const inputAt = (port: number) => args[port][args[port].length === 1 ? 0 : lane];
        let laneValue: number;
        switch (expression.op) {
          case "time.seconds": case "time.beats": case "time.frame": laneValue = 0; break;
          case "time.dt": laneValue = session.quantum / session.sampleRate; break;
          case "output.width": laneValue = session.width; break;
          case "output.height": laneValue = session.height; break;
          case "add": laneValue = inputAt(0) + inputAt(1); break;
          case "subtract": laneValue = inputAt(0) - inputAt(1); break;
          case "multiply": laneValue = inputAt(0) * inputAt(1); break;
          case "divide": laneValue = inputAt(1) === 0 ? 0 : inputAt(0) / inputAt(1); break;
          case "min": laneValue = inputAt(1) < inputAt(0) ? inputAt(1) : inputAt(0); break;
          case "max": laneValue = inputAt(0) < inputAt(1) ? inputAt(1) : inputAt(0); break;
          case "less": laneValue = Number(inputAt(0) < inputAt(1)); break;
          case "equal": laneValue = Number(inputAt(0) === inputAt(1)); break;
          case "remap": {
            const range = inputAt(2) - inputAt(1);
            laneValue = range === 0 ? inputAt(3) : inputAt(3) + (inputAt(0) - inputAt(1)) / range * (inputAt(4) - inputAt(3));
            break;
          }
          case "vec2": case "vec3": case "vec4": laneValue = args[lane][0]; break;
          case "pow": laneValue = nativePower(inputAt(0), inputAt(1)); break;
          case "tanh": laneValue = nativeHyperbolicTangent(inputAt(0)); break;
          default: return undefined;
        }
        lanes.push(laneValue);
      }
      evaluated.set(expression, lanes);
    }
    const result = evaluated.get(field.expression);
    if (!result || result.length !== 1 || !Number.isFinite(result[0])) { return undefined; }
    return result[0];
  }
  return {
    inputPorts, lower, lowerSignalRead, lowerRegion, bind: binding, expressionProperties, initialExpressionScalar,
    dspExpression(node: NodeDescriptor, field: ExpressionBinding): EvaluatedExpression { return evaluateExpression(node, field).result; },
    isSignalVolatile(index: number): boolean { return signalVolatile.has(index); },
    outputOf(nodeId: string, outputPort: string): { index: number; width: number } | undefined {
      return registers.get(identity(nodeId, outputPort));
    },
    statefulOutputOf(nodeId: string): { register: number; width: number; outputs: readonly string[] } | undefined {
      return statefulOutputs.get(nodeId);
    },
    uniform(node: NodeDescriptor, field: ValueBinding | ExpressionBinding) { return "expression" in field ? expressionBinding(node, field) : binding(node, field); },
    hash(index: number): string {
      const result = registerHashes.get(index); if (!result) { return fail("$control", "register", "Missing logical control producer"); } return result;
    },
    program() {
      const limits = PLAN_SCHEMA.properties.control.properties;
      if (registerCount > limits.registers.maximum) { fail("$control", "limit", "Too many control registers"); }
      if (ops.length > limits.ops.maxItems) { fail("$control", "limit", "Too many control operations"); }
      if (stateful.length > limits.stateful.maxItems) { fail("$control", "limit", "Too many stateful control operations"); }
      return { registers: registerCount, ops, stateful };
    },
    /** One param per property-sourced constant register, in lowering order. */
    params(allocation: { slot(node: string, field: string): number }): PlanParameter[] {
      return constants.map((constant) => ({ slot: allocation.slot(constant.node, constant.field), node: constant.node, field: constant.field,
        value: constant.values.length === 1 ? constant.values[0] : constant.values, smooth: "none" as const,
        ...(domain === "render" ? { sync: "immediate" as const, renderConstant: constant.index } : { sync: "audio" as const, audioConstant: constant.index }) }));
    },
    stateKeys() { return stateful.map((op) => ({ node: op.node, kind: "control" as const, key: stateKey(op.node, op.op, op.stateVersion, session) })); },
    nodeIds(): ReadonlySet<string> { return loweredNodes; }
  };
}
