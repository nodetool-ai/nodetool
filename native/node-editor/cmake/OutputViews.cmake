include_guard(GLOBAL)
# NodeTool.OutputViews (native/output-views) for a test directory that is
# configured on its own. The editor's root CMakeLists adds it first.
if(NOT TARGET nodetool_output_views)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg Multimedia)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../../output-views ${CMAKE_BINARY_DIR}/output-views EXCLUDE_FROM_ALL)
endif()
