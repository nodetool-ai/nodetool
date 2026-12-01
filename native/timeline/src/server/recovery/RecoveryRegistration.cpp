#include "app/EditRegistry.h"
#include "edit/StructureEdits.h"
#include "server/AutosaveController.h"

namespace {
using nt::schema::Document;

// The sequence row of a document: the fields that documentForSave strips. A restore keeps them.
void keepSequenceRow(Document& next, const Document& current) {
    next.editCold([&current](auto& cold) {
        const auto& old = current.cold();
        cold.id = old.id;
        cold.projectId = old.projectId;
        cold.workflowId = old.workflowId;
        cold.name = old.name;
        cold.fps = old.fps;
        cold.width = old.width;
        cold.height = old.height;
        cold.durationMs = old.durationMs;
        cold.createdAt = old.createdAt;
        cold.updatedAt = old.updatedAt;
        cold.schemaVersion = old.schemaVersion;
    });
    for (const auto field : {Document::Field::Id, Document::Field::ProjectId, Document::Field::Name, Document::Field::Fps,
                             Document::Field::Width, Document::Field::Height, Document::Field::DurationMs,
                             Document::Field::CreatedAt, Document::Field::UpdatedAt}) {
        next.setOmitted(field, !current.has(field));
    }
    for (const char* key : {"id", "projectId", "workflowId", "name", "fps", "width", "height", "durationMs",
                            "createdAt", "updatedAt", "schemaVersion"}) {
        const QString name = QLatin1String(key);
        nt::schema::dropExtrasKey(next.extras, name);
        if (current.extras.contains(name)) { next.extras.insert(name, current.extras.value(name)); }
    }
}

const bool registered = nt::app::registerEdit(QStringLiteral("restoreDocument"),
    [](const nt::schema::Root& root, const QJsonObject& payload) -> nt::app::EditResult {
        if (!root || !payload.value("document").isObject()) {
            return {};
        }
        // The payload is the recovered file: a JSON boundary.
        const auto recovered = nt::server::documentForSave(payload.value("document").toObject());
        if (!recovered.value("clips").isArray() || !recovered.value("tracks").isArray()) {
            return {};
        }
        // Replace content, including unknown fields and absent optional
        // fields, while keeping this load's identity, settings and save base.
        Document next = nt::app::parseAndNormalizeDocument(recovered);
        keepSequenceRow(next, *root);
        nt::edit::structural::keepEqualClipBoxes(next, *root);
        if (next == *root) { return {}; }
        return {std::make_shared<const Document>(std::move(next)), {}};
    });
} // namespace
