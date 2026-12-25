#include "documentservice/ApplyDelta.h"

namespace nt::documentservice {

schema::Root applyTimelineDelta(const schema::Root& before, const QJsonObject& delta) {
    return applyDocumentDelta(before, delta);
}

} // namespace nt::documentservice
