#include "mcp/TimelineMcpModels.h"

#include "../../../model-picker/src/CatalogRules.h"

#include <nodetool/app_host/services.h>
#include <nodetool/mcp/commands.h>
#include <nodetool/qt/receiver.h>

#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QString>
#include <QVariantMap>

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <limits>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

namespace nt::mcp {
namespace {

using nodetool::mcp::Json;
using CallDone = nodetool::mcp::ToolProvider::CallDone;
namespace app = nodetool::app;
namespace rules = nt::modelpicker::detail;

constexpr const char* kNoHost = "Open a project in NodeTool Timeline to reach its providers, then retry.";
constexpr const char* kClosed = "The project closed before the model list arrived.";
constexpr const char* kAddKey = "Add the key in Preferences > AI providers > Manage providers.";
constexpr int kDefaultFindLimit = 5;
constexpr int kMaxFindLimit = 50;
constexpr int kDefaultListLimit = 50;
constexpr int kMaxListLimit = 500;
constexpr std::size_t kMaxVoices = 30;

// One capability find_model takes: the model list it reads, the ref type of
// its results, the tool of this server that runs it (empty: none), and
// whether a model's declared tasks decide if it serves the capability
// (capabilityTask of models.ts: not for speech recognition and text).
struct Capability {
    std::string_view name;
    app::ModelKind kind;
    std::string_view refType;
    std::string_view tool;
    bool byTask;
};

constexpr std::array<Capability, 10> kCapabilities{{
    {"text_to_image", app::ModelKind::Image, "image_model", "generate_image", true},
    {"image_to_image", app::ModelKind::Image, "image_model", "edit_image", true},
    {"text_to_video", app::ModelKind::Video, "video_model", "generate_video", true},
    {"image_to_video", app::ModelKind::Video, "video_model", "animate_image", true},
    {"reference_to_video", app::ModelKind::Video, "video_model", "generate_video_from_references", true},
    {"video_to_video", app::ModelKind::Video, "video_model", "edit_video", true},
    {"text_to_speech", app::ModelKind::Speech, "tts_model", "generate_speech", true},
    {"text_to_music", app::ModelKind::Music, "music_model", "generate_music", true},
    {"automatic_speech_recognition", app::ModelKind::Transcription, "asr_model", "transcribe_audio", false},
    {"generate_message", app::ModelKind::Language, "language_model", "generate_text", false},
}};

// One model_type of list_models: its list and the capability a provider must
// report before the list is read (TYPE_CAPABILITY of models.ts).
struct ModelType {
    std::string_view name;
    app::ModelKind kind;
    std::string_view capability;
};

constexpr std::array<ModelType, 8> kModelTypes{{
    {"language", app::ModelKind::Language, "generate_message"},
    {"image", app::ModelKind::Image, "text_to_image"},
    {"video", app::ModelKind::Video, "text_to_video"},
    {"tts", app::ModelKind::Speech, "text_to_speech"},
    {"music", app::ModelKind::Music, "text_to_music"},
    {"audio_to_audio", app::ModelKind::AudioToAudio, "audio_to_audio"},
    {"asr", app::ModelKind::Transcription, "automatic_speech_recognition"},
    {"embedding", app::ModelKind::Embedding, "generate_embedding"},
}};

// The names an agent is likely to guess for a model_type (MODEL_TYPE_ALIASES of models.ts).
constexpr std::array<std::pair<std::string_view, std::string_view>, 19> kTypeAliases{{
    {"llm", "language"},          {"text", "language"},       {"language_model", "language"},
    {"text_generation", "language"}, {"image_model", "image"}, {"video_model", "video"},
    {"generate_message", "language"}, {"text_to_image", "image"}, {"image_to_image", "image"},
    {"text_to_video", "video"},   {"image_to_video", "video"}, {"text_to_music", "music"},
    {"generate_embedding", "embedding"}, {"speech", "tts"},   {"text_to_speech", "tts"},
    {"audio", "tts"},             {"transcription", "asr"},   {"automatic_speech_recognition", "asr"},
    {"embeddings", "embedding"},
}};

// Providers that run on this computer, for an entry without `access` (LOCAL_PROVIDER_IDS of models.ts).
constexpr std::array<std::string_view, 10> kLocalProviders{"ollama",   "lmstudio",     "vllm",
                                                           "llama_cpp", "node_llama_cpp", "stable_diffusion_cpp",
                                                           "acestep",  "wangp",        "whisper_cpp",
                                                           "whisper_cpp_server"};

// The arguments every direct call may carry: the placement that binds the call.
constexpr std::array<std::string_view, 2> kPlacement{"project", "timeline_id"};

// The score ladder of find_model (SCORE_TIERS of models.ts): a caller's
// preference outranks the ranking.
constexpr int kModelHint = 2000;
constexpr int kProviderHint = 1000;
constexpr int kPreferLocal = 500;
constexpr int kRemote = -5;

// ---- helpers -----------------------------------------------------------------

const Capability* capabilityOf(std::string_view name) {
    const auto it = std::ranges::find(kCapabilities, name, &Capability::name);
    return it == kCapabilities.end() ? nullptr : &*it;
}

const ModelType* modelTypeOf(std::string name) {
    std::ranges::transform(name, name.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    if (const auto alias = std::ranges::find(kTypeAliases, name, &std::pair<std::string_view, std::string_view>::first); alias != kTypeAliases.end()) {
        name = std::string(alias->second);
    }
    const auto it = std::ranges::find(kModelTypes, name, &ModelType::name);
    return it == kModelTypes.end() ? nullptr : &*it;
}

std::string text(const Json& object, const char* key) {
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

std::string trimmed(std::string value) {
    const auto first = value.find_first_not_of(" \t\r\n");
    if (first == std::string::npos) return {};
    return value.substr(first, value.find_last_not_of(" \t\r\n") - first + 1);
}

int limitOf(const Json& args, int fallback, int high) {
    const auto it = args.find("limit");
    if (it == args.end() || !it->is_number() || it->get<double>() < 1) return fallback;
    return static_cast<int>(std::min<double>(it->get<double>(), high));
}

bool flag(const Json& args, const char* key) {
    const auto it = args.find(key);
    return it != args.end() && it->is_boolean() && it->get<bool>();
}

bool contains(const std::vector<std::string>& values, std::string_view value) { return std::ranges::find(values, value) != values.end(); }

std::string joined(const std::vector<std::string>& values, std::string_view separator = ", ") {
    std::string out;
    for (const auto& value : values) out += (out.empty() ? "" : std::string(separator)) + value;
    return out;
}

// The keys of `args` that `accepted` and the placement do not name, as an error text, or empty.
std::string unknownArguments(const std::string& tool, const Json& args, std::initializer_list<std::string_view> accepted) {
    std::vector<std::string> unknown;
    for (auto it = args.begin(); it != args.end(); ++it) {
        const std::string& key = it.key();
        if (std::ranges::find(accepted, key) == accepted.end() && std::ranges::find(kPlacement, key) == kPlacement.end()) unknown.push_back("'" + key + "'");
    }
    if (unknown.empty()) return {};
    std::vector<std::string> names;
    for (const auto name : accepted) names.emplace_back(name);
    return tool + " has no argument " + joined(unknown) + ". Accepted: " + joined(names) + ".";
}

std::string errorText(const nodetool::Error& error) {
    std::string message = error.message.empty() ? std::string("The request failed.") : error.message;
    if (error.code == nodetool::Errc::SidecarFailed && !error.subject.empty() && message.find(error.subject) == std::string::npos) {
        message += " See " + error.subject + ".";
    }
    return message;
}

bool isLocal(const app::ProviderInfo& provider) {
    if (!provider.access.empty()) return provider.access != "remote_api";
    return std::ranges::find(kLocalProviders, provider.id) != kLocalProviders.end();
}

// Lowercase, with every separator collapsed to one space (searchable of models.ts):
// `black-forest-labs/FLUX.1-schnell` reads `black forest labs flux 1 schnell`.
std::string searchable(std::string_view value) {
    std::string out;
    bool gap = false;
    for (const unsigned char c : value) {
        if (std::isalnum(c) != 0 && c < 0x80) {
            if (gap && !out.empty()) out += ' ';
            gap = false;
            out += static_cast<char>(std::tolower(c));
        } else {
            gap = true;
        }
    }
    return out;
}

std::vector<std::string> wordsOf(std::string_view query) {
    std::vector<std::string> words;
    const std::string flat = searchable(query);
    std::size_t start = 0;
    while (start < flat.size()) {
        const auto end = std::min(flat.find(' ', start), flat.size());
        words.push_back(flat.substr(start, end - start));
        start = end + 1;
    }
    return words;
}

std::string displayName(const app::ModelInfo& model) { return model.name.empty() ? model.id : model.name; }

// The execution state of a model: "ready", "download_required", "unavailable", or empty when unknown.
std::string executionState(const app::ModelInfo& model) {
    if (model.execution) return model.execution->state;
    return model.entry.value(QStringLiteral("execution")).toObject().value(QStringLiteral("state")).toString().toStdString();
}

// The order of the model picker (ModelPickerCatalog.cpp present): ready
// models, then the ones that need a download, then unavailable ones.
int readiness(const std::string& state) { return state == "unavailable" ? 2 : state == "download_required" ? 1 : 0; }

Json fromQt(const QJsonObject& object) {
    const QByteArray bytes = QJsonDocument(object).toJson(QJsonDocument::Compact);
    Json parsed = Json::parse(bytes.constData(), bytes.constData() + bytes.size(), nullptr, false);
    return parsed.is_discarded() ? Json::object() : parsed;
}

// The durations, resolutions, aspect ratios and voices of a model, as the
// model picker reads them (CatalogRules.h catalogConstraints). Empty: none.
Json constraintsOf(const app::ModelInfo& model) {
    if (model.entry.isEmpty()) return Json::object();
    QVariantMap constraints = rules::catalogConstraints(model.entry.toVariantMap());
    if (constraints.contains(QStringLiteral("aspectRatios"))) constraints.insert(QStringLiteral("aspect_ratios"), constraints.take(QStringLiteral("aspectRatios")));
    Json out = fromQt(QJsonObject::fromVariantMap(constraints));
    if (auto voices = out.find("voices"); voices != out.end() && voices->is_array() && voices->size() > kMaxVoices) {
        const std::size_t total = voices->size();
        voices->erase(voices->begin() + static_cast<std::ptrdiff_t>(kMaxVoices), voices->end());
        out["voices_total"] = total;
    }
    return out;
}

// ---- the catalog of one call -----------------------------------------------

// The model list of one provider and kind. Value.
struct Batch {
    std::string provider;
    app::ModelKind kind = app::ModelKind::Language;
    std::string type;  // the model_type of list_models
    std::vector<app::ModelInfo> models;
    std::string error;
};

// What one call has read. Value.
struct Read {
    std::vector<app::ProviderInfo> providers;
    std::string providersError;
    std::optional<std::vector<app::ProviderSetup>> setups;  // nullopt: settings.providerCatalog did not answer
    std::vector<app::ProviderCredit> credits;               // empty: settings.providerCredits did not answer
    std::vector<std::string> ranked;
    std::vector<Batch> batches;

    const app::ProviderInfo* provider(std::string_view id) const {
        const auto it = std::ranges::find(providers, id, &app::ProviderInfo::id);
        return it == providers.end() ? nullptr : &*it;
    }
    const app::ProviderSetup* setup(std::string_view id) const {
        if (!setups) return nullptr;
        const auto it = std::ranges::find(*setups, id, &app::ProviderSetup::id);
        return it == setups->end() ? nullptr : &*it;
    }
    // The known credit of a provider, or null.
    const app::CreditStatus* credit(std::string_view id) const {
        const auto it = std::ranges::find(credits, id, &app::ProviderCredit::id);
        return it == credits.end() || !it->credit ? nullptr : &*it->credit;
    }
    // Why a provider's key keeps it from running here, or empty.
    std::string keyMissing(std::string_view id) const {
        const auto* entry = setup(id);
        if (entry == nullptr || entry->configured) return {};
        return entry->keys.empty() ? std::string("its API key is not set") : "its API key is not set (" + joined(entry->keys) + ")";
    }
    // Why a provider cannot run here, or empty when it can: its key is not
    // set, or its account is out of credit and every call would fail on
    // payment (unavailableReasonOf of models.ts).
    std::string blocked(std::string_view id) const {
        if (std::string key = keyMissing(id); !key.empty()) return key;
        const auto* status = credit(id);
        if (status == nullptr || status->state != "exhausted") return {};
        return status->summary.empty() ? std::string("Its account has no credit left.") : status->summary;
    }
    // blocked(id) with what the user does about it, as whole sentences.
    std::string cannotRun(std::string_view id) const {
        if (std::string key = keyMissing(id); !key.empty()) return key + ". " + kAddKey;
        return blocked(id);
    }
    // The providers of the catalog whose key is not set and that list no models.
    std::vector<std::string> withoutKey() const {
        std::vector<std::string> out;
        if (!setups) return out;
        for (const auto& entry : *setups) {
            if (!entry.configured && provider(entry.id) == nullptr) out.push_back(entry.id);
        }
        std::ranges::sort(out);
        return out;
    }
    std::vector<std::string> available() const {
        std::vector<std::string> out;
        for (const auto& entry : providers) out.push_back(entry.id);
        std::ranges::sort(out);
        return out;
    }
};

// ---- list_providers ---------------------------------------------------------

Json toolsOf(const std::vector<std::string>& capabilities) {
    Json tools = Json::object();
    for (const auto& name : capabilities) {
        const Capability* capability = capabilityOf(name);
        if (capability != nullptr && !capability->tool.empty()) tools[name] = std::string(capability->tool);
    }
    return tools;
}

// The credit fields an agent needs: state, amount and one line to quote (listedCredit of models.ts).
Json creditOf(const app::CreditStatus& credit) {
    Json out{{"state", credit.state}};
    if (credit.remaining) out["remaining"] = *credit.remaining;
    if (!credit.unit.empty()) out["unit"] = credit.unit;
    if (!credit.currency.empty()) out["currency"] = credit.currency;
    out["summary"] = credit.summary;
    return out;
}

Json providersAnswer(const std::string& filter, const Read& read) {
    std::vector<Json> rows;
    for (const auto& entry : read.providers) {
        if (!filter.empty() && !contains(entry.capabilities, filter)) continue;
        const auto* setup = read.setup(entry.id);
        Json row{{"id", entry.id}, {"local", isLocal(entry)}, {"configured", setup == nullptr || setup->configured},
                 {"capabilities", entry.capabilities}, {"tools", toolsOf(entry.capabilities)}};
        const std::string name = entry.displayName.empty() && setup != nullptr ? setup->name : entry.displayName;
        if (!name.empty()) row["name"] = name;
        const bool available = read.blocked(entry.id).empty();
        row["available"] = available;
        if (!available) row["unavailable_reason"] = "It cannot run here: " + read.cannotRun(entry.id);
        // Absent means unknown, not unlimited.
        if (const auto* credit = read.credit(entry.id)) row["credit"] = creditOf(*credit);
        rows.push_back(std::move(row));
    }
    const std::vector<std::string> withoutKey = read.withoutKey();
    if (filter.empty()) {
        for (const auto& id : withoutKey) {
            const auto* setup = read.setup(id);
            Json row{{"id", id}, {"local", false}, {"configured", false}, {"available", false},
                     {"capabilities", Json::array()}, {"tools", Json::object()},
                     {"unavailable_reason", "It cannot run here: " + read.cannotRun(id)}};
            if (!setup->name.empty()) row["name"] = setup->name;
            rows.push_back(std::move(row));
        }
    }
    std::ranges::sort(rows, {}, [](const Json& row) { return row.value("id", std::string()); });
    Json answer{{"total", rows.size()}, {"providers", rows}};
    if (read.providers.empty() && withoutKey.empty()) {
        answer["note"] = std::string("No provider is available. ") + kAddKey;
    } else if (rows.empty() && !filter.empty()) {
        std::string note = "No available provider reports '" + filter + "'.";
        if (!withoutKey.empty()) note += " Providers without an API key: " + joined(withoutKey) + ". " + kAddKey;
        answer["note"] = std::move(note);
    }
    return answer;
}

// ---- find_model ----------------------------------------------------------------

// The arguments of find_model. Value.
struct FindArgs {
    const Capability* capability = nullptr;
    std::string query;
    std::string providerHint;
    std::vector<std::string> modelHints;
    bool preferLocal = false;
    int limit = kDefaultFindLimit;
};

std::string parseFind(const Json& args, FindArgs& out) {
    if (auto unknown = unknownArguments("find_model", args, {"capability", "query", "provider_hint", "model_hint", "prefer_local", "limit", "provider"});
        !unknown.empty()) {
        return unknown;
    }
    std::vector<std::string> names;
    for (const auto& capability : kCapabilities) names.emplace_back(capability.name);
    const std::string capability = trimmed(text(args, "capability"));
    if (capability.empty()) return "capability is required: one of " + joined(names) + ".";
    out.capability = capabilityOf(capability);
    if (out.capability == nullptr) return "capability must be one of: " + joined(names) + ".";
    out.query = trimmed(text(args, "query"));
    // `provider` is the name list_models uses, so a caller reaches for it: it is read as the hint.
    out.providerHint = trimmed(text(args, "provider_hint"));
    if (out.providerHint.empty()) out.providerHint = trimmed(text(args, "provider"));
    if (const auto hints = args.find("model_hint"); hints != args.end()) {
        if (hints->is_string()) out.modelHints.push_back(hints->get<std::string>());
        if (hints->is_array()) {
            for (const auto& hint : *hints) {
                if (hint.is_string()) out.modelHints.push_back(hint.get<std::string>());
            }
        }
    }
    out.preferLocal = flag(args, "prefer_local");
    out.limit = limitOf(args, kDefaultFindLimit, kMaxFindLimit);
    return {};
}

// The providers whose models find_model reads: each that reports the capability and can run here.
std::vector<Batch> findPlan(const FindArgs& args, const Read& read) {
    std::vector<Batch> plan;
    for (const auto& entry : read.providers) {
        if (!contains(entry.capabilities, args.capability->name) || !read.blocked(entry.id).empty()) continue;
        plan.push_back(Batch{entry.id, args.capability->kind, {}, {}, {}});
    }
    return plan;
}

// One candidate of find_model. Borrows the model of a Batch of the same Read.
struct Candidate {
    const app::ModelInfo* model = nullptr;
    std::string provider;
    bool local = false;
    std::string state;
    int score = 0;
    std::size_t ranked = std::numeric_limits<std::size_t>::max();
};

bool hintMatch(const app::ModelInfo& model, const std::vector<std::string>& hints) {
    const std::string id = searchable(model.id);
    return std::ranges::any_of(hints, [&id](const std::string& hint) {
        const std::string wanted = searchable(hint);
        return !wanted.empty() && id.find(wanted) != std::string::npos;
    });
}

Json findAnswer(const FindArgs& args, const Read& read) {
    const Capability& capability = *args.capability;
    const std::string name(capability.name);
    Json answer{{"capability", name}, {"total", 0}, {"results", Json::array()}};
    std::vector<std::string> notes;
    if (read.providers.empty()) {
        answer["note"] = std::string("No provider is available. ") + kAddKey;
        return answer;
    }

    std::unordered_map<std::string, std::size_t> rankOf;
    for (std::size_t i = 0; i < read.ranked.size(); ++i) rankOf.emplace(read.ranked[i], i);

    std::vector<Candidate> candidates;
    std::set<std::string> seen;
    std::size_t dropped = 0;
    for (const auto& batch : read.batches) {
        if (!batch.error.empty()) continue;
        const auto* provider = read.provider(batch.provider);
        for (const auto& model : batch.models) {
            if (model.id.empty()) continue;
            // A model's declared tasks decide, as the model picker decides (modelMatchesTask).
            if (capability.byTask &&
                !rules::modelMatchesTask(model.entry.value(QStringLiteral("supported_tasks")).toArray(), QString::fromUtf8(capability.name.data(), static_cast<qsizetype>(capability.name.size())))) {
                ++dropped;
                continue;
            }
            const std::string key = batch.provider + ":" + model.id;
            if (!seen.insert(key).second) continue;
            Candidate candidate{&model, batch.provider, provider != nullptr && isLocal(*provider), executionState(model)};
            if (const auto rank = rankOf.find(key); rank != rankOf.end()) candidate.ranked = rank->second;
            candidates.push_back(std::move(candidate));
        }
    }
    std::vector<std::string> skipped;
    for (const auto& entry : read.providers) {
        if (const std::string blocked = read.blocked(entry.id); !blocked.empty() && contains(entry.capabilities, capability.name)) {
            skipped.push_back(entry.id + " (" + blocked + ")");
        }
    }
    if (!skipped.empty()) notes.push_back("Skipped providers that cannot run here: " + joined(skipped) + ".");
    if (candidates.empty() && dropped > 0) notes.push_back(std::to_string(dropped) + " model(s) were found but none declares " + name + ".");

    const std::vector<std::string> words = wordsOf(args.query);
    if (!words.empty()) {
        std::vector<Candidate> matched;
        for (const auto& candidate : candidates) {
            const std::string haystack = " " + searchable(candidate.model->id + " " + candidate.model->name) + " ";
            if (std::ranges::all_of(words, [&haystack](const std::string& word) { return haystack.find(word) != std::string::npos; })) {
                matched.push_back(candidate);
            }
        }
        answer["query_matched"] = !matched.empty();
        if (!matched.empty()) {
            candidates = std::move(matched);
        } else {
            notes.push_back("No model name matched '" + joined(words, " ") + "'. Showing the ranked models for " + name + " instead.");
        }
    }

    for (auto& candidate : candidates) {
        if (!args.providerHint.empty() && candidate.provider == args.providerHint) candidate.score += kProviderHint;
        if (hintMatch(*candidate.model, args.modelHints)) candidate.score += kModelHint;
        if (args.preferLocal) candidate.score += candidate.local ? kPreferLocal : kRemote;
    }
    // The hints, then readiness and the rank of models.rankedKeys as the
    // model picker orders them, then provider and id.
    std::ranges::sort(candidates, [](const Candidate& a, const Candidate& b) {
        if (a.score != b.score) return a.score > b.score;
        if (readiness(a.state) != readiness(b.state)) return readiness(a.state) < readiness(b.state);
        if (a.ranked != b.ranked) return a.ranked < b.ranked;
        if (a.provider != b.provider) return a.provider < b.provider;
        return a.model->id < b.model->id;
    });

    Json results = Json::array();
    for (std::size_t i = 0; i < candidates.size() && results.size() < static_cast<std::size_t>(args.limit); ++i) {
        const Candidate& candidate = candidates[i];
        const app::ModelInfo& model = *candidate.model;
        Json row{{"provider", candidate.provider},
                 {"model_id", model.id},
                 {"id", model.id},
                 {"name", displayName(model)},
                 {"ref", Json{{"type", std::string(capability.refType)}, {"provider", candidate.provider}, {"id", model.id}, {"name", displayName(model)}}},
                 {"available", readiness(candidate.state) == 0},
                 {"local", candidate.local}};
        if (!candidate.state.empty() && candidate.state != "ready") row["execution_state"] = candidate.state;
        if (Json constraints = constraintsOf(model); !constraints.empty()) row["constraints"] = std::move(constraints);
        results.push_back(std::move(row));
    }
    answer["total"] = candidates.size();
    if (!results.empty()) answer["ref"] = results.front().at("ref");
    answer["results"] = std::move(results);

    if (!args.providerHint.empty()) {
        const bool matched = std::ranges::any_of(candidates, [&args](const Candidate& c) { return c.provider == args.providerHint; });
        answer["provider_hint_matched"] = matched;
        if (!matched) {
            std::string reason;
            const auto* hinted = read.provider(args.providerHint);
            const auto batch = std::ranges::find(read.batches, args.providerHint, &Batch::provider);
            if (hinted == nullptr && read.setup(args.providerHint) != nullptr && !read.blocked(args.providerHint).empty()) {
                reason = "cannot run here: " + read.cannotRun(args.providerHint);
            } else if (hinted == nullptr) {
                reason = "is not available here (available: " + joined(read.available()) + ").";
            } else if (!contains(hinted->capabilities, capability.name)) {
                reason = "does not offer " + name + ".";
            } else if (!read.blocked(args.providerHint).empty()) {
                reason = "cannot run here: " + read.cannotRun(args.providerHint);
            } else if (batch != read.batches.end() && !batch->error.empty()) {
                reason = "failed to list models (" + batch->error + ").";
            } else {
                reason = "has no " + name + " model matching this search.";
            }
            // First, so a caller that reads one sentence reads this one.
            notes.insert(notes.begin(), "provider_hint '" + args.providerHint + "' " + reason + " The results come from other providers.");
        }
    }
    if (!notes.empty()) answer["note"] = joined(notes, " ");
    return answer;
}

// ---- list_models ---------------------------------------------------------------

// The arguments of list_models. Value.
struct ListArgs {
    std::string provider;             // empty: every provider
    const ModelType* type = nullptr;  // null: every type
    bool localOnly = false;
    int limit = kDefaultListLimit;
};

std::string parseList(const Json& args, ListArgs& out) {
    if (auto unknown = unknownArguments("list_models", args, {"provider", "model_type", "downloaded_only", "limit"}); !unknown.empty()) {
        return unknown + " To search by capability or model name, use find_model.";
    }
    out.provider = trimmed(text(args, "provider"));
    if (out.provider == "all") out.provider.clear();
    if (const auto type = args.find("model_type"); type != args.end() && !type->is_null() && !(type->is_string() && type->get<std::string>().empty())) {
        out.type = type->is_string() ? modelTypeOf(trimmed(type->get<std::string>())) : nullptr;
        if (out.type == nullptr) {
            std::vector<std::string> names;
            for (const auto& entry : kModelTypes) names.emplace_back(entry.name);
            return "model_type must be one of: " + joined(names) + ".";
        }
    }
    out.localOnly = flag(args, "downloaded_only");
    out.limit = limitOf(args, kDefaultListLimit, kMaxListLimit);
    return {};
}

std::vector<Batch> listPlan(const ListArgs& args, const Read& read) {
    std::vector<Batch> plan;
    for (const auto& entry : read.providers) {
        if ((!args.provider.empty() && entry.id != args.provider) || (args.localOnly && !isLocal(entry)) || !read.blocked(entry.id).empty()) continue;
        for (const auto& type : kModelTypes) {
            if ((args.type != nullptr && args.type != &type) || !contains(entry.capabilities, type.capability)) continue;
            plan.push_back(Batch{entry.id, type.kind, std::string(type.name), {}, {}});
        }
    }
    return plan;
}

Json listAnswer(const ListArgs& args, const Read& read) {
    std::vector<Json> rows;
    std::set<std::string> seen;
    for (const auto& batch : read.batches) {
        // A provider that cannot be reached drops out of the listing rather than failing the call.
        if (!batch.error.empty()) continue;
        const auto* provider = read.provider(batch.provider);
        for (const auto& model : batch.models) {
            if (model.id.empty() || !seen.insert(batch.provider + "\n" + batch.type + "\n" + model.id).second) continue;
            rows.push_back(Json{{"provider", batch.provider}, {"model_id", model.id}, {"id", model.id}, {"name", displayName(model)},
                                {"type", batch.type}, {"local", provider != nullptr && isLocal(*provider)}});
        }
    }
    std::ranges::sort(rows, [](const Json& a, const Json& b) {
        const auto key = [](const Json& row) { return std::tuple(row.value("provider", std::string()), row.value("type", std::string()), row.value("model_id", std::string())); };
        return key(a) < key(b);
    });
    const std::size_t total = rows.size();
    if (rows.size() > static_cast<std::size_t>(args.limit)) rows.resize(static_cast<std::size_t>(args.limit));
    Json answer{{"total", total}, {"truncated", total > static_cast<std::size_t>(args.limit)}, {"results", rows}};
    std::vector<std::string> notes;
    if (!args.provider.empty() && read.provider(args.provider) == nullptr) {
        notes.push_back(read.blocked(args.provider).empty()
                            ? "Provider '" + args.provider + "' is not available here. Available providers: " +
                                  (read.providers.empty() ? std::string("none") : joined(read.available())) + "."
                            : "Provider '" + args.provider + "' cannot run here: " + read.cannotRun(args.provider));
    } else if (read.providers.empty()) {
        notes.push_back(std::string("No provider is available. ") + kAddKey);
    }
    std::vector<std::string> skipped;
    for (const auto& entry : read.providers) {
        if (!args.provider.empty() && entry.id != args.provider) continue;
        if (const std::string blocked = read.blocked(entry.id); !blocked.empty()) skipped.push_back(entry.id + " (" + blocked + ")");
    }
    if (!skipped.empty()) notes.push_back("Skipped providers that cannot run here: " + joined(skipped) + ".");
    if (!notes.empty()) answer["note"] = joined(notes, " ");
    return answer;
}

// ---- tool objects ----------------------------------------------------------------

Json prop(const char* type, const char* description) { return Json{{"type", type}, {"description", description}}; }

Json schema(Json properties, Json required = Json::array()) {
    Json out{{"type", "object"}, {"properties", std::move(properties)}};
    if (!required.empty()) out["required"] = std::move(required);
    return out;
}

Json readOnly() { return Json{{"readOnlyHint", true}, {"destructiveHint", false}, {"openWorldHint", false}}; }

}  // namespace

// ---- State -------------------------------------------------------------------

// The calls in flight. UI thread only, like the TimelineMcpModels that owns it.
struct TimelineMcpModels::State {
    enum class Tool : std::uint8_t { ListProviders, FindModel, ListModels };

    // One tool call: its arguments, what it has read, and its answer. UI
    // thread only. Owned by State::calls.
    struct Call {
        Tool tool = Tool::ListProviders;
        std::string capability;  // list_providers
        FindArgs find;
        ListArgs list;
        CallDone done;
        // The catalog the call reads. Weak: the host owns it, and a call does not keep a closed host's catalog.
        std::weak_ptr<app::Providers> providers;
        Read read;
        // The Ops still in flight, and whether the model lists were asked for.
        int waiting = 0;
        bool modelsAsked = false;
    };

    explicit State(TimelineMcpModels& models) : owner(&models), receiver(nodetool::qt::Receiver::create(&models)) {}
    // Silences every pending delivery before the calls go.
    ~State() { tasks.clear(); }
    State(const State&) = delete;
    State& operator=(const State&) = delete;

    // The owner. Never null while the state lives.
    TimelineMcpModels* owner;
    // Op::then takes a shared_ptr and the operations hold it weakly, so this
    // is the one strong reference: deliveries stop when the state goes.
    std::shared_ptr<nodetool::qt::Receiver> receiver;
    std::map<std::uint64_t, std::unique_ptr<Call>> calls;
    // Destroyed first: each Task silences its delivery.
    std::map<std::uint64_t, nodetool::Task> tasks;
    std::uint64_t next = 0;

    // Runs fn(state, call, result) on the UI thread when `op` completes, while the owner and the call live.
    template<class T, class F> void when(std::uint64_t call, nodetool::Op<T> op, F fn) {
        const std::uint64_t key = ++next;
        const QPointer<TimelineMcpModels> self(owner);
        tasks.emplace(key, std::move(op).then(receiver, [self, key, call, fn = std::move(fn)](nodetool::Result<T> result) mutable {
            if (!self) return;
            State& state = *self->m_state;
            // The Task ends after fn; fn may add tasks of its own.
            const auto finished = state.tasks.extract(key);
            const auto found = state.calls.find(call);
            if (found == state.calls.end()) return;
            fn(*found->second, std::move(result));
            state.settle(call);
        }));
    }

    void start(std::unique_ptr<Call> call, app::Providers& providers) {
        const std::uint64_t key = ++next;
        Call& entry = *calls.emplace(key, std::move(call)).first->second;
        entry.waiting = entry.tool == Tool::FindModel ? 4 : 3;
        when(key, providers.listProviders(), [](Call& c, nodetool::Result<std::vector<app::ProviderInfo>> result) {
            if (result) c.read.providers = std::move(result).value();
            else c.read.providersError = errorText(result.error());
        });
        // Without the catalog, every listed provider counts as configured.
        when(key, providers.providerCatalog(), [](Call& c, nodetool::Result<std::vector<app::ProviderSetup>> result) {
            if (result) c.read.setups = std::move(result).value();
        });
        // Without the credit, no provider counts as out of credit.
        when(key, providers.providerCredits(), [](Call& c, nodetool::Result<std::vector<app::ProviderCredit>> result) {
            if (result) c.read.credits = std::move(result).value();
        });
        // Without the ranking, find_model orders by provider and id.
        if (entry.tool == Tool::FindModel) {
            when(key, providers.rankedModelKeys(), [](Call& c, nodetool::Result<std::vector<std::string>> result) {
                if (result) c.read.ranked = std::move(result).value();
            });
        }
    }

    // One Op of `key` delivered: the next step once none is in flight.
    void settle(std::uint64_t key) {
        const auto found = calls.find(key);
        if (found == calls.end()) return;
        Call& call = *found->second;
        if (--call.waiting > 0) return;
        if (!call.read.providersError.empty()) return finish(key, nodetool::mcp::errorResult("The providers could not be listed: " + call.read.providersError));
        if (call.tool == Tool::ListProviders) return finish(key, nodetool::mcp::jsonResult(providersAnswer(call.capability, call.read)));
        if (!call.modelsAsked) {
            call.modelsAsked = true;
            call.read.batches = call.tool == Tool::FindModel ? findPlan(call.find, call.read) : listPlan(call.list, call.read);
            if (!call.read.batches.empty()) {
                const auto providers = call.providers.lock();
                if (!providers) return finish(key, nodetool::mcp::errorResult(kClosed));
                call.waiting = static_cast<int>(call.read.batches.size());
                for (std::size_t i = 0; i < call.read.batches.size(); ++i) {
                    const Batch& batch = call.read.batches[i];
                    when(key, providers->listModels(app::ModelQuery{batch.kind, batch.provider, {}, {}}),
                         [i](Call& c, nodetool::Result<std::vector<app::ModelInfo>> result) {
                             if (result) c.read.batches[i].models = std::move(result).value();
                             else c.read.batches[i].error = errorText(result.error());
                         });
                }
                return;
            }
        }
        finish(key, nodetool::mcp::jsonResult(call.tool == Tool::FindModel ? findAnswer(call.find, call.read) : listAnswer(call.list, call.read)));
    }

    void finish(std::uint64_t key, Json result) {
        const auto found = calls.find(key);
        if (found == calls.end()) return;
        const CallDone done = std::move(found->second->done);
        calls.erase(found);
        done(std::move(result));
    }
};

// ---- TimelineMcpModels --------------------------------------------------------------

TimelineMcpModels::TimelineMcpModels(ServicesGetter services, QObject* parent)
    : QObject(parent), m_services(std::move(services)), m_state(std::make_unique<State>(*this)) {}

TimelineMcpModels::~TimelineMcpModels() = default;

Json TimelineMcpModels::directTools() {
    Json capabilities = Json::array();
    for (const auto& capability : kCapabilities) capabilities.push_back(std::string(capability.name));
    Json types = Json::array();
    for (const auto& type : kModelTypes) types.push_back(std::string(type.name));
    return Json::array({
        Json{{"name", "list_providers"},
             {"description",
              "List the AI providers this app can reach and what each one can do. Each provider carries its `capabilities` (the "
              "operations it implements, such as text_to_image or text_to_speech), `tools` (capability to the tool of this server "
              "that runs it, such as text_to_image to generate_image), whether it runs locally, whether its API key is set "
              "(`configured`), its remaining `credit` when known (absent means unknown) and, when it cannot serve calls here "
              "because its key is not set or its account is out of credit, `available: false` with `unavailable_reason`. Call this first to learn what this install "
              "can generate; then pick a model with `find_model` or list a provider's models with `list_models`. Spends nothing."},
             {"inputSchema",
              schema({{"capability", prop("string", "Only providers that report this capability, such as text_to_image or text_to_speech.")}})},
             {"annotations", readOnly()}},
        Json{{"name", "find_model"},
             {"description",
              "Find a real provider and model for a generate tool by capability. Omit `query` and the first result is the best model "
              "for the job: models are ordered by their quality ranking. Pass `query` only when the user named a model ('flux "
              "schnell'), or `provider_hint`, `model_hint` or `prefer_local` when they stated a preference: those outrank the ranking. "
              "Results are one row per model. The answer's top-level `ref` {type, provider, id, name} is the best model: pass it as "
              "the generate tool's `model`, or pass its `provider` and `id`. A result's `constraints` lists the durations, "
              "resolutions, aspect ratios and voices the model takes when the provider reports them; generate_speech needs one of the "
              "voices. Capability by tool: generate_image text_to_image, edit_image image_to_image, generate_video text_to_video, "
              "animate_image image_to_video, generate_video_from_references reference_to_video, edit_video video_to_video, "
              "generate_speech text_to_speech, generate_music text_to_music, transcribe_audio automatic_speech_recognition, "
              "generate_text generate_message. Providers that cannot run here (no API key, or out of credit) are left out, and the "
              "note names them. Call this before a generate tool: never guess a model id. Spends nothing."},
             {"inputSchema",
              schema({{"capability", Json{{"type", "string"}, {"enum", capabilities}, {"description", "The provider capability the model must serve."}}},
                      {"query", prop("string", "Free-text search over model id and name, such as 'flux schnell'. All words must appear; "
                                               "separators are ignored. Matching models come first.")},
                      {"provider_hint", prop("string", "A preferred provider id, such as fal_ai. Its models come first. When no result "
                                                       "comes from it, the answer has provider_hint_matched: false and a note saying why.")},
                      {"model_hint", Json{{"type", "array"}, {"items", {{"type", "string"}}},
                                          {"description", "Preferred model ids, or fragments of them. Matching models come first."}}},
                      {"prefer_local", Json{{"type", "boolean"}, {"description", "Rank models that run on this computer first."}, {"default", false}}},
                      {"limit", Json{{"type", "number"}, {"description", "Maximum number of results (default 5, max 50)."}, {"default", kDefaultFindLimit}}}},
                     Json::array({"capability"}))},
             {"annotations", readOnly()}},
        Json{{"name", "list_models"},
             {"description",
              "List the AI models of the providers this app can reach, optionally filtered by provider and model type. Use "
              "`find_model` instead when you need one model for a specific capability. Spends nothing."},
             {"inputSchema",
              schema({{"provider", Json{{"type", "string"}, {"description", "A provider id, such as fal_ai. Omit or pass 'all' for every provider."}, {"default", "all"}}},
                      {"model_type", Json{{"type", "string"}, {"enum", types}, {"description", "Only models of this type. Omit for every type."}}},
                      {"downloaded_only", Json{{"type", "boolean"}, {"description", "Only models of providers that run on this computer."}, {"default", false}}},
                      {"limit", Json{{"type", "number"}, {"description", "Maximum number of models (default 50, max 500)."}, {"default", kDefaultListLimit}}}})},
             {"annotations", readOnly()}},
    });
}

bool TimelineMcpModels::handles(const std::string& name) { return name == "list_providers" || name == "find_model" || name == "list_models"; }

void TimelineMcpModels::callDirect(const std::string& name, Json arguments, CallDone done) {
    const Json& args = arguments.is_object() ? arguments : Json::object();
    auto call = std::make_unique<State::Call>();
    std::string problem;
    if (name == "list_providers") {
        call->tool = State::Tool::ListProviders;
        problem = unknownArguments(name, args, {"capability"});
        call->capability = trimmed(text(args, "capability"));
    } else if (name == "find_model") {
        call->tool = State::Tool::FindModel;
        problem = parseFind(args, call->find);
    } else if (name == "list_models") {
        call->tool = State::Tool::ListModels;
        problem = parseList(args, call->list);
    } else {
        problem = "Unknown tool: " + name + ".";
    }
    if (!problem.empty()) return done(nodetool::mcp::errorResult(problem));
    const auto services = m_services ? m_services() : nullptr;
    const auto providers = services ? services->providers() : nullptr;
    if (!providers) return done(nodetool::mcp::errorResult(kNoHost));
    call->done = std::move(done);
    call->providers = providers;
    m_state->start(std::move(call), *providers);
}

}  // namespace nt::mcp
