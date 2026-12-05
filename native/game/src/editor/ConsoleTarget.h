#pragma once
#include <QString>

namespace nodetool::game {

// Maps a game entity reference to the opaque log-panel target and back.
// targetId is "<sceneId>\x1f<entityId>", or empty when both are empty.
// targetLabel is the entity name, or the entity id when the name is empty.
// Scene-only entries keep the scene in targetId and have no label, so the
// panel shows no jump button for them.
struct ConsoleTarget {
  QString sceneId;
  QString entityId;

  static constexpr QChar kSeparator = QChar(0x1f);

  static QString encodeId(const QString &sceneId, const QString &entityId) {
    if (sceneId.isEmpty() && entityId.isEmpty()) {
      return {};
    }
    return sceneId + kSeparator + entityId;
  }

  static QString label(const QString &entityId, const QString &entityName) {
    if (entityId.isEmpty()) {
      return {};
    }
    return entityName.isEmpty() ? entityId : entityName;
  }

  static ConsoleTarget decode(const QString &targetId) {
    const qsizetype sep = targetId.indexOf(kSeparator);
    if (sep < 0) {
      return {};
    }
    return {targetId.left(sep), targetId.mid(sep + 1)};
  }
};

} // namespace nodetool::game
