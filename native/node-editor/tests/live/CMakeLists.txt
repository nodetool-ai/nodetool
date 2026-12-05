cmake_minimum_required(VERSION 3.24)
project(NodeEditorLiveTests LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_AUTOMOC ON)
find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Network WebSockets Test)
enable_testing()
include(${CMAKE_CURRENT_LIST_DIR}/../../cmake/GraphRunner.cmake)
include(${CMAKE_CURRENT_LIST_DIR}/../../cmake/Schema.cmake)
add_executable(node_editor_live_tests WorkflowSessionLiveTest.cpp
 ../../src/server/WorkflowSession.cpp ../../src/server/WorkflowSession.h ../../src/server/WorkflowStore.cpp ../../src/server/WorkflowStore.h ../../src/document/WorkflowMerge.cpp ../../src/server/AccountJobs.cpp ../../src/server/AccountJobs.h
 ../../src/server/MsgPack.cpp)
target_link_libraries(node_editor_live_tests PRIVATE node_editor_host)
target_include_directories(node_editor_live_tests PRIVATE ../../src ../../../account/qt/include)
target_link_libraries(node_editor_live_tests PRIVATE node_editor_schema nodetool_graph_runner Qt6::Core Qt6::Gui Qt6::Network Qt6::WebSockets Qt6::Test)
nodetool_stage_graph_runner_runtime(node_editor_live_tests)
add_test(NAME node_editor_live COMMAND node_editor_live_tests)

include(../../cmake/sanitizers/Tests.cmake)
nodetool_node_editor_test_sanitizers()
