#pragma once

#include "model/DocumentEdit.h"

namespace nt::edit::structural {

app::EditResult splitSelectedAtPlayhead(const schema::Root& root, const QJsonObject& payload);

}  // namespace nt::edit::structural
