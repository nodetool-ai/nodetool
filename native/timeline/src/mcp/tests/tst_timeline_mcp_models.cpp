// list_providers, find_model and list_models of the timeline's MCP server
// against a scripted Providers group (nodetool/app_host/services_fake.h), and
// the Providers client of app-host against a scripted endpoint: no server, no
// sidecar, no network and no paid call.

#include "mcp/TimelineMcpModels.h"

#include <nodetool/app_host/services_fake.h>
#include <nodetool/mcp/commands.h>
#include <nodetool/qt/receiver.h>

#include <QElapsedTimer>
#include <QJsonArray>
#include <QJsonObject>
#include <QThread>
#include <QtTest>

#include <algorithm>
#include <map>
#include <memory>
#include <mutex>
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

const Json& rowOf(const Json& rows, const std::string& id) {
    static const Json none;
    const auto it = std::ranges::find_if(rows, [&id](const Json& row) { return row.value("id", std::string()) == id; });
    return it == rows.end() ? none : *it;
}

const char* const kNoCredit = "OpenAI refused a call for lack of credit. Top up with the provider, then test the key in Settings.";

// The credit of settings.providerCredits: openai refused a call for lack of
// credit, fal_ai has a balance, and nothing is known about kie.
std::vector<app::ProviderCredit> credits() {
    return {
        {"openai", false, app::CreditStatus{"exhausted", std::nullopt, std::nullopt, "", "", "call_failure", kNoCredit}},
        {"fal_ai", true, app::CreditStatus{"available", 12.5, std::nullopt, "currency", "USD", "balance_endpoint", "fal has 12.50 USD left."}},
        {"kie", true, std::nullopt},
    };
}

// An endpoint of kind `kind` that answers each procedure with scripted JSON
// text at once. Thread-safe: m_mutex guards the answers and the log.
class ScriptedEndpoint final : public app::EndpointResolver {
public:
    explicit ScriptedEndpoint(app::EndpointKind kind) : m_kind(kind) {}
    void answer(const std::string& procedure, std::string json) {
        const std::scoped_lock lock(m_mutex);
        m_answers[procedure] = std::move(json);
    }
    std::vector<std::string> sent() const {
        const std::scoped_lock lock(m_mutex);
        return m_sent;
    }
    app::EndpointKind kind() const noexcept override { return m_kind; }
    std::optional<app::Endpoint> ready() const override { return app::Endpoint{"http://127.0.0.1:9", {}}; }
    void resolve(std::function<void(nodetool::Result<app::Endpoint>)> done) override {
        QMetaObject::invokeMethod(QCoreApplication::instance(), [done = std::move(done)] { done(app::Endpoint{"http://127.0.0.1:9", {}}); }, Qt::QueuedConnection);
    }
    nodetool::Op<std::string> trpc(std::string procedure, std::string /*inputJson*/, bool /*mutation*/) override {
        nodetool::Completion<std::string> out;
        auto op = out.operation();
        const std::scoped_lock lock(m_mutex);
        m_sent.push_back(procedure);
        const auto found = m_answers.find(procedure);
        if (found == m_answers.end()) out.complete(nodetool::Error{nodetool::Errc::NotFound, "No answer for " + procedure + ".", procedure});
        else out.complete(found->second);
        return op;
    }

private:
    const app::EndpointKind m_kind;
    mutable std::mutex m_mutex;
    std::map<std::string, std::string> m_answers;  // guarded by m_mutex
    std::vector<std::string> m_sent;               // guarded by m_mutex
};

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
        // The one argument check of the direct tools (conformArguments) names the key, the arguments and the closest name.
        const Json unknown = call("find_model", Json{{"capability", "text_to_image"}, {"task", "image_edit"}});
        QVERIFY(isError(unknown));
        QCOMPARE(textOf(unknown).get<std::string>(),
                 std::string("find_model does not take task. Its arguments: capability, limit, model_hint, prefer_local, provider, provider_hint, query."));
        // The placement arguments of every direct call are not unknown.
        QVERIFY(!isError(call("find_model", Json{{"capability", "text_to_image"}, {"project", "p"}, {"timeline_id", "t"}})));
        QVERIFY(isError(call("list_models", Json{{"model_type", "hologram"}})));
        const Json misspelt = call("list_providers", Json{{"capabilty", "text_to_image"}});
        QVERIFY(isError(misspelt));
        QCOMPARE(textOf(misspelt).get<std::string>(), std::string("list_providers does not take capabilty. Its arguments: capability. Did you mean capability?"));
        // The camelCase spelling of a declared name reaches it.
        const Json camel = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"providerHint", "openai"}}));
        QCOMPARE(keysOf(camel.at("results")).front(), std::string("openai:gpt-image-1"));
        // find_model declares `provider`, the name list_models uses, as an alias of provider_hint.
        Json findSchema;
        for (const auto& tool : nt::mcp::TimelineMcpModels::directTools()) {
            if (tool.value("name", std::string()) == "find_model") findSchema = tool.at("inputSchema");
        }
        QVERIFY(findSchema.at("properties").contains("provider"));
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

    // list_providers shows the known credit, and a provider out of credit is
    // not available, as the Node tool reports it (models.ts listProviders).
    void listsCredit() {
        m_providers->setProviderCredits(credits());
        const Json body = textOf(call("list_providers", Json::object()));
        const Json& rows = body.at("providers");
        const auto calls = m_providers->calls();
        QVERIFY(std::ranges::find(calls, std::string("settings.providerCredits")) != calls.end());

        const Json& openai = rowOf(rows, "openai");
        QVERIFY2(!openai.value("available", true), openai.dump().c_str());
        QVERIFY(openai.value("configured", false));
        QCOMPARE(openai.value("unavailable_reason", std::string()), std::string("It cannot run here: ") + kNoCredit);
        QCOMPARE(openai.at("credit"), (Json{{"state", "exhausted"}, {"summary", kNoCredit}}));

        const Json& fal = rowOf(rows, "fal_ai");
        QVERIFY(fal.value("available", false));
        QVERIFY(!fal.contains("unavailable_reason"));
        QCOMPARE(fal.at("credit"),
                 (Json{{"state", "available"}, {"remaining", 12.5}, {"unit", "currency"}, {"currency", "USD"}, {"summary", "fal has 12.50 USD left."}}));
        QVERIFY2(!rowOf(rows, "kie").contains("credit"), rowOf(rows, "kie").dump().c_str());
    }

    // find_model and list_models leave a provider out of credit out and say
    // why, as the Node tools do: every call it gets would fail on payment.
    void skipsAProviderOutOfCredit() {
        m_providers->setProviderCredits(credits());
        const Json images = textOf(call("find_model", Json{{"capability", "text_to_image"}}));
        QCOMPARE(keysOf(images.at("results")), (std::vector<std::string>{"kie:flux-2-pro", "fal_ai:fal-ai/flux-2", "fal_ai:fal-ai/flux/schnell", "fal_ai:fal-ai/no-tasks"}));
        QVERIFY2(images.value("note", std::string()).find(std::string("openai (") + kNoCredit + ")") != std::string::npos, images.dump().c_str());
        const auto calls = m_providers->calls();
        QCOMPARE(std::ranges::count(calls, std::string("models.imageByProvider")), 2);

        const Json hinted = textOf(call("find_model", Json{{"capability", "text_to_image"}, {"provider_hint", "openai"}}));
        QVERIFY(!hinted.value("provider_hint_matched", true));
        const std::string note = hinted.value("note", std::string());
        QVERIFY2(note.starts_with(std::string("provider_hint 'openai' cannot run here: ") + kNoCredit + " The results come from other providers."), note.c_str());
        QVERIFY2(note.find("Add the key") == std::string::npos, note.c_str());

        const Json listed = textOf(call("list_models", Json{{"model_type", "image"}}));
        QCOMPARE(keysOf(listed.at("results")),
                 (std::vector<std::string>{"fal_ai:fal-ai/flux-2", "fal_ai:fal-ai/flux-kontext", "fal_ai:fal-ai/flux/schnell", "fal_ai:fal-ai/no-tasks", "kie:flux-2-pro"}));
        QVERIFY2(listed.value("note", std::string()).find("openai (") != std::string::npos, listed.dump().c_str());
    }

    // A host that does not answer settings.providerCredits knows nothing of
    // credit: every provider with a key stays available.
    void creditWithoutAnAnswerIsUnknown() {
        m_providers->failNext("settings.providerCredits", nodetool::Error{nodetool::Errc::NotFound, "No such procedure.", {}});
        const Json body = textOf(call("list_providers", Json::object()));
        const Json& openai = rowOf(body.at("providers"), "openai");
        QVERIFY2(openai.value("available", false), openai.dump().c_str());
        QVERIFY(!openai.contains("credit"));
    }

    // The Providers client of app-host reads settings.providerCredits of a
    // sidecar endpoint, and list_providers reports it through that client.
    void parsesCreditOfTheEndpoint() {
        const auto endpoint = std::make_shared<ScriptedEndpoint>(app::EndpointKind::Sidecar);
        endpoint->answer("models.providers",
                         Json::array({Json{{"provider", "openai"}, {"capabilities", Json::array({"text_to_image"})}, {"access", "remote_api"}, {"display_name", "OpenAI"}},
                                      Json{{"provider", "fal_ai"}, {"capabilities", Json::array({"text_to_image"})}, {"access", "remote_api"}, {"display_name", "FAL"}}})
                             .dump());
        endpoint->answer("settings.providerCatalog",
                         Json::array({Json{{"provider", "openai"}, {"name", "OpenAI"}, {"configured", true}, {"keys", Json::array({"OPENAI_API_KEY"})}},
                                      Json{{"provider", "fal_ai"}, {"name", "FAL"}, {"configured", true}, {"keys", Json::array({"FAL_API_KEY"})}}})
                             .dump());
        endpoint->answer("settings.providerCredits",
                         Json::array({Json{{"provider", "openai"},
                                           {"supported", false},
                                           {"credit", {{"state", "exhausted"}, {"source", "call_failure"}, {"summary", kNoCredit}, {"checkedAt", 1}}}},
                                      Json{{"provider", "fal_ai"},
                                           {"supported", true},
                                           {"credit",
                                            {{"state", "low"}, {"remaining", 0.4}, {"limit", 10}, {"unit", "currency"}, {"currency", "USD"},
                                             {"source", "balance_endpoint"}, {"summary", "fal has 0.40 USD of 10.00 USD left."}, {"checkedAt", 1}}}},
                                      Json{{"provider", "kie"}, {"supported", true}, {"credit", nullptr}}})
                             .dump());
        const auto client = app::providersClient(endpoint);
        QVERIFY(client->supports("settings.providerCredits"));

        QObject anchor;
        const auto receiver = nodetool::qt::Receiver::create(&anchor);
        std::optional<nodetool::Result<std::vector<app::ProviderCredit>>> answer;
        auto task = client->providerCredits().then(receiver, [&answer](auto result) { answer.emplace(std::move(result)); });
        QTRY_VERIFY_WITH_TIMEOUT(answer.has_value(), 5000);
        if (!answer || !answer->has_value()) QFAIL("settings.providerCredits did not answer");
        const auto& rows = answer->value();
        QCOMPARE(rows.size(), std::size_t(3));
        QCOMPARE(rows[0].id, std::string("openai"));
        QVERIFY(!rows[0].supported);
        QVERIFY(rows[0].credit.has_value());
        QCOMPARE(rows[0].credit->state, std::string("exhausted"));
        QCOMPARE(rows[0].credit->source, std::string("call_failure"));
        QCOMPARE(rows[0].credit->summary, std::string(kNoCredit));
        QVERIFY(!rows[0].credit->remaining.has_value());
        QVERIFY(rows[1].supported);
        QVERIFY(rows[1].credit.has_value());
        QCOMPARE(rows[1].credit->remaining.value_or(-1), 0.4);
        QCOMPARE(rows[1].credit->limit.value_or(-1), 10.0);
        QCOMPARE(rows[1].credit->unit, std::string("currency"));
        QCOMPARE(rows[1].credit->currency, std::string("USD"));
        QVERIFY(!rows[2].credit.has_value());

        nt::mcp::TimelineMcpModels models([client] { return std::make_shared<const app::Services>(client, "scripted"); });
        auto out = std::make_shared<std::optional<Json>>();
        models.callDirect("list_providers", Json::object(), [out](std::variant<Json, nodetool::mcp::RpcError> result) {
            if (auto* json = std::get_if<Json>(&result)) *out = std::move(*json);
        });
        QTRY_VERIFY_WITH_TIMEOUT(out->has_value(), 5000);
        const Json body = textOf(**out);
        const Json& openai = rowOf(body.at("providers"), "openai");
        QVERIFY2(!openai.value("available", true), body.dump().c_str());
        QCOMPARE(openai.at("credit").value("state", std::string()), std::string("exhausted"));
        QCOMPARE(rowOf(body.at("providers"), "fal_ai").at("credit").value("state", std::string()), std::string("low"));
        const auto sent = endpoint->sent();
        QVERIFY(std::ranges::find(sent, std::string("settings.providerCredits")) != sent.end());
    }
};

QTEST_MAIN(McpModelsTest)
#include "tst_timeline_mcp_models.moc"
