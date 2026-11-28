nt_qml_sources(src/motion/controls/FollowPathControls.h src/motion/controls/FollowPathControls.cpp)
function(nt_motion_control_tests)
    qt_add_executable(tst_followpathcontrols src/motion/controls/tst_followpathcontrols.cpp src/motion/controls/FollowPathControls.cpp src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        src/model/TrackListModel.cpp
        src/edit/keyframes/ClipInspectorController.cpp src/edit/keyframes/KeyframeEdits.cpp)
    target_compile_options(tst_followpathcontrols PRIVATE ${NT_WARNINGS})
    target_link_libraries(tst_followpathcontrols PRIVATE timeline_audio nodetool_timeline_player timeline_core Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_followpathcontrols COMMAND tst_followpathcontrols)
endfunction()
nt_tests(nt_motion_control_tests)
function(nt_motion_control_ui_tests)
    find_package(Qt6 6.12 REQUIRED COMPONENTS QuickTest)
    qt_add_executable(tst_followpathui src/motion/controls/tst_followpathui.cpp)
    target_compile_options(tst_followpathui PRIVATE ${NT_WARNINGS})
    target_link_libraries(tst_followpathui PRIVATE timeline_core timeline_decode timeline_server
        Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2 Qt6::QuickTest PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
    nt_add_timeline_qml(tst_followpathui OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/tst_followpathui_qml/NodeTool/Timeline)
    add_test(NAME tst_followpathui COMMAND tst_followpathui -input ${CMAKE_CURRENT_SOURCE_DIR}/src/motion/controls/qmltests)
    set_tests_properties(tst_followpathui PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endfunction()
nt_tests(nt_motion_control_ui_tests)
nt_qml_sources(src/motion/controls/AdvancedMotionSections.cpp)
nt_sources(qml_resources src/motion/controls/AdvancedMotion.qml)
