# Can be built independently, or included by the host tests.
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
 cmake_minimum_required(VERSION 3.22)
 project(NodeEditorServerTests LANGUAGES CXX)
 enable_testing()
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_AUTOMOC ON)
find_package(Qt6 REQUIRED COMPONENTS Core Network WebSockets Test)
include(${CMAKE_CURRENT_LIST_DIR}/../../cmake/CodeInference.cmake)
include(${CMAKE_CURRENT_LIST_DIR}/../../cmake/GraphRunner.cmake)
include(${CMAKE_CURRENT_LIST_DIR}/../../cmake/Schema.cmake)
include(${CMAKE_CURRENT_LIST_DIR}/../../cmake/OutputViews.cmake)
node_editor_ensure_optimistic_session()
add_executable(node_editor_server_tests WorkflowSessionTests.cpp
 ../../src/server/WorkflowSession.cpp ../../src/server/WorkflowSession.h ../../src/server/WorkflowStore.cpp ../../src/server/WorkflowStore.h ../../src/document/WorkflowMerge.cpp
 ../../src/run/PartialRunPlanner.cpp ../../src/run/GenerationHistory.cpp)
target_link_libraries(node_editor_server_tests PRIVATE node_editor_run node_editor_optimistic_session)
target_include_directories(node_editor_server_tests PRIVATE ../../src ../../../account/qt/include)
target_link_libraries(node_editor_server_tests PRIVATE node_editor_schema nodetool_graph_runner Qt6::Core Qt6::Gui Qt6::Network Qt6::WebSockets Qt6::Test)
nodetool_stage_graph_runner_runtime(node_editor_server_tests)
add_test(NAME node_editor_server_tests COMMAND node_editor_server_tests)
add_executable(node_editor_autosave_tests WorkflowAutosaveTests.cpp
 ../../src/server/WorkflowSession.cpp ../../src/server/WorkflowSession.h ../../src/server/WorkflowStore.cpp ../../src/server/WorkflowStore.h ../../src/document/WorkflowMerge.cpp
 ../../src/run/PartialRunPlanner.cpp ../../src/run/GenerationHistory.cpp)
target_link_libraries(node_editor_autosave_tests PRIVATE node_editor_run node_editor_optimistic_session)
target_include_directories(node_editor_autosave_tests PRIVATE ../../src ../../../account/qt/include)
target_link_libraries(node_editor_autosave_tests PRIVATE node_editor_schema nodetool_graph_runner Qt6::Core Qt6::Gui Qt6::Network Qt6::WebSockets Qt6::Test)
nodetool_stage_graph_runner_runtime(node_editor_autosave_tests)
add_test(NAME node_editor_autosave_tests COMMAND node_editor_autosave_tests)
find_package(Qt6 REQUIRED COMPONENTS Multimedia Svg)
add_executable(node_editor_local_run_tests LocalRunTests.cpp
 ../../src/media/MediaResolver.cpp ../../src/media/MediaResolver.h ../../src/media/LocalMediaStore.h
 ../../src/server/WorkflowSession.cpp ../../src/server/WorkflowSession.h ../../src/server/WorkflowStore.cpp ../../src/server/WorkflowStore.h
 ../../src/document/WorkflowMerge.cpp ../../src/run/PartialRunPlanner.cpp ../../src/run/GenerationHistory.cpp
 ../../src/run/NodeRuntimeModel.cpp ../../src/run/NodeRuntimeModel.h
 ../../src/run/RunOutputModel.cpp ../../src/run/RunOutputModel.h
 ../../src/run/OutputCollectionModel.cpp ../../src/run/OutputCollectionModel.h)
target_link_libraries(node_editor_local_run_tests PRIVATE node_editor_run node_editor_optimistic_session)
target_include_directories(node_editor_local_run_tests PRIVATE ../../src)
target_compile_definitions(node_editor_local_run_tests PRIVATE GUEST_BUNDLE="${NODETOOL_GUEST_BUNDLE}"
 EXAMPLES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../../examples")
target_include_directories(node_editor_local_run_tests PRIVATE ../../../account/qt/include)
target_link_libraries(node_editor_local_run_tests PRIVATE node_editor_schema nodetool_output_views nodetool_graph_runner Qt6::Core Qt6::Network Qt6::WebSockets Qt6::Test Qt6::Multimedia Qt6::Gui Qt6::Svg)
nodetool_stage_graph_runner_runtime(node_editor_local_run_tests)
add_test(NAME node_editor_local_run COMMAND node_editor_local_run_tests)
set_tests_properties(node_editor_local_run PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
find_package(Qt6 REQUIRED COMPONENTS Gui Qml Quick QuickControls2)
if(NOT TARGET nodetool_ui_primitives)
 add_subdirectory(../../../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
qt_add_executable(node_editor_server_sync_panel_tests ServerSyncPanelTest.cpp
 ../../src/server/WorkflowSession.cpp ../../src/server/WorkflowSession.h ../../src/server/WorkflowStore.cpp ../../src/server/WorkflowStore.h ../../src/document/WorkflowMerge.cpp
 ../../src/run/PartialRunPlanner.cpp ../../src/run/GenerationHistory.cpp)
target_link_libraries(node_editor_server_sync_panel_tests PRIVATE node_editor_run node_editor_optimistic_session)
target_include_directories(node_editor_server_sync_panel_tests PRIVATE ../../src ../../../account/qt/include)
target_link_libraries(node_editor_server_sync_panel_tests PRIVATE node_editor_schema nodetool_graph_runner Qt6::Core Qt6::Network Qt6::WebSockets Qt6::Test Qt6::Quick)
nodetool_stage_graph_runner_runtime(node_editor_server_sync_panel_tests)
target_compile_definitions(node_editor_server_sync_panel_tests PRIVATE PANEL_SOURCE="${CMAKE_CURRENT_SOURCE_DIR}/../../qml/ServerSyncPanel.qml")
nodetool_use_ui_primitives(node_editor_server_sync_panel_tests)
add_test(NAME node_editor_server_sync_panel COMMAND node_editor_server_sync_panel_tests)
set_tests_properties(node_editor_server_sync_panel PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
add_executable(node_editor_reroute_live_tests RerouteLiveTests.cpp
 ../../src/server/WorkflowSession.cpp ../../src/server/WorkflowSession.h ../../src/server/WorkflowStore.cpp ../../src/server/WorkflowStore.h ../../src/document/WorkflowMerge.cpp
 ../../src/run/PartialRunPlanner.cpp ../../src/run/GenerationHistory.cpp
 ../../src/document/WorkflowDocument.cpp ../../src/document/WorkflowDocument.h)
target_link_libraries(node_editor_reroute_live_tests PRIVATE node_editor_run)
node_editor_use_code_inference(node_editor_reroute_live_tests)
target_include_directories(node_editor_reroute_live_tests PRIVATE ../../src)
target_include_directories(node_editor_reroute_live_tests PRIVATE ../../../account/qt/include)
target_link_libraries(node_editor_reroute_live_tests PRIVATE node_editor_schema nodetool_graph_runner Qt6::Core Qt6::Gui Qt6::Network Qt6::WebSockets Qt6::Test)
nodetool_stage_graph_runner_runtime(node_editor_reroute_live_tests)
add_test(NAME node_editor_reroute_live COMMAND node_editor_reroute_live_tests)
add_executable(node_editor_bundled_server_tests BundledServerTests.cpp
 ../../src/server/BundledServer.cpp ../../src/server/BundledServer.h)
target_include_directories(node_editor_bundled_server_tests PRIVATE ../../src)
target_link_libraries(node_editor_bundled_server_tests PRIVATE nodetool_net Qt6::Core Qt6::Network Qt6::Test)
add_test(NAME node_editor_bundled_server_tests COMMAND node_editor_bundled_server_tests)

add_executable(node_editor_story_document_source_tests StoryDocumentSourceDocumentsTest.cpp
 ../../src/server/StoryDocumentSource.cpp ../../src/server/StoryDocumentSource.h)
target_include_directories(node_editor_story_document_source_tests PRIVATE ../../src)
target_link_libraries(node_editor_story_document_source_tests PRIVATE node_editor_host nodetool_qt_json nodetool_documents_fake Qt6::Core Qt6::Network Qt6::Test)
add_test(NAME node_editor_story_document_source COMMAND node_editor_story_document_source_tests)
set_tests_properties(node_editor_story_document_source PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

add_executable(node_editor_storyboard_render_tests StoryboardRenderControllerTest.cpp
 ../../src/server/StoryboardRenderController.cpp ../../src/server/StoryboardRenderController.h
 ../../src/server/StoryboardMediaBrowser.cpp ../../src/server/StoryboardMediaBrowser.h
 ../../src/server/StoryDocumentSource.cpp ../../src/server/StoryDocumentSource.h)
target_include_directories(node_editor_storyboard_render_tests PRIVATE ../../src)
target_link_libraries(node_editor_storyboard_render_tests PRIVATE node_editor_host nodetool_qt_json nodetool_documents_fake nodetool_media_library Qt6::Core Qt6::Network Qt6::WebSockets Qt6::Test)
add_test(NAME node_editor_storyboard_render COMMAND node_editor_storyboard_render_tests)
set_tests_properties(node_editor_storyboard_render PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

if(TARGET nodetool_entities AND TARGET node_editor_qml)
    qt_add_executable(node_editor_entities_library_tests EditorEntityLibraryTest.cpp
     ../../src/entities/EditorEntityLibrary.cpp ../../src/entities/EditorEntityLibrary.h)
    target_include_directories(node_editor_entities_library_tests PRIVATE ../../src)
    target_link_libraries(node_editor_entities_library_tests PRIVATE node_editor_host node_editor_interfaces node_editor_qml node_editor_qmlplugin nodetool_entities nodetool_entitiesplugin nodetool_storyboard nodetool_storyboardplugin nodetool_media_library Qt6::Core Qt6::Quick Qt6::Test)
    nodetool_use_ui_primitives(node_editor_entities_library_tests)
    add_test(NAME node_editor_entities_library COMMAND node_editor_entities_library_tests)
    set_tests_properties(node_editor_entities_library PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()

add_executable(node_editor_account_jobs_rows_tests AccountJobsRowsTest.cpp)
target_include_directories(node_editor_account_jobs_rows_tests PRIVATE ../../src ../../../account/qt/include)
target_link_libraries(node_editor_account_jobs_rows_tests PRIVATE nodetool_activity_host nodetool_rows_fake Qt6::Core Qt6::Network Qt6::Test)
add_test(NAME node_editor_account_jobs_rows COMMAND node_editor_account_jobs_rows_tests)
set_tests_properties(node_editor_account_jobs_rows PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

if(NOT COMMAND nodetool_node_editor_test_sanitizers)
    include(../../cmake/sanitizers/Tests.cmake)
endif()
nodetool_node_editor_test_sanitizers()

add_executable(node_editor_workflow_store_tests WorkflowStoreTest.cpp
 ../../src/server/WorkflowStore.cpp ../../src/server/WorkflowStore.h)
target_include_directories(node_editor_workflow_store_tests PRIVATE ../../src)
target_link_libraries(node_editor_workflow_store_tests PRIVATE node_editor_host node_editor_document nodetool_documents_fake Qt6::Core Qt6::Network Qt6::Test)
add_test(NAME node_editor_workflow_store COMMAND node_editor_workflow_store_tests)
set_tests_properties(node_editor_workflow_store PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

add_executable(node_editor_run_controller_tests RunControllerTest.cpp)
target_include_directories(node_editor_run_controller_tests PRIVATE ../../src)
# fake.h names a member emit, which the Qt keyword would erase.
target_compile_definitions(node_editor_run_controller_tests PRIVATE QT_NO_EMIT GUEST_BUNDLE="${NODETOOL_GUEST_BUNDLE}"
 EXAMPLES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../../examples")
target_link_libraries(node_editor_run_controller_tests PRIVATE node_editor_run nodetool_runs_fake Qt6::Core Qt6::Test)
nodetool_stage_graph_runner_runtime(node_editor_run_controller_tests)
add_test(NAME node_editor_run_controller COMMAND node_editor_run_controller_tests)
set_tests_properties(node_editor_run_controller PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;NODETOOL_LOCAL_RUNNER=0")
