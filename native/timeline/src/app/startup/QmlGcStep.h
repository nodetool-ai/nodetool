#pragma once
// Process startup only, before the first QML engine exists.
//
// The QML garbage collector reads QV4_GC_TIMELIMIT when an engine creates its
// memory manager. Without a limit, a collection that an allocation starts runs to
// the end in one frame, about 5 ms with the stress document's heap. A 2 ms limit
// splits the collection into steps, so no frame of a scroll or a drag holds a
// whole collection. A value that the user already set stays.
#include <QByteArray>
#include <QtGlobal>

namespace nt::app {

inline constexpr int kQmlGcStepMs = 2;

inline void limitQmlGcStep() {
    if (!qEnvironmentVariableIsSet("QV4_GC_TIMELIMIT")) {
        qputenv("QV4_GC_TIMELIMIT", QByteArray::number(kQmlGcStepMs));
    }
}

}  // namespace nt::app
