#pragma once

#include <nodetool/core/detail/thread_role.h>
#include <QScopeGuard>

namespace nt {
inline auto scopedThreadRole(nodetool::ThreadRole role) {
    const auto previous = nodetool::detail::threadRole();
    nodetool::setThreadRole(role);
    return qScopeGuard([previous] { nodetool::setThreadRole(previous); });
}
} // namespace nt
