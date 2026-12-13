nt_qml_sources(src/server/code/TimelineCode.h src/server/code/TimelineCode.cpp)

function(nt_timeline_code_tests)
    qt_add_executable(tst_timelinecode src/server/code/tst_timelinecode.cpp
        src/server/code/TimelineCode.h src/server/code/TimelineCode.cpp
        src/server/NamedRowsModel.h src/server/NamedRowsModel.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_timelinecode PROPERTIES MACOSX_BUNDLE FALSE)
    target_include_directories(tst_timelinecode PRIVATE tests)
    target_link_libraries(tst_timelinecode PRIVATE timeline_audio timeline_server timeline_core Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_timelinecode COMMAND tst_timelinecode)
    set_tests_properties(tst_timelinecode PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_timeline_code_tests)
