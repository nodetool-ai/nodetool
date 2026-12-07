cmake_minimum_required(VERSION 3.28)
project(NodeToolProtocol LANGUAGES CXX)

if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

if(NOT TARGET nlohmann_json::nlohmann_json)
    find_package(nlohmann_json QUIET)
    if(NOT nlohmann_json_FOUND)
        include(FetchContent)
        FetchContent_Declare(nlohmann_json
            URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
            URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
            EXCLUDE_FROM_ALL)
        FetchContent_MakeAvailable(nlohmann_json)
    endif()
endif()

function(_nodetool_protocol_warnings target)
    if(MSVC)
        # The generated codecs and validators exceed the default COFF section limit (C1128).
        target_compile_options(${target} PRIVATE /W4 /bigobj)
    else()
        target_compile_options(${target} PRIVATE -Wall -Wextra)
    endif()
endfunction()

# Shared Qt-free validation runtime, schema rules, and single-pass JSON refsOf scanner.
if(NOT TARGET nodetool_protocol_common)
    add_library(nodetool_protocol_common STATIC
        src/validation.cpp
        src/refs.cpp
        src/rules.cpp
    )
    target_include_directories(nodetool_protocol_common PUBLIC include)
    target_compile_features(nodetool_protocol_common PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_common PUBLIC nlohmann_json::nlohmann_json)
    _nodetool_protocol_warnings(nodetool_protocol_common)
endif()

# Row domain codecs + validators (assets, jobs, threads, messages, projects).
if(NOT TARGET nodetool_protocol_rows)
    add_library(nodetool_protocol_rows STATIC
        src/generated/assets_codecs.cpp
        src/generated/assets_validators.cpp
        src/generated/jobs_codecs.cpp
        src/generated/jobs_validators.cpp
        src/generated/threads_codecs.cpp
        src/generated/threads_validators.cpp
        src/generated/messages_codecs.cpp
        src/generated/messages_validators.cpp
        src/generated/projects_codecs.cpp
        src/generated/projects_validators.cpp
    )
    target_include_directories(nodetool_protocol_rows PUBLIC include)
    target_compile_features(nodetool_protocol_rows PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_rows PUBLIC nodetool_protocol_common)
    _nodetool_protocol_warnings(nodetool_protocol_rows)
endif()

# Timeline document + save input codecs and strict validators.
if(NOT TARGET nodetool_protocol_timeline)
    add_library(nodetool_protocol_timeline STATIC
        src/generated/timeline_codecs.cpp
        src/generated/timeline_validators.cpp
    )
    target_include_directories(nodetool_protocol_timeline PUBLIC include)
    target_compile_features(nodetool_protocol_timeline PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_timeline PUBLIC nodetool_protocol_common)
    _nodetool_protocol_warnings(nodetool_protocol_timeline)
endif()

# Workflows graph + save input codecs and strict validators.
if(NOT TARGET nodetool_protocol_workflows)
    add_library(nodetool_protocol_workflows STATIC
        src/generated/workflows_codecs.cpp
        src/generated/workflows_validators.cpp
    )
    target_include_directories(nodetool_protocol_workflows PUBLIC include)
    target_compile_features(nodetool_protocol_workflows PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_workflows PUBLIC nodetool_protocol_common)
    _nodetool_protocol_warnings(nodetool_protocol_workflows)
endif()

# Scripts document + save input codecs and strict validators.
if(NOT TARGET nodetool_protocol_scripts)
    add_library(nodetool_protocol_scripts STATIC
        src/generated/scripts_codecs.cpp
        src/generated/scripts_validators.cpp
    )
    target_include_directories(nodetool_protocol_scripts PUBLIC include)
    target_compile_features(nodetool_protocol_scripts PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_scripts PUBLIC nodetool_protocol_common)
    _nodetool_protocol_warnings(nodetool_protocol_scripts)
endif()

# Storyboards document + save input codecs and strict validators.
if(NOT TARGET nodetool_protocol_storyboards)
    add_library(nodetool_protocol_storyboards STATIC
        src/generated/storyboards_codecs.cpp
        src/generated/storyboards_validators.cpp
    )
    target_include_directories(nodetool_protocol_storyboards PUBLIC include)
    target_compile_features(nodetool_protocol_storyboards PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_storyboards PUBLIC nodetool_protocol_common)
    _nodetool_protocol_warnings(nodetool_protocol_storyboards)
endif()

# Sketch (image document) + save input codecs and strict validators.
if(NOT TARGET nodetool_protocol_sketch)
    add_library(nodetool_protocol_sketch STATIC
        src/generated/sketch_codecs.cpp
        src/generated/sketch_validators.cpp
    )
    target_include_directories(nodetool_protocol_sketch PUBLIC include)
    target_compile_features(nodetool_protocol_sketch PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_sketch PUBLIC nodetool_protocol_common)
    _nodetool_protocol_warnings(nodetool_protocol_sketch)
endif()

# JS script document + save input codecs and strict validators.
if(NOT TARGET nodetool_protocol_jsscript)
    add_library(nodetool_protocol_jsscript STATIC
        src/generated/jsscript_codecs.cpp
        src/generated/jsscript_validators.cpp
    )
    target_include_directories(nodetool_protocol_jsscript PUBLIC include)
    target_compile_features(nodetool_protocol_jsscript PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_jsscript PUBLIC nodetool_protocol_common)
    _nodetool_protocol_warnings(nodetool_protocol_jsscript)
endif()

# Mini app document + save input codecs and strict validators.
if(NOT TARGET nodetool_protocol_application)
    add_library(nodetool_protocol_application STATIC
        src/generated/application_codecs.cpp
        src/generated/application_validators.cpp
    )
    target_include_directories(nodetool_protocol_application PUBLIC include)
    target_compile_features(nodetool_protocol_application PUBLIC cxx_std_20)
    target_link_libraries(nodetool_protocol_application PUBLIC nodetool_protocol_common)
    _nodetool_protocol_warnings(nodetool_protocol_application)
endif()

# Umbrella target for consumers that want all generated protocol domains.
if(NOT TARGET nodetool_protocol)
    add_library(nodetool_protocol INTERFACE)
    target_link_libraries(nodetool_protocol INTERFACE
        nodetool_protocol_common
        nodetool_protocol_rows
        nodetool_protocol_timeline
        nodetool_protocol_workflows
        nodetool_protocol_scripts
        nodetool_protocol_storyboards
        nodetool_protocol_sketch
        nodetool_protocol_jsscript
        nodetool_protocol_application
    )
endif()

if(PROJECT_IS_TOP_LEVEL AND BUILD_TESTING)
    add_executable(tst_protocol tests/tst_protocol.cpp)
    target_link_libraries(tst_protocol PRIVATE nodetool_protocol)
    _nodetool_protocol_warnings(tst_protocol)
    add_test(NAME tst_protocol COMMAND tst_protocol)

    add_executable(protocol_parity_cli tests/protocol_parity_cli.cpp)
    target_link_libraries(protocol_parity_cli PRIVATE nodetool_protocol)
    _nodetool_protocol_warnings(protocol_parity_cli)
endif()
