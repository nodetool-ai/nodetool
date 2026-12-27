#include "aiassist/StoryEdits.h"
#include "app/EditRegistry.h"

namespace {
const bool registered = nt::app::registerEdit("assist.applyTranscription", nt::aiassist::typed::applyTranscription);
} // namespace
