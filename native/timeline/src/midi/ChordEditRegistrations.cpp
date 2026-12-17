#include "app/EditRegistry.h"
#include "midi/ChordEdits.h"

namespace {
const bool chordEdits = [] {
    nt::app::registerEdit("chords.place", nt::midi::placeChordEdit);
    nt::app::registerEdit("chords.update", nt::midi::updateChordEdit);
    nt::app::registerEdit("chords.remove", nt::midi::removeChordsEdit);
    nt::app::registerEdit("chords.fillProgression", nt::midi::fillProgressionEdit);
    nt::app::registerEdit("chords.transpose", nt::midi::transposeChordsEdit);
    nt::app::registerEdit("chords.detect", nt::midi::detectChordsEdit);
    nt::app::registerEdit("chords.fitNotes", nt::midi::fitNotesToChordsEdit);
    nt::app::registerEdit("harmony.set", nt::midi::setClipHarmonyEdit);
    nt::app::registerEdit("harmony.loadComp", nt::midi::loadCompEdit);
    nt::app::registerEdit("harmony.addChordTrack", nt::midi::addChordTrackEdit);
    return true;
}();
}
