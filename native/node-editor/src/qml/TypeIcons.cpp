#include "TypeIcons.h"

#include "graph/IconPaths.h"
#include "graph/TypeStyle.h"

namespace nodetool::node_editor::qml {

TypeIcons::TypeIcons(QObject *parent) : QObject(parent) {}

TypeIcons::~TypeIcons() = default;

QString TypeIcons::path(const QString &name) const { return nodetool::iconPath(name); }

QColor TypeIcons::color(const QString &type) const { return nodetool::typeColor(type); }

QString TypeIcons::icon(const QString &type) const { return nodetool::typeIcon(type); }

}  // namespace nodetool::node_editor::qml
