#pragma once

#include "ScriptAuthoring.h"

#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QSet>

#include <array>
#include <limits>
#include <optional>
#include <utility>

namespace nt::documentservice {

class Script {
public:
    using Edit = QJsonObject (*)(QJsonObject, const QJsonObject&);

    struct Command {
        const char* name;
        Edit edit;
        const char* description;
        // A trailing '?' makes a field optional. Types are checked at the wire boundary.
        std::initializer_list<const char*> fields;
    };

    static const auto& catalogue() {
        static const std::array<Command, 14> commands{{
            {"addScriptLine", script::addScriptLine, "Append an empty line", {"lineId?", "newSectionId?"}},
            {"patchScriptLineText", script::patchScriptLineText, "Set a line's text", {"lineId", "text"}},
            {"removeEmptyScriptLine", script::removeEmptyScriptLine, "Remove an empty line", {"lineId"}},
            {"removeScriptLine", script::removeScriptLine, "Remove a line", {"lineId"}},
            {"insertScriptLine", script::insertScriptLine, "Insert at a zero-based section index or above or below an anchor",
             {"sectionId?", "index?", "anchorLineId?", "placement?", "lineId?", "speakerId?"}},
            {"duplicateScriptLine", script::duplicateScriptLine, "Copy a line below itself", {"lineId", "newLineId?"}},
            {"splitScriptLine", script::splitScriptLine, "Replace a line with two parts", {"lineId", "before", "after", "newLineId?"}},
            {"moveScriptLine", script::moveScriptLine, "Move before a line or append with null", {"lineId", "targetSectionId", "beforeLineId"}},
            {"stepScriptLine", script::stepScriptLine, "Move one position in direction -1 or 1", {"lineId", "delta"}},
            {"addScriptSection", script::addScriptSection, "Add a section, optionally with an empty line", {"sectionId?", "title?", "afterSectionId?", "lineId?"}},
            {"setScriptSectionTitle", script::setScriptSectionTitle, "Set the section title", {"sectionId", "title"}},
            {"removeScriptSection", script::removeScriptSection, "Remove a section and its lines", {"sectionId"}},
            {"addScriptSpeaker", script::addScriptSpeaker, "Add a speaker, optionally assigning it to a line", {"speakerId?", "name", "lineId?"}},
            {"removeScriptSpeaker", script::removeScriptSpeaker, "Remove a speaker and clear its line assignments", {"speakerId"}},
        }};
        return commands;
    }

    static std::optional<Script> parse(const QJsonObject& json) {
        const bool wrapped = !json.value(u"sections").isArray();
        const auto document = wrapped ? json.value(u"document").toObject() : json;
        const auto sections = document.value(u"sections");
        const auto cast = document.value(u"cast");
        if (!sections.isArray() || (!cast.isUndefined() && !cast.isArray())) { return {}; }

        QSet<QString> sectionIds, lineIds, speakerIds;
        for (const auto& value : sections.toArray()) {
            const auto section = value.toObject();
            const auto lines = section.value(u"lines");
            if (!addId(sectionIds, section) || !lines.isArray()) { return {}; }
            for (const auto& line : lines.toArray()) {
                if (!addId(lineIds, line.toObject())) { return {}; }
            }
        }
        for (const auto& speaker : cast.toArray()) {
            if (!addId(speakerIds, speaker.toObject())) { return {}; }
        }
        return Script(wrapped ? json : QJsonObject{{"document", json}}, wrapped);
    }

    QJsonObject snapshotDocument() const { return m_wrapped ? m_resource : document(); }

    static QJsonObject commands(qint64 revision) {
        QJsonArray names;
        QJsonObject contracts;
        for (const auto& item : catalogue()) {
            const auto name = QLatin1String(item.name);
            names.append(QString(name));
            QJsonArray fields;
            QJsonArray required;
            for (const auto* spec : item.fields) {
                auto key = QString::fromLatin1(spec);
                if (key.endsWith(u'?')) { key.chop(1); } else { required.append(key); }
                fields.append(key);
            }
            contracts.insert(name, QJsonObject{{"payload", QLatin1String(item.description)}, {"fields", fields},
                                               {"required", required}, {"legacyNames", QJsonArray{QString(name)}}});
        }
        return {{"type", "commands"}, {"kind", "script"}, {"revision", revision},
                {"commands", names}, {"canonicalCommands", names}, {"legacyCommands", names},
                {"contracts", contracts}, {"legacyAliases", QJsonObject{}}};
    }

    static bool validPayload(const Command& command, const QJsonObject& payload) {
        qsizetype matched = 0;
        for (const auto* spec : command.fields) {
            auto field = QLatin1String(spec);
            const bool optional = field.endsWith('?');
            if (optional) { field = field.chopped(1); }
            const auto value = payload.value(field);
            if (optional && value.isUndefined()) { continue; }
            if (!validField(field, value)) { return false; }
            ++matched;
        }
        if (matched != payload.size()) { return false; }
        if (QLatin1String(command.name) == u"insertScriptLine") {
            if (payload.contains(u"anchorLineId")) {
                return payload.contains(u"placement") && !payload.contains(u"sectionId") && !payload.contains(u"index");
            }
            return payload.contains(u"sectionId") && payload.contains(u"index") && !payload.contains(u"placement");
        }
        return true;
    }

    std::optional<Script> edit(const Command& command, const QJsonObject& payload) const {
        auto after = command.edit(m_resource, payload);
        if (after == m_resource) { return {}; }
        return Script(std::move(after), m_wrapped);
    }

    QJsonObject deltaTo(const Script& after) const {
        if (m_resource == after.m_resource) { return {}; }
        const auto oldDocument = document();
        const auto newDocument = after.document();
        const auto before = indexSections(oldDocument.value(u"sections").toArray());
        const auto next = indexSections(newDocument.value(u"sections").toArray());
        const auto oldCast = oldDocument.value(u"cast");
        const auto newCast = newDocument.value(u"cast");

        QJsonObject event;
        auto sections = rowDelta(before.sections, next.sections, true);
        auto lines = rowDelta(before.lines, next.lines, false);
        auto cast = rowDelta(indexRows(oldCast.toArray()), indexRows(newCast.toArray()), true);
        if (oldCast.isUndefined() != newCast.isUndefined()) { cast.insert("present", !newCast.isUndefined()); }
        QJsonArray lineOrder;
        for (const auto& value : next.sections.ids) {
            const auto id = value.toString();
            const auto ids = next.lineOrder.value(id);
            if (!before.lineOrder.contains(id) || before.lineOrder.value(id) != ids) {
                lineOrder.append(QJsonObject{{"sectionId", id}, {"ids", ids}});
            }
        }
        if (!sections.isEmpty()) { event.insert("sections", sections); }
        if (!lines.isEmpty()) { event.insert("lines", lines); }
        if (!cast.isEmpty()) { event.insert("cast", cast); }
        if (!lineOrder.isEmpty()) { event.insert("lineOrder", lineOrder); }
        if (!event.isEmpty()) { event.insert("kind", "script"); }
        return event;
    }

private:
    struct Rows {
        QJsonArray ids;
        QHash<QString, QJsonObject> byId;

        void add(QJsonObject row) {
            const auto id = row.take("id").toString();
            ids.append(id);
            byId.insert(id, std::move(row));
        }
    };

    struct Sections {
        Rows sections;
        Rows lines;
        QHash<QString, QJsonArray> lineOrder;
    };

    static bool addId(QSet<QString>& ids, const QJsonObject& row) {
        const auto id = row.value(u"id").toString();
        if (id.trimmed().isEmpty() || ids.contains(id)) { return false; }
        ids.insert(id);
        return true;
    }

    static bool validField(QLatin1String field, const QJsonValue& value) {
        if (field == "placement") { return value == "above" || value == "below"; }
        if (field == "delta") { return value.toInteger() == -1 || value.toInteger() == 1; }
        if (field == "index") {
            const auto index = value.toInteger(-1);
            return index >= 0 && index <= std::numeric_limits<int>::max();
        }
        if (field == "beforeLineId" && value.isNull()) { return true; }
        return value.isString() && (!field.endsWith(u"Id") || !value.toString().trimmed().isEmpty());
    }

    static Rows indexRows(const QJsonArray& values) {
        Rows rows;
        for (const auto& value : values) { rows.add(value.toObject()); }
        return rows;
    }

    static Sections indexSections(const QJsonArray& sections) {
        Sections index;
        for (const auto& value : sections) {
            auto section = value.toObject();
            const auto id = section.value(u"id").toString();
            const auto lines = section.take("lines").toArray();
            QJsonArray ids;
            for (const auto& item : lines) {
                auto line = item.toObject();
                ids.append(line.value(u"id"));
                index.lines.add(std::move(line));
            }
            index.lineOrder.insert(id, ids);
            index.sections.add(std::move(section));
        }
        return index;
    }

    static QJsonObject rowDelta(const Rows& before, const Rows& next, bool ordered) {
        QJsonArray removed;
        for (const auto& id : before.ids) {
            if (!next.byId.contains(id.toString())) { removed.append(id); }
        }
        QJsonArray fields;
        for (const auto& value : next.ids) {
            const auto id = value.toString();
            const auto row = next.byId.value(id);
            const auto previous = before.byId.constFind(id);
            QJsonObject set;
            QJsonArray unset;
            if (previous == before.byId.cend()) {
                set = row;
            } else {
                if (*previous == row) { continue; }
                for (auto it = row.constBegin(); it != row.constEnd(); ++it) {
                    if (previous->value(it.key()) != it.value()) { set.insert(it.key(), it.value()); }
                }
                for (auto it = previous->constBegin(); it != previous->constEnd(); ++it) {
                    if (!row.contains(it.key())) { unset.append(it.key()); }
                }
            }
            fields.append(QJsonObject{{"id", id}, {"set", set}, {"unset", unset}});
        }
        QJsonObject delta;
        if (!removed.isEmpty()) { delta.insert("removed", removed); }
        if (!fields.isEmpty()) { delta.insert("fields", fields); }
        if (ordered && before.ids != next.ids) { delta.insert("order", next.ids); }
        return delta;
    }

    Script(QJsonObject resource, bool wrapped) : m_resource(std::move(resource)), m_wrapped(wrapped) {}

    QJsonObject document() const { return m_resource.value(u"document").toObject(); }

    QJsonObject m_resource;
    bool m_wrapped;
};

} // namespace nt::documentservice
