#include "aiassist/AssistController.h"
#include "aiassist/AssistDocument.h"
#include "aiassist/LinkedWorkflow.h"
#include "aiassist/ScriptExtraction.h"
#include "ScriptAuthoring.h"
#include "aiassist/StoryboardAssembly.h"
#include "app/EditRegistry.h"
#include "server/ServerSource.h"
#include "server/GenerationTarget.h"
#include "server/TimelineHost.h"
#include "server/TimelineMediaHost.h"
#if defined(NODETOOL_APP_HOST_DAEMON)
#include <nodetool/daemon/client.h>
#endif
#include <cstring>
#include <QThread>
#include <utility>
#include <algorithm>
#include <QDir>
#include <QFileInfo>
#include <QSet>
#include <QCryptographicHash>
namespace {
QString draftKey(const QString& scriptId) {
    const auto target = nt::server::serverSaveTarget();
    if (!target) { return scriptId; }
    auto origin = target->server;
    origin.setPath({}); origin.setQuery(QString{}); origin.setFragment(QString{}); origin.setUserInfo(QString{});
    const auto scope = origin.toEncoded() + '\0' + target->token.toUtf8() + '\0' + target->expectedInstance.toUtf8();
    return QString::fromLatin1(QCryptographicHash::hash(scope, QCryptographicHash::Sha256).toHex()) + ':' + scriptId;
}
QString clipMediaKey(const QJsonObject& raw) {
    return raw.value("mediaType").toString() + QChar(0x1f) + raw.value("mediaPath").toString() + QChar(0x1f) + raw.value("audioPath").toString() + QChar(0x1f) + raw.value("currentAssetId").toString();
}
}
AssistController::AssistController(const nt::server::AssetCacheRoot& cache, QObject* parent) : AssistController(parent) {
    setCacheRoot(cache);
}

AssistController::AssistController(QObject* parent)
    : TimelineMediaConsumer(parent), m_receiver(nodetool::qt::Receiver::create(this)) {

}
AssistController::~AssistController() {
    for (const auto& id : m_draftLeases.keys()) { releaseDraftAssets(id); }
    if (m_cancelled) { m_cancelled->store(true); }
    m_receiver.reset();
}
void AssistController::setModel(TimelineModel* model) {
    if (m_model == model) { return; }
    if (m_model) {
        disconnect(m_model, nullptr, this, nullptr);
        disconnect(m_model->undoStack(), nullptr, this, nullptr);
        // The keyed notifiers belong to the model, so their connections go explicitly.
        disconnect(m_model->clipFieldNotifier(rowFields()), nullptr, this, nullptr);
        disconnect(m_model->trackListNotifier(), nullptr, this, nullptr);
    }
    if (m_cancelled) { m_cancelled->store(true); }
    m_model = model;
    m_invalidateConnection = {};
    m_scriptRevisions.clear(); m_result.clear(); m_pendingCommitId.clear();
    if (model) {
        // words, beats and scriptRows read these clip fields and the tracks.
        // A note or pattern edit changes none of them and emits nothing.
        connect(model->clipFieldNotifier(rowFields()), &ChangeKeyNotifier::changed, this, &AssistController::changed);
        connect(model->trackListNotifier(), &ChangeKeyNotifier::changed, this, &AssistController::changed);
        m_timelineId = model->timeline().document().idOr();
        // A sync of the same timeline also replaces the document. Keep the open resource unless the timeline changed.
        connect(model, &TimelineModel::documentReplaced, this, [this]() {
            if (m_cancelled) { m_cancelled->store(true); }
            const auto id = m_model ? m_model->timeline().document().idOr() : QString{};
            if (id != m_timelineId || id.isEmpty()) { m_result.clear(); m_scriptRevisions.clear(); m_pendingCommitId.clear(); }
            m_timelineId = id;
            emit changed();
        });
    }
    emit scriptDraftsChanged(); emit changed();
}
QStringList AssistController::rowFields() {
    // Every clip field except the note and pattern data of a MIDI clip: a beat
    // row is the whole clip of a generated voice clip.
    return {QStringLiteral("activeTakeId"), QStringLiteral("animationLinks"), QStringLiteral("animations"),
            QStringLiteral("aspectRatio"), QStringLiteral("audioEffects"), QStringLiteral("audioRole"),
            QStringLiteral("beatId"), QStringLiteral("bindingKind"), QStringLiteral("blendMode"),
            QStringLiteral("borderRadius"), QStringLiteral("bypassedFixedEffects"), QStringLiteral("caption"),
            QStringLiteral("compositionId"), QStringLiteral("compositionParams"), QStringLiteral("crop"),
            QStringLiteral("currentAssetId"), QStringLiteral("dependencyHash"), QStringLiteral("durationMs"),
            QStringLiteral("effects"), QStringLiteral("fadeInMs"), QStringLiteral("fadeInShape"),
            QStringLiteral("fadeOutMs"), QStringLiteral("fadeOutShape"), QStringLiteral("flexItem"),
            QStringLiteral("generatedMatte"), QStringLiteral("harmony"), QStringLiteral("height"),
            QStringLiteral("hidden"), QStringLiteral("id"), QStringLiteral("inPointMs"), QStringLiteral("labelColor"),
            QStringLiteral("lastGeneratedHash"), QStringLiteral("layout"), QStringLiteral("linkId"),
            QStringLiteral("locked"), QStringLiteral("loopLengthMs"), QStringLiteral("mask"), QStringLiteral("matte"),
            QStringLiteral("mediaType"), QStringLiteral("model"), QStringLiteral("model3dStyle"),
            QStringLiteral("motionBlur"), QStringLiteral("muted"), QStringLiteral("name"),
            QStringLiteral("negativePrompt"), QStringLiteral("numInferenceSteps"), QStringLiteral("opacity"),
            QStringLiteral("outPointMs"), QStringLiteral("paragraphId"), QStringLiteral("paramCurves"),
            QStringLiteral("paramOverrides"), QStringLiteral("parentId"), QStringLiteral("prompt"),
            QStringLiteral("provider"), QStringLiteral("referenceEntityIds"), QStringLiteral("referenceImageIds"),
            QStringLiteral("reframe"), QStringLiteral("repeater"), QStringLiteral("resolution"),
            QStringLiteral("scriptId"), QStringLiteral("scriptLineId"), QStringLiteral("seed"),
            QStringLiteral("selectedOutputNodeId"), QStringLiteral("shapeStyle"), QStringLiteral("sourceClipId"),
            QStringLiteral("sourceScene"), QStringLiteral("sourceType"), QStringLiteral("speaker"),
            QStringLiteral("speedBaked"), QStringLiteral("speedMultiplier"), QStringLiteral("startMs"),
            QStringLiteral("status"), QStringLiteral("steppedTime"), QStringLiteral("storyboardBoardId"),
            QStringLiteral("storyboardElementId"), QStringLiteral("storyboardElementRole"),
            QStringLiteral("storyboardMaterializationBaseline"), QStringLiteral("storyboardShotId"),
            QStringLiteral("strength"), QStringLiteral("temporalEcho"), QStringLiteral("textStyle"),
            QStringLiteral("thumbnailAssetId"), QStringLiteral("timeRemap"), QStringLiteral("trackBinding"),
            QStringLiteral("trackId"), QStringLiteral("transform"), QStringLiteral("transitionIn"),
            QStringLiteral("transpose"), QStringLiteral("velocityOffset"), QStringLiteral("versions"),
            QStringLiteral("voice"), QStringLiteral("volumeDb"), QStringLiteral("waveformAssetId"),
            QStringLiteral("width"), QStringLiteral("workflowId")};
}
void AssistController::setBusy(bool busy) {
    m_busy = busy;
    // While a call runs, any edit cancels it. The result also binds to the root
    // that the call observed, so this only stops work that cannot apply.
    if (busy && m_model && !m_invalidateConnection) {
        m_invalidateConnection = connect(m_model, &TimelineModel::changed, this, [this] {
            if (m_cancelled) { m_cancelled->store(true); }
        });
    } else if (!busy && m_invalidateConnection) {
        disconnect(m_invalidateConnection);
        m_invalidateConnection = {};
    }
}
QVariantList AssistController::words() const {
    return m_model ? nt::aiassist::transcript(m_model->documentObject()) /* json-boundary: transcript() takes a JSON document */.toVariantList() : QVariantList{};
}
QVariantList AssistController::beats() const {
    QVariantList result;
    if (!m_model) { return result; }
    for (const auto& clip : m_model->timeline().clips) {
        const auto& node = clip.node.get();
        if (node.mediaTypeOr() == "audio" && node.sourceTypeOr() == "generated" && node.bindingKindOr() == "text-to-audio") { result.append(m_model->clipObject(clip).toVariantMap()); }  // json-boundary: QML row is a variant map
    }
    std::sort(result.begin(), result.end(), [](const QVariant& a, const QVariant& b) {
        const auto left = a.toMap(); const auto right = b.toMap();
        const double start = left.value("startMs").toDouble(), other = right.value("startMs").toDouble();
        return start == other ? left.value("id").toString() < right.value("id").toString() : start < other;
    });
    return result;
}
QVariantList AssistController::scriptRows() const {
    auto script = QJsonObject::fromVariantMap(m_result.toMap());
    const auto scriptId = script.value("id").toString();
    const auto drafts = m_scriptDrafts.value(draftKey(scriptId));
    auto document = script.value("document").toObject();
    auto sections = document.value("sections").toArray();
    for (qsizetype i = 0; i < sections.size(); ++i) {
        auto section = sections[i].toObject(); auto lines = section.value("lines").toArray();
        for (qsizetype j = 0; j < lines.size(); ++j) {
            auto line = lines[j].toObject(); const auto id = line.value("id").toString();
            if (drafts.contains(id)) { line.insert("text", drafts.value(id).text); lines[j] = line; }
        }
        section.insert("lines", lines); sections[i] = section;
    }
    document.insert("sections", sections); script.insert("document", document);
    // Only the sections make rows, so a timeline without an open script encodes no document.
    auto rows = sections.isEmpty() ? QJsonArray{}
        : nt::script::scriptPanelRows(script, m_model ? m_model->documentObject() : QJsonObject{});  // json-boundary: scriptPanelRows takes a JSON document
    QSet<QString> present;
    for (const auto& value : rows) { const auto row = value.toObject(); if (row.value("kind") == "line") { present.insert(row.value("id").toString()); } }
    bool orphanHeading = false;
    for (auto it = drafts.cbegin(); it != drafts.cend(); ++it) {
        if (present.contains(it.key()) || it->remove) { continue; }
        if (!orphanHeading) { rows.append(QJsonObject{{"kind", "section"}, {"id", "retainedDrafts"}, {"title", "Unsubmitted drafts"}}); orphanHeading = true; }
        rows.append(QJsonObject{{"kind", "line"}, {"id", it.key()}, {"text", it->text}, {"draftOrphan", true}, {"canVoice", false}});
    }
    for (qsizetype i = 0; i < rows.size(); ++i) {
        auto row = rows[i].toObject(); const auto id = row.value("id").toString();
        row.insert("scriptId", scriptId);
        row.insert("draftDirty", row.value("kind") == "line" && drafts.contains(id));
        row.insert("draftRemove", drafts.value(id).remove);
        // The length of the current take, so a reader does not search the takes. 0 with no current take.
        double currentTakeMs = 0;
        const auto currentTakeId = row.value("currentTakeId");
        for (const auto& take : row.value("takes").toArray()) {
            if (take.toObject().value("id") == currentTakeId) { currentTakeMs = take.toObject().value("durationMs").toDouble(); break; }
        }
        if (row.value("kind") == "line") { row.insert("currentTakeMs", currentTakeMs); }
        rows[i] = row;
    }
    return rows.toVariantList();
}
QString AssistController::neighbourScriptLine(const QString& lineId, int step) const {
    QStringList lines;
    for (const auto& value : scriptRows()) {
        const auto row = value.toMap();
        if (row.value("kind") == "line" && !row.value("draftOrphan").toBool()) { lines.append(row.value("id").toString()); }
    }
    const auto index = lines.indexOf(lineId);
    return index < 0 ? QString() : lines.value(index + step);
}
QVariantMap AssistController::scriptHeader() const { return nt::script::scriptPanelHeader(QJsonObject::fromVariantMap(m_result.toMap())).toVariantMap(); }
QUrl AssistController::scriptEditorUrl() const {
    const auto resource = QJsonObject::fromVariantMap(m_result.toMap());
    if (!resource.value("document").toObject().value("sections").isArray()) { return {}; }
    const auto target = nt::server::serverSaveTarget();
    return target ? nt::script::scriptEditorUrl(target->server, resource.value("id").toString()) : QUrl{};
}
bool AssistController::createLinkedScript() {
    if (!m_model) { return false; }
    QJsonObject input{{"name", m_model->name().isEmpty() ? "Timeline script" : m_model->name() + " script"}};
    const auto project = m_model->timeline().document().projectIdOr();
    if (!project.isEmpty()) { input.insert("projectId", project); }
    return call(true, "scripts.createLinked", input);
}
bool AssistController::addScriptLine() {
    const auto source = QJsonObject::fromVariantMap(m_result.toMap());
    const auto updated = nt::script::addScriptLine(source);
    return updated != source && saveScript(updated);
}
bool AssistController::hasScriptLineDraft(const QString& scriptId, const QString& lineId) const {
    return m_scriptDrafts.value(draftKey(scriptId)).contains(lineId);
}
void AssistController::setScriptLineDraft(const QString& scriptId, const QString& lineId, const QString& text) {
    const auto source = QJsonObject::fromVariantMap(m_result.toMap());
    if (scriptId.isEmpty() || source.value("id").toString() != scriptId) { return; }
    QStringList ids; QHash<QString, QString> texts;
    for (const auto& section : source.value("document").toObject().value("sections").toArray()) {
        for (const auto& value : section.toObject().value("lines").toArray()) { const auto line = value.toObject(); const auto id = line.value("id").toString(); ids.append(id); texts.insert(id, line.value("text").toString()); }
    }
    const auto resolved = nt::aiassist::resolveId(lineId, ids);
    if (!resolved) {
        if (m_scriptDrafts.value(draftKey(scriptId)).contains(lineId)) { m_scriptDrafts[draftKey(scriptId)].insert(lineId, {text, false}); ++m_scriptDraftRevision; emit scriptDraftsChanged(); }
        return;
    }
    if (texts.value(*resolved) == text) { m_scriptDrafts[draftKey(scriptId)].remove(*resolved); }
    else { m_scriptDrafts[draftKey(scriptId)].insert(*resolved, {text, false}); }
    ++m_scriptDraftRevision; emit scriptDraftsChanged();
}
bool AssistController::discardScriptDrafts(const QString& scriptId) {
    const auto source = QJsonObject::fromVariantMap(m_result.toMap());
    if (m_busy || !source.value("document").toObject().value("sections").isArray()) { return false; }
    const auto resolved = nt::aiassist::resolveId(scriptId, {source.value("id").toString()});
    if (!resolved || !m_scriptDrafts.remove(draftKey(*resolved))) { return false; }
    ++m_scriptDraftRevision; emit scriptDraftsChanged(); emit changed(); return true;
}
bool AssistController::saveScriptLineDraft(const QString& scriptId, const QString& lineId) {
    const auto source = QJsonObject::fromVariantMap(m_result.toMap());
    if (scriptId.isEmpty() || source.value("id").toString() != scriptId || m_busy) { return false; }
    const auto drafts = m_scriptDrafts.value(draftKey(scriptId));
    QStringList ids; for (auto it = drafts.cbegin(); it != drafts.cend(); ++it) { ids.append(it.key()); }
    const auto resolved = nt::aiassist::resolveId(lineId, ids);
    if (!resolved) { emit changed(); return false; }
    const auto draft = drafts.value(*resolved);
    auto updated = nt::script::patchScriptLineText(source, {{"lineId", *resolved}, {"text", draft.text}});
    if (draft.remove) { updated = nt::script::removeEmptyScriptLine(updated, {{"lineId", *resolved}}); }
    if (updated == source) {
        bool exists = false;
        for (const auto& section : source.value("document").toObject().value("sections").toArray()) {
            for (const auto& line : section.toObject().value("lines").toArray()) { if (line.toObject().value("id").toString() == *resolved) { exists = true; } }
        }
        if (exists || draft.remove) { return saveScript(source); }
        m_error = "This line no longer exists. Your draft is retained for copying into a new line."; emit changed(); return false;
    }
    return saveScript(updated);
}
bool AssistController::patchScriptLine(const QString& id, const QString& text) {
    const auto scriptId = m_result.toMap().value("id").toString();
    setScriptLineDraft(scriptId, id, text);
    return saveScriptLineDraft(scriptId, id);
}
bool AssistController::removeEmptyScriptLine(const QString& id, const QString& text) {
    return removeEmptyScriptLineForScript(m_result.toMap().value("id").toString(), id, text);
}
bool AssistController::removeEmptyScriptLineForScript(const QString& scriptId, const QString& id, const QString& text) {
    if (!text.isEmpty() || scriptId.isEmpty() || m_result.toMap().value("id").toString() != scriptId) { return false; }
    setScriptLineDraft(scriptId, id, text);
    const auto source = QJsonObject::fromVariantMap(m_result.toMap());
    QStringList ids;
    for (const auto& section : source.value("document").toObject().value("sections").toArray()) {
        for (const auto& value : section.toObject().value("lines").toArray()) { ids.append(value.toObject().value("id").toString()); }
    }
    const auto resolved = nt::aiassist::resolveId(id, ids); if (!resolved) { return false; }
    m_scriptDrafts[draftKey(scriptId)].insert(*resolved, {text, true});
    ++m_scriptDraftRevision; emit scriptDraftsChanged();
    return saveScriptLineDraft(scriptId, *resolved);
}
void AssistController::confirmScriptDrafts(const QJsonObject& submitted, const QJsonObject& confirmed) {
    const auto scriptId = confirmed.value("id").toString();
    if (scriptId.isEmpty() || !submitted.value("document").isObject()) { return; }
    const auto texts = [](const QJsonObject& document) {
        QHash<QString, QString> result;
        for (const auto& section : document.value("sections").toArray()) {
            for (const auto& value : section.toObject().value("lines").toArray()) { const auto line = value.toObject(); result.insert(line.value("id").toString(), line.value("text").toString()); }
        }
        return result;
    };
    const auto sent = texts(submitted.value("document").toObject());
    const auto saved = texts(confirmed.value("document").toObject());
    auto& drafts = m_scriptDrafts[draftKey(scriptId)];
    bool cleared = false;
    for (auto it = drafts.begin(); it != drafts.end();) {
        const bool textConfirmed = !it->remove && sent.contains(it.key()) && saved.contains(it.key()) && sent.value(it.key()) == it->text && saved.value(it.key()) == it->text;
        const bool removalConfirmed = it->remove && !sent.contains(it.key()) && !saved.contains(it.key());
        if (textConfirmed || removalConfirmed) { it = drafts.erase(it); cleared = true; } else { ++it; }
    }
    if (drafts.isEmpty()) { m_scriptDrafts.remove(draftKey(scriptId)); }
    if (cleared) { ++m_scriptDraftRevision; emit scriptDraftsChanged(); }
}
bool AssistController::addBeat(const QString& text, const QString& provider, const QString& model, const QString& voice) {
    return m_model && m_model->applyEdit("assist.addBeat", {{"text", text}, {"provider", provider}, {"model", model}, {"voice", voice}});
}
bool AssistController::setBeatText(const QString& id, const QString& text) { return m_model && m_model->applyEdit("assist.setBeatText", {{"clipId", id}, {"text", text}}); }
bool AssistController::deleteBeat(const QString& id) { return m_model && m_model->applyEdit("assist.deleteBeat", {{"clipIds", QJsonArray{id}}}); }
bool AssistController::reorderBeats(const QStringList& ids) { return m_model && m_model->applyEdit("assist.reorderBeats", {{"orderedClipIds", QJsonArray::fromStringList(ids)}}); }
bool AssistController::correctWord(const QString& clipId, int index, const QString& text) {
    return m_model && m_model->applyEdit("assist.correctTranscript", {{"clipId", clipId}, {"wordIndex", index}, {"text", text}}) != 0;
}
bool AssistController::deleteWords(double startMs, double endMs) {
    return m_model && m_model->applyEdit("assist.deleteTranscriptRange", {{"startMs", startMs}, {"endMs", endMs}}) != 0;
}
bool AssistController::removeFillers() { return m_model && m_model->applyEdit("assist.removeFillers", {}) != 0; }
bool AssistController::call(bool write, const QString& procedure, const QJsonObject& input, std::uint64_t draftGeneration) {
    if (write && (procedure == "scripts.update" || procedure == "storyboards.update" || procedure == "assets.update") &&
        input.value("id").toString() == m_result.toMap().value("id").toString() && m_resultScope != draftKey({})) {
        m_error = "The server identity changed. Reopen the document before saving. Your draft is retained."; emit changed(); return false;
    }
    auto transport = draftGeneration == 0 ? m_call : Call{};
    if (!transport && draftGeneration == 0) {
        if (const auto target = nt::server::serverSaveTarget()) {
            transport = [target](bool write, const QString& procedure, const QJsonObject& input) {
                nt::server::SessionRpcClient server(target->server, target->token);
                server.setExpectedInstance(target->expectedInstance);
                return write ? server.mutate(procedure, input) : server.query(procedure, input);
            };
        }
    }
    if (!transport && m_model) {
        const auto target = nt::server::generationTarget(m_model->timeline().document().idOr());
        if (target && nt::server::isLocalTarget(*target)) {
            transport = [target, draftGeneration](bool write, const QString& procedure, const QJsonObject& input) {
                nt::server::TargetClient client(*target);
                return write ? client.mutate(procedure, input, draftGeneration) : client.query(procedure, input);
            };
        }
    }
    m_offline = !m_model || !transport;
    if (m_offline) { m_error = "Connect to a server to use linked documents."; emit changed(); return false; }
    if (m_busy) { return false; }
    const auto observed = m_model->documentObject();  // json-boundary: the worker assembles and reconciles JSON documents
    // The result applies only to this root: any edit makes a new root (D5, D21).
    const nt::schema::Root observedRoot = m_model->root();
    const QString observedId = m_model->timeline().document().idOr();
    auto mediaResolver = m_mediaResolver;
    const bool documentOnly = m_documentOnly && procedure != "scripts.getCommitted" && procedure != "storyboards.assembleNative";
    QSet<QString> resolvedBefore, protectedPaths;
    for (const auto& clip : m_model->timeline().clips) {
        const auto path = clip.mediaType == nt::MediaType::Audio ? clip.audioPath : clip.mediaPath;
        if (!path.empty() && QFileInfo::exists(QString::fromStdString(path))) { resolvedBefore.insert(clipMediaKey(m_model->clipObject(clip))); }  // json-boundary: clipMediaKey takes a JSON clip
        if (!clip.mediaPath.empty()) { protectedPaths.insert(QString::fromStdString(clip.mediaPath)); }
        if (!clip.audioPath.empty()) { protectedPaths.insert(QString::fromStdString(clip.audioPath)); }
    }
    mediaProtection()->reset(protectedPaths);
    if (!mediaResolver) {
        if (const auto target = nt::server::serverSaveTarget()) {
            const auto protection = mediaProtection();
            const auto mediaGeneration = protection->generation();
            mediaResolver = [target, protection, mediaGeneration](const QJsonObject& raw) {
                nt::server::SessionRpcClient server(target->server, target->token);
                const auto asset = server.getAsset(raw.value("currentAssetId").toString());
                if (!asset.ok()) { return nt::Clip{}; }

                return nt::assets::resolveDroppedMedia(server, asset.data.toObject(), raw, *protection, mediaGeneration);
            };
        }
    }
    if (documentOnly) { mediaResolver = {}; }
    const auto targetAtStart = nt::server::serverSaveTarget();
    const auto generation = m_model->documentGeneration();
    const QPointer<TimelineModel> model = m_model;
    setBusy(true);
    emit changed();
    const QPointer<AssistController> self(this);
    const std::weak_ptr<nodetool::qt::Receiver> weakReceiver = m_receiver;
    m_cancelled = std::make_shared<std::atomic_bool>(false);
    const auto cancelled = m_cancelled;
    auto* worker = QThread::create([self, weakReceiver, model, observed, observedRoot, observedId, generation, transport, write, procedure, input, cancelled, mediaResolver, resolvedBefore, documentOnly, targetAtStart]() {
        const auto postToUi = [&weakReceiver](std::function<void()> fn) {
            if (auto rx = weakReceiver.lock()) {
                rx->post(std::move(fn));
            }
        };
        auto resolvedInput = input;
        const auto requestedId = input.value("id").toString();
        if (requestedId.size() == 12 && !procedure.startsWith("assets.")) {
            const auto family = procedure.section('.', 0, 0);
            const auto listing = transport(false, family + ".list", {});
            QStringList scope;
            if (listing.ok()) {
                for (const auto& value : listing.data.toArray()) { scope.append(value.toObject().value("id").toString()); }
            }
            const auto resolved = nt::aiassist::resolveId(requestedId, scope);
            if (resolved) { resolvedInput.insert("id", *resolved); }
            else {
                postToUi([self]() {
                    if (!self) { return; }
                    self->setBusy(false);
                    self->m_error = "Resource prefix is ambiguous or unavailable.";
                    emit self->changed();
                });
                return;
            }
        }
        if (cancelled->load()) {
            postToUi([self]() { if (self) { self->setBusy(false); self->m_error = "The timeline changed. Refresh the linked document."; emit self->changed(); } });
            return;
        }
        nt::server::RpcResult response;
        if (procedure == "storyboards.assembleNative") {
            auto board = input.value("board").toObject();
            QJsonObject script;
            const auto scriptId = board.value("document").toObject().value("screenplay").toObject().value("script_id").toString();
            if (!scriptId.isEmpty()) {
                const auto loaded = transport(false, "scripts.get", {{"id", scriptId}});
                if (loaded.ok()) { script = loaded.data.toObject(); }
            }
            const auto assembly = nt::aiassist::assembleStoryboard(observed, board, script);
            if (!assembly.error.isEmpty()) { response.error.message = assembly.error; }
            else {
                if (cancelled->load()) {
                    postToUi([self]() { if (self) { self->setBusy(false); self->m_error = "The timeline changed. Refresh the linked document."; emit self->changed(); } });
                    return;
                }
                const auto linked = transport(true, "storyboards.update", {{"id", board.value("id")}, {"timelineId", QJsonValue(observedId)}, {"baseUpdatedAt", board.value("updatedAt")}});
                if (!linked.ok()) { response = linked; }
                else { response.data = QJsonObject{{"board", linked.data.toObject()}, {"script", script}}; }
            }
        } else if (procedure == "scripts.createLinked") {
            response = transport(true, "scripts.create", resolvedInput);
            if (response.ok()) {
                if (cancelled->load()) { response.error.message = "The timeline changed. The new script remains unlinked."; }
                else {
                    const auto created = response.data.toObject();
                    response = transport(true, "scripts.update", {{"id", created.value("id")}, {"timelineId", QJsonValue(observedId)}, {"baseUpdatedAt", created.value("updatedAt")}});
                }
            }
        } else {
            response = procedure == "scripts.linked" ? transport(false, "scripts.list", resolvedInput) : transport(write, procedure == "scripts.getCommitted" ? "scripts.get" : procedure, resolvedInput);
        }
        if (procedure == "scripts.linked" && response.ok()) {
            const auto linked = response.data.toArray();
            if (linked.isEmpty()) { response.data = QJsonObject{}; }
            else if (linked.size() == 1) { response = transport(false, "scripts.get", {{"id", linked.first().toObject().value("id")}}); }
            else { response.error.message = "More than one script is linked to this timeline."; }
        }
        std::vector<nt::Clip> resolvedMedia;
        if (response.ok() && mediaResolver) {
            QJsonObject next;
            const auto resource = response.data.toObject();
            if (procedure == "storyboards.assembleNative") { next = nt::aiassist::assembleStoryboard(observed, resource.value("board").toObject(), resource.value("script").toObject()).document; }
            else if (resource.value("timelineId") == QJsonValue(observedId) && resource.value("document").toObject().contains("sections")) { next = nt::aiassist::reconcileScript(observed, resource); }
            auto resolved = resolvedBefore;
            for (const auto& value : next.value("clips").toArray()) {
                const auto clip = value.toObject(); const auto type = clip.value("mediaType").toString(); const auto key = clipMediaKey(clip);
                if (clip.value("currentAssetId").toString().isEmpty() || (type != "audio" && type != "video" && type != "image") || resolved.contains(key)) { continue; }
                if (cancelled->load()) { break; }
                auto media = mediaResolver(clip);
                const auto path = type == "audio" ? media.audioPath : media.mediaPath;
                if (path.empty() || !QFileInfo::exists(QString::fromStdString(path))) { response.error.message = "Linked media could not be loaded. Refresh the document to retry."; break; }
                resolved.insert(key); resolvedMedia.push_back(std::move(media));
            }
        }
        postToUi([self, model, observedRoot, observedId, generation, response, procedure, resolvedMedia, cancelled, input, documentOnly, targetAtStart]() {
            if (!self) { return; }
            self->setBusy(false);
            const auto targetNow = nt::server::serverSaveTarget();
            const bool sameTarget = (!targetAtStart && !targetNow) || (targetAtStart && targetNow &&
                targetAtStart->server == targetNow->server && targetAtStart->token == targetNow->token &&
                targetAtStart->expectedInstance == targetNow->expectedInstance && targetAtStart->timelineId == targetNow->timelineId);
            if (!sameTarget || cancelled->load() || !model || self->m_model != model || generation != model->documentGeneration() ||
                observedId.isEmpty() || model->root() != observedRoot) {
                self->m_error = "The timeline changed. Refresh the linked document.";
            } else {
                self->m_error = response.ok() ? QString{} : response.describe();
                if (response.ok()) {
                    if (procedure == "scripts.update") { self->confirmScriptDrafts(input, response.data.toObject()); }
                    if (procedure == "storyboards.assembleNative") {
                        self->m_result = response.data.toObject().value("board").toVariant();
                        if (!model->applyEdit("assist.assembleStoryboard", response.data.toObject())) { self->m_error = "Storyboard assembly is unchanged or unavailable."; }
                    } else if (procedure != "scripts.linked" && (procedure != "scripts.getCommitted" || self->m_result.toMap().value("id").toString() == response.data.toObject().value("id").toString())) { self->m_result = response.data.toVariant(); self->m_resultScope = draftKey({}); }
                    const auto resource = response.data.toObject();
                    if (!documentOnly && resource.value("timelineId") == QJsonValue(observedId) &&
                        resource.value("document").toObject().contains("sections")) {
                        const auto scriptId = resource.value("id").toString();
                        const auto revision = resource.value("updatedAt").toString();
                        const bool alreadySeen = !revision.isEmpty() && self->m_scriptRevisions.value(scriptId) == revision;
                        if (procedure == "scripts.update" || procedure == "scripts.getCommitted" || procedure == "scripts.createLinked") { model->applyEdit("assist.reconcileScript", resource); }
                        else if (self->m_pendingCommitId != scriptId && (procedure != "scripts.linked" || !alreadySeen)) { model->settleDocument(nt::aiassist::reconcileScript(model->documentObject() /* json-boundary: reconcileScript is a JSON edit */, resource)); }
                        self->m_scriptRevisions.insert(scriptId, revision);
                    }
                }
                if (response.ok()) { for (const auto& media : resolvedMedia) { model->registerMedia(media); } }
            }
            emit self->scriptDraftsChanged(); emit self->changed();
            if (!self->m_pendingCommitId.isEmpty()) {
                const auto id = std::exchange(self->m_pendingCommitId, QString{});
                self->applyScriptRevision(id);
            }
        });
    });
    connect(worker, &QThread::finished, worker, &QObject::deleteLater);
    worker->start();
    return true;
}
bool AssistController::refreshLinkedScript() {
    if (!m_model || m_busy) { return false; }
    return call(false, "scripts.linked", {{"timelineId", QJsonValue(m_model->timeline().document().idOr())}});
}
bool AssistController::assembleStoryboard(const QJsonObject& board) {
    if (board.value("id").toString().isEmpty() || board.value("updatedAt").toString().isEmpty()) { return false; }
    return call(true, "storyboards.assembleNative", {{"board", board}});
}
bool AssistController::extractScript() {
    if (!m_model) { return false; }
    const auto document = nt::aiassist::extractScriptFromTimeline(m_model->clipsJson());  // json-boundary: extractScriptFromTimeline takes a JSON clip array
    const auto sections = document.value("sections").toArray();
    bool hasLines = false;
    for (const auto& section : sections) { if (!section.toObject().value("lines").toArray().isEmpty()) { hasLines = true; break; } }
    if (!hasLines) { m_error = "This timeline has no transcript to extract."; emit changed(); return false; }
    QJsonObject input{{"name", m_model->name() + " script"}, {"document", document}};
    const auto project = m_model->timeline().document().projectIdOr();
    if (!project.isEmpty()) { input.insert("projectId", project); }
    return call(true, "scripts.create", input);
}
void AssistController::updateResource(const QJsonObject& resource) {
    // Shot completion may arrive while an asset or script with the same id is open.
    const auto loaded = QJsonObject::fromVariantMap(m_result.toMap()).value("document").toObject();
    const auto incoming = resource.value("document").toObject();
    if (!loaded.value("shots").isArray() || loaded.value("sections").isArray() ||
        !incoming.value("shots").isArray() || incoming.value("sections").isArray()) { return; }
    if (resource.value("id").toString().isEmpty() || m_result.toMap().value("id").toString() != resource.value("id").toString()) { return; }
    m_result = resource.toVariantMap(); emit changed();
}
bool AssistController::listScripts() {
    return call(false, "scripts.list", {});
}
bool AssistController::listStoryboards() { return call(false, "storyboards.list", {}); }
bool AssistController::openClipScript(const QString& clipId) {
    if (!m_model) { return false; }
    QStringList ids;
    const auto& clips = m_model->timeline().document().clips;
    for (const auto& box : clips) { ids.append(box.get().idOr()); }
    const auto resolved = nt::aiassist::resolveId(clipId, ids);
    if (!resolved) { return false; }
    for (const auto& box : clips) {
        const auto& clip = box.get();
        if (clip.idOr() != *resolved) { continue; }
        const auto scriptId = clip.scriptIdOr();
        return !scriptId.isEmpty() && !clip.scriptLineIdOr().isEmpty() && openScript(scriptId);
    }
    return false;
}
bool AssistController::applyScriptRevision(const QString& id) {
    if (m_documentOnly && m_model && m_result.toMap().value("id").toString() == id &&
        m_result.toMap().value("timelineId").toString() != m_model->timeline().document().idOr()) {
        m_error = "Link this script to this cut before applying its revision."; emit changed(); return false;
    }
    if (m_busy) { m_pendingCommitId = id; return true; }
    return call(false, "scripts.getCommitted", {{"id", id}});
}
bool AssistController::openScript(const QString& id) { return call(false, "scripts.get", {{"id", id}}); }
bool AssistController::openStoryboard(const QString& id) { return call(false, "storyboards.get", {{"id", id}}); }
bool AssistController::linkScript(const QString& id, bool linked) {
    if (!m_model) { return false; }
    return call(true, "scripts.update", {{"id", id}, {"timelineId", linked ? QJsonValue(m_model->timeline().document().idOr()) : QJsonValue::Null}});
}
bool AssistController::saveScript(const QJsonObject& script) {
    if (script.value("updatedAt").toString().isEmpty()) { return false; }
    return call(true, "scripts.update", {{"id", script.value("id")}, {"document", script.value("document")}, {"baseUpdatedAt", script.value("updatedAt")}});
}
namespace {
QJsonObject mergeFields(QJsonObject target, const QJsonObject& fields) {
    for (auto it = fields.begin(); it != fields.end(); ++it) {
        if (it.value().isNull() || it.value().isUndefined()) { target.remove(it.key()); } else { target.insert(it.key(), it.value()); }
    }
    return target;
}
}
bool AssistController::scriptOnTimeline() const {
    const auto id = m_result.toMap().value("timelineId").toString();
    return m_model && !id.isEmpty() && id == m_model->timeline().document().idOr();
}
bool AssistController::updateScriptLine(const QString& lineId, const QJsonObject& fields) {
    auto script = QJsonObject::fromVariantMap(m_result.toMap());
    if (m_busy || lineId.isEmpty() || !script.value("document").toObject().contains("sections")) { return false; }
    auto document = script.value("document").toObject(); auto sections = document.value("sections").toArray();
    bool found = false;
    for (qsizetype i = 0; i < sections.size(); ++i) {
        auto section = sections.at(i).toObject(); auto lines = section.value("lines").toArray();
        for (qsizetype j = 0; j < lines.size(); ++j) {
            if (lines.at(j).toObject().value("id").toString() != lineId) { continue; }
            lines[j] = mergeFields(lines.at(j).toObject(), fields); found = true;
        }
        section.insert("lines", lines); sections[i] = section;
    }
    if (!found) { return false; }
    document.insert("sections", sections); script.insert("document", document);
    return saveScript(script);
}
bool AssistController::updateScriptSpeaker(const QString& speakerId, const QJsonObject& fields) {
    auto script = QJsonObject::fromVariantMap(m_result.toMap());
    if (m_busy || speakerId.isEmpty()) { return false; }
    auto document = script.value("document").toObject(); auto cast = document.value("cast").toArray();
    bool found = false;
    for (qsizetype i = 0; i < cast.size(); ++i) {
        if (cast.at(i).toObject().value("id").toString() == speakerId) { cast[i] = mergeFields(cast.at(i).toObject(), fields); found = true; }
    }
    if (!found) { return false; }
    document.insert("cast", cast); script.insert("document", document);
    return saveScript(script);
}
bool AssistController::saveStoryboard(const QJsonObject& storyboard) {
    if (storyboard.value("updatedAt").toString().isEmpty()) { return false; }
    QJsonObject input{{"id", storyboard.value("id")}, {"document", storyboard.value("document")}, {"baseUpdatedAt", storyboard.value("updatedAt")}};
    if (!storyboard.value("name").toString().trimmed().isEmpty()) { input.insert("name", storyboard.value("name")); }
    return call(true, "storyboards.update", input);
}

bool AssistController::listContextResources(const QString& kind, bool linkedOnly) {
    if (!m_model || (kind != "scripts" && kind != "storyboards")) { return false; }
    QJsonObject input;
    const auto project = m_model->timeline().document().projectIdOr();
    if (!project.isEmpty()) { input.insert("projectId", project); }
    if (kind == "scripts" && linkedOnly) { input.insert("timelineId", QJsonValue(m_model->timeline().document().idOr())); }
    if (kind == "storyboards" && project.isEmpty()) {
        m_error = "Open a project timeline to browse its storyboards."; emit changed(); return false;
    }
    return call(false, kind + ".list", input);
}
bool AssistController::openEntity(const QString& id) { return call(false, "assets.get", {{"id", id}}); }
bool AssistController::saveEntity(const QJsonObject& entity, const QJsonValue& expectedMetadata) {
    if (entity.value("id").toString().isEmpty() || !entity.value("metadata").toObject().value("nodetool_entity").isObject()) { return false; }
    return call(true, "assets.update", {{"id", entity.value("id")}, {"expected_metadata", expectedMetadata}, {"metadata", entity.value("metadata")}});
}

bool AssistController::scriptDirty() const {
    const auto resource = QJsonObject::fromVariantMap(m_result.toMap());
    return resource.value("document").toObject().value("sections").isArray() &&
        !m_scriptDrafts.value(draftKey(resource.value("id").toString())).isEmpty();
}

namespace {
std::shared_ptr<nodetool::daemon::Client> activeDraftClient() {
    const auto host = nt::server::activeTimelineHost();
    return host && host->isLocal() ? host->appHost()->daemonClient() : nullptr;
}

#if defined(NODETOOL_APP_HOST_DAEMON)
void releaseLease(nodetool::daemon::Client& client, std::uint64_t generation, const QString& id) {
    if (generation != 0) {
        (void)client.releaseDraftAssets(generation, id.toStdString()).forward([](auto) {});
    }
}

// Passed from the daemon reply to the UI queue. A dropped delivery releases
// the lease even if the workspace closed before learning its generation.
struct DraftReplyLease {
    DraftReplyLease(std::shared_ptr<nodetool::daemon::Client> owner, std::uint64_t epoch, QString draftId)
        : client(std::move(owner)), generation(epoch), id(std::move(draftId)) {}
    ~DraftReplyLease() { releaseLease(*client, generation.load(), id); }
    // Shared with the controller and the daemon operation.
    std::shared_ptr<nodetool::daemon::Client> client;
    std::atomic_uint64_t generation;
    QString id;
};
#endif
}
bool AssistController::protectsDraftAssets() const { return bool(activeDraftClient()); }

bool AssistController::draftAssetsReady(const QString& draftId, const QByteArray& payload) const {
#if defined(NODETOOL_APP_HOST_DAEMON)
    const auto it = m_draftLeases.constFind(draftId);
    return it != m_draftLeases.cend() && it->client == activeDraftClient() && !it->pending &&
        it->generation != 0 && it->generation == it->client->connectionGeneration() && it->payload == payload;
#else
    Q_UNUSED(draftId);
    Q_UNUSED(payload);
    return false;
#endif
}

bool AssistController::registerDraftAssets(const QString& draftId, const QString& kind, const QByteArray& payload) {
#if defined(NODETOOL_APP_HOST_DAEMON)
    const auto client = activeDraftClient();
    if (!client) { return false; }
    if (m_draftLeases.value(draftId).pending) { return false; }
    auto& lease = m_draftLeases[draftId];
    lease.client = client;
    lease.pending = true;
    const QPointer<AssistController> self(this);
    const std::weak_ptr<nodetool::qt::Receiver> receiver = m_receiver;
    auto registerOnConnection = [client, receiver, self, draftId, kind, payload](bool connected) {
        const auto generation = connected ? client->connectionGeneration() : 0;
        const auto finish = [client, receiver, self, draftId, payload, generation](QString error) {
            const auto ui = receiver.lock();
            if (!ui) {
                if (error.isEmpty()) { releaseLease(*client, generation, draftId); }
                return;
            }
            // Shared with the queued callback so a dropped callback cleans up independently.
            auto replyLease = std::make_shared<DraftReplyLease>(client, error.isEmpty() ? generation : 0, draftId);
            ui->post([client, self, draftId, payload, generation, replyLease, error = std::move(error)] {
                if (!self || !self->m_draftLeases.contains(draftId) ||
                    self->m_draftLeases.value(draftId).client != client) { return; }
                auto& lease = self->m_draftLeases[draftId];
                lease.pending = false;
                if (error.isEmpty()) {
                    lease.generation = generation;
                    lease.payload = payload;
                    replyLease->generation.store(0);
                }
                emit self->draftAssetsSettled(draftId, error);
            });
        };
        if (generation == 0) { finish(QStringLiteral("Cannot protect this draft while the local daemon is disconnected.")); return; }
        std::vector<std::byte> bytes(static_cast<std::size_t>(payload.size()));
        std::memcpy(bytes.data(), payload.constData(), bytes.size());
        (void)client->registerDraftAssets(generation, draftId.toStdString(), kind.toStdString(), nodetool::Bytes(std::move(bytes)))
            .forward([finish](nodetool::Result<nodetool::daemon::Reply> result) {
                finish(result ? QString{} : QString::fromStdString(result.error().message));
            });
    };
    if (client->connectionGeneration() == 0) {
        (void)client->call("daemon.status").forward([registerOnConnection](auto result) { registerOnConnection(bool(result)); });
    } else {
        registerOnConnection(true);
    }
    return true;
#else
    Q_UNUSED(draftId);
    Q_UNUSED(kind);
    Q_UNUSED(payload);
    return false;
#endif
}

bool AssistController::releaseDraftAssets(const QString& draftId) {
    const auto lease = m_draftLeases.take(draftId);
#if defined(NODETOOL_APP_HOST_DAEMON)
    if (lease.client) { releaseLease(*lease.client, lease.generation, draftId); }
#endif
    return bool(lease.client);
}

bool AssistController::saveRegisteredDraft(const QJsonObject& resource, const QString& draftId) {
    const auto document = resource.value(u"document").toObject();
    if (!draftAssetsReady(draftId, QJsonDocument(document).toJson(QJsonDocument::Compact))) { return false; }
    const auto procedure = document.contains(u"shots") ? QStringLiteral("storyboards.update") : QStringLiteral("scripts.update");
    QJsonObject input{{"id", resource.value(u"id")}, {"document", document}, {"baseUpdatedAt", resource.value(u"updatedAt")}};
    if (!resource.value(u"name").toString().trimmed().isEmpty()) { input.insert("name", resource.value(u"name")); }
    return call(true, procedure, input, m_draftLeases.value(draftId).generation);
}

QString AssistController::draftScope() const {
    if (!m_model) { return {}; }
    QByteArray scope;
    if (const auto target = nt::server::serverSaveTarget()) {
        scope = target->server.toEncoded() + '\0' + target->token.toUtf8() + '\0' + target->expectedInstance.toUtf8();
    }
    if (const auto host = nt::server::activeTimelineHost(); host && host->isLocal()) {
        scope += QByteArray::fromStdString(host->databasePath().string()) + '\0' + host->userId().toUtf8();
    }
    const auto& timeline = m_model->timeline().document();
    scope += '\0' + timeline.projectIdOr().toUtf8() + '\0' + timeline.idOr().toUtf8();
    return QString::fromLatin1(scope.toBase64());
}
QVariantList AssistController::linkedResources() const {
    QVariantList result;
    if (!m_linkedResourcesActive || !m_model) { return result; }
    QSet<QString> seen;
    for (const auto& box : m_model->timeline().document().clips) {
        const auto& clip = box.get();
        for (const auto& field : {QStringLiteral("scriptId"), QStringLiteral("storyboardBoardId")}) {
            const auto id = field == "scriptId" ? clip.scriptIdOr() : clip.storyboardBoardIdOr();
            const QString kind = field == "scriptId" ? "scripts" : "storyboards";
            if (id.isEmpty() || seen.contains(kind + ':' + id)) { continue; }
            seen.insert(kind + ':' + id);
            result.append(QVariantMap{{"id", id}, {"kind", kind}});
        }
    }
    return result;
}
