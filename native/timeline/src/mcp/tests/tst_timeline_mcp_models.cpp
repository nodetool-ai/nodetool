// list_providers, find_model and list_models of the timeline's MCP server
// against a scripted Providers group (nodetool/app_host/services_fake.h): no
// server, no sidecar, no network and no paid call.

#include "mcp/TimelineMcpModels.h"

#include <nodetool/app_host/services_fake.h>
#include <nodetool/mcp/commands.h>

#include <QElapsedTimer>
#include <QJsonArray>
#include <QJsonObject>
#include <QThread>
#include <QtTest>

#include <algorithm>
#include <memory>
#include <optional>
#include <string>
#include <variant>
#include <vector>

using nodetool::mcp::Json;

namespace {

namespace app = nodetool::app;

app::ModelInfo model(const char* id, const char* provider, const char* name, QJsonArray tasks = {}, QJsonObject extra = {}) {
    if (!tasks.isEmpty()) extra.insert(QStringLiteral("supported_tasks"), tasks);
    return app::ModelInfo{id, provider, name, {}, app::ModelExecution{"ready", "api", "API"}, extra};
}

std::shared_ptr<app::fake::FakeProviders> scripted() {
    auto providers = std::make_shared<app::fake::FakeProviders>();
    providers->setProviders({
        {"fal_ai", "FAL", "remote_api", {"text_to_image", "image_to_image", "text_to_video", "image_to_video", "video_to_video", "reference_to_video"}},
        {"kie", "KIE", "remote_api", {"text_to_image", "text_to_video"}},
        {"openai", "OpenAI", "remote_api", {"generate_message", "text_to_image", "image_to_image", "text_to_speech"}},
        {"ollama", "Ollama", "local_service", {"generate_message"}},
    });
    providers->setProviderCatalog({
        {"fal_ai", "FAL", true, {"FAL_API_KEY"}},
        {"kie", "KIE", true, {"KIE_API_KEY"}},
        {"openai", "OpenAI", true, {"OPENAI_API_KEY"}},
        {"ollama", "Ollama", true, {}},
        {"replicate", "Replicate", false, {"REPLICATE_API_TOKEN"}},
    });
    providers->setRankedKeys({"kie:flux-2-pro", "fal_ai:fal-ai/flux-2", "fal_ai:fal-ai/kling-video/v2"});
    providers->setModels(app::ModelKind::Image, "fal_ai",
                         {model("fal-ai/flux/schnell", "fal_ai", "FLUX.1 [schnell]", {"text_to_image"}),
                          model("fal-ai/flux-2", "fal_ai", "FLUX.2", {"text_to_image"}),
                          model("fal-ai/flux-kontext", "fal_ai", "FLUX Kontext", {"image_to_image"}),
                          model("fal-ai/no-tasks", "fal_ai", "Untagged image")});
    providers->setModels(app::ModelKind::Image, "kie", {model("flux-2-pro", "kie", "FLUX.2 Pro", {"text_to_image"})});
    providers->setModels(app::ModelKind::Image, "openai", {model("gpt-image-1", "openai", "GPT Image 1", {"text_to_image", "image_to_image"})});
    providers->setModels(app::ModelKind::Video, "fal_ai",
                         {model("fal-ai/kling-video/v2", "fal_ai", "Kling 2", {"text_to_video"},
                                QJsonObject{{"durations", QJsonArray{5, 10}}, {"aspect_ratios", QJsonArray{"16:9", "9:16"}}}),
                          model("fal-ai/kling-i2v", "fal_ai", "Kling I2V", {"image_to_video"}),
                          model("fal-ai/v2v-edit", "fal_ai", "Video edit", {"video_to_video"}),
                          model("fal-ai/untagged-video", "fal_ai", "Untagged video")});
    providers->setModels(app::ModelKind::Speech, "openai",
                         {model("tts-1", "openai", "TTS 1", {}, QJsonObject{{"voices", QJsonArray{"alloy", "echo"}}})});
    providers->setModels(app::ModelKind::Language, "openai", {model("gpt-5", "openai", "GPT-5")});
    providers->setModels(app::ModelKind::Language, "ollama", {model("llama3.2", "ollama", "Llama 3.2")});
    return providers;
}

// The JSON of the first text block of a CallToolResult, or the text itself.
Json textOf(const Json& result) {
    for (const auto& block : result.value("content", Json::array())) {
        if (block.value("type", std::string()) != "text") continue;
        const auto text = block.value("text", std::string());
        Json parsed = Json::parse(text, nullptr, false);
        return parsed.is_discarded() ? Json(text) : parsed;
    }
    return nullptr;
}

bool isError(const Json& result) { return result.value("isError", false); }

std::vector<std::string> keysOf(const Json& results) {
    std::vector<std::string> out;
    for (const auto& row : results) out.push_back(row.value("provider", std::string()) + ":" + row.value("model_id", std::string()));
    return out;
}

}  // namespace

// UI thread only, as Qt Test runs it.
class McpModelsTest : public QObject {
    Q_OBJECT
    std::shared_ptr<app::fake::FakeProviders> m_providers;
    std::unique_ptr<nt::mcp::TimelineMcpModels> m_models;
    // Replies that arrived on a thread other than the UI thread.
    int m_offThread = 0;

    Json call(const char* name, Json args) {
        auto out = std::make_shared<std::optional<Json>>();
        int* off = &m_offThread;
        m_models->callDirect(name, std::move(args), [out, off](std::variant<Json, nodetool::mcp::RpcError> result) {
            if (QThread::currentThread() != QCoreApplication::instance()->thread()) ++*off;
            if (auto* json = std::get_if<Json>(&result)) {
                *out = std::move(*json);
            } else {
                *out = nodetool::mcp::errorResult("rpc error");
            }
        });
        QElapsedTimer timer;
        timer.start();
        while (!out->has_value() && timer.elapsed() < 5000) QTest::qWait(5);
        return out->value_or(nodetool::mcp::errorResult("no reply in time"));
    }

private slots:
    void init() {
        m_providers = scripted();
        const auto providers = m_providers;
        m_models = std::make_unique<nt::mcp::TimelineMcpModels>([providers] { return app::fake::services(providers); });
    }

    void cleanup() {
        m_models.reset();
        QCOMPARE(m_offThread, 0);
    }

    void listsTheTools() {
        const Json tools = nt::mcp::TimelineMcpModels::directTools();
        std::vector<std::string> names;
        for (const auto& tool : tools) {
            names.push_back(tool.value("name", std::string()));
            QVERIFY(tool.at("annotations").value("readOnlyHint", false));
            QVERIFY(!tool.at("annotations").value("openWorldHint", true));
        }
        QCOMPARE(names, (std::vector<std::string>{"list_providers", "find_model", "list_models"}));
        QVERIFY(nt::mcp::TimelineMcpModels::handles("find_model"));
        QVERIFY(!nt::mcp::TimelineMcpModels::handles("generate_image"));
        const Json& capability = tools.at(1).at("inputSchema").at("properties").at("capability");
        QVERIFY(std::ranges::find(capability.at("enum"), Json("video_to_video")) != capability.at("enum").end());
        QCOMPARE(tools.at(1).at("inputSchema").at("required"), Json::array({"capability"}));
    }

    // Each provider with its capabilities, the tools of this server that run
    // them, and the providers that have no key.
    void listsProvidersWithToolsAndKeys() {
        const Json result = call("list_providers", Json::object());
        QVERIFY2(!isError(result), result.dump().c_str());
        const Json body = textOf(result);
        const Json& rows = body.at("providers");
        QCOMPARE(body.value("total", 0), 5);
        std::vector<std::string> ids;
        for (const auto& row : rows) ids.push_back(row.value("id", std::string()));
        QCOMPARE(ids, (std::vector<std::string>{"fal_ai", "kie", "ollama", "openai", "replicate"}));

        const Json& fal = rows.at(0);
        QCOMPARE(fal.value("name", std::string()), std::string("FAL"));
        QVERIFY(fal.value("available", false));
        QVERIFY(fal.value("configured", false));
        QVERIFY(!fal.value("local", true));
        QCOMPARE(fal.at("tools").value("text_to_image", std::string()), std::string("generate_image"));
        QCOMPARE(fal.at("tools").value("image_to_image", std::string()), std::string("edit_image"));
        QCOMPARE(fal.at("tools").value("image_to_video", std::string()), std::string("animate_image"));
        QCOMPARE(fal.at("tools").value("video_to_video", std::string()), std::string("edit_video"));
        QCOMPARE(fal.at("tools").value("reference_to_video", std::string()), std::string("generate_video_from_references"));
        QCOMPARE(fal.at("capabilities").size(), std::size_t(6));
        QCOMPARE(rows.at(3).at("tools").value("text_to_speech", std::string()), std::string("generate_speech"));
        QCOMPARE(rows.at(3).at("tools").value("generate_message", std::string()), std::string("generate_text"));
        QVERIFY(rows.at(2).value("local", false));

        const Json& replicate = rows.at(4);
        QVERIFY(!replicate.value("available", true));
        QVERIFY(!replicate.value("configured", true));
        QVERIFY2(replicate.value("unavailable_reason", std::string()).find("REPLICATE_API_TOKEN") != std::string::npos, replicate.dump().c_str());
    }

    void filtersProvidersByCapability() {
        const Json video = textOf(call("list_providers", Json{{"capability", "text_to_video"}}));
        std::vector<std::string> ids;
        for (const auto& row : video.at("providers")) ids.push_back(row.value("id", std::string()));
        QCOMPARE(ids, (std::vector<std::string>{"fal_ai", "kie"}));

        const Json none = textOf(call("list_providers", Json{{"capability", "text_to_3d"}}));
        QCOMPARE(none.value("total", -1), 0);
        QVERIFY2(none.value("note", std::string()).find("text_to_3d") != std::string::npos, none.dump().c_str());
        QVERIFY2(none.value("note", std::string()).find("replicate") != std::string::npos, none.dump().c_str());
    }

    // No query: the ranked models first, in the order of models.rankedKeys,
    // then the others by provider and id. One row per model.
    void findsTheRankedModelFirst() {
        const Json result = call("find_model", Json{{"capability", "text_to_image"}});
        QVERIFY2(!isError(result), result.dump().c_str());
        const Json body = textOf(result);
        QCOMPARE(keysOf(body.at("results")), (std::vector<std::string>{"kie:flux-2-pro", "fal_ai:fal-ai/flux-2", "fal_ai:fal-ai/flux/schnell",
                                                                       "fal_ai:fal-ai/no-tasks", "openai:gpt-image-1"}));
        QCOMPARE(body.value("total", 0), 5);
        QCOMPARE(body.at("ref"), (Json{{"type", "image_model"}, {"provider", "kie"}, {"id", "flux-2-pro"}, {"name", "FLUX.2 Pro"}}));
        const Json& first = body.at("results").at(0);
        QCOMPARE(first.value("id", std::string()), std::string("flux-2-pro"));
        QCOMPARE(first.at("ref"), body.at("ref"));
        QVERIFY(first.value("available", false));

        const Json two = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"limit", 2}}));
        QCOMPARE(two.at("results").size(), std::size_t(2));
        QCOMPARE(two.value("total", 0), 5);
    }

    // A model's declared tasks decide whether it serves the capability, as
    // the model picker decides (CatalogRules.h modelMatchesTask).
    void filtersModelsByTask() {
        const Json edit = textOf(call("find_model", Json{{"capability", "image_to_image"}}));
        QCOMPARE(keysOf(edit.at("results")),
                 (std::vector<std::string>{"fal_ai:fal-ai/flux-kontext", "fal_ai:fal-ai/no-tasks", "openai:gpt-image-1"}));
        const Json v2v = textOf(call("find_model", Json{{"capability", "video_to_video"}}));
        QCOMPARE(keysOf(v2v.at("results")), (std::vector<std::string>{"fal_ai:fal-ai/v2v-edit"}));
        QCOMPARE(v2v.at("ref").value("type", std::string()), std::string("video_model"));
        const Json t2v = textOf(call("find_model", Json{{"capability", "text_to_video"}}));
        QCOMPARE(keysOf(t2v.at("results")), (std::vector<std::string>{"fal_ai:fal-ai/kling-video/v2", "fal_ai:fal-ai/untagged-video"}));
        const Json& constraints = t2v.at("results").at(0).at("constraints");
        QCOMPARE(constraints.at("durations"), Json::array({5, 10}));
        QCOMPARE(constraints.at("aspect_ratios"), Json::array({"16:9", "9:16"}));

        const Json speech = textOf(call("find_model", Json{{"capability", "text_to_speech"}}));
        QCOMPARE(keysOf(speech.at("results")), (std::vector<std::string>{"openai:tts-1"}));
        QCOMPARE(speech.at("results").at(0).at("constraints").at("voices"), Json::array({"alloy", "echo"}));
        QCOMPARE(speech.at("ref").value("type", std::string()), std::string("tts_model"));
    }

    void findsByQueryAndHints() {
        const Json named = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"query", "flux 1 schnell"}}));
        QCOMPARE(keysOf(named.at("results")), (std::vector<std::string>{"fal_ai:fal-ai/flux/schnell"}));
        QVERIFY(named.value("query_matched", false));

        const Json missing = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"query", "midjourney"}}));
        QVERIFY(!missing.value("query_matched", true));
        QCOMPARE(missing.at("results").size(), std::size_t(5));
        QVERIFY2(missing.value("note", std::string()).find("midjourney") != std::string::npos, missing.dump().c_str());

        const Json hinted = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"provider_hint", "openai"}}));
        QCOMPARE(keysOf(hinted.at("results")).front(), std::string("openai:gpt-image-1"));
        QVERIFY(hinted.value("provider_hint_matched", false));
        // `provider` is read as the hint, as the Node tool reads it.
        const Json alias = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"provider", "openai"}}));
        QCOMPARE(keysOf(alias.at("results")).front(), std::string("openai:gpt-image-1"));

        const Json noKey = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"provider_hint", "replicate"}}));
        QVERIFY(!noKey.value("provider_hint_matched", true));
        QVERIFY2(noKey.value("note", std::string()).find("replicate") != std::string::npos, noKey.dump().c_str());
        QVERIFY2(noKey.value("note", std::string()).find("REPLICATE_API_TOKEN") != std::string::npos, noKey.dump().c_str());
        const Json noCapability = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"provider_hint", "ollama"}}));
        QVERIFY2(noCapability.value("note", std::string()).find("does not offer text_to_image") != std::string::npos, noCapability.dump().c_str());

        const Json byModel = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"model_hint", Json::array({"schnell"})}}));
        QCOMPARE(keysOf(byModel.at("results")).front(), std::string("fal_ai:fal-ai/flux/schnell"));

        const Json text = textOf(call("find_model", Json{{"capability", "generate_message"}}));
        QCOMPARE(keysOf(text.at("results")), (std::vector<std::string>{"ollama:llama3.2", "openai:gpt-5"}));
        QCOMPARE(text.at("ref").value("type", std::string()), std::string("language_model"));
        const Json remote = textOf(call("find_model", Json{{"capability", "generate_message"}, {"provider_hint", "openai"}}));
        QCOMPARE(keysOf(remote.at("results")).front(), std::string("openai:gpt-5"));
        const Json local = textOf(call("find_model", Json{{"capability", "generate_message"}, {"provider_hint", "openai"}, {"prefer_local", true}}));
        QCOMPARE(keysOf(local.at("results")).front(), std::string("openai:gpt-5"));
        QVERIFY(local.at("results").at(1).value("local", false));
    }

    void refusesBadArguments() {
        QVERIFY(isError(call("find_model", Json::object())));
        const Json bogus = call("find_model", Json{{"capability", "text_to_hologram"}});
        QVERIFY(isError(bogus));
        QVERIFY2(textOf(bogus).get<std::string>().find("text_to_image") != std::string::npos, bogus.dump().c_str());
        const Json unknown = call("find_model", Json{{"capability", "text_to_image"}, {"task", "image_edit"}});
        QVERIFY(isError(unknown));
        QVERIFY2(textOf(unknown).get<std::string>().find("'task'") != std::string::npos, unknown.dump().c_str());
        // The placement arguments of every direct call are not unknown.
        QVERIFY(!isError(call("find_model", Json{{"capability", "text_to_image"}, {"project", "p"}, {"timeline_id", "t"}})));
        QVERIFY(isError(call("list_models", Json{{"model_type", "hologram"}})));
        QVERIFY(isError(call("list_providers", Json{{"capabilty", "text_to_image"}})));
    }

    void reportsFailures() {
        m_providers->failNext("models.providers", nodetool::Error{nodetool::Errc::Offline, "The server does not answer.", {}});
        const Json offline = call("find_model", Json{{"capability", "text_to_image"}});
        QVERIFY(isError(offline));
        QVERIFY2(textOf(offline).get<std::string>().find("does not answer") != std::string::npos, offline.dump().c_str());

        // The first image list (fal_ai's) fails: the others still answer, and the note names why.
        m_providers->failNext("models.imageByProvider", nodetool::Error{nodetool::Errc::Offline, "FAL is down.", {}});
        const Json partial = call("find_model", Json{{"capability", "text_to_image"}, {"provider_hint", "fal_ai"}});
        QVERIFY2(!isError(partial), partial.dump().c_str());
        const Json body = textOf(partial);
        QCOMPARE(keysOf(body.at("results")), (std::vector<std::string>{"kie:flux-2-pro", "openai:gpt-image-1"}));
        QVERIFY(!body.value("provider_hint_matched", true));
        QVERIFY2(body.value("note", std::string()).find("FAL is down.") != std::string::npos, body.dump().c_str());

        nt::mcp::TimelineMcpModels none([] { return std::shared_ptr<const app::Services>(); });
        auto out = std::make_shared<std::optional<Json>>();
        none.callDirect("list_providers", Json::object(), [out](std::variant<Json, nodetool::mcp::RpcError> result) {
            if (auto* json = std::get_if<Json>(&result)) *out = std::move(*json);
        });
        QTRY_VERIFY_WITH_TIMEOUT(out->has_value(), 5000);
        QVERIFY(isError(**out));
        QVERIFY2(textOf(**out).get<std::string>().find("project") != std::string::npos, (*out)->dump().c_str());
    }

    void listsModelsOfAType() {
        const Json images = textOf(call("list_models", Json{{"model_type", "image"}}));
        QCOMPARE(keysOf(images.at("results")),
                 (std::vector<std::string>{"fal_ai:fal-ai/flux-2", "fal_ai:fal-ai/flux-kontext", "fal_ai:fal-ai/flux/schnell", "fal_ai:fal-ai/no-tasks",
                                           "kie:flux-2-pro", "openai:gpt-image-1"}));
        QCOMPARE(images.at("results").at(0).value("type", std::string()), std::string("image"));
        QVERIFY(!images.value("truncated", true));
        const Json kie = textOf(call("list_models", Json{{"provider", "kie"}}));
        QCOMPARE(keysOf(kie.at("results")), (std::vector<std::string>{"kie:flux-2-pro"}));
        const Json speech = textOf(call("list_models", Json{{"model_type", "text_to_speech"}}));
        QCOMPARE(keysOf(speech.at("results")), (std::vector<std::string>{"openai:tts-1"}));
        const Json two = textOf(call("list_models", Json{{"limit", 2}}));
        QCOMPARE(two.at("results").size(), std::size_t(2));
        QVERIFY(two.value("truncated", false));
        QVERIFY(two.value("total", 0) > 2);
        const Json absent = textOf(call("list_models", Json{{"provider", "replicate"}}));
        QCOMPARE(absent.value("total", -1), 0);
        QVERIFY2(absent.value("note", std::string()).find("replicate") != std::string::npos, absent.dump().c_str());
    }
};

QTEST_MAIN(McpModelsTest)
#include "tst_timeline_mcp_models.moc"
