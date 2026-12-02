cmake_minimum_required(VERSION 3.22)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolCodeEditor LANGUAGES CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives EXCLUDE_FROM_ALL)
endif()

set_source_files_properties(qml/CodeEditor.qml PROPERTIES QT_RESOURCE_ALIAS CodeEditor.qml)

qt_add_library(nodetool_code_editor STATIC)
qt_add_qml_module(nodetool_code_editor
    URI NodeTool.CodeEditor
    CLASS_NAME NodeTool_CodeEditorPlugin
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/CodeEditor
    QML_FILES
        qml/CodeEditor.qml
    SOURCES
        src/CodeDocumentHelper.h
        src/CodeDocumentHelper.cpp)

target_include_directories(nodetool_code_editor PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_code_editor PUBLIC nodetool_ui_primitives Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick)

function(nodetool_use_code_editor target)
    nodetool_use_ui_primitives(${target})
    get_target_property(already_added ${target} NODETOOL_CODE_EDITOR_PLUGIN_IMPORTED)
    if(already_added)
        return()
    endif()
    set(import_file "${CMAKE_CURRENT_BINARY_DIR}/${target}_code_editor_plugin_import.cpp")
    file(WRITE "${import_file}" "#include <QtQml/qqmlextensionplugin.h>\nQ_IMPORT_QML_PLUGIN(NodeTool_CodeEditorPlugin)\n")
    target_sources(${target} PRIVATE "${import_file}")
    target_link_libraries(${target} PRIVATE nodetool_code_editor nodetool_code_editorplugin)
    set_property(TARGET ${target} PROPERTY NODETOOL_CODE_EDITOR_PLUGIN_IMPORTED TRUE)
endfunction()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR AND BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test)

    qt_add_executable(tst_code_editor tests/tst_code_editor.cpp)
    target_link_libraries(tst_code_editor PRIVATE Qt6::Test Qt6::Quick)
    nodetool_use_code_editor(tst_code_editor)
    add_test(NAME tst_code_editor COMMAND tst_code_editor)

    set_target_properties(tst_code_editor PROPERTIES WIN32_EXECUTABLE FALSE)
    set_tests_properties(tst_code_editor PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
