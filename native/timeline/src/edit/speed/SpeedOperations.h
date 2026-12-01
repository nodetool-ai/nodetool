#pragma once
#include "model/DocumentEdit.h"
#include <QJsonObject>

namespace nt::speed {
QJsonObject setClipSpeed(QJsonObject raw, const QJsonObject& payload);
QJsonObject retimeClipSpeed(QJsonObject raw, const QJsonObject& payload);
nt::app::EditResult setClipTimeRemap(const nt::schema::Root& root, const QJsonObject& payload);
} // namespace nt::speed
