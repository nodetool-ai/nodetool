# NodeTool.Script: the script editor view and the script line edits that the
# node editor and the timeline share. The edits need only QtCore.
option(NODETOOL_SCRIPT_AUTHORING_ONLY "Build only nodetool_script_authoring (Qt6::Core only, no QML)" OFF)
if(NOT TARGET nodetool_script_core)
    set(_script_dc_saved_build_testing "${BUILD_TESTING}")
    set(_script_dc_had_napi OFF)
    if(DEFINED CACHE{NODETOOL_DOCUMENT_CORES_BUILD_NAPI})
        set(_script_dc_had_napi ON)
        set(_script_dc_saved_napi "$CACHE{NODETOOL_DOCUMENT_CORES_BUILD_NAPI}")
    endif()
    set(_script_dc_had_cli OFF)
    if(DEFINED CACHE{NODETOOL_DOCUMENT_CORES_BUILD_CLI})
        set(_script_dc_had_cli ON)
        set(_script_dc_saved_cli "$CACHE{NODETOOL_DOCUMENT_CORES_BUILD_CLI}")
    endif()
    set(BUILD_TESTING OFF)
    set(NODETOOL_DOCUMENT_CORES_BUILD_NAPI OFF)
    set(NODETOOL_DOCUMENT_CORES_BUILD_CLI OFF)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../document-cores ${CMAKE_CURRENT_BINARY_DIR}/document_cores EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_script_dc_saved_build_testing}")
    if(_script_dc_had_napi)
        set(NODETOOL_DOCUMENT_CORES_BUILD_NAPI "${_script_dc_saved_napi}" CACHE BOOL "" FORCE)
    else()
        unset(NODETOOL_DOCUMENT_CORES_BUILD_NAPI CACHE)
    endif()
    if(_script_dc_had_cli)
        set(NODETOOL_DOCUMENT_CORES_BUILD_CLI "${_script_dc_saved_cli}" CACHE BOOL "" FORCE)
    else()
        unset(NODETOOL_DOCUMENT_CORES_BUILD_CLI CACHE)
    endif()
endif()
qt_add_library(nodetool_script_authoring STATIC src/ScriptAuthoring.h src/ScriptAuthoring.cpp)
target_link_libraries(nodetool_script_authoring PUBLIC Qt6::Core PRIVATE nodetool_script_core)
target_include_directories(nodetool_script_authoring PUBLIC src)
if(NODETOOL_SCRIPT_AUTHORING_ONLY)
    return()
endif()
if(NOT TARGET nodetool_storyboard)
    add_subdirectory(../storyboard ${CMAKE_CURRENT_BINARY_DIR}/storyboard)
endif()
qt_add_library(nodetool_script STATIC)
qt_add_qml_module(nodetool_script
    URI NodeTool.Script
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Script
    QML_FILES qml/ScriptDocumentEditor.qml
    SOURCES src/ScriptLines.h src/ScriptLines.cpp)
target_link_libraries(nodetool_script PUBLIC
    nodetool_script_authoring
    nodetool_storyboard
    nodetool_storyboardplugin
    nodetool_ui_primitives
    Qt6::Core
    Qt6::Qml
    Qt6::Quick
    Qt6::QuickControls2)
if(BUILD_TESTING)
    qt_add_executable(tst_scriptauthoring tests/tst_scriptauthoring.cpp)
    target_link_libraries(tst_scriptauthoring PRIVATE nodetool_script_authoring Qt6::Test)
    add_test(NAME tst_scriptauthoring COMMAND tst_scriptauthoring)
endif()
