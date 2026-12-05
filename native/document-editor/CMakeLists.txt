cmake_minimum_required(VERSION 3.22)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolDocumentEditor LANGUAGES CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    set(CMAKE_CXX_EXTENSIONS OFF)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives EXCLUDE_FROM_ALL)
endif()
if(NOT TARGET nodetool_code_editor)
    add_subdirectory(../code-editor ${CMAKE_CURRENT_BINARY_DIR}/code_editor EXCLUDE_FROM_ALL)
endif()

# The Markdown block model, embed helpers, change tracking, proposal
# reconciliation, and assist parsing need only QtCore so tests and the
# cross-runtime oracle build without Qt Quick.
qt_add_library(nodetool_markdown_blocks STATIC
    src/core/MarkdownBlocks.h
    src/core/MarkdownBlocks.cpp
    src/core/DocumentEmbeds.h
    src/core/DocumentEmbeds.cpp
    src/core/DocumentChanges.h
    src/core/DocumentChanges.cpp
    src/core/DocumentAssist.h
    src/core/DocumentAssist.cpp
)
target_include_directories(nodetool_markdown_blocks PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/src
)
target_link_libraries(nodetool_markdown_blocks PUBLIC Qt6::Core)

if(MSVC)
    target_compile_options(nodetool_markdown_blocks PRIVATE /W4)
else()
    target_compile_options(nodetool_markdown_blocks PRIVATE -Wall -Wextra)
endif()

set(NODETOOL_DOCUMENT_EDITOR_QML_FILES
    qml/DocumentEditor.qml
    qml/DocumentTitleHeader.qml
    qml/DocumentToolbar.qml
    qml/DocumentDisplayControls.qml
    qml/DocumentBlockCanvas.qml
    qml/DocumentTextBlock.qml
    qml/DocumentCodeBlock.qml
    qml/DocumentTableBlock.qml
    qml/DocumentEmbedBlock.qml
    qml/DocumentRawBlock.qml
    qml/DocumentSidePanel.qml
    qml/DocumentOutlinePanel.qml
    qml/DocumentProposalPanel.qml
    qml/DocumentChangesBar.qml
    qml/DocumentInsertLinkPopover.qml
    qml/DocumentSelectionAssistPopover.qml
    qml/DocumentSnapshotsList.qml
    qml/DocumentSnapshotViewer.qml
    qml/DocumentSaveAsDialog.qml
    qml/DocumentEmbedDialog.qml
    qml/GoogleDocImportDialog.qml
)
foreach(qml_file IN LISTS NODETOOL_DOCUMENT_EDITOR_QML_FILES)
    get_filename_component(qml_name "${qml_file}" NAME)
    set_source_files_properties("${qml_file}" PROPERTIES QT_RESOURCE_ALIAS "${qml_name}")
endforeach()

qt_add_library(nodetool_document_editor STATIC)
qt_add_qml_module(nodetool_document_editor
    URI NodeTool.DocumentEditor
    CLASS_NAME NodeTool_DocumentEditorPlugin
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/DocumentEditor
    QML_FILES
        ${NODETOOL_DOCUMENT_EDITOR_QML_FILES}
    SOURCES
        src/model/MarkdownBlockModel.h
        src/model/MarkdownBlockModel.cpp
        src/model/BlockRichTextHelper.h
        src/model/BlockRichTextHelper.cpp
        src/model/DocumentHistory.h
        src/model/DocumentHistory.cpp
        src/model/DocumentOutlineModel.h
        src/model/DocumentOutlineModel.cpp
        src/model/DocumentAuxiliaryModels.h
        src/model/DocumentAuxiliaryModels.cpp
        src/model/DocumentSyncController.h
        src/model/DocumentSyncController.cpp
        src/model/DocumentController.h
        src/model/DocumentController.cpp
)
target_include_directories(nodetool_document_editor PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${CMAKE_CURRENT_SOURCE_DIR}/src/model
)
target_link_libraries(nodetool_document_editor PUBLIC
    nodetool_markdown_blocks
    nodetool_ui_primitives
    nodetool_code_editor
    Qt6::Core
    Qt6::Gui
    Qt6::Qml
    Qt6::Quick
)
if(MSVC)
    target_compile_options(nodetool_document_editor PRIVATE /W4)
else()
    target_compile_options(nodetool_document_editor PRIVATE -Wall -Wextra)
endif()

function(nodetool_use_document_editor target)
    nodetool_use_code_editor(${target})
    get_target_property(already_added ${target} NODETOOL_DOCUMENT_EDITOR_PLUGIN_IMPORTED)
    if(already_added)
        return()
    endif()
    set(import_file "${CMAKE_CURRENT_BINARY_DIR}/${target}_document_editor_plugin_import.cpp")
    file(WRITE "${import_file}" "#include <QtQml/qqmlextensionplugin.h>\nQ_IMPORT_QML_PLUGIN(NodeTool_DocumentEditorPlugin)\n")
    target_sources(${target} PRIVATE "${import_file}")
    target_link_libraries(${target} PRIVATE nodetool_document_editor nodetool_document_editorplugin)
    set_property(TARGET ${target} PROPERTY NODETOOL_DOCUMENT_EDITOR_PLUGIN_IMPORTED TRUE)
endfunction()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    qt_add_executable(nodetool-document-editor-preview preview/main.cpp)
    qt_add_resources(nodetool-document-editor-preview document_editor_preview_qml
        PREFIX /
        FILES preview/PreviewWindow.qml
    )
    target_link_libraries(nodetool-document-editor-preview PRIVATE Qt6::Gui Qt6::Qml Qt6::Quick)
    nodetool_use_document_editor(nodetool-document-editor-preview)
    if(MSVC)
        target_compile_options(nodetool-document-editor-preview PRIVATE /W4)
    else()
        target_compile_options(nodetool-document-editor-preview PRIVATE -Wall -Wextra)
    endif()
    set_target_properties(nodetool-document-editor-preview PROPERTIES WIN32_EXECUTABLE FALSE)
endif()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR AND BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test QuickTest)

    qt_add_executable(tst_markdown_blocks tests/tst_markdown_blocks.cpp)
    target_link_libraries(tst_markdown_blocks PRIVATE nodetool_markdown_blocks Qt6::Test)
    if(MSVC)
        target_compile_options(tst_markdown_blocks PRIVATE /W4)
    else()
        target_compile_options(tst_markdown_blocks PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME tst_markdown_blocks COMMAND tst_markdown_blocks)

    qt_add_executable(markdown_blocks_oracle tests/MarkdownBlocksOracle.cpp)
    target_link_libraries(markdown_blocks_oracle PRIVATE nodetool_markdown_blocks Qt6::Core)
    if(MSVC)
        target_compile_options(markdown_blocks_oracle PRIVATE /W4)
    else()
        target_compile_options(markdown_blocks_oracle PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME markdown_blocks_oracle
        COMMAND node ${CMAKE_CURRENT_SOURCE_DIR}/tests/markdown-blocks.oracle.test.mjs $<TARGET_FILE:markdown_blocks_oracle>
        WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}
    )

    qt_add_executable(tst_block_rich_text tests/tst_block_rich_text.cpp)
    target_link_libraries(tst_block_rich_text PRIVATE Qt6::Test Qt6::Quick)
    nodetool_use_document_editor(tst_block_rich_text)
    if(MSVC)
        target_compile_options(tst_block_rich_text PRIVATE /W4)
    else()
        target_compile_options(tst_block_rich_text PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME tst_block_rich_text COMMAND tst_block_rich_text)
    set_target_properties(tst_block_rich_text PROPERTIES WIN32_EXECUTABLE FALSE)
    set_tests_properties(tst_block_rich_text PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")

    qt_add_executable(tst_document_controller tests/tst_document_controller.cpp)
    target_link_libraries(tst_document_controller PRIVATE Qt6::Test Qt6::Quick)
    nodetool_use_document_editor(tst_document_controller)
    if(MSVC)
        target_compile_options(tst_document_controller PRIVATE /W4)
    else()
        target_compile_options(tst_document_controller PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME tst_document_controller COMMAND tst_document_controller)
    set_target_properties(tst_document_controller PROPERTIES WIN32_EXECUTABLE FALSE)
    set_tests_properties(tst_document_controller PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")

    qt_add_executable(tst_document_editor_qml tests/tst_document_editor_qml.cpp)
    target_link_libraries(tst_document_editor_qml PRIVATE Qt6::QuickTest Qt6::Test Qt6::Quick)
    nodetool_use_document_editor(tst_document_editor_qml)
    if(MSVC)
        target_compile_options(tst_document_editor_qml PRIVATE /W4)
    else()
        target_compile_options(tst_document_editor_qml PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME tst_document_editor_qml
        COMMAND tst_document_editor_qml -input ${CMAKE_CURRENT_SOURCE_DIR}/tests/qml)
    set_target_properties(tst_document_editor_qml PROPERTIES WIN32_EXECUTABLE FALSE)
    set_tests_properties(tst_document_editor_qml PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
