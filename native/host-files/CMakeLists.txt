cmake_minimum_required(VERSION 3.28)
project(NodeToolHostFiles LANGUAGES CXX)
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
    set(_host_files_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/../server-session" "${CMAKE_CURRENT_BINARY_DIR}/nodetool_server_session" EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_host_files_saved_build_testing}")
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

# Files (host-interface-native.md, D33): the folder of a project and its
# files, through the server (Remote) or the daemon and the local disk
# (Local), and a scripted fake.
add_library(nodetool_host_files STATIC
    src/server_files.cpp
    src/local_files.cpp
    src/local_folder.cpp
    src/fake_files.cpp)
target_include_directories(nodetool_host_files PUBLIC include)
target_link_libraries(nodetool_host_files
    PUBLIC nodetool_core
    PRIVATE nodetool_server_session nodetool_net nlohmann_json::nlohmann_json)
if(NOT MSVC)
    target_compile_options(nodetool_host_files PRIVATE -Wall -Wextra)
endif()

if(BUILD_TESTING)
    add_executable(tst_host_files tests/tst_host_files.cpp)
    target_link_libraries(tst_host_files PRIVATE nodetool_host_files nlohmann_json::nlohmann_json)
    foreach(case IN ITEMS local-list local-refuse local-folder local-unsupported server-shapes)
        add_test(NAME host_files_${case} COMMAND tst_host_files ${case})
        set_tests_properties(host_files_${case} PROPERTIES TIMEOUT 60)
    endforeach()
endif()
