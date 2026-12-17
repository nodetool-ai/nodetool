// Verify header compiles cleanly when Qt's `emit` macro is active.
#define emit
#include <nodetool/documents/documents.h>
#undef emit

#include <iostream>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

using namespace nodetool;
using namespace nodetool::documents;

namespace {

constexpr std::string_view kMutation = "0123456789abcdef0123456789abcdef";
constexpr std::string_view kInstance = "fedcba9876543210fedcba9876543210";

void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

Bytes bytesOf(std::string_view text) {
    const auto span = std::as_bytes(std::span(text));
    return Bytes(std::vector<std::byte>(span.begin(), span.end()));
}

void unknownFieldsCase() {
    // 1. Single unknown field in timelineUpdateInput.document
    const std::string singleJson =
        R"({"id":"tl-1","baseUpdatedAt":"2026-12-01T00:00:00Z","mutationId":"0123456789abcdef0123456789abcdef",)"
        R"("document":{"tracks":[],"clips":[],"markers":[],"unexpectedExtraKey":42}})";
    const auto single = validateTimelineSaveInput(singleJson);
    require(!single.has_value(), "single unknown key must fail");
    require(single.error().code == Errc::Invalid, "unknown key returns Errc::Invalid");
    require(single.error().subject == "document.unexpectedExtraKey", "subject holds unknown field path");
    require((single.error().unknownFields == std::vector<std::string>{"document.unexpectedExtraKey"}),
            "unknownFields matches exact path");
    require(single.error().message ==
                "The document has fields the schema does not declare: document.unexpectedExtraKey. Nothing was saved.",
            "message matches Zod/tRPC UNKNOWN_FIELDS wording");

    // 2. Multiple nested unknown fields (sorted, >5 fields triggers 'and N more' truncation)
    const std::string manyJson =
        R"({"document":{"tracks":[],"clips":[],"markers":[],)"
        R"("zExtra":1,"aExtra":2,"bExtra":3,"cExtra":4,"dExtra":5,"eExtra":6}})";
    const auto many = validateTimelineSaveInput(bytesOf(manyJson).view());
    require(!many.has_value(), "many unknown keys must fail");
    require(many.error().code == Errc::Invalid, "many unknown keys return Errc::Invalid");
    const std::vector<std::string> expectedMany = {
        "document.aExtra", "document.bExtra", "document.cExtra",
        "document.dExtra", "document.eExtra", "document.zExtra",
    };
    require(many.error().unknownFields == expectedMany, "unknownFields are sorted and complete");
    require(many.error().subject ==
                "document.aExtra,document.bExtra,document.cExtra,document.dExtra,document.eExtra,document.zExtra",
            "subject is comma-joined");
    require(many.error().message ==
                "The document has fields the schema does not declare: "
                "document.aExtra, document.bExtra, document.cExtra, document.dExtra, document.eExtra and 1 more. "
                "Nothing was saved.",
            "message truncates after 5 paths matching error-formatter.ts");

    // 3. Standalone validateTimelineDocument strips synthetic "document." prefix
    const std::string docWithUnknown = R"({"tracks":[],"clips":[],"markers":[],"mysteryField":true})";
    const auto docBad = validateTimelineDocument(docWithUnknown);
    require(!docBad.has_value(), "standalone doc unknown key must fail");
    require(docBad.error().code == Errc::Invalid, "standalone doc unknown key returns Errc::Invalid");
    require((docBad.error().unknownFields == std::vector<std::string>{"mysteryField"}),
            "standalone doc unknownFields has root-relative path");

    // 4. validateSaveRequest reports nested unknown field inside clips[0]
    const std::string clipUnknownBody =
        R"({"document":{"tracks":[{"id":"t1","name":"V1","type":"video","index":0,"visible":true,"locked":false}],)"
        R"("clips":[{"id":"c1","trackId":"t1","name":"Clip","startMs":0,"durationMs":1000,"mediaType":"video",)"
        R"("sourceType":"imported","status":"generated","locked":false,"versions":[],"extraClipKey":99}],)"
        R"("markers":[]}})";
    SaveRequest req{DocumentKind::Timeline, "tl-1", std::string(kMutation), {"2026-12-01T00:00:00Z", 0},
                    bytesOf(clipUnknownBody), std::string(kInstance)};
    const auto reqBad = validateSaveRequest(req);
    require(!reqBad.has_value(), "nested unknown key inside clip must fail");
    require(reqBad.error().code == Errc::Invalid, "nested unknown key returns Errc::Invalid");
    require((reqBad.error().unknownFields == std::vector<std::string>{"document.clips[0].extraClipKey"}),
            "nested clip path matches Zod formatPath");
}

void validAndInvalidCase() {
    // Valid metadata-only save input
    const auto metaOk = validateTimelineSaveInput(R"({"name":"Renamed Cut","fps":24})");
    require(metaOk.has_value(), "metadata-only timeline save is valid");

    // Valid full document save input
    const std::string validBody =
        R"({"document":{"tracks":[],"clips":[],"markers":[{"id":"m1","timeMs":0,"label":"Intro"}]},"fps":30})";
    require(validateTimelineSaveInput(validBody).has_value(), "valid timeline patch body passes");

    // Valid standalone timeline document
    const std::string validDoc = R"({"tracks":[],"clips":[],"markers":[]})";
    require(validateTimelineDocument(validDoc).has_value(), "valid standalone timeline document passes");
    require(validateTimelineDocument(bytesOf(validDoc).view()).has_value(), "valid standalone doc span passes");

    // Valid SaveRequest (including omitted editingInstance)
    SaveRequest validReq{DocumentKind::Timeline, "tl-1", std::string(kMutation), {"2026-12-01T00:00:00Z", 0},
                         bytesOf(validBody), {}};
    require(validateSaveRequest(validReq).has_value(), "valid SaveRequest passes");

    // AP-8: Stale editingInstance in body is overwritten when request.editingInstance is empty
    SaveRequest staleEditingInstanceReq{DocumentKind::Timeline,
                                        "tl-1",
                                        std::string(kMutation),
                                        {"2026-12-01T00:00:00Z", 0},
                                        bytesOf(R"({"name":"Renamed","editingInstance":"old"})"),
                                        {}};
    require(validateSaveRequest(staleEditingInstanceReq).has_value(),
            "stale editingInstance in body passes when request.editingInstance is empty");

    // Explicit invalid request.editingInstance is still rejected
    SaveRequest invalidEditingInstanceReq{DocumentKind::Timeline,
                                          "tl-1",
                                          std::string(kMutation),
                                          {"2026-12-01T00:00:00Z", 0},
                                          bytesOf(R"({"name":"Renamed"})"),
                                          "old"};
    require(!validateSaveRequest(invalidEditingInstanceReq).has_value() &&
                validateSaveRequest(invalidEditingInstanceReq).error().code == Errc::Invalid,
            "explicit invalid editingInstance fails");

    // Non-unknown-field schema errors return Errc::Invalid with empty unknownFields
    const auto emptyObj = validateTimelineSaveInput("{}");
    require(!emptyObj.has_value() && emptyObj.error().code == Errc::Invalid && emptyObj.error().unknownFields.empty(),
            "empty patch object fails with Invalid and no unknownFields");

    const auto missingTracks = validateTimelineSaveInput(R"({"document":{"clips":[],"markers":[]}})");
    require(!missingTracks.has_value() && missingTracks.error().code == Errc::Invalid &&
                missingTracks.error().unknownFields.empty(),
            "missing required tracks fails with Invalid and no unknownFields");

    const auto badFps = validateTimelineSaveInput(R"({"fps":-5})");
    require(!badFps.has_value() && badFps.error().code == Errc::Invalid && badFps.error().unknownFields.empty(),
            "negative fps fails with Invalid and no unknownFields");

    const auto badJson = validateTimelineSaveInput("{not-json");
    require(!badJson.has_value() && badJson.error().code == Errc::Invalid, "malformed JSON fails Invalid");

    // Non-timeline SaveRequest passes through (only base/mutationId checked)
    SaveRequest wfReq{DocumentKind::Workflow, "wf-1", std::string(kMutation), {"2026-12-01T00:00:00Z", 0},
                      bytesOf(R"({"graph":{"nodes":[],"edges":[]}})"), {}};
    require(validateSaveRequest(wfReq).has_value(), "workflow SaveRequest passes through");
}

void refsOfCase() {
    const std::string a = "0123456789abcdef0123456789abcdef";
    const std::string b = "fedcba9876543210fedcba9876543210";
    const std::string c = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const std::string d = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const std::string e = "cccccccccccccccccccccccccccccccc";
    const std::string f = "dddddddddddddddddddddddddddddddd";

    const std::string payload =
        std::string(R"({"uri":"asset://)") + a + R"(.png?rev=1",)" +
        R"("url":"https://example.com/api/storage/owner1/)" + b + R"(_thumb.webp",)" +
        R"("assetId":")" + c + R"(",)" +
        R"("entity_ids":[")" + d + R"(","not-an-id",[")" + e + R"("]],)" +
        R"("durationsByAssetId":{")" + f + R"(":1200,"bad":1},)" +
        R"("nested":{"otherField":"00000000000000000000000000000000"}})";

    const std::vector<std::string> expected = {a, c, d, e, f, b};
    require(refsOf(payload) == expected, "refsOf(string_view) parity");

    const Bytes raw = bytesOf(payload);
    require(refsOf(raw.view()) == expected, "refsOf(span) parity");
    require(refsOf(raw) == expected, "refsOf(Bytes) parity");

    const DocumentEnvelope envelope{DocumentKind::Timeline, "tl-1", {"r1", 1}, raw};
    require(refsOf(envelope) == expected, "refsOf(DocumentEnvelope) parity");

    // Sketch layer envelope: ntlayer:<base64({"version":1,"image":"asset://<a>"})>
    const std::string sketchPayload =
        R"({"layers":[{"data":"ntlayer:eyJ2ZXJzaW9uIjoxLCJpbWFnZSI6ImFzc2V0Oi8vMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYifQ=="}]})";
    require((refsOf(sketchPayload) == std::vector<std::string>{a}), "refsOf extracts ntlayer base64 envelope refs");

    // Bare non-JSON string fallback
    require((refsOf("asset://" + a) == std::vector<std::string>{a}), "refsOf bare string fallback");

    // AP-5: DocumentEnvelope projection matches REF_KIND_SOURCES in packages/document-services/src/refs.ts.
    const std::string workflowThumbOnly =
        std::string(R"({"id":"wf-1","thumbnail_url":"https://example.com/api/storage/u1/)") + a +
        R"(.png","graph":{"nodes":[],"edges":[]}})";
    require(refsOf(DocumentEnvelope{DocumentKind::Workflow, "wf-1", {"r1", 1}, bytesOf(workflowThumbOnly)}).empty(),
            "Workflow envelope ignores thumbnail_url and scans graph only");

    const std::string workflowWrapped =
        std::string(R"({"role":"owner","workflow":{"id":"wf-1","thumbnail_url":"https://example.com/api/storage/u1/)") +
        a + R"(.png","graph":{"nodes":[{"data":{"uri":"asset://)" + b + R"("}}],"edges":[]}}})";
    require((refsOf(DocumentEnvelope{DocumentKind::Workflow, "wf-1", {"r1", 1}, bytesOf(workflowWrapped)}) ==
             std::vector<std::string>{b}),
            "Local Workflow envelope wrapper scans workflow.graph only");

    // Sketch scans document + thumbnailAssetId / thumbnail_asset_id, ignoring unrelated metadata.
    const std::string sketchCamel =
        std::string(R"({"id":"sk-1","name":"https://example.com/api/storage/u1/)") + f +
        R"(.png","thumbnailAssetId":")" + c +
        R"(","document":{"sketch":{"layers":[{"data":"asset://)" + a + R"("}]},"layerBindings":[]}})";
    require((refsOf(DocumentEnvelope{DocumentKind::ImageDocument, "sk-1", {"r1", 1}, bytesOf(sketchCamel)}) ==
             std::vector<std::string>{a, c}),
            "Sketch envelope scans document and thumbnailAssetId only");

    const std::string sketchSnake =
        std::string(R"({"id":"sk-2","name":"https://example.com/api/storage/u1/)") + f +
        R"(.png","thumbnail_asset_id":"https://example.com/api/storage/u1/)" + d +
        R"(.webp","document":"{\"sketch\":{\"layers\":[]},\"layerBindings\":[]}"})";
    require((refsOf(DocumentEnvelope{DocumentKind::ImageDocument, "sk-2", {"r1", 1}, bytesOf(sketchSnake)}) ==
             std::vector<std::string>{d}),
            "Sketch raw row scans parsed stringified document and thumbnail_asset_id");

    // Storyboard & Script scan document only (ignoring row metadata like name).
    const std::string storyboardEnv =
        std::string(R"({"id":"sb-1","name":"https://example.com/api/storage/u1/)") + f +
        R"(.png","document":{"shots":[{"keyframe":{"asset_id":")" + b + R"("}}]}})";
    require((refsOf(DocumentEnvelope{DocumentKind::Storyboard, "sb-1", {"r1", 1}, bytesOf(storyboardEnv)}) ==
             std::vector<std::string>{b}),
            "Storyboard envelope scans document only");

    const std::string scriptEnv =
        std::string(R"({"id":"sc-1","name":"https://example.com/api/storage/u1/)") + f +
        R"(.png","document":{"sections":[{"lines":[{"takes":[{"assetId":")" + e + R"("}]}]}]}})";
    require((refsOf(DocumentEnvelope{DocumentKind::Script, "sc-1", {"r1", 1}, bytesOf(scriptEnv)}) ==
             std::vector<std::string>{e}),
            "Script envelope scans document only");

    // Timeline flattened response ignores row metadata like name.
    const std::string timelineFlat =
        std::string(R"({"id":"tl-2","name":"https://example.com/api/storage/u1/)") + f +
        R"(.png","tracks":[],"clips":[{"currentAssetId":")" + c + R"("}],"markers":[]})";
    require((refsOf(DocumentEnvelope{DocumentKind::Timeline, "tl-2", {"r1", 1}, bytesOf(timelineFlat)}) ==
             std::vector<std::string>{c}),
            "Flattened Timeline envelope ignores row metadata and scans document fields");
}

} // namespace

// The save input of a JS script and of a mini app is checked by the generated validators.
void appKindsCase() {
    const std::string scriptDoc =
        R"({"schemaVersion":1,"description":"","code":"emit('out', 1);","inputs":[],"outputs":[],)"
        R"("secrets":[],"timeoutSeconds":30,"tests":[]})";
    const std::string appDoc =
        R"({"schemaVersion":5,"ui":{"root":{"props":{}},"content":[]},"operations":[],"resources":[],"variables":[]})";
    struct Sample {
        DocumentKind kind;
        std::string document;
    };
    for (const auto& sample : {Sample{DocumentKind::JsScript, scriptDoc}, Sample{DocumentKind::Application, appDoc}}) {
        const auto request = [&sample](std::string body, std::string editingInstance = {}) {
            return SaveRequest{sample.kind, "doc-1", std::string(kMutation), {"2026-12-01T00:00:00Z", 0},
                               bytesOf(body), std::move(editingInstance)};
        };
        require(validateSaveRequest(request(R"({"document":)" + sample.document + "}")).has_value(),
                "a valid document save passes");
        require(validateSaveRequest(request(R"({"name":"Renamed"})", std::string(kInstance))).has_value(),
                "a rename passes");

        // Strict document: an undeclared key is refused with its path.
        std::string extra = sample.document;
        extra.insert(1, R"("unexpectedExtraKey":1,)");
        const auto unknown = validateSaveRequest(request(R"({"document":)" + extra + "}"));
        require(!unknown.has_value() && unknown.error().code == Errc::Invalid, "an undeclared key fails Invalid");
        require((unknown.error().unknownFields == std::vector<std::string>{"document.unexpectedExtraKey"}),
                "unknownFields holds the path of the key");

        const auto empty = validateSaveRequest(request("{}"));
        require(!empty.has_value() && empty.error().code == Errc::Invalid && empty.error().unknownFields.empty(),
                "a save with no field fails Invalid");
        const auto badName = validateSaveRequest(request(R"({"name":""})"));
        require(!badName.has_value() && badName.error().code == Errc::Invalid, "an empty name fails Invalid");
        const auto badVersion = validateSaveRequest(request(R"({"document":{"schemaVersion":"one"}})"));
        require(!badVersion.has_value() && badVersion.error().code == Errc::Invalid && badVersion.error().unknownFields.empty(),
                "a document of the wrong shape fails Invalid");
        const auto notObject = validateSaveRequest(request("[]"));
        require(!notObject.has_value() && notObject.error().code == Errc::Invalid, "a body that is no object fails");
        auto noMutation = request(R"({"name":"Renamed"})");
        noMutation.mutationId = "short";
        require(!validateSaveRequest(noMutation).has_value(), "a malformed mutationId fails");

        // refsOf scans the document of the stored row, whether it is an object or its JSON text.
        const std::string asset = "0123456789abcdef0123456789abcdef";
        DocumentEnvelope envelope{sample.kind, "doc-1", {},
                                  bytesOf(R"({"id":"doc-1","document":{"uri":"asset://)" + asset + R"("}})")};
        require((refsOf(envelope) == std::vector<std::string>{asset}), "refsOf reads the document object");
        envelope.body = bytesOf(R"({"id":"doc-1","document":"{\"uri\":\"asset://)" + asset + R"(\"}"})");
        require((refsOf(envelope) == std::vector<std::string>{asset}), "refsOf reads the stored document text");
        envelope.body = bytesOf(R"({"id":"doc-1","uri":"asset://)" + asset + R"("})");
        require(refsOf(envelope).empty(), "refsOf ignores fields outside the document");
    }
}

int main(int argc, char** argv) {
    try {
        const std::string_view name = argc > 1 ? argv[1] : "";
        if (name == "unknown_fields") unknownFieldsCase();
        else if (name == "valid_and_invalid") validAndInvalidCase();
        else if (name == "refs_of") refsOfCase();
        else if (name == "app_kinds") appKindsCase();
        else throw std::runtime_error("unknown case");
        std::cout << "PASS documents_protocol_" << name << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
