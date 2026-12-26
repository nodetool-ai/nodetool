cmake_minimum_required(VERSION 3.24)

include(${CMAKE_CURRENT_LIST_DIR}/../cmake/CompilerCache.cmake)
project(NodeToolTimeline VERSION 0.1.0 LANGUAGES CXX)
if(APPLE)
    enable_language(OBJCXX)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
include(CTest)

include(cmake/Hardening.cmake)
include(cmake/Sanitizers.cmake)

# GuiPrivate carries the include path of the semi-public QRhi API (<rhi/qrhi.h>).
option(NT_TIMELINE_DOCUMENT_SERVICE_ONLY "Configure only the headless timeline-document-service executable (Qt6::Core + Qt6::Network)" OFF)
set(QT_NO_PRIVATE_MODULE_WARNING ON)
if(NT_TIMELINE_DOCUMENT_SERVICE_ONLY)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Network)
else()
    find_package(Qt6 6.12 REQUIRED COMPONENTS Svg Core Gui GuiPrivate Qml Quick QuickPrivate QuickControls2 ShaderTools Test QuickTest Network WebSockets)
endif()
# QRhi through GuiPrivate is only compatible within one Qt minor version, so
# the build accepts the tested 6.12 only.
if(Qt6_VERSION VERSION_GREATER_EQUAL 6.13)
    message(FATAL_ERROR "nodetool-timeline is tested with Qt 6.12 (private QRhi API). Found ${Qt6_VERSION}.")
endif()
qt_standard_project_setup(REQUIRES 6.12)

if(NT_TIMELINE_DOCUMENT_SERVICE_ONLY)
    if(MSVC)
        set(NT_WARNINGS /W4 /permissive-)
    else()
        set(NT_WARNINGS -Wall -Wextra)
    endif()
    if(CMAKE_CXX_COMPILER_ID STREQUAL "AppleClang")
        add_compile_options($<$<COMPILE_LANGUAGE:CXX>:-fexperimental-library>)
        add_link_options(-fexperimental-library)
    endif()
    include(../cmake/Immer.cmake)
    set(NT_TIMELINE_PLAYER_SCENE_ONLY ON)
    if(NOT TARGET nodetool_timeline_scene)
        add_subdirectory(../timeline-player ${CMAKE_CURRENT_BINARY_DIR}/timeline-player)
    endif()
    unset(NT_TIMELINE_PLAYER_SCENE_ONLY)
    if(NOT TARGET nodetool_document_service_client)
        add_subdirectory(../document-client ${CMAKE_CURRENT_BINARY_DIR}/document-client)
    endif()
    set(NODETOOL_SCRIPT_AUTHORING_ONLY ON)
    if(NOT TARGET nodetool_script_authoring)
        add_subdirectory(../script ${CMAKE_CURRENT_BINARY_DIR}/script)
    endif()
    unset(NODETOOL_SCRIPT_AUTHORING_ONLY)
    function(nt_sources group)
        set_property(GLOBAL APPEND PROPERTY NT_${group} ${ARGN})
    endfunction()
    function(nt_qml_files)
    endfunction()
    function(nt_qml_sources)
    endfunction()
    function(nt_tests callback)
    endfunction()
    set(NT_DOCUMENT_SERVICE_MODULES
        src/ai/catalog/module.cmake
        src/ai/module.cmake
        src/aiassist/module.cmake
        src/app/Preferences/module.cmake
        src/app/startup/module.cmake
        src/assets/module.cmake
        src/audio/automation/module.cmake
        src/audio/vst/module.cmake
        src/bench/module.cmake
        src/edit/clipboard/module.cmake
        src/edit/framehold/module.cmake
        src/edit/groups/module.cmake
        src/edit/keyframes/module.cmake
        src/edit/module.cmake
        src/edit/registry/module.cmake
        src/edit/sourceEdit/module.cmake
        src/edit/speed/module.cmake
        src/edit/targeting/module.cmake
        src/edit/tracks/module.cmake
        src/edit/transitions/module.cmake
        src/edit/trim/module.cmake
        src/markers/module.cmake
        src/midi/module.cmake
        src/model/module.cmake
        src/motion/gesture/module.cmake
        src/music/module.cmake
        src/preview/crop/module.cmake
        src/preview/gizmo/module.cmake
        src/remix/clip/module.cmake
        src/scenedetect/module.cmake
        src/server/blockout/module.cmake
        src/takes/module.cmake
        src/transcript/module.cmake
        src/ui/Tempo/module.cmake
        src/ui/module.cmake
        src/wiring/module.cmake
    )
    foreach(module IN LISTS NT_DOCUMENT_SERVICE_MODULES)
        include(${module})
    endforeach()
    cmake_language(DEFER GET_CALL_IDS _doc_service_deferred_calls)
    foreach(call IN LISTS _doc_service_deferred_calls)
        cmake_language(DEFER CANCEL_CALL ${call})
    endforeach()
    get_property(NT_core GLOBAL PROPERTY NT_core)
    add_library(timeline_core STATIC ${NT_core})
    target_include_directories(timeline_core PUBLIC src)
    target_link_libraries(timeline_core PUBLIC nodetool_document_service_client nodetool_timeline_scene immer Qt6::Core Qt6::Network nodetool_script_authoring)
    target_compile_options(timeline_core PRIVATE ${NT_WARNINGS})
    include(src/documentservice/Registrars.cmake)
    add_library(timeline_document_service_objs OBJECT ${NT_DOCUMENT_REGISTRARS}
        src/documentservice/ApplyDelta.cpp src/documentservice/Session.h src/documentservice/Delta.h
        src/documentservice/Storyboard.h ../storyboard/src/StoryDrafts.cpp
        ../timeline-player/src/audio/effects/fable/FableDsp.cpp
        ../timeline-player/src/audio/effects/fable/FableParametricEq.cpp
        ../timeline-player/src/audio/effects/fable/FableDynamics.cpp
        ../timeline-player/src/audio/effects/fable/FableDynamicsEffects.cpp
        ../timeline-player/src/audio/effects/fable/FableColorTime.cpp
        ../timeline-player/src/audio/effects/fable/FableColorTimeEffects.cpp)
    target_include_directories(timeline_document_service_objs PRIVATE ../storyboard/src)
    target_compile_options(timeline_document_service_objs PRIVATE ${NT_WARNINGS})
    target_link_libraries(timeline_document_service_objs PRIVATE timeline_core Qt6::Network)
    qt_add_executable(timeline-document-service
        src/documentservice/main.cpp src/documentservice/Checkpoint.h
        $<TARGET_OBJECTS:timeline_document_service_objs>)
    target_include_directories(timeline-document-service PRIVATE ../storyboard/src)
    set_target_properties(timeline-document-service PROPERTIES MACOSX_BUNDLE FALSE WIN32_EXECUTABLE FALSE)
    target_compile_options(timeline-document-service PRIVATE ${NT_WARNINGS})
    target_link_libraries(timeline-document-service PRIVATE timeline_core Qt6::Network)
    if(BUILD_TESTING)
        qt_add_executable(timeline-document-service-test
            src/documentservice/main.cpp src/documentservice/Checkpoint.h
            $<TARGET_OBJECTS:timeline_document_service_objs>)
        target_include_directories(timeline-document-service-test PRIVATE ../storyboard/src)
        set_target_properties(timeline-document-service-test PROPERTIES MACOSX_BUNDLE FALSE WIN32_EXECUTABLE FALSE)
        target_compile_definitions(timeline-document-service-test PRIVATE NODETOOL_DOCSERVICE_TEST_HOOKS=1)
        target_compile_options(timeline-document-service-test PRIVATE ${NT_WARNINGS})
        target_link_libraries(timeline-document-service-test PRIVATE timeline_core Qt6::Network)
        find_package(Python3 REQUIRED COMPONENTS Interpreter)
        add_test(NAME tst_timeline_document_service COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_service.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_timeline_document_service PROPERTIES TIMEOUT 30)
        add_test(NAME tst_timeline_document_registry COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_registry.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_timeline_document_registry PROPERTIES TIMEOUT 30)
        add_test(NAME tst_timeline_document_contracts COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_contracts.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_timeline_document_contracts PROPERTIES TIMEOUT 30)
        add_test(NAME tst_timeline_document_semantics COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_semantics.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_timeline_document_semantics PROPERTIES TIMEOUT 30)
        add_test(NAME tst_document_storyboard COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_storyboard.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_document_storyboard PROPERTIES TIMEOUT 30)
        add_test(NAME tst_document_automation COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_automation.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_document_automation PROPERTIES TIMEOUT 30)
        add_test(NAME tst_document_script COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_script.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_document_script PROPERTIES TIMEOUT 30)
        add_test(NAME tst_document_persistence COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_persistence.py
            $<TARGET_FILE:timeline-document-service>
            $<TARGET_FILE:timeline-document-service-test>)
        set_tests_properties(tst_document_persistence PROPERTIES TIMEOUT 30)
    endif()
    return()
endif()

# FFmpeg through pkg-config. M1a only prints the versions; the decoder step
# uses all four libraries.
find_package(PkgConfig REQUIRED)
pkg_check_modules(FFMPEG REQUIRED IMPORTED_TARGET libavformat libavcodec libavutil libswscale libswresample)

if(MSVC)
    set(NT_WARNINGS /W4 /permissive-)
else()
    set(NT_WARNINGS -Wall -Wextra)
endif()

# Apple's libc++ keeps std::jthread and std::stop_token behind this flag.
if(CMAKE_CXX_COMPILER_ID STREQUAL "AppleClang")
    add_compile_options($<$<COMPILE_LANGUAGE:CXX>:-fexperimental-library>)
    add_link_options(-fexperimental-library)
endif()

# Platforms (M6). The hardware decode path and its libraries are chosen in
# native/timeline-player and propagate through nodetool_timeline_decode.
# NT_PORTABLE builds the code of the other platforms on macOS: no
# VideoToolbox and the portable platform code, so it compiles and its tests
# run on the development machine.
option(NT_PORTABLE "macOS: build the non-Apple code paths (no VideoToolbox, portable platform code)" OFF)
option(NT_ISOLATE_XVFB "Linux: run windowed render tests under isolated Xvfb -displayfd displays" OFF)
set(NT_XVFB_PREFIX "")
if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND NT_ISOLATE_XVFB)
    find_program(NT_XVFB_BIN Xvfb REQUIRED)
    set(NT_XVFB_PREFIX bash "${CMAKE_CURRENT_SOURCE_DIR}/scripts/with-xvfb.sh")
endif()
set(NT_APPLE_CODE OFF)
if(APPLE AND NOT NT_PORTABLE)
    set(NT_APPLE_CODE ON)
endif()
set(NT_PLATFORM_DEFINES "")
if(NT_PORTABLE)
    list(APPEND NT_PLATFORM_DEFINES NT_HW_NONE NT_PORTABLE_PLATFORM)
endif()

# The typed document header (timeline-player/src/model/generated) includes
# immer. nodetool_timeline_scene links the immer interface target publicly,
# so each target that links it gets the include path (D12).
include(../cmake/Immer.cmake)

# The timeline player: the document model and scene evaluation
# (nodetool_timeline_scene), decode, effects and render2d
# (nodetool_timeline_decode), and the QML module NodeTool.TimelinePlayer
# with the clock and the compositor (nodetool_timeline_player), which the
# node editor also builds. render2d
# falls back to the repository's fonts in a build tree.
set(NT_PLAYER_FONTS_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../packages/timeline/fonts")
# The player's TimelinePlayer.qml uses NodeTool.UiPrimitives, so add it first.
# Add nodetool_documents (local + server) and nodetool_rows (local + server)
# before timeline-player so TimelineHost has both local datastore and shared
# remote ServerSession backends, and timeline-player reuses nodetool_documents_server.
if(NOT TARGET nodetool_documents_local)
    set(_nt_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    set(NODETOOL_DOCUMENTS_BUILD_LOCAL ON CACHE BOOL "" FORCE)
    set(NODETOOL_DOCUMENTS_BUILD_SERVER ON CACHE BOOL "" FORCE)
    add_subdirectory(../documents ${CMAKE_CURRENT_BINARY_DIR}/documents EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_nt_saved_build_testing}")
endif()
if(NOT TARGET nodetool_rows_local)
    set(_nt_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    set(NODETOOL_ROWS_BUILD_LOCAL ON CACHE BOOL "" FORCE)
    set(NODETOOL_ROWS_BUILD_SERVER ON CACHE BOOL "" FORCE)
    add_subdirectory(../rows ${CMAKE_CURRENT_BINARY_DIR}/rows EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_nt_saved_build_testing}")
endif()
if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
if(NOT TARGET nodetool_dock)
    add_subdirectory(../dock ${CMAKE_CURRENT_BINARY_DIR}/dock EXCLUDE_FROM_ALL)
endif()
# The Activity panel (NodeTool.Activity). Its timeline sources live in src/activity.
if(NOT TARGET nodetool_activity)
    add_subdirectory(../activity ${CMAKE_CURRENT_BINARY_DIR}/activity EXCLUDE_FROM_ALL)
endif()
# The code editor (NodeTool.CodeEditor) of the Code panel.
if(NOT TARGET nodetool_code_editor)
    add_subdirectory(../code-editor ${CMAKE_CURRENT_BINARY_DIR}/code_editor EXCLUDE_FROM_ALL)
endif()
if(NOT TARGET nodetool_timeline_scene)
    add_subdirectory(../timeline-player ${CMAKE_CURRENT_BINARY_DIR}/timeline-player)
endif()
get_target_property(NT_UI_IMPORT_PATH nodetool_ui_primitives BINARY_DIR)
get_target_property(NT_PLAYER_IMPORT_PATH nodetool_timeline_player BINARY_DIR)
get_target_property(NT_DOCK_IMPORT_PATH nodetool_dock BINARY_DIR)
get_target_property(NT_ACTIVITY_IMPORT_PATH nodetool_activity BINARY_DIR)
get_target_property(NT_CODE_EDITOR_IMPORT_PATH nodetool_code_editor BINARY_DIR)
get_target_property(NT_PLAYER_DECODE_DEFINITIONS nodetool_timeline_decode INTERFACE_COMPILE_DEFINITIONS)
# The startup registrars of the standard preview hooks: each executable that
# renders with those hooks compiles them in (timeline-player README).
set(NT_EFFECTS_REGISTRAR $<TARGET_OBJECTS:nodetool_timeline_effects_registrar>)
set(NT_RENDER2D_REGISTRAR $<TARGET_OBJECTS:nodetool_timeline_render2d_registrar>)
set(NT_PLAYBACK_REGISTRAR $<TARGET_OBJECTS:nodetool_timeline_playback_registrar>)

if(NT_APPLE_CODE)
    set(NT_APP_PLATFORM_SOURCES src/platform/ProcessActivity.h src/platform/ProcessActivity.mm
        src/platform/SchedulingDiagnostics.h src/platform/SchedulingDiagnostics.mm)
    set_source_files_properties(src/platform/ProcessActivity.mm src/platform/SchedulingDiagnostics.mm
        PROPERTIES COMPILE_OPTIONS "-fobjc-arc")
    set(NT_APP_PLATFORM_LIBS "-framework Foundation" "-framework AppKit")
else()
    set(NT_APP_PLATFORM_SOURCES src/platform/ProcessActivity.h src/platform/SchedulingDiagnostics.h
        src/platform/PlatformStubs.cpp)
endif()
add_compile_definitions(${NT_PLATFORM_DEFINES})

# A module contributes to a target group or registers a test callback. All
# app registration sources compile directly into each consuming executable.
function(nt_sources group)
    set_property(GLOBAL APPEND PROPERTY NT_${group} ${ARGN})
endfunction()
function(nt_target_sources target)
    get_property(sources GLOBAL PROPERTY NT_${target})
    if(sources)
        target_sources(${target} PRIVATE ${sources})
    endif()
endfunction()
function(nt_qml_files)
    nt_sources(qml_files ${ARGN})
endfunction()
function(nt_qml_sources)
    nt_sources(qml ${ARGN})
    foreach(source IN LISTS ARGN)
        get_filename_component(directory "${source}" DIRECTORY)
        nt_sources(qml_includes "${CMAKE_CURRENT_SOURCE_DIR}/${directory}")
    endforeach()
endfunction()
function(nt_qt_test name)
    cmake_parse_arguments(TEST "" "" "LIBS;DEFINES;INCLUDES;SOURCES" ${ARGN})
    if(NOT TEST_SOURCES)
        set(TEST_SOURCES tests/${name}.cpp)
    endif()
    qt_add_executable(${name} ${TEST_SOURCES})
    set_target_properties(${name} PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(${name} PRIVATE ${NT_WARNINGS})
    if(TEST_DEFINES)
        target_compile_definitions(${name} PRIVATE ${TEST_DEFINES})
    endif()
    if(TEST_INCLUDES)
        target_include_directories(${name} PRIVATE ${TEST_INCLUDES})
    endif()
    target_link_libraries(${name} PRIVATE ${TEST_LIBS})
    add_test(NAME ${name} COMMAND ${name})
endfunction()
function(nt_tests callback)
    set_property(GLOBAL APPEND PROPERTY NT_test_callbacks ${callback})
endfunction()
set(NT_MODULES
    qml/menus/module.cmake
    src/account/module.cmake
    src/activity/local/module.cmake
    src/activity/module.cmake
    src/ai/catalog/module.cmake
    src/ai/module.cmake
    src/aiassist/module.cmake
    src/app/Menus/module.cmake
    src/app/Preferences/module.cmake
    src/app/example/module.cmake
    src/app/module.cmake
    src/app/startup/module.cmake
    src/assets/librarydata/module.cmake
    src/assets/librarypreview/module.cmake
    src/assets/libraryscrub/module.cmake
    src/assets/libraryui/module.cmake
    src/assets/module.cmake
    src/audio/automation/module.cmake
    src/audio/effects/module.cmake
    src/audio/hooks/module.cmake
    src/audio/juce/module.cmake
    src/audio/module.cmake
    src/audio/vst/module.cmake
    src/bench/module.cmake
    src/chat/module.cmake
    src/color/module.cmake
    src/colorpanel/module.cmake
    src/dock/module.cmake
    src/edit/audioroles/module.cmake
    src/edit/clipaudio/module.cmake
    src/edit/clipboard/module.cmake
    src/edit/clipeffects/module.cmake
    src/edit/framehold/module.cmake
    src/edit/groups/module.cmake
    src/edit/inspectorsections/module.cmake
    src/edit/keyframes/module.cmake
    src/edit/keys/module.cmake
    src/edit/module.cmake
    src/edit/registry/module.cmake
    src/edit/sourceEdit/module.cmake
    src/edit/speed/module.cmake
    src/edit/targeting/module.cmake
    src/edit/tracks/module.cmake
    src/edit/transitions/module.cmake
    src/edit/trim/module.cmake
    src/entities/module.cmake
    src/export/module.cmake
    src/interchange/module.cmake
    src/markers/module.cmake
    src/mcp/module.cmake
    src/midi/module.cmake
    src/model/hooks/module.cmake
    src/model/module.cmake
    src/motion/beat/module.cmake
    src/motion/blur/module.cmake
    src/motion/blurcontrols/module.cmake
    src/motion/border/module.cmake
    src/motion/capacity/module.cmake
    src/motion/capturedeadline/module.cmake
    src/motion/conformance/module.cmake
    src/motion/controls/module.cmake
    src/motion/dof/module.cmake
    src/motion/gesture/module.cmake
    src/motion/maskoutsets/module.cmake
    src/motion/mattes/module.cmake
    src/motion/module.cmake
    src/motion/orientation/module.cmake
    src/motion/pixels/module.cmake
    src/motion/prism/module.cmake
    src/motion/shipped/module.cmake
    src/motion/tracking/module.cmake
    src/motion/wipe/module.cmake
    src/music/module.cmake
    src/platform/module.cmake
    src/playback/module.cmake
    src/preview/compose/module.cmake
    src/preview/crop/module.cmake
    src/preview/effects/module.cmake
    src/preview/gizmo/module.cmake
    src/preview/layers/module.cmake
    src/preview/module.cmake
    src/preview/transitions/module.cmake
    src/projectfiles/module.cmake
    src/providersettings/module.cmake
    src/reference/module.cmake
    src/remix/clip/module.cmake
    src/remix/module.cmake
    src/render2d/module.cmake
    src/render3d/module.cmake
    src/scene/module.cmake
    src/scenedetect/module.cmake
    src/server/TimelineList/module.cmake
    src/server/module.cmake
    src/server/history/module.cmake
    src/server/code/module.cmake
    src/server/blockout/module.cmake
    src/server/projectfolder/module.cmake
    src/server/recovery/module.cmake
    src/server/sync/module.cmake
    src/storyworkspace/module.cmake
    src/takes/module.cmake
    src/transcript/module.cmake
    src/ui/Tempo/module.cmake
    src/ui/module.cmake
    src/wiring/module.cmake
    src/wiring/w/module.cmake
)
foreach(module IN LISTS NT_MODULES)
    include(${module})
endforeach()
foreach(group core decode audio app mcp ops qml qml_files qml_resources qml_includes server bench_scene)
    get_property(NT_${group} GLOBAL PROPERTY NT_${group})
endforeach()

if(NOT TARGET nodetool_settings)
    set(_nt_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory(../settings ${CMAKE_CURRENT_BINARY_DIR}/settings EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_nt_saved_build_testing}")
endif()
if(NOT TARGET nodetool_secrets)
    set(_nt_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory(../secrets ${CMAKE_CURRENT_BINARY_DIR}/secrets EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_nt_saved_build_testing}")
endif()
if(NOT TARGET nodetool_app_host)
    set(_nt_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory(../app-host ${CMAKE_CURRENT_BINARY_DIR}/app-host EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_nt_saved_build_testing}")
endif()
# The app's MCP server: execute_code on gr_js, the local endpoint and the
# nodetool-mcp-relay helper. Its tst_mcp_* suites build here.
add_subdirectory(../mcp ${CMAKE_CURRENT_BINARY_DIR}/mcp)
# The provider settings dialog (NodeTool.ProviderSettings). Its timeline source
# lives in src/providersettings.
if(NOT TARGET nodetool_provider_settings)
    add_subdirectory(../provider-settings ${CMAKE_CURRENT_BINARY_DIR}/provider-settings EXCLUDE_FROM_ALL)
endif()
get_target_property(NT_PROVIDER_SETTINGS_IMPORT_PATH nodetool_provider_settings BINARY_DIR)

if(NOT TARGET nodetool_document_service_client)
    add_subdirectory(../document-client ${CMAKE_CURRENT_BINARY_DIR}/document-client)
endif()
option(NT_TIMELINE_SERVER_TESTS_ONLY "Configure the headless Host migration tests" OFF)
if(NT_TIMELINE_SERVER_TESTS_ONLY)
    # Module callbacks below wire the application and its audio registrars.
    cmake_language(DEFER GET_CALL_IDS application_calls)
    foreach(call IN LISTS application_calls)
        cmake_language(DEFER CANCEL_CALL ${call})
    endforeach()
    add_subdirectory(../script ${CMAKE_CURRENT_BINARY_DIR}/script)
    add_library(timeline_core STATIC ${NT_core})
    qt_extract_metatypes(timeline_core)
    target_include_directories(timeline_core PUBLIC src)
    target_link_libraries(timeline_core PUBLIC nodetool_document_service_client nodetool_timeline_scene nodetool_timeline_media_io immer Qt6::Core Qt6::Network nodetool_script_authoring)
    target_compile_options(timeline_core PRIVATE ${NT_WARNINGS})
    add_library(timeline_decode STATIC ${NT_decode})
    target_link_libraries(timeline_decode PUBLIC timeline_core nodetool_timeline_decode Qt6::Gui Qt6::GuiPrivate PkgConfig::FFMPEG)
    add_library(timeline_server STATIC ${NT_server})
    target_link_libraries(timeline_server PUBLIC timeline_core timeline_decode nodetool_timeline_player_server
        nodetool_datastore nodetool_documents_local nodetool_documents_server nodetool_rows_local nodetool_rows_server
        nodetool_protocol_rows nodetool_protocol_timeline
        nodetool_app_host nodetool_media_store nodetool_settings nodetool_secrets nodetool_server_session nodetool_net nodetool_account_server_token nodetool_timeline_audio
        Qt6::Network Qt6::WebSockets)
    target_compile_options(timeline_server PRIVATE ${NT_WARNINGS})
    foreach(test IN ITEMS tst_autosave)
        nt_qt_test(${test} LIBS timeline_server Qt6::Test)
        set_tests_properties(${test} PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    endforeach()
    nt_qt_test(tst_autosavehost LIBS timeline_server nodetool_documents_fake Qt6::Test)
    set_tests_properties(tst_autosavehost PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    # T6 timing: the 0.2 ms p99 budget, outside the default run (ctest -L benchmark).
    nt_qt_test(bench_autosavehost LIBS timeline_server nodetool_documents_fake Qt6::Test
        SOURCES tests/tst_autosavehost.cpp DEFINES NT_AUTOSAVE_BENCH)
    set_tests_properties(bench_autosavehost PROPERTIES LABELS benchmark RUN_SERIAL TRUE ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    nt_sync_tests()
    nt_qt_test(tst_servertimelineloader LIBS nodetool_timeline_player_server Qt6::Test)
    set_tests_properties(tst_servertimelineloader PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    nt_qt_test(tst_timelinemedia LIBS nodetool_timeline_player_server Qt6::Test)
    nt_qt_test(tst_timeline_host SOURCES src/server/tst_timeline_host.cpp
        INCLUDES tests
        LIBS timeline_server Qt6::Qml Qt6::WebSockets Qt6::Test)
    set_tests_properties(tst_timeline_host PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    nt_qt_test(tst_ai_transport SOURCES src/ai/tst_generationtransport.cpp
        LIBS timeline_server Qt6::WebSockets Qt6::Test)
    set_tests_properties(tst_ai_transport PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    nt_qt_test(tst_ai_workflow SOURCES src/ai/tst_workflowgeneration.cpp
        LIBS timeline_server Qt6::WebSockets Qt6::Test)
    set_tests_properties(tst_ai_workflow PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    nt_qt_test(tst_bundledserver SOURCES src/server/TimelineList/tst_bundledserver.cpp
        LIBS timeline_server Qt6::Gui Qt6::Test)
    set_tests_properties(tst_bundledserver PROPERTIES TIMEOUT 120 LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    set(_nt_server_model_sources
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp
        src/midi/BassSynth.cpp
        src/midi/BassSynthPresets.cpp
        src/midi/modal/ModalDsp.cpp
        src/midi/modal/ModalPresets.cpp
        src/midi/MultisampleSampler.cpp
        src/midi/WavetableTables.cpp
        src/midi/WavetableSynth.cpp
        src/midi/WavetablePresets.cpp
        src/audio/vst/VstHostClient.cpp
        src/audio/vst/VstLiveChannel.cpp
        src/audio/vst/VstAudioStages.cpp)
    nt_qt_test(tst_assistantsession
        SOURCES src/aiassist/tst_assistantsession.cpp
            src/aiassist/AssistantSession.h src/aiassist/AssistantSession.cpp
            ${_nt_server_model_sources}
        INCLUDES "${CMAKE_CURRENT_SOURCE_DIR}/../vst-host/source"
        LIBS timeline_core timeline_server nodetool_timeline_audio Qt6::WebSockets Qt6::Qml Qt6::Gui Qt6::Test)
    set_tests_properties(tst_assistantsession PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    nt_qt_test(tst_cloudtimelinesaver
        SOURCES src/account/tst_cloudtimelinesaver.cpp
            src/account/CloudTimelineSaver.h src/account/CloudTimelineSaver.cpp
            ${_nt_server_model_sources}
        INCLUDES tests "${CMAKE_CURRENT_SOURCE_DIR}/../vst-host/source"
        LIBS timeline_core timeline_server nodetool_account_qt nodetool_timeline_audio Qt6::Qml Qt6::Gui Qt6::Network Qt6::Test)
    set_tests_properties(tst_cloudtimelinesaver PROPERTIES LABELS loopback ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    return()
endif()

include(src/app/QmlDiscovery.cmake)

if(NOT TARGET nodetool_model_picker)
    add_subdirectory(../model-picker ${CMAKE_CURRENT_BINARY_DIR}/model-picker)
endif()
if(NOT TARGET nodetool_media)
    add_subdirectory(../media ${CMAKE_CURRENT_BINARY_DIR}/media)
endif()
if(NOT TARGET nodetool_files)
    add_subdirectory(../files ${CMAKE_CURRENT_BINARY_DIR}/files)
endif()
# The shared project folder notice and file banner. The timeline backs them
# with its own ProjectFolderState, so it links the QML module only.
if(NOT TARGET nodetool_project_folder)
    add_subdirectory(../project-folder ${CMAKE_CURRENT_BINARY_DIR}/project-folder)
endif()
# The Files group of the host: the project folder and its files, Remote or Local.
if(NOT TARGET nodetool_host_files)
    add_subdirectory(../host-files ${CMAKE_CURRENT_BINARY_DIR}/host-files)
endif()
if(NOT TARGET nodetool_entities)
    add_subdirectory(../entities ${CMAKE_CURRENT_BINARY_DIR}/entities)
endif()
if(NOT TARGET nodetool_storyboard)
    add_subdirectory(../storyboard ${CMAKE_CURRENT_BINARY_DIR}/storyboard)
endif()
if(NOT TARGET nodetool_script)
    add_subdirectory(../script ${CMAKE_CURRENT_BINARY_DIR}/script)
endif()
# Lean QtCore-only edit library for timeline-ops (no FFmpeg or QtNetwork linkage).
# timeline_core links this publicly so every other target keeps the full library set
# without duplicating compilation.
set(NT_edit_core_sources
    src/edit/ClipOps.h
    src/edit/ClipOps.cpp
    src/edit/EditActions.h
    src/edit/EditActions.cpp
    src/edit/Keymap.h
    src/edit/Keymap.cpp
    src/edit/KeymapData.h
    src/edit/MusicTypedClip.h
    src/edit/MusicTypedClip.cpp
    src/edit/TypedEdits.h
    src/edit/TypedEdits.cpp
    src/midi/ClipHarmony.h
    src/midi/ClipHarmony.cpp
    src/midi/HarmonyTables.h
    src/midi/HarmonyLibrary.inc
    src/midi/PatternExpand.h
    src/midi/PatternExpand.cpp
    src/midi/RegionParams.h
    src/midi/RegionParams.cpp
    src/midi/StepPatternTyped.h
    src/midi/StepPatternTyped.cpp
    src/model/DocumentEdit.h
    src/model/DocumentEdit.cpp
)
list(REMOVE_ITEM NT_core ${NT_edit_core_sources})
include(../cmake/Immer.cmake)
add_library(timeline_edit_core STATIC ${NT_edit_core_sources})
target_include_directories(timeline_edit_core PUBLIC src)
target_link_libraries(timeline_edit_core PUBLIC nodetool_timeline_scene immer Qt6::Core)
target_compile_options(timeline_edit_core PRIVATE ${NT_WARNINGS})
if(NOT MSVC)
    set_source_files_properties(src/edit/ClipOps.cpp
        TARGET_DIRECTORY timeline_edit_core PROPERTIES COMPILE_OPTIONS -ffp-contract=off)
endif()

# The timeline's Core-only code, shared by the app and the tests.
add_library(timeline_core STATIC ${NT_core})
qt_extract_metatypes(timeline_core)
target_include_directories(timeline_core PUBLIC src)
target_link_libraries(timeline_core PUBLIC timeline_edit_core nodetool_document_service_client nodetool_timeline_scene nodetool_timeline_media_io immer Qt6::Core Qt6::Network nodetool_script_authoring)
target_compile_options(timeline_core PRIVATE ${NT_WARNINGS})

# The timeline's decode code over nodetool_timeline_decode: export
# capabilities and the shot scan.
add_library(timeline_decode STATIC ${NT_decode})
target_link_libraries(timeline_decode PUBLIC timeline_core nodetool_timeline_decode Qt6::Gui Qt6::GuiPrivate PkgConfig::FFMPEG)
target_compile_options(timeline_decode PRIVATE ${NT_WARNINGS})

# The app's audio controller and editing features use the shared engine.
add_library(timeline_audio STATIC ${NT_audio})
target_include_directories(timeline_audio PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/../vst-host/source")
target_link_libraries(timeline_audio PUBLIC timeline_core nodetool_timeline_audio PRIVATE Qt6::Gui)
add_subdirectory(../juce-bridge juce-bridge)
target_link_libraries(timeline_audio PUBLIC nt_juce_bridge)

target_compile_options(timeline_audio PRIVATE ${NT_WARNINGS})
# Clang on arm64 contracts by default, which changes a remix's features and plan from every other platform's.
if(NOT MSVC)
    set_source_files_properties(src/remix/RemixDsp.cpp
        TARGET_DIRECTORY timeline_audio PROPERTIES COMPILE_OPTIONS -ffp-contract=off)
endif()

qt_add_executable(nodetool-timeline src/main.cpp)
target_compile_definitions(nodetool-timeline PRIVATE NT_APP_VERSION="${PROJECT_VERSION}")
add_subdirectory(../chat ${CMAKE_CURRENT_BINARY_DIR}/chat)
# Local mode runs chat turns through the Host provider backend of
# native/chat-local. Only the app links it.
add_subdirectory(../chat-local ${CMAKE_CURRENT_BINARY_DIR}/chat-local)
target_link_libraries(nodetool-timeline PRIVATE nodetool_chat nodetool_chatplugin nodetool_chat_local)
# The edit operations CLI for scripts/op-conformance.mjs (single-call, batch, or --jsonl).
# Links timeline_edit_core only (no GUI, FFmpeg, or QtNetwork) so each call starts fast.
qt_add_executable(timeline-ops ${NT_ops})
set_target_properties(timeline-ops PROPERTIES MACOSX_BUNDLE FALSE)
target_compile_options(timeline-ops PRIVATE ${NT_WARNINGS})
target_link_libraries(timeline-ops PRIVATE timeline_edit_core)

option(NT_TIMELINE_DOCUMENT_SERVICE "Build the experimental in-memory timeline service" OFF)
if(NT_TIMELINE_DOCUMENT_SERVICE)
    include(src/documentservice/Registrars.cmake)
    add_library(timeline_document_service_objs OBJECT ${NT_DOCUMENT_REGISTRARS}
        src/documentservice/ApplyDelta.cpp src/documentservice/Session.h src/documentservice/Delta.h
        src/documentservice/Storyboard.h ../storyboard/src/StoryDrafts.cpp)
    target_include_directories(timeline_document_service_objs PRIVATE ../storyboard/src)
    target_compile_options(timeline_document_service_objs PRIVATE ${NT_WARNINGS})
    target_link_libraries(timeline_document_service_objs PRIVATE timeline_core nodetool_timeline_audio Qt6::Network)
    qt_add_executable(timeline-document-service
        src/documentservice/main.cpp src/documentservice/Checkpoint.h
        $<TARGET_OBJECTS:timeline_document_service_objs>)
    target_include_directories(timeline-document-service PRIVATE ../storyboard/src)
    set_target_properties(timeline-document-service PROPERTIES MACOSX_BUNDLE FALSE WIN32_EXECUTABLE FALSE)
    target_compile_options(timeline-document-service PRIVATE ${NT_WARNINGS})
    target_link_libraries(timeline-document-service PRIVATE timeline_core nodetool_timeline_audio Qt6::Network)
    if(BUILD_TESTING)
        qt_add_executable(timeline-document-service-test
            src/documentservice/main.cpp src/documentservice/Checkpoint.h
            $<TARGET_OBJECTS:timeline_document_service_objs>)
        target_include_directories(timeline-document-service-test PRIVATE ../storyboard/src)
        set_target_properties(timeline-document-service-test PROPERTIES MACOSX_BUNDLE FALSE WIN32_EXECUTABLE FALSE)
        target_compile_definitions(timeline-document-service-test PRIVATE NODETOOL_DOCSERVICE_TEST_HOOKS=1)
        target_compile_options(timeline-document-service-test PRIVATE ${NT_WARNINGS})
        target_link_libraries(timeline-document-service-test PRIVATE timeline_core nodetool_timeline_audio Qt6::Network)
        find_package(Python3 REQUIRED COMPONENTS Interpreter)
        add_test(NAME tst_timeline_document_service COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_service.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_timeline_document_service PROPERTIES TIMEOUT 30)
        add_test(NAME tst_timeline_document_registry COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_registry.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_timeline_document_registry PROPERTIES TIMEOUT 30)
        add_test(NAME tst_timeline_document_contracts COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_contracts.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_timeline_document_contracts PROPERTIES TIMEOUT 30)
        add_test(NAME tst_timeline_document_semantics COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_semantics.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_timeline_document_semantics PROPERTIES TIMEOUT 30)
        add_test(NAME tst_document_storyboard COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_storyboard.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_document_storyboard PROPERTIES TIMEOUT 30)
        add_test(NAME tst_document_automation COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_automation.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_document_automation PROPERTIES TIMEOUT 30)
        add_test(NAME tst_document_script COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_script.py $<TARGET_FILE:timeline-document-service>)
        set_tests_properties(tst_document_script PROPERTIES TIMEOUT 30)
        add_test(NAME tst_document_persistence COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/document_persistence.py
            $<TARGET_FILE:timeline-document-service>
            $<TARGET_FILE:timeline-document-service-test>)
        set_tests_properties(tst_document_persistence PROPERTIES TIMEOUT 30)
    endif()
endif()
# A .app bundle only for packaging (scripts/package-macos.sh); the checks
# run the plain executable.
option(NT_MACOS_BUNDLE "macOS: build nodetool-timeline as an .app bundle" OFF)
set_target_properties(nodetool-timeline PROPERTIES MACOSX_BUNDLE ${NT_MACOS_BUNDLE}
    MACOSX_BUNDLE_GUI_IDENTIFIER ai.nodetool.timeline MACOSX_BUNDLE_BUNDLE_NAME "NodeTool Timeline"
    MACOSX_BUNDLE_BUNDLE_VERSION ${PROJECT_VERSION} MACOSX_BUNDLE_SHORT_VERSION_STRING ${PROJECT_VERSION})
include(../account/cmake/MacCodeSign.cmake)
nodetool_macos_dev_sign(nodetool-timeline "ai.nodetool.timeline")
# nodetool-daemon and its modules beside the app, where its client looks for
# them (docs/plans/native-apps/daemon.md 6.2). The package scripts copy both into the bundle.
if(COMMAND nodetool_app_host_ship_daemon)
    nodetool_app_host_ship_daemon(nodetool-timeline)
endif()
# The provider sidecar of local chat, in the same `modules` folder.
nodetool_chat_local_ship_sidecar(nodetool-timeline)
# The app's MCP server (src/mcp), and nodetool-mcp-relay beside the app, which
# the package scripts copy into Contents/Helpers like the daemon.
target_sources(nodetool-timeline PRIVATE ${NT_mcp})
target_link_libraries(nodetool-timeline PRIVATE nodetool_mcp_code nodetool_mcp_local)
nodetool_mcp_ship_relay(nodetool-timeline)
# The provider sidecar of local timelines (docs/plans/native-apps/sidecar.md,
# step T6): packages/sidecar/dist/sidecar.mjs. The package scripts copy it to
# backend/sidecar.mjs. A development run names it in NT_SIDECAR_SCRIPT.
# On Windows `npm` is a POSIX shell script that execute_process cannot start,
# so prefer npm.cmd there.
find_program(NT_NPM NAMES npm.cmd npm)
add_custom_target(nodetool_sidecar_bundle
    COMMAND ${CMAKE_COMMAND} -DNT_REPO_ROOT=${CMAKE_CURRENT_SOURCE_DIR}/../.. -DNT_NPM=${NT_NPM}
            -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/SidecarBundle.cmake
    COMMENT "Bundling the provider sidecar (packages/sidecar/dist/sidecar.mjs)"
    VERBATIM)
target_compile_options(nodetool-timeline PRIVATE ${NT_WARNINGS})
target_link_libraries(nodetool-timeline PRIVATE
    ${NT_APP_PLATFORM_LIBS} timeline_core timeline_decode Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2 PkgConfig::FFMPEG)

# Compile the QML module once. Whole-archive linkage preserves its generated
# type/resource initializers and C++ registrars without a runtime plugin file.
# App-only registrations stay in NT_app and remain specific to each host.
qt_add_library(timeline_qml STATIC)
target_compile_options(timeline_qml PRIVATE ${NT_WARNINGS})
qt_add_qml_module(timeline_qml
    URI NodeTool.Timeline
    NO_PLUGIN
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Timeline
    # PlaybackClock, PreviewCompositor and TimelineSource, the base of
    # TimelineModel. The QML files import it.
    DEPENDENCIES NodeTool.TimelinePlayer
    # Where qmlcachegen and qmllint find that module's qmldir and types.
    IMPORT_PATH ${NT_PLAYER_IMPORT_PATH} ${NT_UI_IMPORT_PATH} ${NT_DOCK_IMPORT_PATH} ${NT_ACTIVITY_IMPORT_PATH} ${NT_CODE_EDITOR_IMPORT_PATH} ${NT_PROVIDER_SETTINGS_IMPORT_PATH}
    QML_FILES ${NT_qml_files}
    RESOURCES ${NT_qml_resources}
    SOURCES ${NT_qml})
list(REMOVE_DUPLICATES NT_qml_includes)
target_include_directories(timeline_qml PUBLIC src/model src/playback src/preview src/ui src/edit ${NT_qml_includes})
target_link_libraries(timeline_qml PRIVATE Qt6::QuickPrivate)
target_link_libraries(timeline_qml PUBLIC nt_juce_editor nt_fablesynth_ui)
target_link_libraries(timeline_qml PUBLIC nodetool_timeline_player timeline_core timeline_decode timeline_audio nodetool_dock nodetool_activity nodetool_code_editor nodetool_provider_settings
    nodetool_model_picker nodetool_media nodetool_files nodetool_project_folder nodetool_entities nodetool_storyboard nodetool_script nodetool_chat nodetool_account_qt Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2 PkgConfig::FFMPEG)

function(nt_add_timeline_qml target)
    # OUTPUT_DIRECTORY belonged to the former per-executable module. Keep the
    # call interface so host-specific sources, resources and definitions stay local.
    cmake_parse_arguments(HOST "" "OUTPUT_DIRECTORY" "" ${ARGN})
    if(HOST_UNPARSED_ARGUMENTS)
        message(FATAL_ERROR "Unexpected QML host arguments: ${HOST_UNPARSED_ARGUMENTS}")
    endif()
    # Some hosts explicitly listed a module source before the module was added.
    # It must now come only from the archive, including registrar-only sources.
    get_target_property(host_sources ${target} SOURCES)
    list(REMOVE_ITEM host_sources ${NT_qml})
    set_property(TARGET ${target} PROPERTY SOURCES "${host_sources}")
    nodetool_use_ui_primitives(${target})
    nodetool_use_dock(${target})
    nodetool_use_activity(${target})
    nodetool_use_code_editor(${target})
    nodetool_use_provider_settings(${target})
    target_link_libraries(${target} PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,timeline_qml>"
        nodetool_timeline_playerplugin nodetool_model_pickerplugin nodetool_mediaplugin nodetool_filesplugin nodetool_project_folderplugin nodetool_entitiesplugin nodetool_storyboardplugin nodetool_scriptplugin nodetool_chatplugin)
endfunction()
nt_add_timeline_qml(nodetool-timeline)
# Compile-only check of the Linux hardware path on macOS: with a
# Vulkan-Headers include folder, VulkanInterop.cpp and the Linux branch of
# HwWindow.cpp compile against Qt's Vulkan API and FFmpeg's DRM headers. The
# objects are not linked (scripts/check-portable.sh).
set(NT_CHECK_VULKAN_HEADERS "" CACHE PATH "macOS: a Vulkan-Headers include folder, to compile the Linux hardware path")
if(APPLE AND NT_CHECK_VULKAN_HEADERS)
    add_library(nt_linux_hw_check OBJECT ../timeline-player/src/preview/hw/VulkanInterop.cpp
        ../timeline-player/src/preview/hw/HwWindow.cpp)
    target_compile_definitions(nt_linux_hw_check PRIVATE NT_HW_SYNTAX_CHECK_VAAPI)
    target_include_directories(nt_linux_hw_check PRIVATE ${NT_CHECK_VULKAN_HEADERS})
    target_link_libraries(nt_linux_hw_check PRIVATE timeline_core Qt6::Gui Qt6::GuiPrivate Qt6::Quick PkgConfig::FFMPEG)
    target_compile_options(nt_linux_hw_check PRIVATE ${NT_WARNINGS})
endif()

target_link_libraries(nodetool-timeline PRIVATE timeline_audio)


find_package(Qt6 6.12 REQUIRED COMPONENTS Network WebSockets)
add_library(timeline_server STATIC ${NT_server})
target_link_libraries(timeline_server PUBLIC timeline_core timeline_decode
    nodetool_datastore nodetool_documents_local nodetool_documents_server nodetool_rows_local nodetool_rows_server
    nodetool_protocol_rows nodetool_protocol_timeline
    nodetool_app_host nodetool_media_store nodetool_settings nodetool_secrets nodetool_server_session nodetool_net nodetool_account_server_token Qt6::Network Qt6::WebSockets
    nodetool_timeline_player_server nodetool_host_files nodetool_qt_bridge)
target_compile_options(timeline_server PRIVATE ${NT_WARNINGS})
# QML controllers include server headers, including their WebSocket types.
target_link_libraries(timeline_qml PUBLIC timeline_server)
# The save banners are tested against the real AutosaveController (M2b).
target_link_libraries(nodetool-timeline PRIVATE timeline_server)
# The save harness needs TimelineModel, which the app's QML module compiles.

# Compile the shared app registration sources once into an OBJECT library.
# Every executable that consumes ${NT_app} receives the exact object files so
# static registrars stay linked without compiling ~55 sources 33 times.
set(_nt_app_sources "")
set(_nt_app_objects "")
foreach(_src IN LISTS NT_app)
    if(_src MATCHES "^\\$<TARGET_OBJECTS:")
        list(APPEND _nt_app_objects "${_src}")
    else()
        list(APPEND _nt_app_sources "${_src}")
    endif()
endforeach()
add_library(timeline_app_objs OBJECT ${_nt_app_sources})
target_compile_options(timeline_app_objs PRIVATE ${NT_WARNINGS})
target_link_libraries(timeline_app_objs PRIVATE
    timeline_qml timeline_core timeline_decode timeline_audio timeline_server
    Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2
    PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
set(NT_app $<TARGET_OBJECTS:timeline_app_objs> ${_nt_app_objects})
target_sources(nodetool-timeline PRIVATE ${NT_app})

# Shared static libraries for headless unit tests that do not link timeline_qml
# or nodetool_timeline_player, avoiding ~48x recompilation of TimelineModel,
# TrackListModel, AutomationRecorder and PlaybackClock.
add_library(timeline_model_shared STATIC
    src/model/TimelineModel.h src/model/TimelineModel.cpp
    src/model/TrackListModel.h src/model/TrackListModel.cpp
    src/audio/automation/AutomationRecorder.h src/audio/automation/AutomationRecorder.cpp)
target_include_directories(timeline_model_shared PUBLIC
    src/model src/audio/automation
    ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback)
target_link_libraries(timeline_model_shared PUBLIC timeline_core timeline_audio Qt6::Gui Qt6::Qml)
target_compile_options(timeline_model_shared PRIVATE ${NT_WARNINGS})

add_library(timeline_playback_clock_shared STATIC
    ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
    ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp)
target_include_directories(timeline_playback_clock_shared PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback)
target_link_libraries(timeline_playback_clock_shared PUBLIC timeline_core timeline_audio Qt6::Core Qt6::Qml)
target_compile_options(timeline_playback_clock_shared PRIVATE ${NT_WARNINGS})


# Scene evaluation cost per frame (manual bench, not a ctest).
qt_add_executable(bench_scene ${NT_bench_scene})
set_target_properties(bench_scene PROPERTIES MACOSX_BUNDLE FALSE)
target_link_libraries(bench_scene PRIVATE timeline_core)

get_property(NT_TEST_CALLBACKS GLOBAL PROPERTY NT_test_callbacks)
foreach(callback IN LISTS NT_TEST_CALLBACKS)
    cmake_language(CALL ${callback})
endforeach()

# Headless stress workload. Private profiler API is pinned by the Qt version above.
qt_add_executable(tst_timeline_perf tests/tst_timeline_perf.cpp src/edit/tracks/TrackEditRegistrations.cpp
    src/edit/clipboard/ClipboardRegistrations.cpp
    src/app/startup/LocalDocumentSaver.h src/app/startup/LocalDocumentSaver.cpp)
set_target_properties(tst_timeline_perf PROPERTIES MACOSX_BUNDLE FALSE)
target_compile_options(tst_timeline_perf PRIVATE ${NT_WARNINGS})
target_link_libraries(tst_timeline_perf PRIVATE timeline_core timeline_decode timeline_server
    Qt6::GuiPrivate Qt6::QmlPrivate Qt6::QuickPrivate Qt6::Quick Qt6::QuickControls2 Qt6::Test
    PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
nt_add_timeline_qml(tst_timeline_perf OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/tst_timeline_perf_qml/NodeTool/Timeline)
add_test(NAME tst_timeline_perf_observers COMMAND tst_timeline_perf --selfcheck)
set_tests_properties(tst_timeline_perf_observers PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
find_package(Python3 REQUIRED COMPONENTS Interpreter)
add_test(NAME tst_timeline_perf_budget_checker COMMAND ${Python3_EXECUTABLE}
    ${CMAKE_CURRENT_SOURCE_DIR}/tests/measure/test_check_perf.py)
add_test(NAME tst_timeline_aot_checker COMMAND ${Python3_EXECUTABLE}
    ${CMAKE_CURRENT_SOURCE_DIR}/tests/measure/test_aot.py)
add_test(NAME tst_timeline_aot COMMAND ${Python3_EXECUTABLE}
    ${CMAKE_CURRENT_SOURCE_DIR}/tests/measure/check_aot.py
    ${CMAKE_CURRENT_BINARY_DIR}/.rcc/qmlcache ${CMAKE_CURRENT_SOURCE_DIR}/budgets/aot-hot-files.json)
foreach(scenario playback scroll zoom clip_drag note_drag model_change note_patch
        trim_drag ripple_trim keyframe_drag effect_param_drag fader_drag split paste note_nudge note_nudge_all)
    add_test(NAME tst_timeline_perf_${scenario} COMMAND ${Python3_EXECUTABLE}
        ${CMAKE_CURRENT_SOURCE_DIR}/tests/measure/check_perf.py
        --binary $<TARGET_FILE:tst_timeline_perf> --scenario ${scenario}
        --budget ${CMAKE_CURRENT_SOURCE_DIR}/budgets/ui-120hz.json
        --output ${CMAKE_CURRENT_BINARY_DIR}/perf-${scenario}.json)
    set_tests_properties(tst_timeline_perf_${scenario} PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software;QSG_RENDER_LOOP=basic;QT_SCALE_FACTOR=1;QT_FONT_DPI=96;QT_QUICK_CONTROLS_STYLE=Basic"
        TIMEOUT 360 LABELS perf RUN_SERIAL TRUE)
endforeach()

add_test(NAME tst_timeline_perf_agent COMMAND ${Python3_EXECUTABLE}
    ${CMAKE_CURRENT_SOURCE_DIR}/tests/measure/check_perf.py
    --binary $<TARGET_FILE:tst_timeline_perf> --scenario model_change --agent
    --budget ${CMAKE_CURRENT_SOURCE_DIR}/budgets/ui-120hz.json
    --output ${CMAKE_CURRENT_BINARY_DIR}/perf-agent.json)
set_tests_properties(tst_timeline_perf_agent PROPERTIES
    ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software;QSG_RENDER_LOOP=basic;QT_SCALE_FACTOR=1;QT_FONT_DPI=96;QT_QUICK_CONTROLS_STYLE=Basic"
    TIMEOUT 360 LABELS perf RUN_SERIAL TRUE)

add_test(NAME tst_timeline_perf_agent_note_patch COMMAND ${Python3_EXECUTABLE}
    ${CMAKE_CURRENT_SOURCE_DIR}/tests/measure/check_perf.py
    --binary $<TARGET_FILE:tst_timeline_perf> --scenario note_patch --agent
    --budget ${CMAKE_CURRENT_SOURCE_DIR}/budgets/ui-120hz.json
    --output ${CMAKE_CURRENT_BINARY_DIR}/perf-agent-note-patch.json)
set_tests_properties(tst_timeline_perf_agent_note_patch PROPERTIES
    ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software;QSG_RENDER_LOOP=basic;QT_SCALE_FACTOR=1;QT_FONT_DPI=96;QT_QUICK_CONTROLS_STYLE=Basic"
    TIMEOUT 360 LABELS perf RUN_SERIAL TRUE)

add_test(NAME tst_timeline_perf_undo_redo COMMAND ${Python3_EXECUTABLE}
    ${CMAKE_CURRENT_SOURCE_DIR}/tests/measure/check_perf.py
    --binary $<TARGET_FILE:tst_timeline_perf> --scenario note_patch --history
    --budget ${CMAKE_CURRENT_SOURCE_DIR}/budgets/ui-120hz.json
    --output ${CMAKE_CURRENT_BINARY_DIR}/perf-undo-redo.json)
set_tests_properties(tst_timeline_perf_undo_redo PROPERTIES
    ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software;QSG_RENDER_LOOP=basic;QT_SCALE_FACTOR=1;QT_FONT_DPI=96;QT_QUICK_CONTROLS_STYLE=Basic"
    TIMEOUT 360 LABELS perf RUN_SERIAL TRUE)

# What scripts/op-conformance.mjs and scripts/plan-conformance.mjs run: the
# app, timeline-ops and the oracle each suite in scripts/conformance/suites/
# names next to timeline-ops.
add_custom_target(conformance-helpers)
foreach(helper nodetool-timeline timeline-ops nt_assets_oracle nt_assist_oracle nt_music_oracle structure-ops targeting-ops
        timeline-gizmo-oracle track-ops tst_clipaudio tst_inspectorprimitives tst_keyframes tst_reframe tst_speed
        tst_sync tst_tempo tst_transitions)
    if(NOT TARGET ${helper})
        message(FATAL_ERROR "conformance-helpers: no target ${helper}")
    endif()
    add_dependencies(conformance-helpers ${helper})
endforeach()

if(NT_FUZZ)
    add_subdirectory(tests/fuzz)
endif()
if(NT_SANITIZER_PLANTS)
    add_subdirectory(tools/sanitizers/plants)
endif()
if(BUILD_TESTING)
    add_test(NAME timeline_player_first_configure COMMAND ${CMAKE_COMMAND}
        -S ${CMAKE_CURRENT_SOURCE_DIR}/tests/cmake/player-first
        -B ${CMAKE_CURRENT_BINARY_DIR}/player-first-configure
        -G "${CMAKE_GENERATOR}"
        "-DCMAKE_PREFIX_PATH=${CMAKE_PREFIX_PATH}"
        "-DCMAKE_CXX_COMPILER=${CMAKE_CXX_COMPILER}"
        "-DCMAKE_TOOLCHAIN_FILE=${CMAKE_TOOLCHAIN_FILE}"
        "-DQt6_DIR=${Qt6_DIR}"
        "-DFETCHCONTENT_SOURCE_DIR_NLOHMANN_JSON=${nlohmann_json_SOURCE_DIR}"
        "-DFETCHCONTENT_SOURCE_DIR_IMMER=${immer_SOURCE_DIR}")
endif()
nt_sanitizer_test_checks()
# Visual Studio does not emit compile_commands.json.
if(CMAKE_GENERATOR MATCHES "Ninja|Makefiles")
    add_test(NAME shared_qml_build_fixtures COMMAND ${CMAKE_COMMAND}
        -DNT_BUILD_DIR=${CMAKE_CURRENT_BINARY_DIR}
        -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/tests/SharedQmlBuildTest.cmake)
    add_test(NAME shared_qml_build COMMAND ${CMAKE_COMMAND}
        -DNT_BUILD_DIR=${CMAKE_CURRENT_BINARY_DIR}
        -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/tests/SharedQmlBuild.cmake)
endif()

include(cmake/TestPreferences.cmake)
nt_isolate_test_preferences()

# Each test can include the scratch-document helpers of
# timeline-player/tests/TestDocument.h, the one test-only helper header.
# Tests also skip Qt's configure-time QML import scan. Qt's executable
# finalizer runs qmlimportscanner for each target that links Qt6::Qml, about
# 3 s each, so every configure spent minutes on the tests. The scan only
# links static QML plugins. This Qt is shared and the tests import no static
# plugin of the project, so a test loses nothing. The app keeps its scan, and
# so does a test that is itself a QML module: its scan writes the qt.conf
# import paths that the tests in this folder share.
set(_nt_shared_model_sources
    src/model/TimelineModel.h src/model/TimelineModel.cpp
    src/model/TrackListModel.h src/model/TrackListModel.cpp
    src/audio/automation/AutomationRecorder.h src/audio/automation/AutomationRecorder.cpp)
set(_nt_shared_clock_sources
    ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
    ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp)
get_property(NT_DIRECTORY_TARGETS DIRECTORY PROPERTY BUILDSYSTEM_TARGETS)
foreach(target IN LISTS NT_DIRECTORY_TARGETS)
    get_target_property(nt_target_type ${target} TYPE)
    if(nt_target_type STREQUAL "EXECUTABLE")
        get_target_property(_tgt_sources ${target} SOURCES)
        get_target_property(_tgt_libs ${target} LINK_LIBRARIES)
        if(_tgt_sources AND NOT _tgt_libs MATCHES "timeline_qml")
            if("src/model/TimelineModel.cpp" IN_LIST _tgt_sources)
                list(REMOVE_ITEM _tgt_sources ${_nt_shared_model_sources})
                set_property(TARGET ${target} PROPERTY SOURCES "${_tgt_sources}")
                target_link_libraries(${target} PRIVATE timeline_model_shared)
            endif()
        endif()
        if(_tgt_sources AND NOT _tgt_libs MATCHES "timeline_qml|nodetool_timeline_player")
            if("${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp" IN_LIST _tgt_sources)
                list(REMOVE_ITEM _tgt_sources ${_nt_shared_clock_sources})
                set_property(TARGET ${target} PROPERTY SOURCES "${_tgt_sources}")
                target_link_libraries(${target} PRIVATE timeline_playback_clock_shared)
            endif()
        endif()
    endif()
    if(target MATCHES "^tst_" AND nt_target_type STREQUAL "EXECUTABLE")
        get_target_property(nt_qml_uri ${target} QT_QML_MODULE_URI)
        if(NOT nt_qml_uri)
            set_target_properties(${target} PROPERTIES QT_QML_MODULE_NO_IMPORT_SCAN TRUE)
        endif()
        target_include_directories(${target} PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/tests")
    endif()
endforeach()

if(TARGET datastore_write_module_bundle)
    foreach(ds_test IN ITEMS tst_timeline_host tst_timelinelistclient tst_assetbrowser tst_entitylibrary)
        if(TARGET ${ds_test})
            add_dependencies(${ds_test} datastore_write_module_bundle datastore_read_module_bundle)
            target_compile_definitions(${ds_test} PRIVATE
                NODETOOL_DATASTORE_MODULE_DIR="${NODETOOL_DATASTORE_MODULE_DIR}")
        endif()
    endforeach()
endif()

# Scratch scripts need kernel-owned process trees on Windows.
if(WIN32)
    add_executable(nt-scratch-job scripts/scratch-job.cpp)
    target_link_libraries(nt-scratch-job PRIVATE Qt6::Core iphlpapi ws2_32)
    target_compile_definitions(nt-scratch-job PRIVATE _WIN32_WINNT=0x0A00 WIN32_LEAN_AND_MEAN NOMINMAX)
    target_compile_options(nt-scratch-job PRIVATE ${NT_WARNINGS})
    add_dependencies(nodetool-timeline nt-scratch-job)
    set_property(TEST scratch_safety timelinelist_document_actions timelinelist_scratch timelinelist_settings_scratch
        APPEND PROPERTY ENVIRONMENT "NT_SCRATCH_JOB_HELPER=$<TARGET_FILE:nt-scratch-job>")
endif()
