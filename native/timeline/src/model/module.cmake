nt_sources(core
    src/model/ChangeSet.h
    src/model/DocumentDiff.h
    src/model/DocumentDiff.cpp
    src/model/DocumentEdit.h
    src/model/DocumentEdit.cpp
    src/model/DocumentIndex.h
    src/model/DocumentIndex.cpp
)

nt_sources(qml
    src/model/TimelineModel.h
    src/model/TimelineModel.cpp
    src/model/TrackListModel.h
    src/model/TrackListModel.cpp
    src/model/TrackWindowModel.h
    src/model/TrackWindowModel.cpp
    src/model/LaneClipModel.h
    src/model/LaneClipModel.cpp
)

function(nt_model_tests)
    # typed-document.md step 3.4: the reads of `raw` only fall.
    add_test(NAME raw_reads_ratchet COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/ratchets/raw-reads.mjs)
    add_test(NAME json_calls_ratchet COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/ratchets/json-calls.mjs)
    # Rule 7: a JSON view of the typed document needs a `json-boundary` comment.
    add_test(NAME json_views_ratchet COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/ratchets/json-views.mjs)
    # The typed edits hold no JSON conversion: the count only falls, to 0.
    add_test(NAME edit_json_ratchet COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/ratchets/edit-json.mjs)
    # P1 Qt/QML serialization and transport target boundary ratchets.
    add_test(NAME qml_boundaries_ratchet COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/ratchets/qml-boundaries.mjs)
    add_test(NAME transport_targets_ratchet COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/ratchets/transport-targets.mjs)
    add_test(NAME boundary_ratchets_self_test COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/ratchets/test-boundaries.mjs)
    nt_qt_test(tst_timelinejson LIBS timeline_core timeline_decode Qt6::Test
        DEFINES NT_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/fixtures")

    nt_qt_test(tst_timeline_codegen
        SOURCES tests/tst_timeline_codegen.cpp
        INCLUDES src
        LIBS nodetool_timeline_scene Qt6::Core Qt6::Test
        DEFINES NT_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/fixtures"
            NT_EFFECTS_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/src/preview/effects/fixtures")

    nt_qt_test(tst_document_diff
        SOURCES tests/tst_document_diff.cpp
        INCLUDES src tests
        LIBS timeline_core Qt6::Core Qt6::Test)

    nt_qt_test(tst_document_edit
        SOURCES tests/tst_document_edit.cpp
        INCLUDES src tests
        LIBS timeline_core Qt6::Core Qt6::Test)

    # The flex layout port's pure parts against the TypeScript values (scene/FlexLayout.h).
    # It links TimelineModel to check that every edit makes a new revision.
    qt_add_executable(tst_flexlayout tests/tst_flexlayout.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_flexlayout PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_flexlayout PRIVATE ${NT_WARNINGS})
    target_link_libraries(tst_flexlayout PRIVATE timeline_audio timeline_core Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_flexlayout COMMAND tst_flexlayout)

    add_test(NAME tst_perf3_js COMMAND node "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_perf3.mjs")

    # Change notification costs of TimelineModel edits.
    qt_add_executable(tst_timelinemodel tests/tst_timelinemodel.cpp
        src/midi/PianoRollController.h src/midi/PianoRollController.cpp src/midi/MidiNoteRegistrations.cpp
        src/music/MusicPanelModel.h src/music/MusicPanelModel.cpp
        src/music/MusicSelection.h src/music/MusicSelection.cpp
        src/music/MusicEdits.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_timelinemodel PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_timelinemodel PRIVATE ${NT_WARNINGS})
    target_include_directories(tst_timelinemodel PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../vst-host/source")
    target_link_libraries(tst_timelinemodel PRIVATE timeline_core timeline_audio Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_timelinemodel COMMAND tst_timelinemodel)
endfunction()
nt_tests(nt_model_tests)
