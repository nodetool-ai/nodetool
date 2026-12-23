# Only link document operations that can run in a QCoreApplication.
# The editor and the service compile the same registrars including overrides.
set(NT_DOCUMENT_REGISTRARS
    app/BuiltinEdits.cpp
    aiassist/TranscriptServiceRegistration.cpp
    edit/AutomationRecordRegistrations.cpp
    edit/groups/GroupRegistrations.cpp
    edit/registry/RippleRegistrations.cpp
    edit/targeting/TargetingEditRegistrations.cpp
    edit/tracks/TrackEditRegistrations.cpp
    edit/transitions/TransitionRegistrations.cpp
    edit/clipboard/ClipboardRegistrations.cpp
    edit/keyframes/KeyframeEdits.cpp
    midi/MidiNoteRegistrations.cpp
    edit/framehold/FrameHoldRegistrations.cpp
    markers/MarkerEditRegistrations.cpp)
list(TRANSFORM NT_DOCUMENT_REGISTRARS PREPEND "${CMAKE_CURRENT_LIST_DIR}/../")
