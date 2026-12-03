cmake_minimum_required(VERSION 3.28)
project(NodeToolHostSettings LANGUAGES CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)

if(NOT TARGET nodetool_host_core)
    add_subdirectory(../core core)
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

# Host::settings() (D29): the settings module through a module call (the
# local write instance), the server routers, and a memory fake.
add_library(nodetool_host_settings STATIC src/settings.cpp)
target_include_directories(nodetool_host_settings PUBLIC include)
target_link_libraries(nodetool_host_settings
    PUBLIC nodetool_host_core
    PRIVATE nlohmann_json::nlohmann_json)
if(NOT MSVC)
    target_compile_options(nodetool_host_settings PRIVATE -Wall -Wextra)
endif()

if(BUILD_TESTING)
    add_executable(tst_host_settings tests/tst_host_settings.cpp)
    target_link_libraries(tst_host_settings PRIVATE nodetool_host_settings nlohmann_json::nlohmann_json)
    foreach(case IN ITEMS module corrupt server memory concurrent)
        add_test(NAME host_settings_${case} COMMAND tst_host_settings ${case})
        set_tests_properties(host_settings_${case} PROPERTIES TIMEOUT 60)
    endforeach()
endif()
