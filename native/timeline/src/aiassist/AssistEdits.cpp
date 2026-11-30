#include "aiassist/AssistDocument.h"
#include "app/EditRegistry.h"
#include "aiassist/LinkedWorkflow.h"
#include "aiassist/StoryboardAssembly.h"
#include "aiassist/StoryEdits.h"
#include "aiassist/TranscriptBeats.h"
#include "edit/clipboard/RawDocument.h"
#include <QSet>
namespace {
const bool beatAddRegistered = nt::app::registerEdit("assist.addBeat", nt::aiassist::typed::addBeat);
const bool beatTextRegistered = nt::app::registerEdit("assist.setBeatText", nt::aiassist::typed::setBeatText);
const bool beatDeleteRegistered = nt::app::registerEdit("assist.deleteBeat", nt::aiassist::typed::deleteBeat);
const bool beatReorderRegistered = nt::app::registerEdit("assist.reorderBeats", nt::aiassist::typed::reorderBeats);
const bool assemblyRegistered = nt::app::registerEdit("assist.assembleStoryboard", nt::aiassist::typed::assembleStoryboard);
const bool scriptRegistered = nt::app::registerEdit("assist.reconcileScript", nt::aiassist::typed::reconcileScript);
const bool shotRegistered = nt::app::registerEdit("assist.syncStoryboardShot", nt::aiassist::typed::syncStoryboardShot);
const bool deleteRegistered = nt::app::registerEdit("assist.deleteTranscriptRange", nt::aiassist::typed::deleteTranscriptRange);
const bool fillerRegistered = nt::app::registerEdit("assist.removeFillers", nt::aiassist::typed::removeFillers);
const bool registered = nt::app::registerEdit("assist.correctTranscript", nt::aiassist::typed::correctTranscript);
}
