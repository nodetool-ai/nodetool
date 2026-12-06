#pragma once
// Opens an EditorHost on a test's loopback server, for wire tests of the
// controllers that read only through the host.
#include "../../src/host/EditorHost.h"

#include <QUrl>

#include <memory>

namespace nodetool::node_editor::testhost {
inline std::shared_ptr<EditorHost> openHost(const QUrl &url, const QString &token = {}, const QString &userId = QStringLiteral("1")) {
    auto opened = EditorHost::open({url, token, userId});
    return opened ? std::move(opened).value() : nullptr;
}
} // namespace nodetool::node_editor::testhost
