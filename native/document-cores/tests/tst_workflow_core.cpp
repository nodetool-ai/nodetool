#include "common/id_seed.h"
#include "common/save_json.h"
#include "workflow/code_inference.h"
#include "workflow/workflow_c_abi.h"
#include "workflow/workflow_core.h"

#include <clocale>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace {

using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::workflow::UniqueNtWorkflowHandle;
using nodetool::document_cores::workflow::WorkflowDocumentCore;
using nodetool::document_cores::workflow::analyzeCodeBody;
using nodetool::document_cores::workflow::inferredCodeInputNames;
using nodetool::document_cores::workflow::inferredCodeOutputNames;
using nodetool::document_cores::workflow::makeNtWorkflowHandle;
namespace savejson = nodetool::document_cores::savejson;

// Per-run test context owned by main() (ASTRA-DOC-CPP-167).
struct TestContext {
    int failures = 0;
};

void expectTrue(TestContext& ctx, std::string_view label, bool cond) {
    if (!cond) {
        std::cerr << "FAIL [" << label << "]: condition was false\n";
        ++ctx.failures;
    }
}

void expectEq(TestContext& ctx, std::string_view label, std::string_view actual, std::string_view expected) {
    if (actual != expected) {
        std::cerr << "FAIL [" << label << "]: expected \"" << expected
                  << "\", got \"" << actual << "\"\n";
        ++ctx.failures;
    }
}

void expectVecEq(
    TestContext& ctx,
    std::string_view label,
    const std::vector<std::string>& actual,
    const std::vector<std::string>& expected) {
    if (actual != expected) {
        std::cerr << "FAIL [" << label << "]: vector mismatch (actual size=" << actual.size()
                  << ", expected size=" << expected.size() << ")\n";
        ++ctx.failures;
    }
}

std::string defaultContracts() {
    return R"({
        "nodetool.text.Text": {
            "properties": [
                {"name": "text", "type": {"type": "str"}, "default": "hello"},
                {"name": "hidden_opt", "type": {"type": "str"}, "default": "v1"}
            ],
            "outputs": [{"name": "output", "type": {"type": "str"}}],
            "inline_fields": ["text"],
            "input_fields": []
        },
        "nodetool.text.Concat": {
            "properties": [
                {"name": "a", "type": {"type": "str"}, "default": ""},
                {"name": "items", "type": {"type": "list", "type_args": [{"type": "str"}]}},
                {"name": "any_items", "type": {"type": "list", "type_args": [{"type": "any"}]}}
            ],
            "outputs": [{"name": "output", "type": {"type": "str"}}],
            "inline_fields": ["a"],
            "supports_dynamic_inputs": true,
            "supports_dynamic_outputs": true,
            "allowed_dynamic_slot_types": ["str", "int", "list[str]"]
        },
        "nodetool.control.Loop": {
            "properties": [
                {"name": "initial", "type": {"type": "any"}},
                {"name": "next", "type": {"type": "any"}},
                {"name": "condition", "type": {"type": "bool"}}
            ],
            "outputs": [{"name": "value", "type": {"type": "any"}}],
            "loop_feedback_ports": ["next", "condition"]
        },
        "nodetool.control.Reroute": {
            "properties": [{"name": "input_value", "type": {"type": "any"}, "default": null}],
            "outputs": [{"name": "output", "type": {"type": "any"}}]
        },
        "nodetool.code.Code": {
            "properties": [{"name": "code", "type": {"type": "str"}, "default": ""}],
            "outputs": [],
            "supports_dynamic_inputs": true,
            "supports_dynamic_outputs": true
        },
        "nodetool.workflows.base_node.Group": {
            "properties": [{"name": "headline", "type": {"type": "str"}, "default": "Group"}],
            "outputs": []
        },
        "nodetool.workflows.base_node.Comment": {
            "properties": [{"name": "comment", "type": {"type": "str"}, "default": ""}],
            "outputs": []
        },
        "nodetool.workflows.subgraph.Subgraph": {
            "properties": [],
            "outputs": []
        }
    })";
}

void testCodeInference(TestContext& ctx) {
    // Comments, strings, nested templates, regex vs division
    const std::string tricky = R"JS(
        // inputs.commented_out
        /* inputs.block_commented */
        const s = "inputs.in_string";
        const t = `prefix ${`inner ${inputs.nested_tpl} end`} ${inputs["bracket_in"]}`;
        const re = /inputs\.fake_regex\/not_div/gi;
        const ratio = 100 / inputs.denom / inputs.factor;
        function helper() { return { ignored_nested: 1 }; }
        const arrow = (x) => { return { ignored_arrow: x }; };
        const obj = { m() { return { ignored_method: 2 }; } };
        const v = stream("stream_a");
        const f = stream.first("stream_b");
        const o = stream.open("stream_c");
        return { final_out: ratio + t.length, extra: v };
    )JS";
    expectVecEq(ctx, "code_inference tricky inputs",
                inferredCodeInputNames(tricky),
                {"nested_tpl", "bracket_in", "denom", "factor", "stream_a", "stream_b", "stream_c"});
    expectVecEq(ctx, "code_inference tricky outputs",
                inferredCodeOutputNames(tricky),
                {"final_out", "extra"});

    // Destructuring shadowing of inputs and stream
    const std::string shadowed = R"JS(
        const { a: inputs, b: [stream] } = getState();
        const x = inputs.should_ignore;
        stream("also_ignored");
        emit("emitted_ok", x);
    )JS";
    expectVecEq(ctx, "code_inference shadowed inputs", inferredCodeInputNames(shadowed), {});
    expectVecEq(ctx, "code_inference shadowed outputs", inferredCodeOutputNames(shadowed), {"emitted_ok"});

    // Ternary returnShapes
    const std::string ternary = R"JS(
        return inputs.flag ? { a: 1, b: 2 } : { a: 3 };
    )JS";
    const auto res = analyzeCodeBody(ternary);
    expectTrue(ctx, "ternary parseOk", res.parseOk);
    expectTrue(ctx, "ternary has 1 top-level return", res.topLevelReturnShapes.size() == 1U);
    expectTrue(ctx, "ternary splits into 2 shapes", res.topLevelReturnShapes[0].size() == 2U);
    expectVecEq(ctx, "ternary branch 0 keys", res.topLevelReturnShapes[0][0].keys, {"a", "b"});
    expectVecEq(ctx, "ternary branch 1 keys", res.topLevelReturnShapes[0][1].keys, {"a"});
    expectVecEq(ctx, "ternary inferredOutputs skips multi-shape", res.inferredOutputs, {});

    // Syntax error returns empty
    const auto broken = analyzeCodeBody("const x = `unterminated ${inputs.a");
    expectTrue(ctx, "syntax error parseOk=false", !broken.parseOk);
    expectTrue(ctx, "syntax error empty inputs", broken.inferredInputs.empty());
    expectTrue(ctx, "syntax error empty outputs", broken.inferredOutputs.empty());

    // ASTRA-DOC-CPP-8: unary chains, right-assoc **, nested class heritage depth limits
    std::string unary300;
    unary300.assign(300U, '!');
    unary300 += "inputs.key;";
    const auto unaryRes = analyzeCodeBody(unary300);
    expectTrue(ctx, "CPP-8 300 unary bangs rejected", !unaryRes.parseOk);

    std::string pow300 = "a";
    for (int i = 0; i < 300; ++i) {
        pow300 += "**a";
    }
    pow300 += ";";
    const auto powRes = analyzeCodeBody(pow300);
    expectTrue(ctx, "CPP-8 300 exponentiation chain rejected", !powRes.parseOk);

    std::string cls300;
    for (int i = 0; i < 300; ++i) {
        cls300 += "class extends ";
    }
    cls300 += "Base {}";
    for (int i = 0; i < 300; ++i) {
        cls300 += " {}";
    }
    const auto clsRes = analyzeCodeBody(cls300);
    expectTrue(ctx, "CPP-8 deep class heritage rejected", !clsRes.parseOk);

    // ASTRA-DOC-CPP-9: unpaired surrogate escape must NOT emit invalid UTF-8
    const auto surrRes = analyzeCodeBody(R"JS(inputs["\ud800"];)JS");
    expectTrue(ctx, "CPP-9 unpaired surrogate rejected", !surrRes.parseOk);
    expectTrue(ctx, "CPP-9 unpaired surrogate empty inputs", surrRes.inputsRead.empty());

    // ASTRA-DOC-CPP-117: Unicode whitespace and escaped identifier start
    const auto enSpaceRes = analyzeCodeBody("inputs.x\xE2\x80\x82;");
    expectTrue(ctx, "CPP-117 EN SPACE terminates identifier", enSpaceRes.parseOk);
    expectVecEq(ctx, "CPP-117 EN SPACE not part of name", enSpaceRes.inferredInputs, {"x"});

    const auto badEscIdent = analyzeCodeBody(R"JS(inputs.\u0030bad;)JS");
    expectTrue(ctx, "CPP-117 escaped digit ident start rejected", !badEscIdent.parseOk);

    // ASTRA-DOC-CPP-118: malformed JS rejected
    expectTrue(ctx, "CPP-118 bare 0x rejected", !analyzeCodeBody("return {x:0x};").parseOk);
    expectTrue(ctx, "CPP-118 invalid regex flags rejected", !analyzeCodeBody("return {x:/foo/zz};").parseOk);
    expectTrue(ctx, "CPP-118 bare try {} rejected", !analyzeCodeBody("try {}").parseOk);
    expectTrue(ctx, "CPP-118 uninitialized const rejected", !analyzeCodeBody("const x;").parseOk);
    expectTrue(ctx, "CPP-118 invalid same-line ASI rejected", !analyzeCodeBody("const a = 1 const b = 2").parseOk);

    // ASTRA-DOC-CPP-119: arrow defaults with division and template literals
    const auto arrowDiv = analyzeCodeBody("const f=(x=inputs.limit/2)=>x;return {result:f()};");
    expectTrue(ctx, "CPP-119 arrow default division parseOk", arrowDiv.parseOk);
    expectVecEq(ctx, "CPP-119 arrow default division inputs", arrowDiv.inferredInputs, {"limit"});
    expectVecEq(ctx, "CPP-119 arrow default division outputs", arrowDiv.inferredOutputs, {"result"});

    const auto arrowTpl = analyzeCodeBody("const f=(x=`hi ${inputs.name}`)=>x;return {out:f()};");
    expectTrue(ctx, "CPP-119 arrow default template parseOk", arrowTpl.parseOk);
    expectVecEq(ctx, "CPP-119 arrow default template inputs", arrowTpl.inferredInputs, {"name"});
    expectVecEq(ctx, "CPP-119 arrow default template outputs", arrowTpl.inferredOutputs, {"out"});

    // ASTRA-DOC-CPP-120: final bare expression in lookahead cache
    const auto trailingIdent = analyzeCodeBody("return {pass:inputs.a}; foo");
    expectTrue(ctx, "CPP-120 trailing ident parseOk", trailingIdent.parseOk);
    expectVecEq(ctx, "CPP-120 trailing ident inputs", trailingIdent.inferredInputs, {"a"});
    expectVecEq(ctx, "CPP-120 trailing ident outputs", trailingIdent.inferredOutputs, {"pass"});

    // ASTRA-DOC-CPP-121: nested output calls preserve source order
    const auto nestedCalls = analyzeCodeBody(R"JS(emit("outer", output("inner", 1));)JS");
    expectTrue(ctx, "CPP-121 nested output parseOk", nestedCalls.parseOk);
    expectVecEq(ctx, "CPP-121 nested output source order", nestedCalls.outputCallNames, {"outer", "inner"});

    // ASTRA-DOC-CPP-122: shorthand {inputs} sets inputsOpaque
    const auto shorthandInputs = analyzeCodeBody("return {inputs};");
    expectTrue(ctx, "CPP-122 shorthand inputs parseOk", shorthandInputs.parseOk);
    expectTrue(ctx, "CPP-122 shorthand inputs sets inputsOpaque", shorthandInputs.inputsOpaque);
}

void testAllWorkflowOpsAndContracts(TestContext& ctx) {
    WorkflowDocumentCore core;
    const std::string seed = "0123456789abcdef0123456789abcdef";
    const std::string contracts = defaultContracts();

    // Missing contract refusal
    const auto missingRes = core.applyOp(
        R"({"op":"addNode","node":{"id":"n0","type":"nodetool.text.Text"}})",
        seed, 0, "{}");
    expectTrue(ctx, "missing contract refused", !missingRes.ok);
    expectEq(ctx, "missing contract code", missingRes.errorCode, "missing_node_type_contract");

    // addNode seeds defaults + deterministic ID when omitted
    const auto addN1 = core.applyOp(
        R"({"op":"addNode","node":{"id":"n1","type":"nodetool.text.Text","ui_properties":{"position":{"x":10,"y":20}}}})",
        seed, 0, contracts);
    expectTrue(ctx, "addNode n1 ok", addN1.ok && addN1.changed);
    expectEq(ctx, "addNode seeded default", addN1.document["graph"]["nodes"][0]["data"]["text"].get<std::string>(), "hello");

    const auto addN2 = core.applyOp(
        R"({"op":"addNode","node":{"type":"nodetool.text.Concat","ui_properties":{"position":{"x":200,"y":20}}}})",
        seed, 1, contracts);
    expectTrue(ctx, "addNode n2 minted ok", addN2.ok && addN2.changed);
    const std::string n2Id = addN2.idMap["node"].get<std::string>();
    expectEq(ctx, "addNode deterministic minted id", n2Id, mintDeterministicId(seed, 1, 0));

    // addEdge: duplicate idempotent, single-input replacement, collectsEdges list[str] vs list[any], exposeConnectedInput, declareDynamicInput
    const auto addE1 = core.applyOp(
        R"({"op":"addEdge","edge":{"source":"n1","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"a"}})",
        seed, 2, contracts);
    expectTrue(ctx, "addEdge e1 ok", addE1.ok && addE1.changed);
    const std::string e1Id = addE1.idMap["edge"].get<std::string>();
    expectEq(ctx, "addEdge deterministic id", e1Id, mintDeterministicId(seed, 2, 0));

    // Duplicate edge is idempotent no-op
    const auto dupEdge = core.applyOp(
        R"({"op":"addEdge","edge":{"source":"n1","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"a"}})",
        seed, 3, contracts);
    expectTrue(ctx, "duplicate edge ok & unchanged", dupEdge.ok && !dupEdge.changed);

    // Preserve node.data[prop] on connected input
    const auto setA = core.applyOp(
        R"({"op":"setProperty","id":")" + n2Id + R"(","name":"a","value":"preserved"})",
        seed, 4, contracts);
    expectTrue(ctx, "setProperty on connected input preserved", setA.ok);

    // Add third node to verify scalar / list[any] single-input replacement vs list[str] multi-edge collection
    const auto addN3 = core.applyOp(
        R"({"op":"addNode","node":{"id":"n3","type":"nodetool.text.Text","ui_properties":{"position":{"x":10,"y":120}}}})",
        seed, 5, contracts);
    expectTrue(ctx, "addNode n3 ok", addN3.ok);

    // Replace existing incoming edge on scalar 'a'
    const auto replaceScalar = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_replace","source":"n3","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"a"}})",
        seed, 6, contracts);
    expectTrue(ctx, "scalar replacement ok", replaceScalar.ok && replaceScalar.changed);
    expectTrue(ctx, "scalar replacement removed old edge", replaceScalar.document["graph"]["edges"].size() == 1U);
    expectEq(ctx, "scalar replacement preserved data.a",
             replaceScalar.document["graph"]["nodes"][1]["data"]["a"].get<std::string>(), "preserved");

    // Concrete list[str] collects multiple edges
    const auto listE1 = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"el1","source":"n1","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"items"}})",
        seed, 7, contracts);
    const auto listE2 = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"el2","source":"n3","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"items"}})",
        seed, 8, contracts);
    expectTrue(ctx, "list[str] collects both edges", listE1.ok && listE2.ok && listE2.document["graph"]["edges"].size() == 3U);

    // list[any] replaces existing incoming edge
    const auto anyE1 = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"ea1","source":"n1","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"any_items"}})",
        seed, 9, contracts);
    const auto anyE2 = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"ea2","source":"n3","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"any_items"}})",
        seed, 10, contracts);
    expectTrue(ctx, "list[any] replaces old edge", anyE1.ok && anyE2.ok && anyE2.document["graph"]["edges"].size() == 4U);

    // exposeConnectedInput for hidden_opt on n1
    const auto exposeRes = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_exp","source":"n3","sourceHandle":"output","target":"n1","targetHandle":"hidden_opt"}})",
        seed, 11, contracts);
    expectTrue(ctx, "exposeConnectedInput ok", exposeRes.ok);
    expectEq(ctx, "hidden_opt exposed",
             exposeRes.document["graph"]["nodes"][0]["ui_properties"]["exposed_inputs"][0].get<std::string>(),
             "hidden_opt");

    // Cycle rejection (n1 -> n2 -> n1)
    const auto cycleRes = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_cyc","source":")" + n2Id + R"(","sourceHandle":"output","target":"n1","targetHandle":"text"}})",
        seed, 12, contracts);
    expectTrue(ctx, "cycle rejected", !cycleRes.ok);
    expectEq(ctx, "cycle code", cycleRes.errorCode, "cycle_detected");

    // Loop feedback port allows cycle
    const auto addLoop = core.applyOp(
        R"({"op":"addNode","node":{"id":"loop1","type":"nodetool.control.Loop"}})",
        seed, 13, contracts);
    expectTrue(ctx, "addLoop ok", addLoop.ok);
    const auto loopFwd = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_lfwd","source":"loop1","sourceHandle":"value","target":"n3","targetHandle":"text"}})",
        seed, 14, contracts);
    const auto loopBack = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_lback","source":"n3","sourceHandle":"output","target":"loop1","targetHandle":"next"}})",
        seed, 15, contracts);
    expectTrue(ctx, "loop feedback cycle allowed", loopFwd.ok && loopBack.ok);

    // insertReroute deterministic IDs + idMap
    const auto rerouteRes = core.applyOp(
        R"({"op":"insertReroute","id":"e_replace","position":{"x":100,"y":60}})",
        seed, 16, contracts);
    expectTrue(ctx, "insertReroute ok", rerouteRes.ok);
    expectEq(ctx, "reroute id deterministic", rerouteRes.idMap["reroute"].get<std::string>(), mintDeterministicId(seed, 16, 0));
    expectEq(ctx, "upstreamEdge id deterministic", rerouteRes.idMap["upstreamEdge"].get<std::string>(), mintDeterministicId(seed, 16, 1));

    // groupNodes + undo via applyDelta(inverseDelta) + redo via applyDelta(delta)
    const std::string snapBeforeGroup = core.getSnapshot(0);
    const auto grpRes = core.applyOp(
        R"({"op":"groupNodes","ids":["n1","n3"],"title":"MyGroup"})",
        seed, 17, contracts);
    expectTrue(ctx, "groupNodes ok", grpRes.ok && grpRes.changed);
    const std::string grpId = grpRes.idMap["group"].get<std::string>();
    expectEq(ctx, "group id deterministic", grpId, mintDeterministicId(seed, 17, 0));
    const std::string snapAfterGroup = core.getSnapshot(0);

    const auto undoGrp = core.applyDelta(savejson::stringify(grpRes.inverseDelta, 0));
    expectTrue(ctx, "undo groupNodes ok", undoGrp.ok && undoGrp.changed);
    expectEq(ctx, "undo restores exact snapshot", core.getSnapshot(0), snapBeforeGroup);

    const auto redoGrp = core.applyDelta(savejson::stringify(grpRes.delta, 0));
    expectTrue(ctx, "redo groupNodes ok", redoGrp.ok && redoGrp.changed);
    expectEq(ctx, "redo restores exact snapshot", core.getSnapshot(0), snapAfterGroup);

    // removeNodes cascadeChildren=false promotes children preserving absolute positions
    const auto rmGroupNoCascade = core.applyOp(
        R"({"op":"removeNodes","ids":[")" + grpId + R"("],"cascadeChildren":false})",
        seed, 18, contracts);
    expectTrue(ctx, "removeNodes cascadeChildren=false ok", rmGroupNoCascade.ok);
    bool foundN1 = false;
    for (const auto& n : rmGroupNoCascade.document["graph"]["nodes"]) {
        if (n["id"].get<std::string>() == "n1") {
            foundN1 = true;
            expectTrue(ctx, "n1 promoted without parent_id", !n.contains("parent_id"));
            expectTrue(ctx, "n1 x preserved at 10", n["ui_properties"]["position"]["x"].get<double>() == 10.0);
            expectTrue(ctx, "n1 y preserved at 20", n["ui_properties"]["position"]["y"].get<double>() == 20.0);
        }
    }
    expectTrue(ctx, "n1 survived non-cascading group delete", foundN1);

    // Code node inference + connected outgoing handle retention
    const auto addCode = core.applyOp(
        R"({"op":"addNode","node":{"id":"code1","type":"nodetool.code.Code","data":{"code":"return { a: inputs.x, b: 2 };"}}})",
        seed, 19, contracts);
    expectTrue(ctx, "addCode ok", addCode.ok);
    const auto connectCodeOut = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_code_a","source":"code1","sourceHandle":"a","target":"n1","targetHandle":"text"}})",
        seed, 20, contracts);
    expectTrue(ctx, "connect code output a ok", connectCodeOut.ok);

    // Update code so only 'c' is inferred: disconnected 'b' is dropped, connected 'a' is retained!
    const auto editCode = core.applyOp(
        R"({"op":"setProperty","id":"code1","name":"code","value":"return { c: inputs.y };"})",
        seed, 21, contracts);
    expectTrue(ctx, "editCode ok", editCode.ok);
    for (const auto& n : editCode.document["graph"]["nodes"]) {
        if (n["id"].get<std::string>() == "code1") {
            expectTrue(ctx, "manual/prior input x preserved", n["dynamic_properties"].contains("x"));
            expectTrue(ctx, "new input y added", n["dynamic_properties"].contains("y"));
            expectTrue(ctx, "new output c present", n["dynamic_outputs"].contains("c"));
            expectTrue(ctx, "connected output a retained", n["dynamic_outputs"].contains("a"));
            expectTrue(ctx, "disconnected output b removed", !n["dynamic_outputs"].contains("b"));
        }
    }

    // applyBatch atomicity & failedIndex
    const std::string snapBeforeBatch = core.getSnapshot(0);
    const auto failBatch = core.applyBatch(
        R"([
            {"op":"setWorkflowMeta","name":"WillRollback"},
            {"op":"removeEdge","id":"nonexistent_edge"}
        ])",
        seed, contracts);
    expectTrue(ctx, "failing batch returns ok=false", !failBatch.ok);
    expectTrue(ctx, "failing batch sets failedIndex=1", failBatch.failedIndex.has_value() && *failBatch.failedIndex == 1U);
    expectEq(ctx, "failing batch rolls back completely", core.getSnapshot(0), snapBeforeBatch);

    // C ABI dispose & post-dispose behavior using RAII factory (ASTRA-DOC-CPP-168)
    UniqueNtWorkflowHandle h = makeNtWorkflowHandle();
    expectTrue(ctx, "makeNtWorkflowHandle non-null", h != nullptr);
    nt_wf_dispose(h.get());
    nt_wf_dispose(h.get());
    expectTrue(ctx, "nt_wf_is_disposed == 1", nt_wf_is_disposed(h.get()) == 1);
    const auto afterDispose = nt_wf_get_snapshot(h.get(), 0);
    expectTrue(ctx, "post-dispose returns ERR_DISPOSED", afterDispose == NT_DOC_ERR_DISPOSED);
}

void testAstraRegressions(TestContext& ctx) {
    const std::string seed = "0123456789abcdef0123456789abcdef";
    savejson::Ordered contractObj = savejson::Ordered::parse(defaultContracts());
    contractObj["nodetool.math.Int"] = savejson::Ordered::parse(R"({
        "properties": [],
        "outputs": [{"name": "output", "type": {"type": "int"}}]
    })");
    contractObj["nodetool.math.Bool"] = savejson::Ordered::parse(R"({
        "properties": [],
        "outputs": [{"name": "output", "type": {"type": "bool"}}]
    })");
    contractObj["nodetool.text.IntOnlyDyn"] = savejson::Ordered::parse(R"({
        "properties": [],
        "outputs": [{"name": "output", "type": {"type": "int"}}],
        "supports_dynamic_inputs": true,
        "allowed_dynamic_slot_types": ["int"]
    })");
    contractObj["nodetool.stream.Producer"] = savejson::Ordered::parse(R"({
        "properties": [],
        "outputs": [{"name": "items", "type": {"type": "str"}}],
        "output_correlation": {"items": {"kind": "chunk", "source": "__execution__"}}
    })");
    contractObj["nodetool.workflows.app_node.App"] = savejson::Ordered::parse(R"({
        "properties": [],
        "outputs": []
    })");
    const std::string extContracts = savejson::stringify(contractObj, 0);

    // ASTRA-DOC-CPP-6: beforeCommit throw leaves doc_ and revision_ untouched
    {
        WorkflowDocumentCore core;
        const auto initRes = core.init(R"({"id":"w0","name":"Init","revision":2,"graph":{"nodes":[],"edges":[]}})");
        expectTrue(ctx, "CPP-6 init ok", initRes.ok);
        const std::string snapBefore = core.getSnapshot(0);
        bool caught = false;
        try {
            (void)core.applyOp(R"({"op":"setWorkflowMeta","name":"Changed"})", seed, 0, extContracts, true,
                               [](const auto&) { throw std::runtime_error("simulated oom"); });
        } catch (const std::runtime_error&) {
            caught = true;
        }
        expectTrue(ctx, "CPP-6 exception propagated", caught);
        expectTrue(ctx, "CPP-6 revision unchanged on throw", core.revision() == 2);
        expectEq(ctx, "CPP-6 snapshot unchanged on throw", core.getSnapshot(0), snapBefore);
    }

    // ASTRA-DOC-CPP-12: revision sync, exclusion from delta, negative & INT64_MAX rejected
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-12 negative revision rejected",
                   !core.init(R"({"revision":-1,"graph":{"nodes":[],"edges":[]}})").ok);
        expectTrue(ctx, "CPP-12 INT64_MAX revision rejected",
                   !core.init(R"({"revision":9223372036854775807,"graph":{"nodes":[],"edges":[]}})").ok);

        const auto init5 = core.init(R"({"id":"w1","name":"N1","revision":5,"graph":{"nodes":[],"edges":[]}})");
        expectTrue(ctx, "CPP-12 init rev 5 ok", init5.ok && init5.revision == 5);
        const auto edit = core.applyOp(R"({"op":"setWorkflowMeta","name":"N2"})", seed, 0, extContracts);
        expectTrue(ctx, "CPP-12 edit ok rev 6", edit.ok && edit.changed && edit.revision == 6);
        expectTrue(ctx, "CPP-12 snapshot synced to rev 6", edit.document["revision"].get<std::int64_t>() == 6);
        expectTrue(ctx, "CPP-12 revision excluded from delta",
                   !edit.delta["meta"]["set"].contains("revision"));

        WorkflowDocumentCore reopened;
        expectTrue(ctx, "CPP-12 reopen snapshot ok", reopened.init(core.getSnapshot(0)).ok);
        const auto edit2 = reopened.applyOp(R"({"op":"setWorkflowMeta","name":"N3"})", seed, 1, extContracts);
        expectTrue(ctx, "CPP-12 reopened edit advances to rev 7", edit2.ok && edit2.revision == 7);
    }

    // ASTRA-DOC-CPP-14: ID-less edges use replace delta and preserve both rows on undo
    {
        WorkflowDocumentCore core;
        WorkflowDocumentCore mirror;
        const std::string initDoc = R"({
            "graph": {
                "nodes": [
                    {"id":"a","type":"nodetool.text.Text"},
                    {"id":"b","type":"nodetool.text.Text"},
                    {"id":"c","type":"nodetool.text.Concat"}
                ],
                "edges": [
                    {"source":"a","sourceHandle":"output","target":"c","targetHandle":"items"},
                    {"source":"b","sourceHandle":"output","target":"c","targetHandle":"items"}
                ]
            }
        })";
        expectTrue(ctx, "CPP-14 init core", core.init(initDoc).ok);
        expectTrue(ctx, "CPP-14 init mirror", mirror.init(initDoc).ok);
        const std::string snapBefore = core.getSnapshot(0);
        const auto rm = core.applyOp(R"({"op":"removeNodes","ids":["a"]})", seed, 0, extContracts);
        expectTrue(ctx, "CPP-14 removeNodes ok", rm.ok && rm.changed);
        expectTrue(ctx, "CPP-14 delta uses replace", rm.delta["edges"].contains("replace"));
        const auto mApply = mirror.applyDelta(savejson::stringify(rm.delta, 0));
        expectTrue(ctx, "CPP-14 mirror apply ok", mApply.ok && mApply.changed);
        expectEq(ctx, "CPP-14 mirror matches core", mirror.getSnapshot(0), core.getSnapshot(0));
        const auto undo = core.applyDelta(savejson::stringify(rm.inverseDelta, 0));
        expectTrue(ctx, "CPP-14 undo restores both ID-less edges", undo.ok && core.getSnapshot(0) == snapBefore);
    }

    // ASTRA-DOC-CPP-15: row order preserved on inverse, order-only replaceGraph detected, optional links presence restored
    {
        WorkflowDocumentCore core;
        const std::string initDoc = R"({
            "graph": {
                "nodes": [
                    {"id":"a","type":"nodetool.text.Text"},
                    {"id":"b","type":"nodetool.text.Text"},
                    {"id":"c","type":"nodetool.text.Concat"}
                ],
                "edges": [
                    {"id":"e1","source":"a","sourceHandle":"output","target":"c","targetHandle":"items"},
                    {"id":"e2","source":"b","sourceHandle":"output","target":"c","targetHandle":"items"}
                ]
            }
        })";
        expectTrue(ctx, "CPP-15 init", core.init(initDoc).ok);
        const std::string snapBefore = core.getSnapshot(0);
        const auto rmE1 = core.applyOp(R"({"op":"removeEdge","id":"e1"})", seed, 0, extContracts);
        expectTrue(ctx, "CPP-15 removeEdge ok", rmE1.ok && rmE1.changed);
        const auto undoE1 = core.applyDelta(savejson::stringify(rmE1.inverseDelta, 0));
        expectTrue(ctx, "CPP-15 undo restores order", undoE1.ok);
        expectEq(ctx, "CPP-15 edge 0 is e1", core.document()["graph"]["edges"][0]["id"].get<std::string>(), "e1");
        expectEq(ctx, "CPP-15 edge 1 is e2", core.document()["graph"]["edges"][1]["id"].get<std::string>(), "e2");
        expectEq(ctx, "CPP-15 exact snapshot restored", core.getSnapshot(0), snapBefore);

        const auto reorder = core.applyOp(
            R"({"op":"replaceGraph","graph":{
                "nodes":[
                    {"id":"a","type":"nodetool.text.Text"},
                    {"id":"b","type":"nodetool.text.Text"},
                    {"id":"c","type":"nodetool.text.Concat"}
                ],
                "edges":[
                    {"id":"e2","source":"b","sourceHandle":"output","target":"c","targetHandle":"items"},
                    {"id":"e1","source":"a","sourceHandle":"output","target":"c","targetHandle":"items"}
                ]
            }})", seed, 1, extContracts);
        expectTrue(ctx, "CPP-15 order-only replaceGraph changed=true", reorder.ok && reorder.changed);

        const auto addLink = core.applyOp(R"({"op":"linkNodes","ids":["a","b"]})", seed, 2, extContracts);
        expectTrue(ctx, "CPP-15 addLink ok", addLink.ok && addLink.document["graph"].contains("links"));
        const auto undoLink = core.applyDelta(savejson::stringify(addLink.inverseDelta, 0));
        expectTrue(ctx, "CPP-15 undo first link removes links key",
                   undoLink.ok && !core.document()["graph"].contains("links"));
    }

    // ASTRA-DOC-CPP-16: metadata allowlist enforced in both setWorkflowMeta and applyDelta
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-16 init", core.init(R"({"id":"w1","name":"N1","revision":4,"graph":{"nodes":[],"edges":[]}})").ok);
        expectTrue(ctx, "CPP-16 setWorkflowMeta rejects id",
                   !core.applyOp(R"({"op":"setWorkflowMeta","id":"w2"})", seed, 0, extContracts).ok);
        expectTrue(ctx, "CPP-16 delta rejects id/revision set",
                   !core.applyDelta(R"({"kind":"workflow","meta":{"set":{"id":"w2","revision":99}}})").ok);
        expectTrue(ctx, "CPP-16 delta rejects id unset",
                   !core.applyDelta(R"({"kind":"workflow","meta":{"unset":["id"]}})").ok);
        expectTrue(ctx, "CPP-16 delta rejects graph set",
                   !core.applyDelta(R"({"kind":"workflow","meta":{"set":{"graph":{}}}})" ).ok);
        expectEq(ctx, "CPP-16 id preserved", core.document()["id"].get<std::string>(), "w1");
        expectTrue(ctx, "CPP-16 revision preserved", core.revision() == 4);
    }

    // ASTRA-DOC-CPP-17: batch qualified idMap and namespaced paste idMap
    {
        WorkflowDocumentCore core;
        const auto batchRes = core.applyBatch(
            R"([
                {"op":"addNode","node":{"type":"nodetool.text.Text"}},
                {"op":"addNode","node":{"type":"nodetool.text.Text"}}
            ])", seed, extContracts);
        expectTrue(ctx, "CPP-17 batch ok", batchRes.ok && batchRes.changed);
        expectTrue(ctx, "CPP-17 batch has 0.node and 1.node",
                   batchRes.idMap.contains("0.node") && batchRes.idMap.contains("1.node"));
        expectTrue(ctx, "CPP-17 0.node != 1.node",
                   batchRes.idMap["0.node"].get<std::string>() != batchRes.idMap["1.node"].get<std::string>());

        const auto pasteRes = core.applyOp(
            R"({"op":"paste","fragment":{
                "nodes":[
                    {"id":"edge:0","type":"nodetool.text.Text"},
                    {"id":"dst","type":"nodetool.text.Concat"}
                ],
                "edges":[
                    {"source":"edge:0","sourceHandle":"output","target":"dst","targetHandle":"a"}
                ]
            }})", seed, 2, extContracts);
        expectTrue(ctx, "CPP-17 paste ok", pasteRes.ok && pasteRes.changed);
        expectTrue(ctx, "CPP-17 node and ID-less edge do not collide",
                   pasteRes.idMap.contains("node:edge:0") && pasteRes.idMap.contains("edge:#0"));
    }

    // ASTRA-DOC-CPP-92: shared resource ID resolver
    {
        WorkflowDocumentCore core;
        const std::string hexId1 = "abcdef12345600000000000000000001";
        const std::string hexId2 = "abcdef12345600000000000000000002";
        expectTrue(ctx, "CPP-92 init", core.init(
            R"({"graph":{"nodes":[
                {"id":")" + hexId1 + R"(","type":"nodetool.text.Text"},
                {"id":"named1","type":"nodetool.text.Text"}
            ],"edges":[],"links":[
                {"id":"abcdef123456-old","source":")" + hexId1 + R"(","target":"named1"}
            ]}})" ).ok);
        expectTrue(ctx, "CPP-92 removeLink rejects prefix against named ID",
                   !core.applyOp(R"({"op":"removeLink","id":"abcdef123456"})", seed, 0, extContracts).ok);
        const auto rmPrefix = core.applyOp(R"({"op":"removeNodes","ids":["abcdef123456"]})", seed, 1, extContracts);
        expectTrue(ctx, "CPP-92 removeNodes accepts unique 12-char hex prefix", rmPrefix.ok && rmPrefix.changed);

        WorkflowDocumentCore ambig;
        expectTrue(ctx, "CPP-92 ambig init", ambig.init(
            R"({"graph":{"nodes":[
                {"id":")" + hexId1 + R"(","type":"nodetool.text.Text"},
                {"id":")" + hexId2 + R"(","type":"nodetool.text.Text"}
            ],"edges":[]}})" ).ok);
        const auto ambigRes = ambig.applyOp(R"({"op":"removeNodes","ids":["abcdef123456"]})", seed, 0, extContracts);
        expectTrue(ctx, "CPP-92 ambiguous prefix rejected", !ambigRes.ok);
        expectEq(ctx, "CPP-92 ambiguous errorCode", ambigRes.errorCode, "ambiguous_id");
    }

    // ASTRA-DOC-CPP-93: auto dynamic input enforces allowed_dynamic_slot_types and seeds default by type
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-93 init", core.init(
            R"({"graph":{"nodes":[
                {"id":"s","type":"nodetool.text.Text"},
                {"id":"i","type":"nodetool.math.Int"},
                {"id":"t","type":"nodetool.text.IntOnlyDyn"}
            ],"edges":[]}})" ).ok);
        const auto bad = core.applyOp(
            R"({"op":"addEdge","edge":{"id":"e_bad","source":"s","sourceHandle":"output","target":"t","targetHandle":"dyn"}})",
            seed, 0, extContracts);
        expectTrue(ctx, "CPP-93 disallowed slot type refused on addEdge", !bad.ok);
        expectEq(ctx, "CPP-93 error code", bad.errorCode, "disallowed_slot_type");

        const auto good = core.applyOp(
            R"({"op":"addEdge","edge":{"id":"e_good","source":"i","sourceHandle":"output","target":"t","targetHandle":"dyn"}})",
            seed, 1, extContracts);
        expectTrue(ctx, "CPP-93 allowed int dynamic input ok", good.ok && good.changed);
        expectTrue(ctx, "CPP-93 seeded int value is 0",
                   good.document["graph"]["nodes"][2]["dynamic_properties"]["dyn"].is_number() &&
                   good.document["graph"]["nodes"][2]["dynamic_properties"]["dyn"].get<int>() == 0);
    }

    // ASTRA-DOC-CPP-94: reconnectEdge to existing exact tuple is idempotent
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-94 init", core.init(
            R"({"graph":{"nodes":[
                {"id":"a","type":"nodetool.text.Text"},
                {"id":"b","type":"nodetool.text.Text"},
                {"id":"c","type":"nodetool.text.Concat"}
            ],"edges":[
                {"id":"e1","source":"a","sourceHandle":"output","target":"c","targetHandle":"a"},
                {"id":"e2","source":"b","sourceHandle":"output","target":"c","targetHandle":"items"},
                {"id":"e3","source":"a","sourceHandle":"output","target":"c","targetHandle":"items"}
            ]}})" ).ok);
        const auto recScalar = core.applyOp(
            R"({"op":"reconnectEdge","id":"e2","connection":{"source":"a","sourceHandle":"output","target":"c","targetHandle":"a"}})",
            seed, 0, extContracts);
        expectTrue(ctx, "CPP-94 scalar reconnect to existing tuple unchanged", recScalar.ok && !recScalar.changed);
        expectEq(ctx, "CPP-94 returns existing edge ID", recScalar.idMap["edge"].get<std::string>(), "e1");
        const auto recCollect = core.applyOp(
            R"({"op":"reconnectEdge","id":"e2","connection":{"source":"a","sourceHandle":"output","target":"c","targetHandle":"items"}})",
            seed, 1, extContracts);
        expectTrue(ctx, "CPP-94 collecting reconnect to existing tuple unchanged", recCollect.ok && !recCollect.changed);
        expectEq(ctx, "CPP-94 collecting returns existing edge ID", recCollect.idMap["edge"].get<std::string>(), "e3");
    }

    // ASTRA-DOC-CPP-95: paste rejects duplicate connection tuples
    {
        WorkflowDocumentCore core;
        const auto badPaste = core.applyOp(
            R"({"op":"paste","fragment":{
                "nodes":[
                    {"id":"a","type":"nodetool.text.Text"},
                    {"id":"b","type":"nodetool.text.Concat"}
                ],
                "edges":[
                    {"id":"e1","source":"a","sourceHandle":"output","target":"b","targetHandle":"items"},
                    {"id":"e2","source":"a","sourceHandle":"output","target":"b","targetHandle":"items"}
                ]
            }})", seed, 0, extContracts);
        expectTrue(ctx, "CPP-95 paste rejects duplicate tuple", !badPaste.ok);
        expectEq(ctx, "CPP-95 error code duplicate_edge", badPaste.errorCode, "duplicate_edge");
    }

    // ASTRA-DOC-CPP-96: nested data.properties edited in place for Code node
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-96 init", core.init(
            R"({"graph":{"nodes":[
                {"id":"code1","type":"nodetool.code.Code","data":{"properties":{"code":"return { old_out: inputs.old_in };"}}}
            ],"edges":[]}})" ).ok);
        const auto edit = core.applyOp(
            R"({"op":"setProperty","id":"code1","name":"code","value":"return { new_out: inputs.new_in };"})",
            seed, 0, extContracts);
        expectTrue(ctx, "CPP-96 setProperty ok", edit.ok && edit.changed);
        const auto& codeNode = edit.document["graph"]["nodes"][0];
        expectTrue(ctx, "CPP-96 no flat data.code created", !codeNode["data"].contains("code"));
        expectEq(ctx, "CPP-96 nested code updated",
                 codeNode["data"]["properties"]["code"].get<std::string>(), "return { new_out: inputs.new_in };");
        expectTrue(ctx, "CPP-96 inference read updated nested code",
                   codeNode["dynamic_outputs"].contains("new_out") && !codeNode["dynamic_outputs"].contains("old_out"));
    }

    // ASTRA-DOC-CPP-97: patchChatData preserves connected outgoing handles
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-97 init", core.init(
            R"({"graph":{"nodes":[
                {"id":"c","type":"nodetool.code.Code","data":{"code":"return { used: 1 };"},"dynamic_outputs":{"used":{"type":"str"}}},
                {"id":"t","type":"nodetool.text.Text"}
            ],"edges":[
                {"id":"e1","source":"c","sourceHandle":"used","target":"t","targetHandle":"text"}
            ]}})" ).ok);
        const auto patch = core.applyOp(
            R"({"op":"patchChatData","id":"c","data":{"dynamic_outputs":{"other":{"type":"int"}}}})",
            seed, 0, extContracts);
        expectTrue(ctx, "CPP-97 patchChatData ok", patch.ok);
        const auto& dynOut = patch.document["graph"]["nodes"][0]["dynamic_outputs"];
        expectTrue(ctx, "CPP-97 connected output used preserved", dynOut.contains("used"));
        expectEq(ctx, "CPP-97 preserved type is str", dynOut["used"]["type"].get<std::string>(), "str");
        expectTrue(ctx, "CPP-97 new output other present", dynOut.contains("other"));
    }

    // ASTRA-DOC-CPP-98: app child snapshot rebuilds dynamic_output_correlation
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-98 init", core.init(
            R"({"graph":{"nodes":[
                {"id":"app1","type":"nodetool.workflows.app_node.App",
                 "data":{"app_json":{"graph":{"nodes":[],"edges":[]}}},
                 "dynamic_outputs":{"stale":{"type":"str"}},
                 "dynamic_output_correlation":{"stale":{"kind":"chunk","source":"__execution__"}}}
            ],"edges":[]}})" ).ok);
        const auto snap = core.applyOp(
            R"({"op":"setChildSnapshot","id":"app1","snapshot":{"graph":{
                "nodes":[
                    {"id":"p","type":"nodetool.stream.Producer"},
                    {"id":"o","type":"nodetool.output.Output","data":{"name":"fresh"}}
                ],
                "edges":[
                    {"id":"e1","source":"p","sourceHandle":"items","target":"o","targetHandle":"value"}
                ]
            }}})", seed, 0, extContracts);
        expectTrue(ctx, "CPP-98 setChildSnapshot ok", snap.ok);
        const auto& corr = snap.document["graph"]["nodes"][0]["dynamic_output_correlation"];
        expectTrue(ctx, "CPP-98 stale correlation removed", !corr.contains("stale"));
        expectTrue(ctx, "CPP-98 fresh correlation added", corr.contains("fresh"));
        expectEq(ctx, "CPP-98 fresh kind is chunk", corr["fresh"]["kind"].get<std::string>(), "chunk");
    }

    // ASTRA-DOC-CPP-115: moveNodes rejects overflowing relative coordinate
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-115 init", core.init(
            R"({"graph":{"nodes":[
                {"id":"p","type":"nodetool.workflows.base_node.Group","ui_properties":{"position":{"x":-1e308,"y":0}}},
                {"id":"c","type":"nodetool.text.Text","parent_id":"p","ui_properties":{"position":{"x":0,"y":0}}}
            ],"edges":[]}})" ).ok);
        const auto mv = core.applyOp(
            R"({"op":"moveNodes","space":"absolute","positions":{"c":{"x":1e308,"y":0}}})",
            seed, 0, extContracts);
        expectTrue(ctx, "CPP-115 non-finite relative coord rejected", !mv.ok);
    }

    // ASTRA-DOC-CPP-165: removeProperty on missing container returns unchanged without creating data
    {
        WorkflowDocumentCore core;
        expectTrue(ctx, "CPP-165 init", core.init(
            R"({"graph":{"nodes":[{"id":"n1","type":"nodetool.text.Text"}],"edges":[]}})" ).ok);
        const auto rm = core.applyOp(R"({"op":"removeProperty","id":"n1","name":"missing"})", seed, 0, extContracts);
        expectTrue(ctx, "CPP-165 unchanged", rm.ok && !rm.changed);
        expectTrue(ctx, "CPP-165 did not create data", !rm.document["graph"]["nodes"][0].contains("data"));
    }

    // ASTRA-DOC-CPP-123 & CPP-9 C ABI: compact mutations omit document; malformed UTF-8 error envelope is valid UTF-8
    {
        UniqueNtWorkflowHandle h = makeNtWorkflowHandle();
        expectTrue(ctx, "CPP-123 handle created", h != nullptr);
        const std::string initJson = R"({"name":"Start","graph":{"nodes":[],"edges":[]}})";
        expectTrue(ctx, "CPP-123 init ok", nt_wf_init(h.get(), initJson.data(), initJson.size()) == NT_DOC_OK);

        const std::string opJson = R"({"op":"setWorkflowMeta","name":"Next"})";
        const auto opStatus = nt_wf_apply_op_compact(
            h.get(), opJson.data(), opJson.size(), seed.data(), seed.size(), 0, extContracts.data(), extContracts.size());
        expectTrue(ctx, "CPP-123 compact op ok", opStatus == NT_DOC_OK);
        const std::string_view opOut(nt_wf_last_output_ptr(h.get()), nt_wf_last_output_len(h.get()));
        const auto opParsed = savejson::Ordered::parse(opOut);
        expectTrue(ctx, "CPP-123 compact op omits document", opParsed["ok"].get<bool>() && !opParsed.contains("document"));

        const std::string batchJson = R"([{"op":"setWorkflowMeta","name":"BatchNext"}])";
        const auto batchStatus = nt_wf_apply_batch_compact(
            h.get(), batchJson.data(), batchJson.size(), seed.data(), seed.size(), extContracts.data(), extContracts.size());
        expectTrue(ctx, "CPP-123 compact batch ok", batchStatus == NT_DOC_OK);
        const std::string_view batchOut(nt_wf_last_output_ptr(h.get()), nt_wf_last_output_len(h.get()));
        const auto batchParsed = savejson::Ordered::parse(batchOut);
        expectTrue(ctx, "CPP-123 compact batch omits document", batchParsed["ok"].get<bool>() && !batchParsed.contains("document"));

        const std::string deltaJson = savejson::stringify(batchParsed["inverseDelta"], 0);
        const auto deltaStatus = nt_wf_apply_delta_compact(h.get(), deltaJson.data(), deltaJson.size());
        expectTrue(ctx, "CPP-123 compact delta ok", deltaStatus == NT_DOC_OK);
        const std::string_view deltaOut(nt_wf_last_output_ptr(h.get()), nt_wf_last_output_len(h.get()));
        const auto deltaParsed = savejson::Ordered::parse(deltaOut);
        expectTrue(ctx, "CPP-123 compact delta omits document", deltaParsed["ok"].get<bool>() && !deltaParsed.contains("document"));

        // Malformed UTF-8 0xFF byte must produce sanitized valid UTF-8 error envelope
        const std::string badUtf8 = std::string("{\"op\":\"") + '\xFF' + "\"}";
        const auto badStatus = nt_wf_apply_op_compact(
            h.get(), badUtf8.data(), badUtf8.size(), seed.data(), seed.size(), 0, extContracts.data(), extContracts.size());
        expectTrue(ctx, "CPP-9 bad utf8 rejected", badStatus != NT_DOC_OK);
        const std::string_view badOut(nt_wf_last_output_ptr(h.get()), nt_wf_last_output_len(h.get()));
        expectTrue(ctx, "CPP-9 error envelope is valid UTF-8", savejson::isValidUtf8(badOut));
    }
}

void testLocaleParity(TestContext& ctx) {
    const char* prev = std::setlocale(LC_NUMERIC, nullptr);
    const std::string saved = prev != nullptr ? prev : "C";
    if (std::setlocale(LC_NUMERIC, "de_DE.UTF-8") != nullptr) {
        WorkflowDocumentCore core;
        const auto res = core.applyOp(
            R"({"op":"addNode","node":{"id":"n1","type":"nodetool.text.Text","ui_properties":{"position":{"x":1.5,"y":1e-6}}}})",
            "0123456789abcdef0123456789abcdef", 0, defaultContracts());
        expectTrue(ctx, "locale de_DE addNode ok", res.ok);
        const std::string snap = core.getSnapshot(0);
        expectTrue(ctx, "locale de_DE uses dot decimals", snap.find("1.5") != std::string::npos);
        expectTrue(ctx, "locale de_DE formats 1e-6 as 0.000001", snap.find("0.000001") != std::string::npos);
    }
    (void)std::setlocale(LC_NUMERIC, saved.c_str());
}

void testCarbonCrit6And11(TestContext& ctx) {
    const std::string seed = "0123456789abcdef0123456789abcdef";
    const std::string contracts = defaultContracts();

    // CARBON-CRIT-6: post-mutation JSON depth > kMaxJsonDepth rejected without mutating state.
    {
        auto makeNested = [](std::size_t depth) {
            std::string s = "0";
            for (std::size_t i = 0; i < depth; ++i) {
                s = "{\"a\":" + s + "}";
            }
            return s;
        };
        WorkflowDocumentCore core;
        expectTrue(ctx, "crit6 wf init ok",
                   core.init(R"({"name":"D","graph":{"nodes":[{"id":"n1","type":"nodetool.text.Text","data":{},"ui_properties":{"position":{"x":0,"y":0}}}],"edges":[]}})").ok);
        const std::int64_t revBefore = core.revision();
        const std::string snapBefore = core.getSnapshot(0);

        // Op JSON depth is 126 (<=128), but graph.nodes[0].data.k adds 5 levels => 130 (>128).
        const std::string deepOp = R"({"op":"setProperty","id":"n1","name":"k","value":)" + makeNested(125) + "}";
        const auto opRes = core.applyOp(deepOp, seed, 0, contracts);
        expectTrue(ctx, "crit6 wf applyOp rejects >128 depth",
                   !opRes.ok && opRes.errorMessage.find("depth") != std::string::npos);
        expectTrue(ctx, "crit6 wf applyOp keeps rev", core.revision() == revBefore);
        expectEq(ctx, "crit6 wf applyOp keeps snapshot", core.getSnapshot(0), snapBefore);

        const std::string deepBatch = "[" + deepOp + "]";
        const auto batchRes = core.applyBatch(deepBatch, seed, contracts);
        expectTrue(ctx, "crit6 wf applyBatch rejects >128 depth",
                   !batchRes.ok && batchRes.errorMessage.find("depth") != std::string::npos);
        expectTrue(ctx, "crit6 wf applyBatch keeps rev", core.revision() == revBefore);
        expectEq(ctx, "crit6 wf applyBatch keeps snapshot", core.getSnapshot(0), snapBefore);

        // Verify valid depth-128 delta is still accepted.
        const std::string deltaOk = R"({"kind":"workflow","nodes":{"upserted":[{"id":"n1","type":"nodetool.text.Text","data":{"k":)" + makeNested(123) + R"(},"ui_properties":{"position":{"x":0,"y":0}}}]}})";
        const auto deltaRes = core.applyDelta(deltaOk);
        expectTrue(ctx, "crit6 wf applyDelta depth 128 ok", deltaRes.ok);
    }

    // CARBON-CRIT-11: parent_id (addNode/setNodeField) and addLink resolve unique 12-char prefixes and reject ambiguous ones.
    {
        const std::string pFull = "111111111111aaaaaaaaaaaaaaaaaaaa";
        const std::string pPref = pFull.substr(0, 12);
        const std::string tFull = "222222222222bbbbbbbbbbbbbbbbbbbb";
        const std::string tPref = tFull.substr(0, 12);
        const std::string a1 = "abcdef01234500000000000000000001";
        const std::string a2 = "abcdef01234500000000000000000002";
        const std::string ambPref = "abcdef012345";

        WorkflowDocumentCore core;
        const std::string initDoc =
            R"({"name":"P","graph":{"nodes":[)"
            R"({"id":")" + pFull + R"(","type":"nodetool.text.Text","data":{},"ui_properties":{"position":{"x":0,"y":0}}},)"
            R"({"id":")" + tFull + R"(","type":"nodetool.text.Text","data":{},"ui_properties":{"position":{"x":100,"y":0}}},)"
            R"({"id":")" + a1 + R"(","type":"nodetool.text.Text","data":{},"ui_properties":{"position":{"x":200,"y":0}}},)"
            R"({"id":")" + a2 + R"(","type":"nodetool.text.Text","data":{},"ui_properties":{"position":{"x":300,"y":0}}})"
            R"(],"edges":[]}})";
        expectTrue(ctx, "crit11 wf init ok", core.init(initDoc).ok);

        // addNode with unique 12-char parent_id canonicalizes
        const auto addOk = core.applyOp(
            R"({"op":"addNode","node":{"id":"child1","type":"nodetool.text.Text","parent_id":")" + pPref + R"(","data":{},"ui_properties":{"position":{"x":0,"y":0}}}})",
            seed, 0, contracts);
        expectTrue(ctx, "crit11 addNode unique parent prefix ok", addOk.ok && addOk.changed);
        bool childHasCanonicalParent = false;
        for (const auto& n : addOk.document["graph"]["nodes"]) {
            if (n.value("id", std::string{}) == "child1") {
                childHasCanonicalParent = (n.value("parent_id", std::string{}) == pFull);
            }
        }
        expectTrue(ctx, "crit11 addNode canonicalizes parent_id", childHasCanonicalParent);

        // addNode with ambiguous parent_id fails with ambiguous_id
        const auto addAmb = core.applyOp(
            R"({"op":"addNode","node":{"id":"child2","type":"nodetool.text.Text","parent_id":")" + ambPref + R"(","data":{},"ui_properties":{"position":{"x":0,"y":0}}}})",
            seed, 1, contracts);
        expectTrue(ctx, "crit11 addNode ambiguous parent_id rejected", !addAmb.ok && addAmb.errorCode == "ambiguous_id");

        // setNodeField parent_id unique prefix canonicalizes; ambiguous fails
        const auto setOk = core.applyOp(
            R"({"op":"setNodeField","id":"child1","field":"parent_id","value":")" + tPref + R"("})",
            seed, 2, contracts);
        expectTrue(ctx, "crit11 setNodeField unique parent prefix ok", setOk.ok && setOk.changed);
        bool childUpdatedCanonical = false;
        for (const auto& n : setOk.document["graph"]["nodes"]) {
            if (n.value("id", std::string{}) == "child1") {
                childUpdatedCanonical = (n.value("parent_id", std::string{}) == tFull);
            }
        }
        expectTrue(ctx, "crit11 setNodeField canonicalizes parent_id", childUpdatedCanonical);

        const auto setAmb = core.applyOp(
            R"({"op":"setNodeField","id":"child1","field":"parent_id","value":")" + ambPref + R"("})",
            seed, 3, contracts);
        expectTrue(ctx, "crit11 setNodeField ambiguous parent_id rejected", !setAmb.ok && setAmb.errorCode == "ambiguous_id");

        // addLink unique prefixes canonicalize; ambiguous fails
        const auto linkOk = core.applyOp(
            R"({"op":"addLink","link":{"source":")" + pPref + R"(","target":")" + tPref + R"("}})",
            seed, 4, contracts);
        expectTrue(ctx, "crit11 addLink unique prefixes ok", linkOk.ok && linkOk.changed);
        expectTrue(ctx, "crit11 addLink canonicalizes source/target",
                   linkOk.document["graph"]["links"].size() == 1U &&
                   linkOk.document["graph"]["links"][0]["source"] == pFull &&
                   linkOk.document["graph"]["links"][0]["target"] == tFull);

        const auto linkAmb = core.applyOp(
            R"({"op":"addLink","link":{"source":")" + ambPref + R"(","target":")" + tPref + R"("}})",
            seed, 5, contracts);
        expectTrue(ctx, "crit11 addLink ambiguous source rejected", !linkAmb.ok && linkAmb.errorCode == "ambiguous_id");
    }

    // P0.3: workflow snapshot & diff preserve exact 64-bit integers beyond 2^53.
    {
        WorkflowDocumentCore exactCore;
        const std::string initDoc =
            R"({"name":"Exact","graph":{"nodes":[{"id":"n1","type":"nodetool.text.Text","data":{"seed":9007199254740992},"ui_properties":{"position":{"x":0,"y":0}}}],"edges":[]}})";
        expectTrue(ctx, "exact wf init ok", exactCore.init(initDoc).ok);
        // Changing 2^53 -> 2^53+1 must be detected as a real change and preserved verbatim.
        const auto changeRes = exactCore.applyOp(
            R"({"op":"setProperty","id":"n1","name":"seed","value":9007199254740993})",
            seed, 0, contracts);
        expectTrue(ctx, "exact wf 2^53 -> 2^53+1 changed", changeRes.ok && changeRes.changed);
        const std::string snap1 = exactCore.getSnapshot(0);
        expectTrue(ctx, "exact wf snapshot has 9007199254740993", snap1.find("9007199254740993") != std::string::npos);

        // Undo via exact inverseDelta restores 9007199254740992.
        const auto undoRes = exactCore.applyDelta(savejson::stringifyExact(changeRes.inverseDelta, 0));
        expectTrue(ctx, "exact wf undo ok", undoRes.ok);
        expectTrue(ctx, "exact wf undo restored 9007199254740992",
                   exactCore.getSnapshot(0).find("9007199254740992") != std::string::npos);
    }
}

} // namespace

int main() {
    TestContext ctx;
    testCodeInference(ctx);
    testAllWorkflowOpsAndContracts(ctx);
    testAstraRegressions(ctx);
    testLocaleParity(ctx);
    testCarbonCrit6And11(ctx);

    if (ctx.failures > 0) {
        std::cerr << ctx.failures << " workflow core test failure(s)\n";
        return 1;
    }
    std::cout << "All workflow_core tests passed.\n";
    return 0;
}
