find_package(Qt6 6.12 REQUIRED COMPONENTS Network)
if(NOT TARGET nodetool_document_service_client)
    add_subdirectory(../document-client ${CMAKE_CURRENT_BINARY_DIR}/document-client)
endif()
if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
if(NOT TARGET nodetool_media)
    add_subdirectory(../media ${CMAKE_CURRENT_BINARY_DIR}/media)
endif()
if(NOT TARGET nodetool_model_picker)
    add_subdirectory(../model-picker ${CMAKE_CURRENT_BINARY_DIR}/model-picker)
endif()
if(NOT TARGET nodetool_storyboard_core)
    set(_storyboard_dc_saved_build_testing "${BUILD_TESTING}")
    set(_storyboard_dc_had_napi OFF)
    if(DEFINED CACHE{NODETOOL_DOCUMENT_CORES_BUILD_NAPI})
        set(_storyboard_dc_had_napi ON)
        set(_storyboard_dc_saved_napi "$CACHE{NODETOOL_DOCUMENT_CORES_BUILD_NAPI}")
    endif()
    set(_storyboard_dc_had_cli OFF)
    if(DEFINED CACHE{NODETOOL_DOCUMENT_CORES_BUILD_CLI})
        set(_storyboard_dc_had_cli ON)
        set(_storyboard_dc_saved_cli "$CACHE{NODETOOL_DOCUMENT_CORES_BUILD_CLI}")
    endif()
    set(BUILD_TESTING OFF)
    set(NODETOOL_DOCUMENT_CORES_BUILD_NAPI OFF)
    set(NODETOOL_DOCUMENT_CORES_BUILD_CLI OFF)
    add_subdirectory(../document-cores ${CMAKE_CURRENT_BINARY_DIR}/document_cores EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_storyboard_dc_saved_build_testing}")
    if(_storyboard_dc_had_napi)
        set(NODETOOL_DOCUMENT_CORES_BUILD_NAPI "${_storyboard_dc_saved_napi}" CACHE BOOL "" FORCE)
    else()
        unset(NODETOOL_DOCUMENT_CORES_BUILD_NAPI CACHE)
    endif()
    if(_storyboard_dc_had_cli)
        set(NODETOOL_DOCUMENT_CORES_BUILD_CLI "${_storyboard_dc_saved_cli}" CACHE BOOL "" FORCE)
    else()
        unset(NODETOOL_DOCUMENT_CORES_BUILD_CLI CACHE)
    endif()
endif()
if(NOT TARGET nodetool_qt_json)
    add_subdirectory(../qt-json ${CMAKE_CURRENT_BINARY_DIR}/qt-json)
endif()
# The storyboard Markdown grammar needs only QtCore, so its oracle and tests
# build without Qt Quick.
qt_add_library(nodetool_storyboard_markdown STATIC src/StoryboardMarkdown.h src/StoryboardMarkdown.cpp)
target_link_libraries(nodetool_storyboard_markdown PUBLIC Qt6::Core)
target_include_directories(nodetool_storyboard_markdown PUBLIC src)
qt_add_library(nodetool_storyboard STATIC)
qt_add_qml_module(nodetool_storyboard
    URI NodeTool.Storyboard
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Storyboard
    QML_FILES
        qml/StoryboardBoard.qml
        qml/StoryboardBeatSheetView.qml
        qml/StoryboardTextView.qml
        qml/StoryboardCutPreview.qml
        qml/StoryboardDocumentEditor.qml
        qml/EntityMentionPopup.qml
        qml/BoardEntityPickerDialog.qml
        qml/ShotCard.qml
        qml/ShotMediaViewer.qml
        qml/ShotEditor.qml
        qml/ShotEditViewer.qml
        qml/ShotEditForm.qml
        qml/ShotGraphicsEditor.qml
        qml/ShotTakesGallery.qml
        qml/ShotRenderDialog.qml
        qml/LinkDocumentDialog.qml
        qml/shotDraft.js
    SOURCES
        src/StoryDrafts.h
        src/StoryDrafts.cpp
        src/StoryWorkspace.h
        src/StoryWorkspace.cpp
        src/StoryboardMarkdownBridge.h
        src/StoryboardMarkdownBridge.cpp
        src/StoryboardTextDraft.h
        src/StoryboardTextDraft.cpp
        src/StoryboardViews.h
        src/StoryboardShotModel.h
        src/StoryboardShotModel.cpp
        src/StoryboardSceneModel.h
        src/StoryboardSceneModel.cpp)
target_link_libraries(nodetool_storyboard PRIVATE nodetool_document_service_client nodetool_script_core PUBLIC
    nodetool_storyboard_core
    nodetool_qt_json
    nodetool_ui_primitives
    nodetool_media
    nodetool_model_picker
    nodetool_storyboard_markdown
    Qt6::Core
    Qt6::Qml
    Qt6::Quick
    Qt6::QuickControls2)
target_include_directories(nodetool_storyboard PUBLIC src)
if(BUILD_TESTING)
    qt_add_executable(tst_storydrafts tests/tst_storydrafts.cpp)
    target_link_libraries(tst_storydrafts PRIVATE
        nodetool_storyboard
        nodetool_storyboardplugin
        nodetool_media
        nodetool_mediaplugin
        nodetool_model_picker
        nodetool_model_pickerplugin
        Qt6::Test
        Qt6::Quick)
    nodetool_use_ui_primitives(tst_storydrafts)
    add_test(NAME tst_storydrafts COMMAND tst_storydrafts)
    set_tests_properties(tst_storydrafts PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
    qt_add_executable(tst_storyboard_service tests/tst_storyboard_service.cpp)
    target_link_libraries(tst_storyboard_service PRIVATE nodetool_storyboard Qt6::Test)
    add_test(NAME tst_storyboard_service COMMAND tst_storyboard_service)
    qt_add_executable(tst_storyboardmarkdown tests/tst_storyboardmarkdown.cpp)
    target_link_libraries(tst_storyboardmarkdown PRIVATE nodetool_storyboard_markdown Qt6::Test)
    add_test(NAME tst_storyboardmarkdown COMMAND tst_storyboardmarkdown)
    qt_add_executable(tst_storyboard_markdown_bridge tests/tst_storyboard_markdown_bridge.cpp)
    target_link_libraries(tst_storyboard_markdown_bridge PRIVATE
        nodetool_storyboard
        nodetool_storyboard_markdown
        Qt6::Core
        Qt6::Qml
        Qt6::Test)
    add_test(NAME tst_storyboard_markdown_bridge COMMAND tst_storyboard_markdown_bridge)
    qt_add_executable(tst_storyboardmodels tests/tst_storyboardmodels.cpp)
    target_link_libraries(tst_storyboardmodels PRIVATE
        nodetool_storyboard
        Qt6::Core
        Qt6::Test)
    add_test(NAME tst_storyboardmodels COMMAND tst_storyboardmodels)
    qt_add_executable(tst_storyboardqml
        tests/StoryWorkspaceFixture.h
        tests/StoryWorkspaceFixture.cpp
        tests/tst_storyboardqml.cpp)
    target_link_libraries(tst_storyboardqml PRIVATE
        nodetool_storyboard
        nodetool_storyboardplugin
        nodetool_media
        nodetool_mediaplugin
        nodetool_model_picker
        nodetool_model_pickerplugin
        Qt6::Test
        Qt6::Quick)
    nodetool_use_ui_primitives(tst_storyboardqml)
    add_test(NAME tst_storyboardqml COMMAND tst_storyboardqml)
    set_tests_properties(tst_storyboardqml PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
    qt_add_executable(nt_storyboard_markdown_oracle tests/StoryboardMarkdownOracle.cpp)
    target_link_libraries(nt_storyboard_markdown_oracle PRIVATE nodetool_storyboard_markdown Qt6::Core)
    add_test(NAME storyboard_markdown_oracle
        COMMAND node --import tsx ${CMAKE_CURRENT_SOURCE_DIR}/tests/storyboard-markdown.oracle.test.mjs $<TARGET_FILE:nt_storyboard_markdown_oracle>
        WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR})
endif()
