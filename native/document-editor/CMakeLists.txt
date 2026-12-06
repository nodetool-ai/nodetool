cmake_minimum_required(VERSION 3.22)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolDocumentEditor LANGUAGES C CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    set(CMAKE_CXX_EXTENSIONS OFF)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

option(NODETOOL_DOCUMENT_EDITOR_BUILD_HOST
    "Build nodetool_document_editor_host adapter against native host stack" ON)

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

if(NODETOOL_DOCUMENT_EDITOR_BUILD_HOST)
    set(_doc_editor_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    if(NOT TARGET nodetool_core)
        add_subdirectory(../core ${CMAKE_CURRENT_BINARY_DIR}/core EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_net)
        add_subdirectory(../net ${CMAKE_CURRENT_BINARY_DIR}/net EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_qt_bridge)
        add_subdirectory(../qt-bridge ${CMAKE_CURRENT_BINARY_DIR}/qt-bridge EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_server_session)
        add_subdirectory(../server-session ${CMAKE_CURRENT_BINARY_DIR}/server-session EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_datastore)
        add_subdirectory(../datastore ${CMAKE_CURRENT_BINARY_DIR}/datastore EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_media_store)
        add_subdirectory(../media-store ${CMAKE_CURRENT_BINARY_DIR}/media-store EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_documents)
        set(NODETOOL_DOCUMENTS_BUILD_LOCAL ON)
        set(NODETOOL_DOCUMENTS_BUILD_SERVER ON)
        add_subdirectory(../documents ${CMAKE_CURRENT_BINARY_DIR}/documents EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_rows)
        set(NODETOOL_ROWS_BUILD_LOCAL ON)
        set(NODETOOL_ROWS_BUILD_SERVER ON)
        add_subdirectory(../rows ${CMAKE_CURRENT_BINARY_DIR}/rows EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_chat)
        add_subdirectory(../chat ${CMAKE_CURRENT_BINARY_DIR}/chat EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_settings)
        add_subdirectory(../settings ${CMAKE_CURRENT_BINARY_DIR}/settings EXCLUDE_FROM_ALL)
    endif()
    # The daemon client and the nodetool-daemon executable, after documents and
    # rows (docs/plans/native-apps/daemon.md, section 3).
    if(NOT TARGET nodetool_daemon_client)
        find_package(Threads REQUIRED)
        add_subdirectory(../daemon ${CMAKE_CURRENT_BINARY_DIR}/daemon EXCLUDE_FROM_ALL)
    endif()
    set(BUILD_TESTING "${_doc_editor_saved_build_testing}")

    qt_add_library(nodetool_document_editor_host STATIC
        src/host/DocumentEditorHost.h
        src/host/DocumentEditorHost.cpp
        src/host/DocumentBackend.h
        src/host/BackendUtil.h
        src/host/DocumentKindBackend.cpp
        src/host/MarkdownAssetBackend.cpp
    )
    target_include_directories(nodetool_document_editor_host PUBLIC
        ${CMAKE_CURRENT_SOURCE_DIR}/src
    )
    target_link_libraries(nodetool_document_editor_host PUBLIC
        nodetool_document_editor
        nodetool_chat
        nodetool_core
        nodetool_qt_bridge
        nodetool_datastore
        nodetool_server_session
        nodetool_media_store
        nodetool_documents
        nodetool_documents_local
        nodetool_documents_server
        nodetool_rows
        nodetool_rows_local
        nodetool_rows_server
        nodetool_settings
        Qt6::Core
    )
    if(TARGET nodetool_daemon_client)
        target_link_libraries(nodetool_document_editor_host PUBLIC nodetool_daemon_client)
        target_compile_definitions(nodetool_document_editor_host PUBLIC NODETOOL_DOCUMENT_EDITOR_DAEMON=1)
    endif()
    if(MSVC)
        target_compile_options(nodetool_document_editor_host PRIVATE /W4)
    else()
        target_compile_options(nodetool_document_editor_host PRIVATE -Wall -Wextra)
    endif()
endif()

if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    if(NOT TARGET nodetool_files)
        find_package(Qt6 6.12 REQUIRED COMPONENTS Network Test)
        # The files tests are not built here, so do not register them.
        set(_doc_editor_saved_build_testing "${BUILD_TESTING}")
        set(BUILD_TESTING OFF)
        add_subdirectory(../files ${CMAKE_CURRENT_BINARY_DIR}/files EXCLUDE_FROM_ALL)
        set(BUILD_TESTING "${_doc_editor_saved_build_testing}")
    endif()
    qt_add_executable(nodetool-document-editor-preview
        preview/main.cpp
        preview/PreviewSession.h
        preview/PreviewSession.cpp
    )
    qt_add_resources(nodetool-document-editor-preview document_editor_preview_qml
        PREFIX /
        FILES preview/PreviewWindow.qml
    )
    target_link_libraries(nodetool-document-editor-preview PRIVATE
        Qt6::Gui Qt6::Qml Qt6::Quick nodetool_files nodetool_filesplugin)
    nodetool_use_document_editor(nodetool-document-editor-preview)
    # `--data-dir DIR --document script:ID` opens a document of a local database
    # through the host adapter, and `--save-markdown FILE` saves it headless
    # (docs/plans/native-apps/daemon.md, section 3).
    if(TARGET nodetool_document_editor_host)
        target_link_libraries(nodetool-document-editor-preview PRIVATE nodetool_document_editor_host)
        target_compile_definitions(nodetool-document-editor-preview PRIVATE NODETOOL_DOCUMENT_EDITOR_PREVIEW_HOST=1)
    endif()
    # nodetool-daemon and its modules beside the preview, where its client looks for them (6.2).
    if(TARGET nodetool-daemon)
        set_target_properties(nodetool-daemon PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}")
        add_dependencies(nodetool-document-editor-preview nodetool-daemon)
    endif()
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

    qt_add_executable(tst_preview_session
        tests/tst_preview_session.cpp
        preview/PreviewSession.h
        preview/PreviewSession.cpp
    )
    target_include_directories(tst_preview_session PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/preview)
    target_link_libraries(tst_preview_session PRIVATE Qt6::Test Qt6::Quick nodetool_files)
    nodetool_use_document_editor(tst_preview_session)
    if(MSVC)
        target_compile_options(tst_preview_session PRIVATE /W4)
    else()
        target_compile_options(tst_preview_session PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME tst_preview_session COMMAND tst_preview_session)
    set_target_properties(tst_preview_session PROPERTIES WIN32_EXECUTABLE FALSE)
    set_tests_properties(tst_preview_session PROPERTIES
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

    if(NODETOOL_DOCUMENT_EDITOR_BUILD_HOST)
        find_package(Qt6 6.12 REQUIRED COMPONENTS Network WebSockets)
        get_target_property(DOC_EDITOR_SERVICE_MODULE_DIR nodetool_documents_local NODETOOL_DOCUMENTS_MODULE_DIR)
        if(NOT DOC_EDITOR_SERVICE_MODULE_DIR)
            set(DOC_EDITOR_SERVICE_MODULE_DIR "${CMAKE_CURRENT_BINARY_DIR}/documents/modules")
        endif()

        qt_add_executable(tst_document_editor_host tests/tst_document_editor_host.cpp)
        target_link_libraries(tst_document_editor_host PRIVATE
            nodetool_document_editor_host
            gr_sqlite
            Qt6::Test
            Qt6::Network
            Qt6::WebSockets
        )
        target_compile_definitions(tst_document_editor_host PRIVATE
            NODETOOL_DOCUMENTS_MODULE_DIR="${DOC_EDITOR_SERVICE_MODULE_DIR}"
        )
        add_dependencies(tst_document_editor_host documents_write_module_bundle)
        # The daemon case starts nodetool-daemon, which the client finds beside the test.
        if(TARGET nodetool-daemon)
            add_dependencies(tst_document_editor_host nodetool-daemon)
        endif()
        if(MSVC)
            target_compile_options(tst_document_editor_host PRIVATE /W4)
        else()
            target_compile_options(tst_document_editor_host PRIVATE -Wall -Wextra)
        endif()
        add_test(NAME tst_document_editor_host COMMAND tst_document_editor_host)
        set_target_properties(tst_document_editor_host PROPERTIES WIN32_EXECUTABLE FALSE)
        set_tests_properties(tst_document_editor_host PROPERTIES
            TIMEOUT 180
            ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
    endif()
endif()
