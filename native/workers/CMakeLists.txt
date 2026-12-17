if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
foreach(file qml/WorkersPanel.qml qml/WorkerProfilesDialog.qml qml/WorkerApiKeyCard.qml)
    get_filename_component(name ${file} NAME)
    set_source_files_properties(${file} PROPERTIES QT_RESOURCE_ALIAS ${name})
endforeach()
qt_add_library(nodetool_workers STATIC)
qt_add_qml_module(nodetool_workers
    URI NodeTool.Workers
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Workers
    QML_FILES qml/WorkersPanel.qml qml/WorkerProfilesDialog.qml qml/WorkerApiKeyCard.qml
    SOURCES src/WorkerFleet.h src/WorkerFleet.cpp)
target_include_directories(nodetool_workers PUBLIC src)
target_link_libraries(nodetool_workers PUBLIC nodetool_ui_primitives Qt6::Core Qt6::Qml Qt6::Quick Qt6::QuickControls2)
if(BUILD_TESTING)
    qt_add_executable(workers-tests tests/tst_workers.cpp tests/FakeWorkerServer.h)
    target_link_libraries(workers-tests PRIVATE nodetool_workers nodetool_workersplugin Qt6::Quick Qt6::Test)
    nodetool_use_ui_primitives(workers-tests)
    add_test(NAME workers-tests COMMAND workers-tests)
    set_tests_properties(workers-tests PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
