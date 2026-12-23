#pragma once

#include "app/EditRegistry.h"
#include "documentservice/CommandCatalogue.h"
#include "documentservice/Delta.h"
#include "documentservice/Script.h"
#include "documentservice/Storyboard.h"

#include <QJsonArray>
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

    static std::optional<Session> recover(QStringView kind, const QJsonObject& checkpoint) {
        auto root = parse(kind, checkpoint.value(u"document").toObject());
        const auto revision = checkpoint.value(u"revision").toInteger(-1);
        if (!root || revision < 0 || revision == std::numeric_limits<qint64>::max()) { return {}; }

        Session restored(std::move(*root));
        restored.m_revision = revision;
        const auto decodeHistory = [&](const QJsonValue& value, auto& entries) {
            if (!value.isArray() || value.toArray().size() > 64) { return false; }
            for (const auto row : value.toArray()) {
                const auto item = row.toObject();
                auto previous = parse(kind, item.value(u"document").toObject());
                const auto text = item.value(u"text");
                const auto label = item.value(u"label");
                if (!previous || !text.isString() || (!label.isUndefined() && !label.isString())) {
                    return false;
                }
                entries.push_back({std::move(*previous), label.isString() ? std::optional{label.toString()} : std::nullopt,
                                   text.toString()});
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
            if (id.isEmpty() || id.size() > 128 || ids.contains(id) ||
                item.value(u"revision").toInteger(-1) != ++sequence ||
                !restored.acceptsBase(request, sequence - 1)) { return {}; }
            ids.insert(id);
            restored.m_recent.push_back({request, sequence});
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
            m_redo.push_back({m_root, std::move(label), std::move(text)});
            m_undo.pop_back();
        } else {
            m_undo.push_back({m_root, std::move(label), std::move(text)});
            if (m_undo.size() > 64) { m_undo.pop_front(); }
            if (op == u"redo") { m_redo.pop_back(); } else { m_redo.clear(); }
        }
        m_root = std::move(next);
        ++m_revision;
        m_recent.push_back({request, m_revision});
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
            if (name != u"moveShot") { return {{}, "unknown_command"}; }
            const auto payload = request.value(u"payload").toObject();
            if (!Storyboard::validMove(payload)) { return {{}, "invalid_payload"}; }
            auto next = board->move(payload);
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
    };

    // Retain the accepted revision for a retry, with the original wire request.
    struct Receipt {
        QJsonObject request;
        qint64 revision;
    };
    Root m_root;
    qint64 m_revision = 0;
    QSet<QString> m_commands;
    std::deque<HistoryEntry> m_undo;
    std::deque<HistoryEntry> m_redo;
    std::deque<Receipt> m_recent;
};

} // namespace nt::documentservice
