#pragma once
#include <QString>

namespace nodetool::game {

// Maps a game entity reference to the opaque log-panel target and back.
// targetId is "<length of sceneId>:<sceneId><entityId>", or empty when both
// are empty. The length prefix keeps the codec injective for any ids.
// targetLabel is the entity name, or the entity id when the name is empty.
// Scene-only entries keep the scene in targetId and have no label, so the
// panel shows no jump button for them. The raw entity name goes to the
// panel as targetName.
// Thread affinity: stateless, any thread.
struct ConsoleTarget {
  QString sceneId;
  QString entityId;

  static QString encodeId(const QString &sceneId, const QString &entityId) {
    if (sceneId.isEmpty() && entityId.isEmpty()) {
      return {};
    }
    return QString::number(sceneId.size()) + QLatin1Char(':') + sceneId + entityId;
  }

  static QString label(const QString &entityId, const QString &entityName) {
    if (entityId.isEmpty()) {
      return {};
    }
    return entityName.isEmpty() ? entityId : entityName;
  }

  static ConsoleTarget decode(const QString &targetId) {
    const qsizetype colon = targetId.indexOf(QLatin1Char(':'));
    if (colon <= 0) {
      return {};
    }
    bool ok = false;
    const qsizetype sceneLength = targetId.left(colon).toLongLong(&ok);
    const qsizetype rest = targetId.size() - colon - 1;
    if (!ok || sceneLength < 0 || sceneLength > rest) {
      return {};
    }
    return {targetId.mid(colon + 1, sceneLength), targetId.mid(colon + 1 + sceneLength)};
  }
};

} // namespace nodetool::game
