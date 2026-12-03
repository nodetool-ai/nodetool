#pragma once

#include <nodetool/core/result.h>

namespace nodetool::host {

using nodetool::Bytes;
using nodetool::Completion;
using nodetool::Errc;
using nodetool::Error;
using nodetool::Op;
using nodetool::Priority;
using nodetool::Receiver;
using nodetool::Result;
using nodetool::Subscription;
using nodetool::Task;
using nodetool::ThreadRole;
using nodetool::setThreadRole;

namespace detail {
using nodetool::detail::OpState;
using nodetool::detail::TaskState;
using nodetool::detail::cancelled;
using nodetool::detail::threadRole;
} // namespace detail

} // namespace nodetool::host
