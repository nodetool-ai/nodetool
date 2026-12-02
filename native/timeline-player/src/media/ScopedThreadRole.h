#pragma once

#include <nodetool/host/detail/thread_role.h>
#include <QScopeGuard>

namespace nt {
inline auto scopedThreadRole(nodetool::host::ThreadRole role) {
    const auto previous = nodetool::host::detail::threadRole();
    nodetool::host::setThreadRole(role);
    return qScopeGuard([previous] { nodetool::host::setThreadRole(previous); });
}
} // namespace nt
