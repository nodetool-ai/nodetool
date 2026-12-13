nt_qml_sources(src/server/history/TimelineVersions.h src/server/history/TimelineVersions.cpp
    src/server/NamedRowsModel.h src/server/NamedRowsModel.cpp)

function(nt_timeline_history_tests)
    qt_add_executable(tst_timelineversions src/server/history/tst_timelineversions.cpp
        src/server/history/TimelineVersions.h src/server/history/TimelineVersions.cpp
        src/server/NamedRowsModel.h src/server/NamedRowsModel.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_timelineversions PROPERTIES MACOSX_BUNDLE FALSE)
    target_include_directories(tst_timelineversions PRIVATE tests)
    target_link_libraries(tst_timelineversions PRIVATE timeline_audio timeline_server timeline_core Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_timelineversions COMMAND tst_timelineversions)
    set_tests_properties(tst_timelineversions PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_timeline_history_tests)
