#include "common/id_seed.h"
#include "common/save_json.h"
#include "workflow/code_inference.h"
#include "workflow/workflow_c_abi.h"
#include "workflow/workflow_core.h"

#include <clocale>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace {

using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::workflow::WorkflowDocumentCore;
using nodetool::document_cores::workflow::analyzeCodeBody;
using nodetool::document_cores::workflow::inferredCodeInputNames;
using nodetool::document_cores::workflow::inferredCodeOutputNames;
namespace savejson = nodetool::document_cores::savejson;

struct WorkflowHandleDeleter {
    void operator()(nt_wf_handle_t* handle) const noexcept {
        nt_wf_destroy(handle);
    }
};

using UniqueWorkflowHandle = std::unique_ptr<nt_wf_handle_t, WorkflowHandleDeleter>;

int gFailures = 0;

void expectTrue(std::string_view label, bool cond) {
    if (!cond) {
        std::cerr << "FAIL [" << label << "]: condition was false\n";
        ++gFailures;
    }
}

void expectEq(std::string_view label, std::string_view actual, std::string_view expected) {
    if (actual != expected) {
        std::cerr << "FAIL [" << label << "]: expected \"" << expected
                  << "\", got \"" << actual << "\"\n";
        ++gFailures;
    }
}

void expectVecEq(std::string_view label, const std::vector<std::string>& actual, const std::vector<std::string>& expected) {
    if (actual != expected) {
        std::cerr << "FAIL [" << label << "]: vector mismatch (actual size=" << actual.size()
                  << ", expected size=" << expected.size() << ")\n";
        ++gFailures;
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

void testCodeInference() {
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
    expectVecEq("code_inference tricky inputs",
                inferredCodeInputNames(tricky),
                {"nested_tpl", "bracket_in", "denom", "factor", "stream_a", "stream_b", "stream_c"});
    expectVecEq("code_inference tricky outputs",
                inferredCodeOutputNames(tricky),
                {"final_out", "extra"});

    // Destructuring shadowing of inputs and stream
    const std::string shadowed = R"JS(
        const { a: inputs, b: [stream] } = getState();
        const x = inputs.should_ignore;
        stream("also_ignored");
        emit("emitted_ok", x);
    )JS";
    expectVecEq("code_inference shadowed inputs", inferredCodeInputNames(shadowed), {});
    expectVecEq("code_inference shadowed outputs", inferredCodeOutputNames(shadowed), {"emitted_ok"});

    // Ternary returnShapes
    const std::string ternary = R"JS(
        return inputs.flag ? { a: 1, b: 2 } : { a: 3 };
    )JS";
    const auto res = analyzeCodeBody(ternary);
    expectTrue("ternary parseOk", res.parseOk);
    expectTrue("ternary has 1 top-level return", res.topLevelReturnShapes.size() == 1U);
    expectTrue("ternary splits into 2 shapes", res.topLevelReturnShapes[0].size() == 2U);
    expectVecEq("ternary branch 0 keys", res.topLevelReturnShapes[0][0].keys, {"a", "b"});
    expectVecEq("ternary branch 1 keys", res.topLevelReturnShapes[0][1].keys, {"a"});
    expectVecEq("ternary inferredOutputs skips multi-shape", res.inferredOutputs, {});

    // Syntax error returns empty
    const auto broken = analyzeCodeBody("const x = `unterminated ${inputs.a");
    expectTrue("syntax error parseOk=false", !broken.parseOk);
    expectTrue("syntax error empty inputs", broken.inferredInputs.empty());
    expectTrue("syntax error empty outputs", broken.inferredOutputs.empty());
}

void testAllWorkflowOpsAndContracts() {
    WorkflowDocumentCore core;
    const std::string seed = "0123456789abcdef0123456789abcdef";
    const std::string contracts = defaultContracts();

    // Missing contract refusal
    const auto missingRes = core.applyOp(
        R"({"op":"addNode","node":{"id":"n0","type":"nodetool.text.Text"}})",
        seed, 0, "{}");
    expectTrue("missing contract refused", !missingRes.ok);
    expectEq("missing contract code", missingRes.errorCode, "missing_node_type_contract");

    // addNode seeds defaults + deterministic ID when omitted
    const auto addN1 = core.applyOp(
        R"({"op":"addNode","node":{"id":"n1","type":"nodetool.text.Text","ui_properties":{"position":{"x":10,"y":20}}}})",
        seed, 0, contracts);
    expectTrue("addNode n1 ok", addN1.ok && addN1.changed);
    expectEq("addNode seeded default", addN1.document["graph"]["nodes"][0]["data"]["text"].get<std::string>(), "hello");

    const auto addN2 = core.applyOp(
        R"({"op":"addNode","node":{"type":"nodetool.text.Concat","ui_properties":{"position":{"x":200,"y":20}}}})",
        seed, 1, contracts);
    expectTrue("addNode n2 minted ok", addN2.ok && addN2.changed);
    const std::string n2Id = addN2.idMap["node"].get<std::string>();
    expectEq("addNode deterministic minted id", n2Id, mintDeterministicId(seed, 1, 0));

    // addEdge: duplicate idempotent, single-input replacement, collectsEdges list[str] vs list[any], exposeConnectedInput, declareDynamicInput
    const auto addE1 = core.applyOp(
        R"({"op":"addEdge","edge":{"source":"n1","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"a"}})",
        seed, 2, contracts);
    expectTrue("addEdge e1 ok", addE1.ok && addE1.changed);
    const std::string e1Id = addE1.idMap["edge"].get<std::string>();
    expectEq("addEdge deterministic id", e1Id, mintDeterministicId(seed, 2, 0));

    // Duplicate edge is idempotent no-op
    const auto dupEdge = core.applyOp(
        R"({"op":"addEdge","edge":{"source":"n1","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"a"}})",
        seed, 3, contracts);
    expectTrue("duplicate edge ok & unchanged", dupEdge.ok && !dupEdge.changed);

    // Preserve node.data[prop] on connected input
    const auto setA = core.applyOp(
        R"({"op":"setProperty","id":")" + n2Id + R"(","name":"a","value":"preserved"})",
        seed, 4, contracts);
    expectTrue("setProperty on connected input preserved", setA.ok);

    // Add third node to verify scalar / list[any] single-input replacement vs list[str] multi-edge collection
    const auto addN3 = core.applyOp(
        R"({"op":"addNode","node":{"id":"n3","type":"nodetool.text.Text","ui_properties":{"position":{"x":10,"y":120}}}})",
        seed, 5, contracts);
    expectTrue("addNode n3 ok", addN3.ok);

    // Replace existing incoming edge on scalar 'a'
    const auto replaceScalar = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_replace","source":"n3","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"a"}})",
        seed, 6, contracts);
    expectTrue("scalar replacement ok", replaceScalar.ok && replaceScalar.changed);
    expectTrue("scalar replacement removed old edge", replaceScalar.document["graph"]["edges"].size() == 1U);
    expectEq("scalar replacement preserved data.a",
             replaceScalar.document["graph"]["nodes"][1]["data"]["a"].get<std::string>(), "preserved");

    // Concrete list[str] collects multiple edges
    const auto listE1 = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"el1","source":"n1","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"items"}})",
        seed, 7, contracts);
    const auto listE2 = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"el2","source":"n3","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"items"}})",
        seed, 8, contracts);
    expectTrue("list[str] collects both edges", listE1.ok && listE2.ok && listE2.document["graph"]["edges"].size() == 3U);

    // list[any] replaces existing incoming edge
    const auto anyE1 = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"ea1","source":"n1","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"any_items"}})",
        seed, 9, contracts);
    const auto anyE2 = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"ea2","source":"n3","sourceHandle":"output","target":")" + n2Id + R"(","targetHandle":"any_items"}})",
        seed, 10, contracts);
    expectTrue("list[any] replaces old edge", anyE1.ok && anyE2.ok && anyE2.document["graph"]["edges"].size() == 4U);

    // exposeConnectedInput for hidden_opt on n1
    const auto exposeRes = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_exp","source":"n3","sourceHandle":"output","target":"n1","targetHandle":"hidden_opt"}})",
        seed, 11, contracts);
    expectTrue("exposeConnectedInput ok", exposeRes.ok);
    expectEq("hidden_opt exposed",
             exposeRes.document["graph"]["nodes"][0]["ui_properties"]["exposed_inputs"][0].get<std::string>(),
             "hidden_opt");

    // Cycle rejection (n1 -> n2 -> n1)
    const auto cycleRes = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_cyc","source":")" + n2Id + R"(","sourceHandle":"output","target":"n1","targetHandle":"text"}})",
        seed, 12, contracts);
    expectTrue("cycle rejected", !cycleRes.ok);
    expectEq("cycle code", cycleRes.errorCode, "cycle_detected");

    // Loop feedback port allows cycle
    const auto addLoop = core.applyOp(
        R"({"op":"addNode","node":{"id":"loop1","type":"nodetool.control.Loop"}})",
        seed, 13, contracts);
    expectTrue("addLoop ok", addLoop.ok);
    const auto loopFwd = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_lfwd","source":"loop1","sourceHandle":"value","target":"n3","targetHandle":"text"}})",
        seed, 14, contracts);
    const auto loopBack = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_lback","source":"n3","sourceHandle":"output","target":"loop1","targetHandle":"next"}})",
        seed, 15, contracts);
    expectTrue("loop feedback cycle allowed", loopFwd.ok && loopBack.ok);

    // insertReroute deterministic IDs + idMap
    const auto rerouteRes = core.applyOp(
        R"({"op":"insertReroute","id":"e_replace","position":{"x":100,"y":60}})",
        seed, 16, contracts);
    expectTrue("insertReroute ok", rerouteRes.ok);
    expectEq("reroute id deterministic", rerouteRes.idMap["reroute"].get<std::string>(), mintDeterministicId(seed, 16, 0));
    expectEq("upstreamEdge id deterministic", rerouteRes.idMap["upstreamEdge"].get<std::string>(), mintDeterministicId(seed, 16, 1));

    // groupNodes + undo via applyDelta(inverseDelta) + redo via applyDelta(delta)
    const std::string snapBeforeGroup = core.getSnapshot(0);
    const auto grpRes = core.applyOp(
        R"({"op":"groupNodes","ids":["n1","n3"],"title":"MyGroup"})",
        seed, 17, contracts);
    expectTrue("groupNodes ok", grpRes.ok && grpRes.changed);
    const std::string grpId = grpRes.idMap["group"].get<std::string>();
    expectEq("group id deterministic", grpId, mintDeterministicId(seed, 17, 0));
    const std::string snapAfterGroup = core.getSnapshot(0);

    const auto undoGrp = core.applyDelta(savejson::stringify(grpRes.inverseDelta, 0));
    expectTrue("undo groupNodes ok", undoGrp.ok && undoGrp.changed);
    expectEq("undo restores exact snapshot", core.getSnapshot(0), snapBeforeGroup);

    const auto redoGrp = core.applyDelta(savejson::stringify(grpRes.delta, 0));
    expectTrue("redo groupNodes ok", redoGrp.ok && redoGrp.changed);
    expectEq("redo restores exact snapshot", core.getSnapshot(0), snapAfterGroup);

    // removeNodes cascadeChildren=false promotes children preserving absolute positions
    const auto rmGroupNoCascade = core.applyOp(
        R"({"op":"removeNodes","ids":[")" + grpId + R"("],"cascadeChildren":false})",
        seed, 18, contracts);
    expectTrue("removeNodes cascadeChildren=false ok", rmGroupNoCascade.ok);
    bool foundN1 = false;
    for (const auto& n : rmGroupNoCascade.document["graph"]["nodes"]) {
        if (n["id"].get<std::string>() == "n1") {
            foundN1 = true;
            expectTrue("n1 promoted without parent_id", !n.contains("parent_id"));
            expectTrue("n1 x preserved at 10", n["ui_properties"]["position"]["x"].get<double>() == 10.0);
            expectTrue("n1 y preserved at 20", n["ui_properties"]["position"]["y"].get<double>() == 20.0);
        }
    }
    expectTrue("n1 survived non-cascading group delete", foundN1);

    // Code node inference + connected outgoing handle retention
    const auto addCode = core.applyOp(
        R"({"op":"addNode","node":{"id":"code1","type":"nodetool.code.Code","data":{"code":"return { a: inputs.x, b: 2 };"}}})",
        seed, 19, contracts);
    expectTrue("addCode ok", addCode.ok);
    const auto connectCodeOut = core.applyOp(
        R"({"op":"addEdge","edge":{"id":"e_code_a","source":"code1","sourceHandle":"a","target":"n1","targetHandle":"text"}})",
        seed, 20, contracts);
    expectTrue("connect code output a ok", connectCodeOut.ok);

    // Update code so only 'c' is inferred: disconnected 'b' is dropped, connected 'a' is retained!
    const auto editCode = core.applyOp(
        R"({"op":"setProperty","id":"code1","name":"code","value":"return { c: inputs.y };"})",
        seed, 21, contracts);
    expectTrue("editCode ok", editCode.ok);
    for (const auto& n : editCode.document["graph"]["nodes"]) {
        if (n["id"].get<std::string>() == "code1") {
            expectTrue("manual/prior input x preserved", n["dynamic_properties"].contains("x"));
            expectTrue("new input y added", n["dynamic_properties"].contains("y"));
            expectTrue("new output c present", n["dynamic_outputs"].contains("c"));
            expectTrue("connected output a retained", n["dynamic_outputs"].contains("a"));
            expectTrue("disconnected output b removed", !n["dynamic_outputs"].contains("b"));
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
    expectTrue("failing batch returns ok=false", !failBatch.ok);
    expectTrue("failing batch sets failedIndex=1", failBatch.failedIndex.has_value() && *failBatch.failedIndex == 1U);
    expectEq("failing batch rolls back completely", core.getSnapshot(0), snapBeforeBatch);

    // C ABI dispose & post-dispose behavior
    UniqueWorkflowHandle h(nt_wf_create());
    expectTrue("nt_wf_create non-null", h != nullptr);
    nt_wf_dispose(h.get());
    nt_wf_dispose(h.get());
    expectTrue("nt_wf_is_disposed == 1", nt_wf_is_disposed(h.get()) == 1);
    const auto afterDispose = nt_wf_get_snapshot(h.get(), 0);
    expectTrue("post-dispose returns ERR_DISPOSED", afterDispose == NT_DOC_ERR_DISPOSED);
}

void testLocaleParity() {
    const char* prev = std::setlocale(LC_NUMERIC, nullptr);
    const std::string saved = prev != nullptr ? prev : "C";
    if (std::setlocale(LC_NUMERIC, "de_DE.UTF-8") != nullptr) {
        WorkflowDocumentCore core;
        const auto res = core.applyOp(
            R"({"op":"addNode","node":{"id":"n1","type":"nodetool.text.Text","ui_properties":{"position":{"x":1.5,"y":1e-6}}}})",
            "0123456789abcdef0123456789abcdef", 0, defaultContracts());
        expectTrue("locale de_DE addNode ok", res.ok);
        const std::string snap = core.getSnapshot(0);
        expectTrue("locale de_DE uses dot decimals", snap.find("1.5") != std::string::npos);
        expectTrue("locale de_DE formats 1e-6 as 0.000001", snap.find("0.000001") != std::string::npos);
    }
    (void)std::setlocale(LC_NUMERIC, saved.c_str());
}

} // namespace

int main() {
    testCodeInference();
    testAllWorkflowOpsAndContracts();
    testLocaleParity();

    if (gFailures > 0) {
        std::cerr << gFailures << " workflow core test failure(s)\n";
        return 1;
    }
    std::cout << "All workflow_core tests passed.\n";
    return 0;
}
