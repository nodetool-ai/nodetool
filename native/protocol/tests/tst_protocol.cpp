#include <nodetool/protocol/generated/application_codecs.h>
#include <nodetool/protocol/generated/application_validators.h>
#include <nodetool/protocol/generated/assets_codecs.h>
#include <nodetool/protocol/generated/assets_validators.h>
#include <nodetool/protocol/generated/jobs_codecs.h>
#include <nodetool/protocol/generated/jobs_validators.h>
#include <nodetool/protocol/generated/jsscript_codecs.h>
#include <nodetool/protocol/generated/jsscript_validators.h>
#include <nodetool/protocol/generated/messages_codecs.h>
#include <nodetool/protocol/generated/messages_validators.h>
#include <nodetool/protocol/generated/projects_codecs.h>
#include <nodetool/protocol/generated/projects_validators.h>
#include <nodetool/protocol/generated/scripts_codecs.h>
#include <nodetool/protocol/generated/scripts_validators.h>
#include <nodetool/protocol/generated/sketch_codecs.h>
#include <nodetool/protocol/generated/sketch_validators.h>
#include <nodetool/protocol/generated/storyboards_codecs.h>
#include <nodetool/protocol/generated/storyboards_validators.h>
#include <nodetool/protocol/generated/threads_codecs.h>
#include <nodetool/protocol/generated/threads_validators.h>
#include <nodetool/protocol/generated/timeline_codecs.h>
#include <nodetool/protocol/generated/timeline_validators.h>
#include <nodetool/protocol/generated/workflows_codecs.h>
#include <nodetool/protocol/generated/workflows_validators.h>
#include <nodetool/protocol/refs.h>
#include <nodetool/protocol/validation.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <iostream>
#include <string>
#include <vector>

namespace {

int gFailures = 0;

void check(bool cond, const char* expr, int line) {
    if (!cond) {
        std::cerr << "FAIL line " << line << ": " << expr << "\n";
        ++gFailures;
    }
}

#define CHECK(expr) check((expr), #expr, __LINE__)

void testRefsOf() {
    using nodetool::protocol::refsOf;

    const std::string a = "0123456789abcdef0123456789abcdef";
    const std::string b = "fedcba9876543210fedcba9876543210";
    const std::string c = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const std::string d = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const std::string e = "cccccccccccccccccccccccccccccccc";
    const std::string f = "dddddddddddddddddddddddddddddddd";

    const nlohmann::json doc = {
        {"uri", "asset://" + a + ".png?rev=1"},
        {"url", "https://example.com/api/storage/owner1/" + b + "_thumb.webp"},
        {"assetId", c},
        {"entity_ids", nlohmann::json::array({d, "not-an-id", nlohmann::json::array({e})})},
        {"durationsByAssetId", {{f, 1200}, {"bad", 1}}},
        {"nested", {{"otherField", "00000000000000000000000000000000"}}},
    };

    const auto found = refsOf(doc.dump());
    const std::vector<std::string> expected = {a, c, d, e, f, b};
    CHECK(found == expected);

    // Non-JSON bare string fallback
    const auto bare = refsOf("asset://" + a);
    CHECK(bare == std::vector<std::string>{a});

    // Sketch layer envelope: ntlayer:<base64({"version":1,"image":"asset://<a>","bounds":{}})>
    // {"version":1,"image":"asset://0123456789abcdef0123456789abcdef"}
    const std::string envelopeB64 =
        "eyJ2ZXJzaW9uIjoxLCJpbWFnZSI6ImFzc2V0Oi8vMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYifQ==";
    const nlohmann::json sketchDoc = {{"layers", nlohmann::json::array({{{"data", "ntlayer:" + envelopeB64}}})}};
    const auto fromSketch = refsOf(sketchDoc.dump());
    CHECK(fromSketch == std::vector<std::string>{a});
}

void testRowsCodecsAndValidators() {
    using namespace nodetool::protocol;

    const nlohmann::json projectJson = {
        {"id", "0123456789abcdef0123456789abcdef"},
        {"name", "Demo Project"},
        {"kind", "project"},
        {"isPersonal", false},
        {"archivedAt", nullptr},
        {"threadId", nullptr},
        {"folder", nullptr},
        {"createdAt", "2026-01-01T00:00:00Z"},
        {"updatedAt", "2026-01-01T00:00:00Z"},
    };
    const auto validRes = projects::validate_projectResponse(projectJson);
    CHECK(validRes.success);
    if (validRes.success && validRes.data.has_value()) {
        const auto decoded = projects::fromJson_ProjectResponse(*validRes.data);
        CHECK(decoded.id == "0123456789abcdef0123456789abcdef");
        CHECK(decoded.name == "Demo Project");
        const auto reencoded = projects::toJson(decoded);
        CHECK(reencoded["name"] == "Demo Project");
    }

    const nlohmann::json badProject = {{"id", 123}};
    const auto invalidRes = projects::validate_projectResponse(badProject);
    CHECK(!invalidRes.success);
    CHECK(!invalidRes.issues.empty());
}

void testTimelineValidationAndUnknownFields() {
    using namespace nodetool::protocol;

    const nlohmann::json validUpdate = {
        {"id", "0123456789abcdef0123456789abcdef"},
        {"name", "Main Cut"},
        {"baseUpdatedAt", "2026-01-01T00:00:00Z"},
        {"mutationId", "0123456789abcdef0123456789abcdef"},
    };
    const auto ok = timeline::validate_timelineUpdateInput(validUpdate);
    CHECK(ok.success);

    // Unknown field inside strict `document` must fail and report UNKNOWN_FIELDS path.
    nlohmann::json withUnknown = validUpdate;
    withUnknown["document"] = {
        {"tracks", nlohmann::json::array()},
        {"clips", nlohmann::json::array()},
        {"markers", nlohmann::json::array()},
        {"unexpectedExtraKey", 42},
    };
    const auto bad = timeline::validate_timelineUpdateInput(withUnknown);
    CHECK(!bad.success);
    const auto unknownPaths = unknownFieldPaths(bad.issues);
    CHECK(unknownPaths.has_value());
    if (unknownPaths.has_value()) {
        CHECK(*unknownPaths == std::vector<std::string>{"document.unexpectedExtraKey"});
    }

    // Large timeline performance sanity check (2,000 clips)
    nlohmann::json tracks = nlohmann::json::array();
    nlohmann::json clips = nlohmann::json::array();
    tracks.push_back({
        {"id", "t1"},
        {"name", "V1"},
        {"type", "video"},
        {"index", 0},
        {"visible", true},
        {"locked", false},
    });
    for (int i = 0; i < 2000; ++i) {
        const std::string id = "c" + std::to_string(i);
        const std::string assetHex = "0123456789abcdef0123456789abcdef";
        clips.push_back({
            {"id", id},
            {"trackId", "t1"},
            {"name", "Clip " + std::to_string(i)},
            {"startMs", i * 1000},
            {"durationMs", 1000},
            {"mediaType", "video"},
            {"sourceType", "imported"},
            {"status", "generated"},
            {"locked", false},
            {"versions", nlohmann::json::array({{
                {"id", "v" + std::to_string(i)},
                {"jobId", "j" + std::to_string(i)},
                {"workflowUpdatedAt", "2026-01-01T00:00:00Z"},
                {"dependencyHash", "hash"},
                {"paramOverridesSnapshot", nlohmann::json::object()},
                {"status", "success"},
                {"assetId", assetHex},
                {"createdAt", "2026-01-01T00:00:00Z"},
            }})},
        });
    }
    const nlohmann::json bigUpdate = {
        {"id", "0123456789abcdef0123456789abcdef"},
        {"document", {{"tracks", std::move(tracks)}, {"clips", std::move(clips)}, {"markers", nlohmann::json::array()}}},
    };
    const std::string bigDump = bigUpdate.dump();

    const auto t0 = std::chrono::steady_clock::now();
    const auto bigRefs = refsOf(bigDump);
    const auto t1 = std::chrono::steady_clock::now();
    const auto bigVal = timeline::validate_timelineUpdateInput(bigUpdate);
    const auto t2 = std::chrono::steady_clock::now();

    const auto refsMs = std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count();
    const auto valMs = std::chrono::duration_cast<std::chrono::milliseconds>(t2 - t1).count();
    std::cout << "2000-clip timeline (" << (bigDump.size() / 1024) << " KiB): refsOf=" << refsMs
              << "ms validate=" << valMs << "ms\n";
    CHECK(bigRefs == std::vector<std::string>{"0123456789abcdef0123456789abcdef"});
    CHECK(bigVal.success);
}

void testDocumentDomainsCodecsAndValidators() {
    using namespace nodetool::protocol;

    // Workflows graph decode/encode + validate
    const nlohmann::json graphJson = {
        {"nodes", nlohmann::json::array({{
            {"id", "n1"},
            {"type", "nodetool.constant.String"},
            {"data", {{"value", "hello"}}},
            {"ui_properties", {{"position", {{"x", 10}, {"y", 20}}}}},
        }})},
        {"edges", nlohmann::json::array()},
    };
    const auto graphRes = workflows::validate_graph(graphJson);
    CHECK(graphRes.success);
    if (graphRes.success && graphRes.data.has_value()) {
        const auto decoded = workflows::fromJson_Graph(*graphRes.data);
        CHECK(decoded.nodes.size() == 1);
        CHECK(decoded.nodes[0].id == "n1");
        const auto reencoded = workflows::toJson(decoded);
        CHECK(reencoded["nodes"].size() == 1);
    }

    // Scripts document validate + decode
    const nlohmann::json scriptJson = {
        {"cast", nlohmann::json::array()},
        {"sections", nlohmann::json::array({{
            {"id", "sec1"},
            {"title", "Intro"},
            {"lines", nlohmann::json::array({{{"id", "l1"}, {"text", "Hello world"}}})},
        }})},
    };
    const auto scriptRes = scripts::validate_scriptDocument(scriptJson);
    CHECK(scriptRes.success);
    if (scriptRes.success && scriptRes.data.has_value()) {
        const auto decoded = scripts::fromJson_ScriptDocument(*scriptRes.data);
        CHECK(decoded.sections.size() == 1);
        CHECK(decoded.sections[0].lines.size() == 1);
        CHECK(decoded.sections[0].lines[0].text == "Hello world");
        const auto reencoded = scripts::toJson(decoded);
        CHECK(reencoded["sections"].size() == 1);
    }

    // Storyboards document with cameraFromSentence preprocess + strict unknown field rejection on updateInput
    const nlohmann::json storyboardJson = {
        {"screenplay", {
            {"type", "screenplay"},
            {"id", "sp1"},
            {"title", "Spot"},
            {"shots", nlohmann::json::array({
                {
                    {"type", "shot"},
                    {"id", "sh1"},
                    {"index", 0},
                    {"action", "Product on stone table"},
                    {"status", "draft"},
                    {"camera", "Close-up, eye level, slow dolly in"},
                },
                {
                    {"type", "shot"},
                    {"id", "sh2"},
                    {"index", 1},
                    {"action", "Static establishing view"},
                    {"status", "draft"},
                    {"camera", nullptr},
                },
            })},
        }},
        {"shots", nlohmann::json::array()},
        {"brief", "A demo"},
        {"style", "Clean studio"},
        {"aspectRatio", "16:9"},
        {"directorModel", nullptr},
        {"imageModel", nullptr},
        {"videoModel", nullptr},
    };
    const auto sbRes = storyboards::validate_storyboardDocument(storyboardJson);
    CHECK(sbRes.success);
    if (sbRes.success && sbRes.data.has_value()) {
        const auto decoded = storyboards::fromJson_StoryboardDocument(*sbRes.data);
        CHECK(decoded.screenplay.has_value());
        if (decoded.screenplay.has_value()) {
            CHECK(decoded.screenplay->shots.size() == 2);
            const auto& camera = decoded.screenplay->shots[0].camera;
            CHECK(camera.has_value());
            if (camera.has_value()) {
                CHECK(camera->value.has_value());
                if (camera->value.has_value()) {
                    CHECK(camera->value->movement == "Close-up, eye level, slow dolly in");
                }
            }
            const auto& nullCamera = decoded.screenplay->shots[1].camera;
            CHECK(nullCamera.has_value());
            if (nullCamera.has_value()) {
                CHECK(!nullCamera->value.has_value());
            }
        }
        const auto reencoded = storyboards::toJson_StoryboardDocument(decoded);
        CHECK(reencoded["screenplay"]["shots"].size() == 2);
        CHECK(reencoded["screenplay"]["shots"][1].contains("camera"));
        CHECK(reencoded["screenplay"]["shots"][1]["camera"].is_null());
    }

    nlohmann::json badStoryboardUpdate = {
        {"id", "0123456789abcdef0123456789abcdef"},
        {"document", storyboardJson},
    };
    badStoryboardUpdate["document"]["unexpectedRootKey"] = true;
    const auto sbBad = storyboards::validate_storyboardUpdateInput(badStoryboardUpdate);
    CHECK(!sbBad.success);
    const auto sbUnknown = unknownFieldPaths(sbBad.issues);
    CHECK(sbUnknown.has_value());
    if (sbUnknown.has_value()) {
        CHECK(*sbUnknown == std::vector<std::string>{"document.unexpectedRootKey"});
    }

    // Sketch image document validate + decode
    const nlohmann::json sketchJson = {
        {"sketch", {
            {"version", 1},
            {"canvas", {{"width", 1024}, {"height", 1024}, {"backgroundColor", "#ffffff"}}},
            {"layers", nlohmann::json::array()},
            {"activeLayerId", "layer-1"},
        }},
        {"layerBindings", nlohmann::json::array()},
    };
    const auto sketchRes = sketch::validate_imageDocumentData(sketchJson);
    CHECK(sketchRes.success);
    if (sketchRes.success && sketchRes.data.has_value()) {
        const auto decoded = sketch::fromJson_ImageDocumentData(*sketchRes.data);
        CHECK(decoded.sketch.canvas.width == 1024);
        CHECK(decoded.sketch.canvas.height == 1024);
        CHECK(decoded.sketch.activeLayerId == "layer-1");
    }
}

void testJsScriptDomain() {
    using namespace nodetool::protocol;

    // Valid: defaults fill the omitted fields.
    const auto valid = jsscript::validate_jsScriptDocument(nlohmann::json{{"schemaVersion", 1}, {"code", "emit('x', 1)"}});
    CHECK(valid.success);
    if (valid.success && valid.data.has_value()) {
        const auto decoded = jsscript::fromJson_JsScriptDocument(*valid.data);
        CHECK(decoded.code == "emit('x', 1)");
        CHECK(decoded.timeoutSeconds == 30.0);
        CHECK(decoded.tests.empty());
    }

    // Unknown keys in a save: the strict document and the strict test case report them.
    const nlohmann::json unknownSave = {
        {"id", "s1"},
        {"document", {
            {"schemaVersion", 1},
            {"bogus", true},
            {"tests", nlohmann::json::array({{{"name", "t"}, {"expected", 1}}})},
        }},
    };
    const auto unknownRes = jsscript::validate_jsScriptUpdateInput(unknownSave);
    CHECK(!unknownRes.success);
    const auto unknownPaths = unknownFieldPaths(unknownRes.issues);
    CHECK(unknownPaths.has_value());
    if (unknownPaths.has_value()) {
        CHECK((*unknownPaths == std::vector<std::string>{"document.bogus", "document.tests[0].expected"}));
    }
    bool testMessage = false;
    for (const auto& issue : unknownRes.issues) {
        if (issue.message.rfind("Unrecognized test field(s): expected.", 0) == 0) testMessage = true;
    }
    CHECK(testMessage);

    // Invalid: a timeout of zero is not an unknown-field failure.
    const auto invalid = jsscript::validate_jsScriptUpdateInput(
        nlohmann::json{{"id", "s1"}, {"document", {{"schemaVersion", 1}, {"timeoutSeconds", 0}}}});
    CHECK(!invalid.success);
    CHECK(!unknownFieldPaths(invalid.issues).has_value());

    // Invalid: a save with no field to change.
    const auto empty = jsscript::validate_jsScriptUpdateInput(nlohmann::json{{"id", "s1"}});
    CHECK(!empty.success);
    CHECK(!empty.issues.empty() && empty.issues.front().message == "At least one field must be provided");
}

void testApplicationDomain() {
    using namespace nodetool::protocol;

    const nlohmann::json ui = {{"root", nlohmann::json::object()}, {"content", nlohmann::json::array()}, {"puckOwned", 1}};

    // Valid: the Puck payload keeps its own keys.
    const auto valid = application::validate_applicationDocument(nlohmann::json{{"schemaVersion", 4}, {"ui", ui}});
    CHECK(valid.success);
    if (valid.success && valid.data.has_value()) {
        CHECK(valid.data->at("ui").contains("puckOwned"));
        const auto decoded = application::fromJson_ApplicationDocument(*valid.data);
        CHECK(decoded.schemaVersion == 4);
        CHECK(decoded.operations.empty());
    }

    // Unknown key in a save: the strict document reports it, the Puck payload does not.
    const auto unknownRes = application::validate_applicationUpdateInput(
        nlohmann::json{{"id", "a1"}, {"document", {{"schemaVersion", 4}, {"ui", ui}, {"bogus", true}}}});
    CHECK(!unknownRes.success);
    const auto unknownPaths = unknownFieldPaths(unknownRes.issues);
    CHECK(unknownPaths.has_value());
    if (unknownPaths.has_value()) {
        CHECK((*unknownPaths == std::vector<std::string>{"document.bogus"}));
    }

    // Invalid: a recipe needs schemaVersion 5, and its output must resolve to a binding.
    const nlohmann::json recipe = {
        {"schemaVersion", 1},
        {"slug", "s"},
        {"inputs", nlohmann::json::array()},
        {"operations", nlohmann::json::array()},
        {"outputs", nlohmann::json::array({{{"id", "o"}, {"kind", "value"}}})},
    };
    const auto invalid = application::validate_applicationDocument(
        nlohmann::json{{"schemaVersion", 4}, {"ui", ui}, {"recipe", recipe}});
    CHECK(!invalid.success);
    CHECK(invalid.issues.size() == 2);
    if (invalid.issues.size() == 2) {
        CHECK(invalid.issues[0].message == "Recipe Applications require schemaVersion 5 or newer.");
        CHECK(formatIssuePath(invalid.issues[1].path) == "recipe.outputs[0]");
    }
    CHECK(!unknownFieldPaths(invalid.issues).has_value());

    // Valid: the same recipe at schemaVersion 5 with a variable the output names.
    const auto recipeOk = application::validate_applicationDocument(nlohmann::json{
        {"schemaVersion", 5},
        {"ui", ui},
        {"variables", nlohmann::json::array({{{"id", "o"}, {"name", "o"}, {"scope", "instance"}, {"persist", false}}})},
        {"recipe", recipe},
    });
    CHECK(recipeOk.success);
}

} // namespace

int main() try {
    testRefsOf();
    testRowsCodecsAndValidators();
    testTimelineValidationAndUnknownFields();
    testDocumentDomainsCodecsAndValidators();
    testJsScriptDomain();
    testApplicationDomain();
    if (gFailures > 0) {
        std::cerr << gFailures << " check(s) failed.\n";
        return EXIT_FAILURE;
    }
    std::cout << "tst_protocol: all checks passed.\n";
    return EXIT_SUCCESS;
} catch (const std::exception& e) {
    std::fprintf(stderr, "tst_protocol: uncaught exception: %s\n", e.what());
    return EXIT_FAILURE;
} catch (...) {
    std::fputs("tst_protocol: uncaught exception\n", stderr);
    return EXIT_FAILURE;
}
