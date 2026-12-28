#pragma once

#include "app/EditRegistry.h"
#include "documentservice/CommandCatalogue.h"
#include "documentservice/Delta.h"
#include "documentservice/Script.h"
#include "documentservice/Storyboard.h"

#include <QByteArray>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>

#include <algorithm>
#include <deque>
#include <exception>
#include <limits>
#include <optional>
#include <utility>
#include <variant>

namespace nt::documentservice {

namespace command = commands;

// Implemented out-of-line in ApplyDelta.cpp to keep ApplyDelta.h / immer
// algorithm templates out of Session.h and main.cpp.
schema::Root applyTimelineDelta(const schema::Root& before, const QJsonObject& delta);

// Main event loop only. Caches compact JSON encodings of changed clip and track
// boxes for seed-relative checkpoint deltas, retaining the last encoded root so
// cached box addresses remain live and cannot be reused.
struct TimelineDeltaCache {
    schema::Root lastRoot;
    QHash<const void*, QByteArray> clips;
    QHash<const void*, QByteArray> tracks;
};

inline QJsonObject timelineDelta(const schema::Document& before, const schema::Document& after) {
    auto delta = documentDelta(before, after);
    if (!delta.contains(u"removed")) {
        delta.insert(QStringLiteral("removed"), QJsonArray{});
        delta.insert(QStringLiteral("inserted"), QJsonArray{});
    }
    return delta;
}

namespace detail {

inline QByteArray encodeJsonValue(const QJsonValue& value) {
    auto bytes = QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact);
    return bytes.mid(1, bytes.size() - 2);
}

template <typename Rows>
QByteArray encodeRowDeltaBytes(const Rows& before, const Rows& after,
                               bool wasPresent, bool isPresent, QStringView itemKey,
                               bool topLevelClips,
                               QHash<const void*, QByteArray>* boxCache,
                               QHash<const void*, QByteArray>* retainedCache,
                               bool& isEmptyOut) {
    const bool presentChanged = wasPresent != isPresent;
    if (before.identity() == after.identity()) {
        isEmptyOut = !presentChanged;
        if (topLevelClips) {
            QByteArray out = QByteArrayLiteral("\"inserted\":[],\"removed\":[]");
            if (presentChanged) {
                out += ",\"clipsPresent\":";
                out += isPresent ? "true" : "false";
            }
            return out;
        }
        if (!presentChanged) { return {}; }
        QByteArray out = QByteArrayLiteral("{\"inserted\":[],\"present\":");
        out += isPresent ? "true" : "false";
        out += ",\"removed\":[]}";
        return out;
    }

    QHash<QString, std::size_t> oldIndices;
    oldIndices.reserve(static_cast<qsizetype>(before.size()));
    for (std::size_t i = 0; i < before.size(); ++i) {
        oldIndices.insert(rowValue(before[i]).id, i);
    }

    bool reordered = false;
    std::optional<std::size_t> lastKept;
    QByteArray insertedBytes("[");
    bool firstInserted = true;
    QSet<QString> insertedIds;
    const QByteArray itemKeyEncoded = encodeJsonValue(itemKey.toString());

    for (std::size_t i = 0; i < after.size(); ++i) {
        const auto& row = rowValue(after[i]);
        const auto it = oldIndices.constFind(row.id);
        if (it != oldIndices.cend()) {
            const auto prior = *it;
            const auto& old = rowValue(before[prior]);
            if (&old == &row || old == row) {
                reordered |= lastKept && prior < *lastKept;
                lastKept = prior;
                oldIndices.erase(it);
                continue;
            }
        }
        if (!firstInserted) { insertedBytes += ','; }
        firstInserted = false;
        QByteArray rowBytes;
        const void* ptrKey = &row;
        if (boxCache) {
            if (const auto found = boxCache->constFind(ptrKey); found != boxCache->cend()) {
                rowBytes = *found;
            }
        }
        if (rowBytes.isEmpty()) {
            rowBytes = QJsonDocument(row.toJson()).toJson(QJsonDocument::Compact);
        }
        if (retainedCache) { retainedCache->insert(ptrKey, rowBytes); }
        insertedBytes += '{';
        insertedBytes += itemKeyEncoded;
        insertedBytes += ':';
        insertedBytes += rowBytes;
        insertedBytes += ",\"index\":";
        insertedBytes += QByteArray::number(static_cast<qint64>(i));
        insertedBytes += '}';
        if (reordered) { insertedIds.insert(row.id); }
    }
    insertedBytes += ']';

    QJsonArray removed;
    for (const auto& entry : before) {
        const auto& id = rowValue(entry).id;
        if (oldIndices.contains(id)) { removed.append(id); }
    }

    QJsonArray order;
    if (reordered) {
        // Re-collect insertedIds completely if reorder was detected mid-loop.
        insertedIds.clear();
        QHash<QString, std::size_t> checkOld;
        checkOld.reserve(static_cast<qsizetype>(before.size()));
        for (std::size_t i = 0; i < before.size(); ++i) {
            checkOld.insert(rowValue(before[i]).id, i);
        }
        for (const auto& entry : after) {
            const auto& row = rowValue(entry);
            const auto it = checkOld.constFind(row.id);
            if (it == checkOld.cend() || !(&rowValue(before[*it]) == &row || rowValue(before[*it]) == row)) {
                insertedIds.insert(row.id);
            }
        }
        for (const auto& entry : after) {
            const auto& id = rowValue(entry).id;
            if (!insertedIds.contains(id)) { order.append(id); }
        }
    }

    const bool anyChange = !firstInserted || !removed.isEmpty() || !order.isEmpty() || presentChanged;
    isEmptyOut = !anyChange;

    if (topLevelClips) {
        QByteArray out;
        out.reserve(insertedBytes.size() + 64);
        out += "\"inserted\":";
        out += insertedBytes;
        out += ",\"removed\":";
        out += QJsonDocument(removed).toJson(QJsonDocument::Compact);
        if (!order.isEmpty()) {
            out += ",\"clipOrder\":";
            out += QJsonDocument(order).toJson(QJsonDocument::Compact);
        }
        if (presentChanged) {
            out += ",\"clipsPresent\":";
            out += isPresent ? "true" : "false";
        }
        return out;
    }

    if (!anyChange) { return {}; }
    QByteArray out;
    out.reserve(insertedBytes.size() + 64);
    out += "{\"inserted\":";
    out += insertedBytes;
    if (!order.isEmpty()) {
        out += ",\"order\":";
        out += QJsonDocument(order).toJson(QJsonDocument::Compact);
    }
    if (presentChanged) {
        out += ",\"present\":";
        out += isPresent ? "true" : "false";
    }
    out += ",\"removed\":";
    out += QJsonDocument(removed).toJson(QJsonDocument::Compact);
    out += '}';
    return out;
}

} // namespace detail

// One event-loop thread owns the draft and all of its history.
class Session {
public:
    using Root = std::variant<schema::Root, Storyboard, Script>;

    explicit Session(Root initial) : m_root(std::move(initial)) {
        if (!timeline()) { return; }
        for (const auto& handler : command::handlers) {
            const auto name = handler.name.toString();
            if (app::findEdit(name)) { m_commands.insert(name); }
        }
    }

    QString kind() const {
        if (storyboard()) { return QStringLiteral("storyboard"); }
        if (script()) { return QStringLiteral("script"); }
        return QStringLiteral("timeline");
    }

    qint64 revision() const { return m_revision; }
    const Root& root() const { return m_root; }
    QJsonObject historyObject() const { return history(); }

    static QJsonObject renderRoot(const Root& root) { return render(root); }

    static bool sameRoot(const Root& a, const Root& b) {
        if (a.index() != b.index()) { return false; }
        if (const auto* ta = std::get_if<schema::Root>(&a)) {
            const auto& tb = std::get<schema::Root>(b);
            return *ta == tb || (*ta && tb && **ta == *tb);
        }
        return render(a) == render(b);
    }

    static QByteArray encodeTimelineDeltaBytes(const schema::Document& seed,
                                               const schema::Root& current,
                                               TimelineDeltaCache* cache) {
        if (!current) { return QByteArrayLiteral("{\"inserted\":[],\"removed\":[]}"); }
        if (&seed == current.get()) {
            if (cache) {
                cache->clips.clear();
                cache->tracks.clear();
                cache->lastRoot = current;
            }
            return QByteArrayLiteral("{\"inserted\":[],\"removed\":[]}");
        }
        using Field = schema::Document::Field;
        const auto& after = *current;
        QHash<const void*, QByteArray> retainedClips;
        QHash<const void*, QByteArray> retainedTracks;
        bool clipsEmpty = true;
        bool tracksEmpty = true;
        const QByteArray clipsPart = detail::encodeRowDeltaBytes(
            seed.clips, after.clips, seed.has(Field::Clips), after.has(Field::Clips),
            u"clip", true,
            cache ? &cache->clips : nullptr,
            cache ? &retainedClips : nullptr,
            clipsEmpty);
        const QByteArray tracksPart = detail::encodeRowDeltaBytes(
            seed.tracks, after.tracks, seed.has(Field::Tracks), after.has(Field::Tracks),
            u"track", false,
            cache ? &cache->tracks : nullptr,
            cache ? &retainedTracks : nullptr,
            tracksEmpty);
        if (cache) {
            cache->clips = std::move(retainedClips);
            cache->tracks = std::move(retainedTracks);
            cache->lastRoot = current;
        }

        const auto markers = diffRows(seed.markers, after.markers,
                                      seed.has(Field::Markers), after.has(Field::Markers), u"marker");

        QByteArray out;
        out.reserve(clipsPart.size() + tracksPart.size() + 256);
        out += '{';
        out += clipsPart;
        if (!tracksEmpty) {
            out += ",\"tracks\":";
            out += tracksPart;
        }
        if (!markers.empty()) {
            out += ",\"markers\":";
            out += QJsonDocument(markers.toJson()).toJson(QJsonDocument::Compact);
        }

        auto oldMetadata = metadataOf(seed);
        auto newMetadata = metadataOf(after);
        const schema::List<schema::MediaTrack> emptyTracking;
        const auto& oldTracking = seed.mediaTracks() ? *seed.mediaTracks() : emptyTracking;
        const auto& newTracking = after.mediaTracks() ? *after.mediaTracks() : emptyTracking;
        if (!seed.extras.contains(u"mediaTracks") && !after.extras.contains(u"mediaTracks") &&
            (oldTracking.identity() == newTracking.identity() ||
             (hasUniqueIds(oldTracking) && hasUniqueIds(newTracking)))) {
            const auto tracking = diffRows(oldTracking, newTracking, seed.mediaTracks().has_value(),
                                           after.mediaTracks().has_value(), u"mediaTrack");
            if (!tracking.empty()) {
                out += ",\"mediaTracks\":";
                out += QJsonDocument(tracking.toJson()).toJson(QJsonDocument::Compact);
            }
            if (seed.mediaTracks()) { oldMetadata.editCold([](auto& cold) { cold.mediaTracks.reset(); }); }
            if (after.mediaTracks()) { newMetadata.editCold([](auto& cold) { cold.mediaTracks.reset(); }); }
        }
        if (oldMetadata != newMetadata) {
            const auto oldJson = oldMetadata.toJson();
            const auto newJson = newMetadata.toJson();
            QJsonObject set;
            QJsonArray unset;
            for (auto it = newJson.cbegin(); it != newJson.cend(); ++it) {
                if (oldJson.value(it.key()) != it.value()) { set.insert(it.key(), it.value()); }
            }
            for (auto it = oldJson.cbegin(); it != oldJson.cend(); ++it) {
                if (!newJson.contains(it.key())) { unset.append(it.key()); }
            }
            if (!set.isEmpty() || !unset.isEmpty()) {
                out += ",\"metadata\":";
                out += QJsonDocument(QJsonObject{{"set", set}, {"unset", unset}}).toJson(QJsonDocument::Compact);
            }
        }
        out += '}';
        return out;
    }

    QJsonObject snapshot() const {
        QJsonObject snapshot{{"type", "snapshot"}, {"revision", m_revision}, {"history", history()},
                             {"document", render(m_root)}};
        if (!timeline()) { snapshot.insert("kind", kind()); }
        return snapshot;
    }

    static std::optional<Root> parse(QStringView kind, const QJsonObject& json) {
        if (kind == u"storyboard") {
            if (auto board = Storyboard::parse(json)) { return Root{std::move(*board)}; }
        } else if (kind == u"script") {
            if (auto doc = Script::parse(json)) { return Root{std::move(*doc)}; }
        } else if (kind == u"timeline" && json.value(u"clips").isArray() && json.value(u"tracks").isArray()) {
            auto root = std::make_shared<const schema::Document>(app::parseAndNormalizeDocument(json));
            if (app::validate(*root).isEmpty() && validIds(*root)) { return Root{std::move(root)}; }
        }
        return {};
    }

    QJsonObject checkpoint() const {
        const auto encodeHistory = [](const auto& entries) {
            QJsonArray rows;
            for (const auto& entry : entries) {
                QJsonObject row{{"document", render(entry.root)}, {"text", entry.text}};
                if (entry.label) { row.insert("label", *entry.label); }
                rows.append(row);
            }
            return rows;
        };
        QJsonArray receipts;
        for (const auto& entry : m_recent) {
            receipts.append(QJsonObject{{"request", entry.request}, {"revision", entry.revision}});
        }
        return {{"document", render(m_root)}, {"revision", m_revision}, {"undo", encodeHistory(m_undo)},
                {"redo", encodeHistory(m_redo)}, {"receipts", receipts}};
    }

    // Encodes compact incremental checkpoint JSON bytes. Timeline sessions store
    // a seed-relative documentDelta plus per-step adjacent inverse/forward deltas
    // (cached once per HistoryEntry and Receipt).
    QByteArray checkpointBytes(const Root& seedRoot, TimelineDeltaCache* cache = nullptr) const {
        const auto ensureHistory = [&](const std::deque<HistoryEntry>& entries) {
            for (std::size_t i = 0; i < entries.size(); ++i) {
                if (!entries[i].checkpointJson.isEmpty()) { continue; }
                const Root& adjacent = (i + 1 < entries.size()) ? entries[i + 1].root : m_root;
                QJsonObject row{{"text", entries[i].text}};
                if (entries[i].label) { row.insert("label", *entries[i].label); }
                if (const auto* adjTimeline = std::get_if<schema::Root>(&adjacent)) {
                    const auto& entryTimeline = std::get<schema::Root>(entries[i].root);
                    row.insert("delta", timelineDelta(**adjTimeline, *entryTimeline));
                } else {
                    row.insert("document", render(entries[i].root));
                }
                entries[i].checkpointJson = QJsonDocument(row).toJson(QJsonDocument::Compact);
            }
        };
        ensureHistory(m_undo);
        ensureHistory(m_redo);
        for (const auto& entry : m_recent) {
            if (entry.checkpointJson.isEmpty()) {
                entry.checkpointJson = QJsonDocument(QJsonObject{{"request", entry.request},
                                                                 {"revision", entry.revision}})
                                           .toJson(QJsonDocument::Compact);
            }
        }

        QByteArray docPart;
        if (const auto* currentTimeline = std::get_if<schema::Root>(&m_root);
            currentTimeline && std::holds_alternative<schema::Root>(seedRoot)) {
            docPart += "\"documentDelta\":";
            docPart += encodeTimelineDeltaBytes(*std::get<schema::Root>(seedRoot), *currentTimeline, cache);
        } else {
            docPart += "\"document\":";
            docPart += QJsonDocument(render(m_root)).toJson(QJsonDocument::Compact);
        }

        qsizetype estimated = docPart.size() + 128;
        for (const auto& e : m_undo) { estimated += e.checkpointJson.size() + 1; }
        for (const auto& e : m_redo) { estimated += e.checkpointJson.size() + 1; }
        for (const auto& r : m_recent) { estimated += r.checkpointJson.size() + 1; }

        QByteArray out;
        out.reserve(estimated);
        out += '{';
        out += docPart;
        out += ",\"revision\":";
        out += QByteArray::number(m_revision);
        out += ",\"undo\":[";
        for (std::size_t i = 0; i < m_undo.size(); ++i) {
            if (i > 0) { out += ','; }
            out += m_undo[i].checkpointJson;
        }
        out += "],\"redo\":[";
        for (std::size_t i = 0; i < m_redo.size(); ++i) {
            if (i > 0) { out += ','; }
            out += m_redo[i].checkpointJson;
        }
        out += "],\"receipts\":[";
        for (std::size_t i = 0; i < m_recent.size(); ++i) {
            if (i > 0) { out += ','; }
            out += m_recent[i].checkpointJson;
        }
        out += "]}";
        return out;
    }

    static std::optional<Session> recover(QStringView kind, const QJsonObject& checkpoint,
                                          const Root* seedRoot = nullptr) {
        std::optional<Root> root;
        if (checkpoint.contains(u"document")) {
            root = parse(kind, checkpoint.value(u"document").toObject());
        } else if (kind == u"timeline" && seedRoot && std::holds_alternative<schema::Root>(*seedRoot) &&
                   checkpoint.value(u"documentDelta").isObject()) {
            auto applied = applyTimelineDelta(std::get<schema::Root>(*seedRoot),
                                              checkpoint.value(u"documentDelta").toObject());
            if (applied && validIds(*applied)) { root = Root{std::move(applied)}; }
        }
        const auto revision = checkpoint.value(u"revision").toInteger(-1);
        if (!root || revision < 0 || revision == std::numeric_limits<qint64>::max()) { return {}; }

        Session restored(std::move(*root));
        restored.m_revision = revision;
        const auto decodeHistory = [&](const QJsonValue& value, auto& entries) {
            if (!value.isArray() || value.toArray().size() > 64) { return false; }
            const auto arr = value.toArray();
            entries.resize(static_cast<std::size_t>(arr.size()));
            Root cursor = restored.m_root;
            for (qsizetype i = arr.size() - 1; i >= 0; --i) {
                const auto item = arr[i].toObject();
                const auto text = item.value(u"text");
                const auto label = item.value(u"label");
                if (!text.isString() || (!label.isUndefined() && !label.isString())) {
                    return false;
                }
                std::optional<Root> previous;
                if (item.contains(u"document")) {
                    previous = parse(kind, item.value(u"document").toObject());
                } else if (kind == u"timeline" && item.value(u"delta").isObject()) {
                    auto applied = applyTimelineDelta(std::get<schema::Root>(cursor),
                                                      item.value(u"delta").toObject());
                    if (applied && validIds(*applied)) { previous = Root{std::move(applied)}; }
                }
                if (!previous) { return false; }
                cursor = *previous;
                entries[static_cast<std::size_t>(i)] = {
                    std::move(*previous),
                    label.isString() ? std::optional{label.toString()} : std::nullopt,
                    text.toString(),
                    {}};
            }
            return true;
        };
        if (!decodeHistory(checkpoint.value(u"undo"), restored.m_undo) ||
            !decodeHistory(checkpoint.value(u"redo"), restored.m_redo)) { return {}; }

        const auto receipts = checkpoint.value(u"receipts");
        if (!receipts.isArray()) { return {}; }
        const auto rows = receipts.toArray();
        if (rows.size() != std::min<qint64>(revision, 128)) { return {}; }
        auto sequence = revision - rows.size();
        QSet<QString> ids;
        for (const auto row : rows) {
            const auto item = row.toObject();
            const auto request = item.value(u"request").toObject();
            const auto id = request.value(u"mutationId").toString();
            ++sequence;
            if (id.isEmpty() || id.size() > 128 || ids.contains(id) ||
                item.value(u"revision").toInteger(-1) != sequence ||
                !restored.acceptsBase(request, sequence - 1)) { return {}; }
            ids.insert(id);
            restored.m_recent.push_back({request, sequence, {}});
        }
        return restored;
    }

    QJsonObject commands(bool canonical = false) const {
        if (storyboard()) { return Storyboard::commands(m_revision); }
        if (script()) { return Script::commands(m_revision); }
        return command::discovery(m_revision, canonical, [this](QStringView name) {
            return m_commands.contains(name.toString());
        });
    }

    QJsonObject apply(const QJsonObject& request) {
        const auto id = request.value(u"mutationId").toString();
        const auto op = request.value(u"op").toString();
        std::optional<qsizetype> failedIndex;
        const auto error = [&](const char* code) {
            QJsonObject response{{"type", "error"}, {"code", QLatin1String(code)},
                                 {"revision", m_revision}, {"mutationId", id}};
            if (failedIndex) { response.insert("failedIndex", *failedIndex); }
            return response;
        };
        if (id.isEmpty() || id.size() > 128) { return error("invalid_mutation_id"); }
        for (const auto& entry : m_recent) {
            if (entry.request.value(u"mutationId") != id) { continue; }
            if (entry.request != request) { return error("mutation_id_reused"); }
            return {{"type", "replay"}, {"revision", entry.revision}, {"mutationId", id}};
        }
        if (!acceptsBase(request, m_revision)) {
            return error("revision_conflict");
        }
        // A failed predecessor never produces a receipt. A retry after undo
        // must read a fresh snapshot before continuing the chain.
        if (request.contains(u"requiresMutationId")) {
            const auto required = request.value(u"requiresMutationId").toString();
            bool found = false;
            for (auto it = m_recent.rbegin(); it != m_recent.rend(); ++it) {
                if (it->request.value(u"mutationId") == required) { found = true; break; }
                if (it->request.value(u"op").toString() == u"undo") { break; }
            }
            if (!found) { return error("dependency_failed"); }
        }
        const auto format = request.value(u"format");
        const bool canonical = format.toString() == u"canonical";
        if ((op == u"edit" || op == u"edit_batch") && !format.isUndefined() &&
            !canonical && format.toString() != u"legacy") {
            return error("invalid_format");
        }
        Root next;
        std::optional<QString> label;
        QString text;
        QJsonObject event;
        try {
            if (op == u"split_clip") {
                if (!timeline()) { return error("unknown_operation"); }
                if (request.value(u"clipId").toString().isEmpty() || !request.value(u"atMs").isDouble()
                    || request.contains(u"crossing")) { return error("invalid_split"); }
                auto split = execute(std::get<schema::Root>(m_root),
                                     *command::handlerFor(command::Operation::Split, u"clip"), request);
                if (!split) { return error("split_refused"); }
                next = std::move(split);
                text = QStringLiteral("Split clip");
            } else if (op == u"edit") {
                auto result = executeCommand(m_root, request, canonical);
                if (result.error) { return error(result.error); }
                next = std::move(result.root);
                text = request.value(u"name").toString();
            } else if (op == u"edit_batch") {
                const auto edits = request.value(u"edits").toArray();
                if (edits.isEmpty() || edits.size() > 32) { return error("invalid_batch"); }
                const auto labelValue = request.value(u"label");
                if (!labelValue.isUndefined()) {
                    if (!labelValue.isString()) { return error("invalid_batch_label"); }
                    label = labelValue.toString();
                    if (label->size() > 128) { return error("invalid_batch_label"); }
                }

                // Keep all intermediate roots local. Only the net diff and
                // the final root can reach the subscription and history.
                next = m_root;
                for (qsizetype i = 0; i < edits.size(); ++i) {
                    failedIndex = i;
                    const auto member = edits[i].toObject();
                    if (member.size() != 2 || !member.contains(u"name") || !member.contains(u"payload")) {
                        return error("invalid_batch_member");
                    }
                    auto result = executeCommand(next, member, canonical);
                    if (result.error) { return error(result.error); }
                    if (const auto* timeline = std::get_if<schema::Root>(&next);
                        timeline && **timeline == *std::get<schema::Root>(result.root)) {
                        return error("edit_refused");
                    }
                    next = std::move(result.root);
                }
                failedIndex.reset();
                text = label && !label->isEmpty() ? *label : QStringLiteral("Edit group");
            } else if (op == u"undo") {
                if (m_undo.empty()) { return error("no_undo"); }
                next = m_undo.back().root;
                label = m_undo.back().label;
                text = m_undo.back().text;
            } else if (op == u"redo") {
                if (m_redo.empty()) { return error("no_redo"); }
                next = m_redo.back().root;
                label = m_redo.back().label;
                text = m_redo.back().text;
            } else {
                return error("unknown_operation");
            }
            const auto refused = op == u"split_clip" ? "split_refused" : "edit_refused";
            if (const auto* board = storyboard()) {
                event = board->deltaTo(std::get<Storyboard>(next));
            } else if (const auto* doc = script()) {
                event = doc->deltaTo(std::get<Script>(next));
            } else {
                event = documentDelta(*std::get<schema::Root>(m_root), *std::get<schema::Root>(next));
            }
            if (timeline() && !event.isEmpty()) {
                const auto domain = scope(request);
                if ((domain == Scope::Markers && (event.size() != 1 || !event.contains(u"markers"))) ||
                    (domain == Scope::Clips && event.contains(u"markers"))) {
                    return error("unexpected_change");
                }
            }
            if (event.isEmpty()) { return error(op == u"edit_batch" ? "batch_no_change" : refused); }
        } catch (const std::exception&) {
            return error("invalid_edit");
        }
        if (timeline() && !event.contains(u"removed")) {
            event.insert("removed", QJsonArray{});
            event.insert("inserted", QJsonArray{});
        }
        event.insert("type", "changed");
        event.insert("mutationId", id);
        event.insert("op", op);
        event.insert("baseRevision", m_revision);
        const auto expected = request.value(u"expectedRevision").toInteger();
        if (expected != m_revision) { event.insert("rebasedFrom", expected); }
        event.insert("revision", m_revision + 1);
        if (label) { event.insert("label", *label); }
        if (op == u"undo") {
            m_redo.push_back({m_root, std::move(label), std::move(text), {}});
            m_undo.pop_back();
        } else {
            m_undo.push_back({m_root, std::move(label), std::move(text), {}});
            if (m_undo.size() > 64) { m_undo.pop_front(); }
            if (op == u"redo") { m_redo.pop_back(); } else { m_redo.clear(); }
        }
        m_root = std::move(next);
        ++m_revision;
        m_recent.push_back({request, m_revision, {}});
        if (m_recent.size() > 128) { m_recent.pop_front(); }
        event.insert("history", history());
        return event;
    }

private:
    enum class Scope { Exclusive, Markers, Clips };

    static Scope scope(const QJsonObject& request) {
        const auto op = request.value(u"op").toString();
        if (op == u"split_clip") { return Scope::Clips; }
        if (op != u"edit" || request.value(u"format").toString() != u"canonical") {
            return Scope::Exclusive;
        }
        const auto name = request.value(u"name").toString();
        if (name == u"markers.add" || name == u"markers.update" || name == u"markers.remove") {
            return Scope::Markers;
        }
        if (name == u"splitClips" || name == u"moveClips" || name == u"trimClip") { return Scope::Clips; }
        return Scope::Exclusive;
    }

    bool acceptsBase(const QJsonObject& request, qint64 current) const {
        const auto expected = request.value(u"expectedRevision").toInteger(-1);
        if (expected == current) { return true; }
        if (!timeline() || !request.value(u"allowIndependent").toBool() ||
            expected < 0 || expected > current || current - expected > 128) { return false; }
        const auto domain = scope(request);
        if (domain == Scope::Exclusive) { return false; }
        for (auto it = m_recent.rbegin(); it != m_recent.rend() && it->revision > expected; ++it) {
            const auto prior = scope(it->request);
            if (prior == Scope::Exclusive || prior == domain) { return false; }
        }
        return true;
    }

    static QJsonObject render(const Root& root) {
        if (const auto* board = std::get_if<Storyboard>(&root)) { return board->snapshotDocument(); }
        if (const auto* doc = std::get_if<Script>(&root)) { return doc->snapshotDocument(); }
        return std::get<schema::Root>(root)->toJson(); // json-boundary: client snapshots and persisted history
    }

    bool timeline() const { return std::holds_alternative<schema::Root>(m_root); }
    const Script* script() const { return std::get_if<Script>(&m_root); }
    const Storyboard* storyboard() const { return std::get_if<Storyboard>(&m_root); }

    QJsonObject history() const {
        return {{"canUndo", !m_undo.empty()}, {"canRedo", !m_redo.empty()},
                {"undoText", m_undo.empty() ? QString{} : m_undo.back().text},
                {"redoText", m_redo.empty() ? QString{} : m_redo.back().text}};
    }

    struct CommandResult {
        Root root;
        const char* error = nullptr;
    };

    CommandResult executeCommand(const Root& before, const QJsonObject& request, bool canonical) const {
        const auto name = request.value(u"name").toString();
        if (const auto* board = std::get_if<Storyboard>(&before)) {
            if (!Storyboard::hasCommand(name)) { return {{}, "unknown_command"}; }
            const auto payload = request.value(u"payload");
            if (!payload.isObject()) { return {{}, "invalid_payload"}; }
            Storyboard::EditError editError = Storyboard::EditError::None;
            auto next = board->edit(name, payload.toObject(), request.value(u"mutationId").toString(), 0, &editError);
            if (editError == Storyboard::EditError::UnknownCommand) { return {{}, "unknown_command"}; }
            if (editError == Storyboard::EditError::InvalidPayload) { return {{}, "invalid_payload"}; }
            return next ? CommandResult{std::move(*next)} : CommandResult{{}, "edit_refused"};
        }
        if (const auto* doc = std::get_if<Script>(&before)) {
            for (const auto& item : Script::catalogue()) {
                if (name != QLatin1String(item.name)) { continue; }
                const auto payload = request.value(u"payload");
                if (!payload.isObject() || !Script::validPayload(item, payload.toObject())) {
                    return {{}, "invalid_payload"};
                }
                auto next = doc->edit(item, payload.toObject());
                return next ? CommandResult{std::move(*next)} : CommandResult{{}, "edit_refused"};
            }
            return {{}, "unknown_command"};
        }
        const auto* legacy = canonical ? nullptr : command::legacyHandler(name);
        const auto* contract = legacy ? nullptr : command::contractFor(name);
        if (!legacy && !contract) { return {{}, "unknown_command"}; }
        const auto payload = request.value(u"payload");
        if (!payload.isObject()) { return {{}, "invalid_payload"}; }
        const auto call = legacy && legacy->operation < command::Operation::KeyInput
            ? std::optional{command::NativeCall{legacy, payload.toObject()}}
            : command::canonicalCall(*(contract ? contract : command::contractFor(legacy->operation)), payload.toObject());
        if (!call) { return {{}, "invalid_payload"}; }
        if (!m_commands.contains(call->handler->name.toString())) { return {{}, "unknown_command"}; }
        auto next = execute(std::get<schema::Root>(before), *call->handler, call->payload);
        return next ? CommandResult{std::move(next)} : CommandResult{{}, "edit_refused"};
    }

    static schema::Root execute(const schema::Root& before, const command::Handler& handler, QJsonObject payload) {
        if (handler.targeting) {
            // These editor registrars accept explicit targeting state. Each
            // request defaults to all tracks targeted and sync-locked.
            for (const auto& key : {QStringLiteral("untargetedTrackIds"), QStringLiteral("syncLockOffTrackIds")}) {
                const auto ids = payload.value(key);
                if (ids.isUndefined()) { payload.insert(key, QJsonArray{}); }
                else if (!ids.isArray()) { return {}; }
            }
        }
        const auto edit = app::findEdit(handler.name.toString());
        if (!edit) { return {}; }
        const auto next = app::validatedEdit(before, edit(before, payload));
        if (!next) { return {}; }
        if ((next->clips.identity() != before->clips.identity() && !hasUniqueIds(next->clips)) ||
            (next->tracks.identity() != before->tracks.identity() && !hasUniqueIds(next->tracks)) ||
            (next->markers.identity() != before->markers.identity() && !hasUniqueIds(next->markers))) {
            return {};
        }
        return next;
    }

    struct HistoryEntry {
        Root root;
        std::optional<QString> label;
        QString text;
        mutable QByteArray checkpointJson;
    };

    // Retain the accepted revision for a retry, with the original wire request.
    struct Receipt {
        QJsonObject request;
        qint64 revision = 0;
        mutable QByteArray checkpointJson;
    };
    Root m_root;
    qint64 m_revision = 0;
    QSet<QString> m_commands;
    std::deque<HistoryEntry> m_undo;
    std::deque<HistoryEntry> m_redo;
    std::deque<Receipt> m_recent;
};

} // namespace nt::documentservice
