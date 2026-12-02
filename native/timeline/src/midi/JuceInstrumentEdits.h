#pragma once
#include <QJsonObject>
#include <QStringList>

namespace nt::midi {
// UI/control thread only. Each call owns an isolated, non-rendering processor.
[[nodiscard]] QStringList juceDeviceIds();
[[nodiscard]] QJsonObject juceInstrumentQuery(const QString& command, const QJsonObject& doc, const QJsonObject& payload);
// Empty means valid. Used before the shared undoable edit path.
[[nodiscard]] QString validateJuceInstrumentEdit(const QString& command, const QJsonObject& doc, const QJsonObject& payload);
void registerJuceInstrumentEdits();
}
