#pragma once
#include <QObject>
#include <QtQml/qqmlregistration.h>

#include "MediaSource.h"
#include "OutputValues.h"

// The types from nodetool_output_values that the NodeTool.OutputViews
// components take. They live outside the QML module, so a host can link them
// without Qt Quick.
namespace nodetool::outputviews::qml {

struct MediaSourceForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::MediaSource)
    QML_NAMED_ELEMENT(MediaSource)
    QML_UNCREATABLE("A MediaSource comes from its host.")
};

// The rich run output values that the output components take.
struct OutputLocatorForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::OutputLocator)
    QML_VALUE_TYPE(outputLocator)
};

struct OutputModel3DForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::OutputModel3D)
    QML_VALUE_TYPE(outputModel3D)
};

struct OutputDocumentForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::OutputDocument)
    QML_VALUE_TYPE(outputDocument)
};

struct OutputSketchForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::OutputSketch)
    QML_VALUE_TYPE(outputSketch)
};

struct OutputTimelineClipForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::OutputTimelineClip)
    QML_VALUE_TYPE(outputTimelineClip)
};

struct OutputTimelineTrackForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::OutputTimelineTrack)
    QML_VALUE_TYPE(outputTimelineTrack)
};

struct OutputTimelineForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::OutputTimeline)
    QML_VALUE_TYPE(outputTimeline)
};

struct OutputChartForeign {
    Q_GADGET
    QML_FOREIGN(nodetool::outputviews::OutputChart)
    QML_VALUE_TYPE(outputChart)
};

}  // namespace nodetool::outputviews::qml
