cmake_minimum_required(VERSION 3.28)
project(NodeToolChatLocal VERSION 0.1.0 LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
include(CTest)
find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick)
if(BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test)
endif()
qt_standard_project_setup(REQUIRES 6.12)

# The chat UI module, with its tests when this is the top-level project.
if(NOT TARGET nodetool_chat)
    add_subdirectory(../chat ${CMAKE_CURRENT_BINARY_DIR}/chat)
endif()
# The shared host composition first: it adds the documents and rows modules
# with their local and server parts, and the daemon client.
if(NOT TARGET nodetool_app_host)
    set(chat_local_build_testing ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    add_subdirectory(../app-host ${CMAKE_CURRENT_BINARY_DIR}/app-host EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${chat_local_build_testing})
endif()
# The client of the provider sidecar, without its tests.
if(NOT TARGET nodetool_providers)
    set(chat_local_build_testing ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    add_subdirectory(../providers ${CMAKE_CURRENT_BINARY_DIR}/providers EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${chat_local_build_testing})
endif()
get_target_property(CHAT_LOCAL_PROVIDER_SIDECAR_SCRIPT nodetool_providers NODETOOL_PROVIDER_SIDECAR_SCRIPT)
if(NOT CHAT_LOCAL_PROVIDER_SIDECAR_SCRIPT)
    set(CHAT_LOCAL_PROVIDER_SIDECAR_SCRIPT "${CMAKE_CURRENT_BINARY_DIR}/providers/provider-sidecar.mjs")
endif()
# The write service module (documents) and the read service module (rows).
get_target_property(CHAT_LOCAL_SERVICE_MODULE_DIR nodetool_documents_local NODETOOL_DOCUMENTS_MODULE_DIR)
if(NOT CHAT_LOCAL_SERVICE_MODULE_DIR)
    set(CHAT_LOCAL_SERVICE_MODULE_DIR "${CMAKE_CURRENT_BINARY_DIR}/app-host/documents/modules")
endif()
get_target_property(CHAT_LOCAL_READ_MODULE_DIR nodetool_rows_local NODETOOL_ROWS_MODULE_DIR)

# Local chat: HostProviderChatBackend stores threads and messages as rows of
# the local database, and openLocalChatBackend builds it for an AppHost.
add_library(nodetool_chat_local STATIC
    src/backend/HostProviderChatBackend.h src/backend/HostProviderChatBackend.cpp
    src/local/LocalChat.h src/local/LocalChat.cpp)
target_include_directories(nodetool_chat_local PUBLIC src)
target_link_libraries(nodetool_chat_local PUBLIC nodetool_chat nodetool_app_host nodetool_providers nodetool_secrets
    nodetool_settings nodetool_datastore nodetool_documents_local nodetool_rows_local nodetool_qt_bridge Qt6::Core)
target_compile_definitions(nodetool_chat_local PUBLIC
    NODETOOL_PROVIDER_SIDECAR_SCRIPT="${CHAT_LOCAL_PROVIDER_SIDECAR_SCRIPT}"
    NODETOOL_SERVICE_MODULE_DIR="${CHAT_LOCAL_SERVICE_MODULE_DIR}"
    NODETOOL_READ_MODULE_DIR="${CHAT_LOCAL_READ_MODULE_DIR}")
add_dependencies(nodetool_chat_local provider_sidecar_bundle documents_write_module_bundle rows_read_module_bundle)
if(MSVC)
    target_compile_options(nodetool_chat_local PRIVATE /W4)
else()
    target_compile_options(nodetool_chat_local PRIVATE -Wall -Wextra)
endif()

# Copies the provider sidecar to modules/provider-sidecar.mjs beside `target`.
# The packages copy that `modules` folder, and openLocalChatBackend looks for
# the sidecar there (Contents/Resources/modules in a macOS bundle). Call it
# after nodetool_app_host_ship_daemon, which puts the other modules there.
function(nodetool_chat_local_ship_sidecar target)
    get_target_property(_guest_dir ${target} RUNTIME_OUTPUT_DIRECTORY)
    if(NOT _guest_dir)
        get_target_property(_guest_dir ${target} BINARY_DIR)
    endif()
    get_target_property(_sidecar_script nodetool_providers NODETOOL_PROVIDER_SIDECAR_SCRIPT)
    add_custom_target(${target}_provider_sidecar
        COMMAND ${CMAKE_COMMAND} -E make_directory "${_guest_dir}/modules"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different "${_sidecar_script}" "${_guest_dir}/modules/provider-sidecar.mjs"
        VERBATIM)
    add_dependencies(${target}_provider_sidecar provider_sidecar_bundle)
    add_dependencies(${target} ${target}_provider_sidecar)
endfunction()

# A plain executable, not a bundle: the chat against an in-process backend.
qt_add_executable(nodetool-chat-test src/test_app/main.cpp src/test_app/TestAppSettings.h
    src/test_app/TestAppHost.h src/test_app/TestAppHost.cpp)
nodetool_use_ui_primitives(nodetool-chat-test)
target_include_directories(nodetool-chat-test PRIVATE src)
target_link_libraries(nodetool-chat-test PRIVATE nodetool_chat_local nodetool_chat_cli_backends nodetool_chat_appearance
    nodetool_chatplugin nodetool_model_pickerplugin)
if(NOT MSVC)
    target_compile_options(nodetool-chat-test PRIVATE -Wall -Wextra)
endif()

if(BUILD_TESTING)
    add_subdirectory(tests)
endif()
