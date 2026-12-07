cmake_minimum_required(VERSION 3.28)
project(NodeToolAppHost LANGUAGES C CXX)

if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

find_package(Qt6 REQUIRED COMPONENTS Core Network)

# Each dependency is added once, by whichever project reaches it first.
macro(_app_host_add target dir)
    if(NOT TARGET ${target})
        set(_app_host_saved_build_testing "${BUILD_TESTING}")
        set(BUILD_TESTING OFF)
        add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../${dir}" "${CMAKE_CURRENT_BINARY_DIR}/${target}" EXCLUDE_FROM_ALL)
        set(BUILD_TESTING "${_app_host_saved_build_testing}")
    endif()
endmacro()

# Another project may have added documents or rows with one backend only.
# Their CMake files guard each target, so adding them again adds the missing one.
foreach(backend IN ITEMS local server)
    string(TOUPPER "${backend}" upper)
    if(NOT TARGET nodetool_documents_${backend})
        set(NODETOOL_DOCUMENTS_BUILD_LOCAL OFF)
        set(NODETOOL_DOCUMENTS_BUILD_SERVER OFF)
        set(NODETOOL_DOCUMENTS_BUILD_${upper} ON)
        _app_host_add(nodetool_documents_${backend} documents)
    endif()
    if(NOT TARGET nodetool_rows_${backend})
        set(NODETOOL_ROWS_BUILD_LOCAL OFF)
        set(NODETOOL_ROWS_BUILD_SERVER OFF)
        set(NODETOOL_ROWS_BUILD_${upper} ON)
        _app_host_add(nodetool_rows_${backend} rows)
    endif()
endforeach()
_app_host_add(nodetool_server_session server-session)
_app_host_add(nodetool_media_store media-store)
_app_host_add(nodetool_settings settings)
_app_host_add(nodetool_secrets secrets)
# The daemon client and the nodetool-daemon executable (docs/plans/native-apps/daemon.md,
# section 3).
find_package(Threads REQUIRED)
_app_host_add(nodetool_daemon_client daemon)

# The shared host composition (D2 of docs/plans/native-apps/node-editor-migration.md),
# with its Services (services.h): the endpoint resolver, the provider sidecar
# start (QProcess), the quit on SIGTERM and SIGINT (quit_signals.h) and the
# typed group clients.
add_library(nodetool_app_host STATIC src/app_host.cpp src/endpoint.cpp src/providers.cpp src/quit_signals.cpp
    src/sidecar.cpp src/assets.cpp src/assets_session.cpp)
target_include_directories(nodetool_app_host PUBLIC include)
target_compile_features(nodetool_app_host PUBLIC cxx_std_20)
target_link_libraries(nodetool_app_host
    PUBLIC nodetool_core nodetool_datastore nodetool_documents nodetool_rows nodetool_media_store
           nodetool_settings nodetool_secrets nodetool_server_session nodetool_net Qt6::Core
    PRIVATE nodetool_documents_local nodetool_documents_server nodetool_rows_local nodetool_rows_server Qt6::Network)
if(TARGET nodetool_daemon_client)
    target_link_libraries(nodetool_app_host PUBLIC nodetool_daemon_client)
    target_compile_definitions(nodetool_app_host PUBLIC NODETOOL_APP_HOST_DAEMON=1)
endif()
if(NOT MSVC)
    target_compile_options(nodetool_app_host PRIVATE -Wall -Wextra)
endif()

# The scripted Providers of app and panel tests (services_fake.h).
add_library(nodetool_app_host_services_fake STATIC src/services_fake.cpp)
target_link_libraries(nodetool_app_host_services_fake PUBLIC nodetool_app_host)
if(NOT MSVC)
    target_compile_options(nodetool_app_host_services_fake PRIVATE -Wall -Wextra)
endif()

# Builds nodetool-daemon with `target` and puts it, with the nodetool-migrate
# helper and migrate.bin in `modules`, beside that executable, where the client
# looks for the daemon (daemon.md 6.2) and the daemon for its helper (section 8).
# The same `modules` folder gets documents.bin and reads.bin, which the daemon
# does not read: they are the service modules of the in-process store, which
# openLocal uses while LocalOwner::Auto resolves to InProcess.
# The macOS package copies all of it into the bundle (native/timeline/scripts/package-macos.sh).
function(nodetool_app_host_ship_daemon target)
    if(NOT TARGET nodetool-daemon)
        return()
    endif()
    get_target_property(_ship_dir ${target} RUNTIME_OUTPUT_DIRECTORY)
    if(NOT _ship_dir)
        get_target_property(_ship_dir ${target} BINARY_DIR)
    endif()
    get_target_property(_shipped nodetool-daemon NODETOOL_DAEMON_SHIPPED_DIR)
    if(NOT _shipped)
        set_target_properties(nodetool-daemon PROPERTIES
            RUNTIME_OUTPUT_DIRECTORY "${_ship_dir}" NODETOOL_DAEMON_SHIPPED_DIR "${_ship_dir}")
        if(TARGET nodetool-migrate)
            set_target_properties(nodetool-migrate PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${_ship_dir}")
        endif()
        if(TARGET datastore_write_module_bundle AND TARGET datastore_read_module_bundle)
            add_custom_target(nodetool_app_host_service_modules
                COMMAND ${CMAKE_COMMAND} -E make_directory "${_ship_dir}/modules"
                COMMAND ${CMAKE_COMMAND} -E copy_if_different
                        "${NODETOOL_DATASTORE_MODULE_DIR}/documents.bin" "${NODETOOL_DATASTORE_MODULE_DIR}/documents.manifest.json"
                        "${NODETOOL_DATASTORE_MODULE_DIR}/reads.bin" "${NODETOOL_DATASTORE_MODULE_DIR}/reads.manifest.json"
                        "${_ship_dir}/modules"
                VERBATIM)
            add_dependencies(nodetool_app_host_service_modules datastore_write_module_bundle datastore_read_module_bundle)
        endif()
    elseif(NOT _shipped STREQUAL _ship_dir)
        message(FATAL_ERROR "nodetool-daemon already ships in ${_shipped}, not in ${_ship_dir}")
    endif()
    add_dependencies(${target} nodetool-daemon)
    if(TARGET nodetool_app_host_service_modules)
        add_dependencies(${target} nodetool_app_host_service_modules)
    endif()
endfunction()

if(BUILD_TESTING)
    find_package(Qt6 REQUIRED COMPONENTS Test Network)
    add_executable(tst_app_host tests/tst_app_host.cpp)
    set_target_properties(tst_app_host PROPERTIES AUTOMOC ON)
    target_link_libraries(tst_app_host PRIVATE nodetool_app_host Qt6::Test Qt6::Network)
    # The daemon cases start the daemon the way an app does: the one beside the test.
    nodetool_app_host_ship_daemon(tst_app_host)
    add_test(NAME app_host COMMAND tst_app_host)
    # The daemon case waits for the 30 s idle exit.
    set_tests_properties(app_host PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen" TIMEOUT 300)
endif()
