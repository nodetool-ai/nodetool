#include "TransitionEdits.h"
#include "app/EditRegistry.h"
namespace {
const bool set = nt::app::registerEdit("setClipTransition", nt::edit::transitions::setClipTransitionTyped);
const bool duration = nt::app::registerEdit("setTransitionDuration", nt::edit::transitions::setTransitionDurationTyped);
const bool remove = nt::app::registerEdit("removeTransition", nt::edit::transitions::removeTransitionTyped);
}
