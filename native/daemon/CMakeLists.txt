cmake_minimum_required(VERSION 3.28)
project(NodeToolDaemon LANGUAGES CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

# The NodeTool daemon (docs/plans/native-apps/daemon.md, section 12).
# wire/ is the frame codec and message vocabulary, client/ the client library,
# server/ the nodetool-daemon executable.

option(NODETOOL_DAEMON_SANITIZE "Build with AddressSanitizer and UndefinedBehaviorSanitizer" OFF)
option(NODETOOL_DAEMON_TSAN "Build with ThreadSanitizer" OFF)
if(PROJECT_IS_TOP_LEVEL)
    if(NODETOOL_DAEMON_SANITIZE AND MSVC)
        # MSVC has AddressSanitizer only.
        add_compile_options(/fsanitize=address)
    elseif(NODETOOL_DAEMON_SANITIZE)
        add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer -fno-sanitize-recover=undefined)
        add_link_options(-fsanitize=address,undefined)
    endif()
    if(NODETOOL_DAEMON_TSAN)
        add_compile_options(-fsanitize=thread)
        add_link_options(-fsanitize=thread)
    endif()
endif()

if(NOT TARGET nodetool_core)
    set(_daemon_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../core ${CMAKE_CURRENT_BINARY_DIR}/core EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_daemon_saved_build_testing}")
endif()

# The JSON library the graph runner uses, at the same version. A parent
# project that already declared it shares its target.
if(NOT TARGET nlohmann_json::nlohmann_json)
    include(FetchContent)
    FetchContent_Declare(nlohmann_json
        URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
        URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
        EXCLUDE_FROM_ALL)
    FetchContent_MakeAvailable(nlohmann_json)
endif()

add_subdirectory(wire)

option(NODETOOL_DAEMON_BUILD_SERVER "Build the nodetool-daemon executable and the client library" ON)
option(NODETOOL_DAEMON_TEST_HOOKS "Build the daemon with the fault hooks of daemon.md 9.3" ${BUILD_TESTING})

if(NODETOOL_DAEMON_BUILD_SERVER)
    # The service interfaces the client implements, without their local or server backends.
    set(_daemon_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    if(NOT TARGET nodetool_documents)
        set(NODETOOL_DOCUMENTS_BUILD_LOCAL OFF CACHE BOOL "" FORCE)
        set(NODETOOL_DOCUMENTS_BUILD_SERVER OFF CACHE BOOL "" FORCE)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../documents ${CMAKE_CURRENT_BINARY_DIR}/documents EXCLUDE_FROM_ALL)
    endif()
    if(NOT TARGET nodetool_rows)
        set(NODETOOL_ROWS_BUILD_LOCAL OFF CACHE BOOL "" FORCE)
        set(NODETOOL_ROWS_BUILD_SERVER OFF CACHE BOOL "" FORCE)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../rows ${CMAKE_CURRENT_BINARY_DIR}/rows EXCLUDE_FROM_ALL)
    endif()
    set(BUILD_TESTING "${_daemon_saved_build_testing}")
    # writer.lock, nodetool-migrate and its migrate.bin, and the SQLite and image
    # libraries of the graph runner. The daemon links no Datastore and no graph
    # runner, so a build of the daemon alone configures neither. A parent
    # project that added native/datastore already keeps its own choice.
    if(NOT TARGET nodetool_writer_lock)
        set(BUILD_TESTING OFF)
        set(NODETOOL_DATASTORE_BUILD_STORE OFF)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../datastore ${CMAKE_CURRENT_BINARY_DIR}/datastore EXCLUDE_FROM_ALL)
        set(BUILD_TESTING "${_daemon_saved_build_testing}")
    endif()
    find_package(Threads REQUIRED)
    # The value formats and the master key entry of secrets.v1 (D9).
    if(NOT TARGET nodetool_secret_crypto)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../secrets/crypto ${CMAKE_CURRENT_BINARY_DIR}/secret_crypto EXCLUDE_FROM_ALL)
    endif()
    # The generated validators of the document kinds (Q25, daemon-native-store.md).
    if(NOT TARGET nodetool_protocol)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../protocol ${CMAKE_CURRENT_BINARY_DIR}/protocol EXCLUDE_FROM_ALL)
    endif()
    add_subdirectory(client)
    add_subdirectory(scheduler)
    add_subdirectory(server)
endif()

if(BUILD_TESTING)
    add_executable(tst_daemon_wire tests/tst_daemon_wire.cpp)
    target_link_libraries(tst_daemon_wire PRIVATE nodetool_daemon_wire)
    if(NOT MSVC)
        target_compile_options(tst_daemon_wire PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME daemon_wire COMMAND tst_daemon_wire)
    if(TARGET nodetool-daemon)
        add_subdirectory(tests)
    endif()
endif()
