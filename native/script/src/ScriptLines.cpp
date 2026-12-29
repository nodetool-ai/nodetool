#include "ScriptLines.h"
#include "ScriptAuthoring.h"
#include "StoryWorkspace.h"
#include <QHash>
#include <utility>

QVariantList ScriptLines::rows(StoryWorkspace* workspace) const {
    return workspace ? nt::script::scriptPanelRows(workspace->activeResourceJson()).toVariantList() : QVariantList{};
}

bool ScriptLines::setLineTexts(StoryWorkspace* workspace, const QStringList& lineIds, const QStringList& texts) const {
    if (!workspace || lineIds.isEmpty() || lineIds.size() != texts.size()) { return false; }
    auto script = workspace->activeResourceJson();
    QHash<QString, QString> pending;
    for (qsizetype i = 0; i < lineIds.size(); ++i) {
        pending.insert(lineIds.at(i), texts.at(i));
        script = nt::script::patchScriptLineText(std::move(script), {{"lineId", lineIds.at(i)}, {"text", texts.at(i)}});
    }
    // The authoring API returns the original script for a missing line as
    // well as for a no-op. Keep the whole draft if a line disappeared.
    for (const auto& section : script.value("document").toObject().value("sections").toArray()) {
        for (const auto& entry : section.toObject().value("lines").toArray()) {
            const auto line = entry.toObject();
            const auto it = pending.constFind(line.value("id").toString());
            if (it != pending.cend() && line.value("text") == it.value()) { pending.erase(it); }
        }
    }
    return pending.isEmpty() && workspace->replaceResource(script);
}

bool ScriptLines::addLine(StoryWorkspace* workspace) const {
    return workspace && workspace->replaceResource(nt::script::addScriptLine(workspace->activeResourceJson()));
}
