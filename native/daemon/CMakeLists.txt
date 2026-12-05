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
# wire/ is the frame codec and message vocabulary. client/ and server/ join later.

option(NODETOOL_DAEMON_SANITIZE "Build with AddressSanitizer and UndefinedBehaviorSanitizer" OFF)
option(NODETOOL_DAEMON_TSAN "Build with ThreadSanitizer" OFF)
if(PROJECT_IS_TOP_LEVEL)
    if(NODETOOL_DAEMON_SANITIZE)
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

if(BUILD_TESTING)
    add_executable(tst_daemon_wire tests/tst_daemon_wire.cpp)
    target_link_libraries(tst_daemon_wire PRIVATE nodetool_daemon_wire)
    if(NOT MSVC)
        target_compile_options(tst_daemon_wire PRIVATE -Wall -Wextra)
    endif()
    add_test(NAME daemon_wire COMMAND tst_daemon_wire)
endif()
