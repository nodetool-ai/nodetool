cmake_minimum_required(VERSION 3.22)
project(NodeToolChat VERSION 0.1.0 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
include(CTest)
find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
if(BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test QuickTest)
endif()
qt_standard_project_setup(REQUIRES 6.12)
# Qt Multimedia is optional: with it the chat plays audio and video in the
# message, without it media opens in the system viewer.
find_package(Qt6 6.12 QUIET COMPONENTS Multimedia)
if(NOT TARGET nodetool_model_picker)
    add_subdirectory(../model-picker ${CMAKE_CURRENT_BINARY_DIR}/model-picker)
endif()
if(NOT TARGET nodetool_net)
    set(chat_build_testing ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    add_subdirectory(../net ${CMAKE_CURRENT_BINARY_DIR}/net EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${chat_build_testing})
endif()
if(NOT TARGET nodetool_qt_bridge)
    set(chat_build_testing ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    add_subdirectory(../qt-bridge ${CMAKE_CURRENT_BINARY_DIR}/qt-bridge EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${chat_build_testing})
endif()

file(GLOB chat_qml_files CONFIGURE_DEPENDS qml/*.qml)
foreach(chat_qml IN LISTS chat_qml_files)
    get_filename_component(chat_qml_name "${chat_qml}" NAME)
    set_source_files_properties("${chat_qml}" PROPERTIES QT_RESOURCE_ALIAS "${chat_qml_name}")
endforeach()
set_source_files_properties(qml/ChatMetrics.qml PROPERTIES QT_QML_SINGLETON_TYPE TRUE)
# The inline player is the shared NodeTool.MediaPlayer.
if(TARGET Qt6::Multimedia AND NOT TARGET nodetool_media_player)
    add_subdirectory(../media-player ${CMAKE_CURRENT_BINARY_DIR}/media-player)
endif()
qt_add_library(nodetool_chat STATIC)
qt_add_qml_module(nodetool_chat
    URI NodeTool.Chat
    RESOURCE_PREFIX /qt/qml
    QML_FILES
        qml/ChatMetrics.qml qml/ChatPanel.qml qml/Main.qml qml/ThreadList.qml
        qml/ConversationView.qml qml/MessageDelegate.qml qml/ChatComposer.qml
        qml/ProviderKeyDialog.qml qml/DeleteThreadDialog.qml qml/PlanCard.qml
    SOURCES
        src/model/ThreadModel.h src/model/ThreadModel.cpp
        src/model/MessageModel.h src/model/MessageModel.cpp
        src/model/Markdown.h src/model/Markdown.cpp
        src/model/RichContent.h src/model/RichContent.cpp
        src/model/PlanDocument.h src/model/PlanDocument.cpp
        src/runtime/ChatSession.h src/runtime/ChatSession.cpp
        src/runtime/ComposerRules.h src/runtime/ComposerRules.cpp
        src/runtime/CodeHighlighter.h src/runtime/CodeHighlighter.cpp
        src/server/ChatClient.h src/server/ChatClient.cpp
        src/backend/ChatBackend.h
        src/backend/ScriptedChatBackend.h src/backend/ScriptedChatBackend.cpp)
target_include_directories(nodetool_chat PUBLIC src PRIVATE src/runtime)
target_link_libraries(nodetool_chat PUBLIC nodetool_ui_primitives nodetool_model_picker nodetool_net nodetool_qt_bridge Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick Qt6::QuickControls2)
if(TARGET Qt6::Multimedia)
    target_link_libraries(nodetool_chat PUBLIC Qt6::Multimedia nodetool_media_player nodetool_media_playerplugin)
    target_compile_definitions(nodetool_chat PRIVATE NODETOOL_CHAT_MEDIA)
endif()
if(MSVC)
    target_compile_options(nodetool_chat PRIVATE /W4)
else()
    target_compile_options(nodetool_chat PRIVATE -Wall -Wextra)
endif()
qt_add_executable(nodetool-chat src/main.cpp src/appearance/AppearanceSettings.h src/appearance/AppearanceSettings.cpp)
nodetool_use_ui_primitives(nodetool-chat)
target_link_libraries(nodetool-chat PRIVATE nodetool_chat nodetool_chatplugin nodetool_model_pickerplugin)
set_target_properties(nodetool-chat PROPERTIES MACOSX_BUNDLE TRUE WIN32_EXECUTABLE TRUE
    MACOSX_BUNDLE_GUI_IDENTIFIER ai.nodetool.chat)
# The Host provider guest backend, used by the test app only. Its own tests
# are not part of this build.
if(NOT TARGET nodetool_providers)
    set(chat_build_testing ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    add_subdirectory(../providers ${CMAKE_CURRENT_BINARY_DIR}/providers EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${chat_build_testing})
endif()
# Keys (nodetool_secrets) and tool rules (nodetool_settings), without their tests.
foreach(part IN ITEMS secrets settings)
    string(REPLACE "-" "_" part_target "${part}")
    if(NOT TARGET nodetool_${part_target})
        set(chat_build_testing ${BUILD_TESTING})
        set(BUILD_TESTING OFF)
        add_subdirectory(../${part} ${CMAKE_CURRENT_BINARY_DIR}/${part} EXCLUDE_FROM_ALL)
        set(BUILD_TESTING ${chat_build_testing})
    endif()
endforeach()
# Local documents (SQLite database and write service module), without its tests.
if(NOT TARGET nodetool_documents_local)
    set(chat_build_testing ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    set(NODETOOL_DOCUMENTS_BUILD_LOCAL ON)
    set(NODETOOL_DOCUMENTS_BUILD_SERVER OFF)
    add_subdirectory(../documents ${CMAKE_CURRENT_BINARY_DIR}/documents EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${chat_build_testing})
endif()
get_target_property(CHAT_PROVIDER_GUEST_BUNDLE nodetool_providers NODETOOL_PROVIDER_GUEST_BUNDLE)
if(NOT CHAT_PROVIDER_GUEST_BUNDLE)
    set(CHAT_PROVIDER_GUEST_BUNDLE "${CMAKE_CURRENT_BINARY_DIR}/providers/provider-guest.js")
endif()
get_target_property(CHAT_SERVICE_MODULE_DIR nodetool_documents_local NODETOOL_DOCUMENTS_MODULE_DIR)
if(NOT CHAT_SERVICE_MODULE_DIR)
    set(CHAT_SERVICE_MODULE_DIR "${CMAKE_CURRENT_BINARY_DIR}/documents/modules")
endif()
# Local row reads (the read service module): the stored threads and messages.
if(NOT TARGET nodetool_rows_local)
    set(chat_build_testing ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    set(NODETOOL_ROWS_BUILD_LOCAL ON)
    set(NODETOOL_ROWS_BUILD_SERVER OFF)
    add_subdirectory(../rows ${CMAKE_CURRENT_BINARY_DIR}/rows EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${chat_build_testing})
endif()
get_target_property(CHAT_READ_MODULE_DIR nodetool_rows_local NODETOOL_ROWS_MODULE_DIR)
# Backends that run each turn through an installed agent CLI: claude, codex
# and agy. QtCore only.
add_library(nodetool_chat_cli_backends STATIC
    src/backend/CliChatBackend.h src/backend/CliChatBackend.cpp
    src/backend/ClaudeAgentChatBackend.h src/backend/ClaudeAgentChatBackend.cpp
    src/backend/CodexChatBackend.h src/backend/CodexChatBackend.cpp
    src/backend/AntigravityChatBackend.h src/backend/AntigravityChatBackend.cpp)
target_include_directories(nodetool_chat_cli_backends PUBLIC src)
target_link_libraries(nodetool_chat_cli_backends PUBLIC Qt6::Core)
if(NOT MSVC)
    target_compile_options(nodetool_chat_cli_backends PRIVATE -Wall -Wextra)
endif()
add_library(nodetool_chat_host_backend STATIC
    src/backend/HostProviderChatBackend.h src/backend/HostProviderChatBackend.cpp
    src/test_app/TestAppHost.h src/test_app/TestAppHost.cpp)
target_include_directories(nodetool_chat_host_backend PUBLIC src)
target_link_libraries(nodetool_chat_host_backend PUBLIC nodetool_chat nodetool_chat_cli_backends nodetool_providers nodetool_secrets
    nodetool_settings nodetool_datastore nodetool_documents_local nodetool_rows_local nodetool_qt_bridge)
target_compile_definitions(nodetool_chat_host_backend PUBLIC
    NODETOOL_PROVIDER_GUEST_BUNDLE="${CHAT_PROVIDER_GUEST_BUNDLE}"
    NODETOOL_SERVICE_MODULE_DIR="${CHAT_SERVICE_MODULE_DIR}"
    NODETOOL_READ_MODULE_DIR="${CHAT_READ_MODULE_DIR}")
add_dependencies(nodetool_chat_host_backend provider_guest_bundle documents_write_module_bundle rows_read_module_bundle)
if(NOT MSVC)
    target_compile_options(nodetool_chat_host_backend PRIVATE -Wall -Wextra)
endif()
# A plain executable, not a bundle: the chat against an in-process backend.
qt_add_executable(nodetool-chat-test src/test_app/main.cpp src/test_app/TestAppSettings.h src/appearance/AppearanceSettings.h src/appearance/AppearanceSettings.cpp)
nodetool_use_ui_primitives(nodetool-chat-test)
target_include_directories(nodetool-chat-test PRIVATE src)
target_link_libraries(nodetool-chat-test PRIVATE nodetool_chat nodetool_chat_host_backend nodetool_chatplugin nodetool_model_pickerplugin)
install(TARGETS nodetool-chat BUNDLE DESTINATION . RUNTIME DESTINATION bin)
install(FILES ../ui_primitives/resources/licenses/LICENSE-Inter.txt ../ui_primitives/resources/licenses/LICENSE-JetBrainsMono.txt
    ../ui_primitives/resources/licenses/LICENSE-MUI.txt ../ui_primitives/resources/licenses/LICENSE-Material-Icons.txt
    ../ui_primitives/resources/licenses/MATERIAL-ICONS.md ../ui_primitives/resources/icons/providers/README.md
    DESTINATION share/licenses/nodetool-chat)
if(APPLE)
    get_target_property(chat_qtpaths Qt6::qtpaths IMPORTED_LOCATION)
    execute_process(COMMAND "${chat_qtpaths}" --query QT_INSTALL_QML
        OUTPUT_VARIABLE CHAT_QT_QML_DIR OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
    configure_file(cmake/DereferenceQtLinks.cmake.in "${CMAKE_CURRENT_BINARY_DIR}/DereferenceQtLinks.cmake" @ONLY)
    qt_generate_deploy_script(TARGET nodetool-chat OUTPUT_SCRIPT chat_deploy_script CONTENT
        "qt_deploy_qml_imports(TARGET nodetool-chat PLUGINS_FOUND plugins_found)
include(\"${CMAKE_CURRENT_BINARY_DIR}/DereferenceQtLinks.cmake\")
qt_deploy_runtime_dependencies(EXECUTABLE \"nodetool-chat.app\" ADDITIONAL_MODULES \${plugins_found})")
else()
    qt_generate_deploy_qml_app_script(TARGET nodetool-chat OUTPUT_SCRIPT chat_deploy_script NO_UNSUPPORTED_PLATFORM_ERROR)
endif()
install(SCRIPT ${chat_deploy_script})

if(BUILD_TESTING)
    add_subdirectory(tests)
endif()
