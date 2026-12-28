#include "storyboard/storyboard_core.h"
#include "storyboard/storyboard_normalize.h"
#include "common/save_json.h"

#include <fstream>
#include <iostream>
#include <sstream>
#include <string>

namespace {

using namespace nodetool::document_cores;
using namespace nodetool::document_cores::storyboard;

struct TestContext {
    int failures = 0;
    void expect(bool cond, const std::string& label) {
        if (!cond) {
            std::cerr << "FAIL: " << label << "\n";
            ++failures;
        }
    }
};

std::string readFile(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

} // namespace

int main() {
    TestContext ctx;

    const std::string fixturePath =
        std::string(NT_STORYBOARD_LEGACY_FIXTURE_DIR) + "/sommernacht_camera_sentence.json";
    const std::string raw = readFile(fixturePath);
    ctx.expect(!raw.empty(), "fixture file loaded");

    savejson::Ordered parsed;
    std::string parseErr;
    ctx.expect(savejson::parseStrict(raw, parsed, parseErr), "fixture parses strictly");

    // 1. First normalization migrates legacy string camera and omits whitespace-only camera.
    const auto first = normalizeStoryboardDocument(parsed, true);
    ctx.expect(first.ok, "first normalization ok");
    ctx.expect(first.migrated, "first normalization reports migrated");
    ctx.expect(first.diagnostics.size() == 3U, "3 diagnostics (2 shots + 1 screenplay shot)");

    const auto& shots = first.document["document"]["shots"];
    ctx.expect(shots[0]["camera"].is_object() &&
               shots[0]["camera"]["movement"] == "Extreme wide, low at the waterline",
               "waterline string -> structured movement");
    ctx.expect(shots[0]["custom_seed"].get<std::int64_t>() == 9007199254740993LL,
               "exact 64-bit integer extension survives normalization");
    ctx.expect(!shots[1].contains("camera"), "whitespace camera omitted");
    ctx.expect(shots[2].contains("camera") && shots[2]["camera"].is_null(), "null camera preserved");
    ctx.expect(!shots[3].contains("camera"), "missing camera stays missing");
    ctx.expect(shots[4]["camera"].is_object() && shots[4]["camera"].empty(), "empty object preserved");
    ctx.expect(shots[5]["camera"]["custom_rig"] == "technocrane", "unknown camera extension preserved");

    const auto& spShots = first.document["document"]["screenplay"]["shots"];
    ctx.expect(spShots[0]["camera"].is_object() &&
               spShots[0]["camera"]["movement"] == "Extreme wide, low at the waterline",
               "screenplay shot camera also normalized");

    // 2. Idempotence: normalizing normalized document reports migrated == false and identical JSON.
    const auto second = normalizeStoryboardDocument(first.document, true);
    ctx.expect(second.ok, "second normalization ok");
    ctx.expect(!second.migrated, "second normalization is idempotent (migrated == false)");
    ctx.expect(second.diagnostics.empty(), "second normalization has zero diagnostics");
    ctx.expect(savejson::stringifyExact(second.document, 0) == savejson::stringifyExact(first.document, 0),
               "idempotent exact output");

    // 3. Unsupported camera types fail with exact field path and shot ID.
    for (const std::string& badVal : {std::string("123"), std::string("false"), std::string(R"(["wide"])")}) {
        savejson::Ordered badDoc;
        ctx.expect(savejson::parseStrict(
            R"({"shots":[{"id":"shot-err","action":"A.","camera":)" + badVal + R"(}]})",
            badDoc, parseErr), "bad fixture parses");
        const auto badRes = normalizeStoryboardDocument(badDoc, false);
        ctx.expect(!badRes.ok, "invalid camera rejected: " + badVal);
        ctx.expect(badRes.errorMessage.find("shot-err") != std::string::npos, "error includes shot id");
        ctx.expect(badRes.errorMessage.find("shots[0].camera") != std::string::npos, "error includes exact path");
        ctx.expect(!badRes.diagnostics.empty() && badRes.diagnostics[0].path == "shots[0].camera",
                   "diagnostic includes exact path");
    }

    // 3b. Malformed known structured camera subfields fail with shot id and field path,
    //     while unknown extension keys remain preserved.
    const std::vector<std::pair<std::string, std::string>> badStructuredCameras = {
        {R"({"lens":42})", "shots[0].camera.lens"},
        {R"({"movement":true})", "shots[0].camera.movement"},
        {R"({"framing":["wide"]})", "shots[0].camera.framing"},
        {R"({"angle":null})", "shots[0].camera.angle"},
        {R"({"equipment":7})", "shots[0].camera.equipment"},
        {R"({"preset_ids":"push-in"})", "shots[0].camera.preset_ids"},
        {R"({"preset_ids":["a","b","c","d"]})", "shots[0].camera.preset_ids"},
        {R"({"preset_ids":["a",42]})", "shots[0].camera.preset_ids[1]"},
    };
    for (const auto& [camJson, expectedPath] : badStructuredCameras) {
        savejson::Ordered badDoc;
        ctx.expect(savejson::parseStrict(
            R"({"shots":[{"id":"shot-cam-err","action":"A.","camera":)" + camJson + R"(}]})",
            badDoc, parseErr), "bad structured camera parses: " + camJson);
        const auto badRes = normalizeStoryboardDocument(badDoc, false);
        ctx.expect(!badRes.ok, "malformed structured camera rejected: " + camJson);
        ctx.expect(badRes.errorMessage.find("shot-cam-err") != std::string::npos,
                   "malformed camera error includes shot id: " + badRes.errorMessage);
        ctx.expect(badRes.errorMessage.find(expectedPath) != std::string::npos,
                   "malformed camera error includes field path " + expectedPath + ": " + badRes.errorMessage);
        ctx.expect(!badRes.diagnostics.empty() && badRes.diagnostics[0].path == expectedPath,
                   "malformed camera diagnostic records exact path: " + expectedPath);
    }

    // 3c. Full ECMA-262 Unicode whitespace trimming (U+2003 EM SPACE, U+3000 IDEOGRAPHIC SPACE).
    {
        savejson::Ordered wsDoc;
        const std::string wsRaw =
            "{\"shots\":["
            "{\"id\":\"ws1\",\"action\":\"A.\",\"camera\":\"\xE2\x80\x83\xE3\x80\x80\"},"
            "{\"id\":\"ws2\",\"action\":\"B.\",\"camera\":\"\xE2\x80\x83Slow dolly\xE3\x80\x80\"}"
            "]}";
        ctx.expect(savejson::parseStrict(wsRaw, wsDoc, parseErr), "unicode ws fixture parses");
        const auto wsRes = normalizeStoryboardDocument(wsDoc, false);
        ctx.expect(wsRes.ok && wsRes.migrated, "unicode ws normalization ok");
        ctx.expect(!wsRes.document["shots"][0].contains("camera"),
                   "U+2003/U+3000 whitespace-only camera omitted");
        ctx.expect(wsRes.document["shots"][1]["camera"]["movement"] == "Slow dolly",
                   "U+2003/U+3000 trimmed from legacy camera sentence");
    }

    // 4. StoryboardDocumentCore opening the legacy fixture has revision 0 (no implicit write)
    //    and undo preserves the normalized representation.
    StoryboardDocumentCore core;
    const auto initRes = core.init(raw);
    ctx.expect(initRes.ok && initRes.revision == 0, "core.init loads legacy fixture at revision 0");
    const auto editRes = core.applyOp(
        R"({"op":"patchShotField","shotId":"shot-waterline","field":"camera.lens","value":"50mm"})",
        "seed-norm", 0);
    ctx.expect(editRes.ok && editRes.changed, "patch camera.lens ok");
    const auto undoRes = core.applyDelta(savejson::stringifyExact(editRes.inverseDelta, 0));
    ctx.expect(undoRes.ok, "undo camera.lens ok");
    ctx.expect(undoRes.document["document"]["shots"][0]["camera"]["movement"] == "Extreme wide, low at the waterline" &&
               !undoRes.document["document"]["shots"][0]["camera"].contains("lens"),
               "undo preserves agreed normalized editing representation");

    if (ctx.failures > 0) {
        std::cerr << "tst_storyboard_normalize FAILED with " << ctx.failures << " failure(s)\n";
        return 1;
    }
    std::cout << "tst_storyboard_normalize PASSED\n";
    return 0;
}
