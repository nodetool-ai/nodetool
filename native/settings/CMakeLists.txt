cmake_minimum_required(VERSION 3.28)
project(NodeToolSettings LANGUAGES CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)

if(NOT TARGET nodetool_core)
    add_subdirectory(../core core)
endif()
if(NOT TARGET nodetool_server_session)
    set(_settings_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../server-session" "${CMAKE_CURRENT_BINARY_DIR}/nodetool_server_session" EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_settings_saved_build_testing}")
endif()
# The JSON library of the graph runner and the account library, same version.
if(NOT TARGET nlohmann_json::nlohmann_json)
    include(FetchContent)
    FetchContent_Declare(nlohmann_json
        URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
        URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
        EXCLUDE_FROM_ALL)
    FetchContent_MakeAvailable(nlohmann_json)
endif()

# Settings: the settings module through a module call (the local write
# instance), the server routers, and a memory fake.
add_library(nodetool_settings STATIC src/settings.cpp)
target_include_directories(nodetool_settings PUBLIC include)
target_link_libraries(nodetool_settings
    PUBLIC nodetool_core
    PRIVATE nodetool_server_session nlohmann_json::nlohmann_json)
if(NOT MSVC)
    target_compile_options(nodetool_settings PRIVATE -Wall -Wextra)
endif()

if(BUILD_TESTING)
    add_executable(tst_settings tests/tst_settings.cpp)
    target_link_libraries(tst_settings PRIVATE nodetool_settings nodetool_server_session nlohmann_json::nlohmann_json)
    foreach(case IN ITEMS module corrupt server session memory concurrent)
        add_test(NAME settings_${case} COMMAND tst_settings ${case})
        set_tests_properties(settings_${case} PROPERTIES TIMEOUT 60)
    endforeach()
endif()
