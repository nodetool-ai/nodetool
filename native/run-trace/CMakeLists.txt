# NodeTool.RunTrace: the stored run trace panel (P2 of
# docs/plans/native-apps/node-editor-panel-packages.md). The host injects the
# runs.* query function. It depends on the UI primitives only.
if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
set(run_trace_qml
    qml/RunTracePanel.qml qml/TraceAttributeList.qml qml/TraceLogDetails.qml qml/TraceLogList.qml
    qml/TraceSpanDetails.qml qml/TraceSpanLane.qml qml/TraceSpanPicker.qml)
foreach(file ${run_trace_qml})
    get_filename_component(name ${file} NAME)
    set_source_files_properties(${file} PROPERTIES QT_RESOURCE_ALIAS ${name})
endforeach()
qt_add_library(nodetool_run_trace STATIC)
qt_add_qml_module(nodetool_run_trace
    URI NodeTool.RunTrace
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/RunTrace
    QML_FILES ${run_trace_qml}
    SOURCES src/RunTraceController.h src/RunTraceController.cpp)
target_include_directories(nodetool_run_trace PUBLIC src)
target_link_libraries(nodetool_run_trace PUBLIC nodetool_ui_primitives Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick Qt6::QuickControls2)
if(BUILD_TESTING)
    qt_add_executable(run-trace-tests tests/tst_run_trace.cpp tests/FakeRunServer.h)
    target_link_libraries(run-trace-tests PRIVATE nodetool_run_trace nodetool_run_traceplugin Qt6::Quick Qt6::Test)
    nodetool_use_ui_primitives(run-trace-tests)
    add_test(NAME run-trace-tests COMMAND run-trace-tests)
    set_tests_properties(run-trace-tests PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
