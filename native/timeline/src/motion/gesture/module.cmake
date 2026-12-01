nt_sources(core src/motion/gesture/ClipDelta.h src/motion/gesture/ClipDelta.cpp)
function(nt_clip_delta_tests)
    qt_add_executable(tst_clipdelta src/motion/gesture/tst_clipdelta.cpp)
    target_compile_options(tst_clipdelta PRIVATE ${NT_WARNINGS})
    target_link_libraries(tst_clipdelta PRIVATE timeline_core Qt6::Test)
    add_test(NAME tst_clipdelta COMMAND tst_clipdelta)
endfunction()
nt_tests(nt_clip_delta_tests)
function(nt_preview_model_tests)
    qt_add_executable(tst_previewmodel src/motion/gesture/tst_previewmodel.cpp src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.cpp src/app/startup/LocalDocumentSaver.cpp)
    target_compile_options(tst_previewmodel PRIVATE ${NT_WARNINGS})
    target_link_libraries(tst_previewmodel PRIVATE timeline_audio timeline_core Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_previewmodel COMMAND tst_previewmodel)
endfunction()
nt_tests(nt_preview_model_tests)
function(nt_preview_concurrent_ui_tests)
    target_sources(tst_followpathui PRIVATE src/preview/crop/ReframeRegistrations.cpp src/edit/transitions/TransitionRegistrations.cpp)
    add_test(NAME tst_previewconcurrent COMMAND $<TARGET_FILE:tst_followpathui>
        -input ${CMAKE_CURRENT_SOURCE_DIR}/src/motion/blurcontrols/concurrentqmltests)
    set_tests_properties(tst_previewconcurrent PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endfunction()
nt_tests(nt_preview_concurrent_ui_tests)
