cmake_minimum_required(VERSION 3.24)
project(NodeToolDocumentCores LANGUAGES CXX)

if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

option(NODETOOL_DOCUMENT_CORES_BUILD_NAPI "Build the Node-API v8 native addon (.node)" ${PROJECT_IS_TOP_LEVEL})
option(NODETOOL_DOCUMENT_CORES_BUILD_CLI "Build the static C++20 smoke and workflow CLI harnesses" ${PROJECT_IS_TOP_LEVEL})
option(NODETOOL_DOCUMENT_CORES_SANITIZE "Build with AddressSanitizer and UndefinedBehaviorSanitizer" OFF)

if(PROJECT_IS_TOP_LEVEL AND NODETOOL_DOCUMENT_CORES_SANITIZE)
    if(MSVC)
        add_compile_options(/fsanitize=address)
    else()
        add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer -fno-sanitize-recover=undefined)
        add_link_options(-fsanitize=address,undefined)
    endif()
endif()

# Reuse nlohmann_json::nlohmann_json if a parent project (such as native/daemon)
# already declared it. Otherwise reuse the cached local daemon checkout when
# present, falling back to FetchContent at the same pinned v3.11.3 version.
if(NOT TARGET nlohmann_json::nlohmann_json)
    set(_cached_nlohmann "${CMAKE_CURRENT_LIST_DIR}/../daemon/build-release/_deps/nlohmann_json-src")
    if(EXISTS "${_cached_nlohmann}/include/nlohmann/json.hpp")
        add_library(nlohmann_json INTERFACE)
        add_library(nlohmann_json::nlohmann_json ALIAS nlohmann_json)
        target_include_directories(nlohmann_json SYSTEM INTERFACE "${_cached_nlohmann}/include")
    else()
        include(FetchContent)
        FetchContent_Declare(nlohmann_json
            URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
            URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
            EXCLUDE_FROM_ALL)
        FetchContent_MakeAvailable(nlohmann_json)
    endif()
endif()

# Qt-free C++20 common document core library shared across static native targets,
# Node N-API addon, and Emscripten WASM.
add_library(nodetool_document_cores_common STATIC
    common/save_json.cpp
    common/id_seed.cpp
    common/patch_engine.cpp
    common/smoke_core.cpp
    common/c_abi.cpp)
target_include_directories(nodetool_document_cores_common
    PUBLIC "${CMAKE_CURRENT_LIST_DIR}")
target_compile_features(nodetool_document_cores_common PUBLIC cxx_std_20)
target_link_libraries(nodetool_document_cores_common PUBLIC nlohmann_json::nlohmann_json)
if(NOT MSVC)
    target_compile_options(nodetool_document_cores_common PRIVATE -Wall -Wextra -Werror)
endif()

# Qt-free C++20 workflow document core + zero-dependency ECMAScript code inference.
add_library(nodetool_workflow_core STATIC
    workflow/code_inference.cpp
    workflow/workflow_core.cpp
    workflow/workflow_c_abi.cpp)
target_include_directories(nodetool_workflow_core
    PUBLIC "${CMAKE_CURRENT_LIST_DIR}")
target_compile_features(nodetool_workflow_core PUBLIC cxx_std_20)
target_link_libraries(nodetool_workflow_core PUBLIC nodetool_document_cores_common)
if(NOT MSVC)
    target_compile_options(nodetool_workflow_core PRIVATE -Wall -Wextra -Werror)
endif()

# Qt-free C++20 script document core.
add_library(nodetool_script_core STATIC
    script/script_core.cpp
    script/script_c_abi.cpp)
target_include_directories(nodetool_script_core
    PUBLIC "${CMAKE_CURRENT_LIST_DIR}")
target_compile_features(nodetool_script_core PUBLIC cxx_std_20)
target_link_libraries(nodetool_script_core PUBLIC nodetool_document_cores_common)
if(NOT MSVC)
    target_compile_options(nodetool_script_core PRIVATE -Wall -Wextra -Werror)
endif()

# Qt-free C++20 storyboard document core.
add_library(nodetool_storyboard_core STATIC
    storyboard/storyboard_normalize.cpp
    storyboard/storyboard_core.cpp
    storyboard/storyboard_c_abi.cpp)
target_include_directories(nodetool_storyboard_core
    PUBLIC "${CMAKE_CURRENT_LIST_DIR}")
target_compile_features(nodetool_storyboard_core PUBLIC cxx_std_20)
target_link_libraries(nodetool_storyboard_core PUBLIC nodetool_document_cores_common)
if(NOT MSVC)
    target_compile_options(nodetool_storyboard_core PRIVATE -Wall -Wextra -Werror)
endif()

# Qt-free C++20 timeline document core (zero Qt, Fable DSP, Yoga, miniaudio, ClipScene).
add_library(nodetool_timeline_core STATIC
    timeline/timeline_core.cpp
    timeline/timeline_c_abi.cpp)
target_include_directories(nodetool_timeline_core
    PUBLIC "${CMAKE_CURRENT_LIST_DIR}")
target_compile_features(nodetool_timeline_core PUBLIC cxx_std_20)
target_link_libraries(nodetool_timeline_core PUBLIC nodetool_document_cores_common)
if(NOT MSVC)
    target_compile_options(nodetool_timeline_core PRIVATE -Wall -Wextra -Werror)
endif()

# Qt-free, codec-free, zip-free, Blender-free, Jolt-free C++20 extra document cores
# (image_document/sketch, application, jsscript, game, model3d, text-document).
add_library(nodetool_extra_cores STATIC
    extras/sketch_core.cpp
    extras/application_core.cpp
    extras/jsscript_core.cpp
    extras/game_core.cpp
    extras/model3d_core.cpp
    extras/text_document_core.cpp
    extras/extras_core.cpp
    extras/extras_c_abi.cpp)
target_include_directories(nodetool_extra_cores
    PUBLIC "${CMAKE_CURRENT_LIST_DIR}")
target_compile_features(nodetool_extra_cores PUBLIC cxx_std_20)
target_link_libraries(nodetool_extra_cores PUBLIC nodetool_document_cores_common)
if(NOT MSVC)
    target_compile_options(nodetool_extra_cores PRIVATE -Wall -Wextra -Werror)
endif()

if(PROJECT_IS_TOP_LEVEL AND BUILD_TESTING)
    add_executable(tst_document_cores_common tests/tst_document_cores_common.cpp)
    target_link_libraries(tst_document_cores_common PRIVATE nodetool_document_cores_common)
    if(NOT MSVC)
        target_compile_options(tst_document_cores_common PRIVATE -Wall -Wextra -Werror)
    endif()
    add_test(NAME document_cores_common COMMAND tst_document_cores_common)

    add_executable(tst_workflow_core tests/tst_workflow_core.cpp)
    target_link_libraries(tst_workflow_core PRIVATE nodetool_workflow_core)
    if(NOT MSVC)
        target_compile_options(tst_workflow_core PRIVATE -Wall -Wextra -Werror)
    endif()
    add_test(NAME workflow_core COMMAND tst_workflow_core)

    add_executable(tst_script_core tests/tst_script_core.cpp)
    target_link_libraries(tst_script_core PRIVATE nodetool_script_core)
    if(NOT MSVC)
        target_compile_options(tst_script_core PRIVATE -Wall -Wextra -Werror)
    endif()
    add_test(NAME script_core COMMAND tst_script_core)

    add_executable(tst_storyboard_core tests/tst_storyboard_core.cpp)
    target_link_libraries(tst_storyboard_core PRIVATE nodetool_storyboard_core)
    if(NOT MSVC)
        target_compile_options(tst_storyboard_core PRIVATE -Wall -Wextra -Werror)
    endif()
    add_test(NAME storyboard_core COMMAND tst_storyboard_core)

    add_subdirectory(../protocol protocol EXCLUDE_FROM_ALL)
    add_executable(tst_storyboard_parity tests/tst_storyboard_parity.cpp)
    target_link_libraries(tst_storyboard_parity PRIVATE nodetool_storyboard_core nodetool_protocol_storyboards)
    if(NOT MSVC)
        target_compile_options(tst_storyboard_parity PRIVATE -Wall -Wextra -Werror)
    endif()
    add_test(NAME storyboard_parity COMMAND tst_storyboard_parity "${CMAKE_CURRENT_SOURCE_DIR}/tests/storyboard-parity.json")

    add_executable(tst_storyboard_normalize tests/tst_storyboard_normalize.cpp)
    target_link_libraries(tst_storyboard_normalize PRIVATE nodetool_storyboard_core)
    target_compile_definitions(tst_storyboard_normalize PRIVATE
        NT_STORYBOARD_LEGACY_FIXTURE_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/storyboard-legacy")
    if(NOT MSVC)
        target_compile_options(tst_storyboard_normalize PRIVATE -Wall -Wextra -Werror)
    endif()
    add_test(NAME storyboard_normalize COMMAND tst_storyboard_normalize)

    add_executable(tst_timeline_core tests/tst_timeline_core.cpp)
    target_link_libraries(tst_timeline_core PRIVATE nodetool_timeline_core)
    if(NOT MSVC)
        target_compile_options(tst_timeline_core PRIVATE -Wall -Wextra -Werror)
    endif()
    add_test(NAME timeline_core COMMAND tst_timeline_core)

    add_executable(tst_extra_cores tests/tst_extra_cores.cpp)
    target_link_libraries(tst_extra_cores PRIVATE nodetool_extra_cores)
    if(NOT MSVC)
        target_compile_options(tst_extra_cores PRIVATE -Wall -Wextra -Werror)
    endif()
    add_test(NAME extra_cores COMMAND tst_extra_cores)
endif()

if(NODETOOL_DOCUMENT_CORES_BUILD_CLI)
    add_executable(document_cores_smoke_cli tests/smoke_cli.cpp)
    target_link_libraries(document_cores_smoke_cli PRIVATE nodetool_document_cores_common)
    if(NOT MSVC)
        target_compile_options(document_cores_smoke_cli PRIVATE -Wall -Wextra -Werror)
    endif()

    add_executable(document_cores_workflow_cli tests/workflow_cli.cpp)
    target_link_libraries(document_cores_workflow_cli PRIVATE nodetool_workflow_core)
    if(NOT MSVC)
        target_compile_options(document_cores_workflow_cli PRIVATE -Wall -Wextra -Werror)
    endif()

    add_executable(document_cores_script_cli tests/script_cli.cpp)
    target_link_libraries(document_cores_script_cli PRIVATE nodetool_script_core)
    if(NOT MSVC)
        target_compile_options(document_cores_script_cli PRIVATE -Wall -Wextra -Werror)
    endif()

    add_executable(document_cores_storyboard_cli tests/storyboard_cli.cpp)
    target_link_libraries(document_cores_storyboard_cli PRIVATE nodetool_storyboard_core)
    if(NOT MSVC)
        target_compile_options(document_cores_storyboard_cli PRIVATE -Wall -Wextra -Werror)
    endif()

    add_executable(document_cores_timeline_cli tests/timeline_cli.cpp)
    target_link_libraries(document_cores_timeline_cli PRIVATE nodetool_timeline_core)
    if(NOT MSVC)
        target_compile_options(document_cores_timeline_cli PRIVATE -Wall -Wextra -Werror)
    endif()

    add_executable(document_cores_extra_cli tests/extra_cli.cpp)
    target_link_libraries(document_cores_extra_cli PRIVATE nodetool_extra_cores)
    if(NOT MSVC)
        target_compile_options(document_cores_extra_cli PRIVATE -Wall -Wextra -Werror)
    endif()
endif()

if(NODETOOL_DOCUMENT_CORES_BUILD_NAPI)
    if(NOT NODETOOL_NODE_INCLUDE_DIR)
        find_program(_node_exe NAMES node REQUIRED)
        execute_process(
            COMMAND "${_node_exe}" -p "require('path').resolve(require('path').dirname(process.execPath), '..', 'include', 'node')"
            OUTPUT_VARIABLE _detected_node_include
            OUTPUT_STRIP_TRAILING_WHITESPACE
            RESULT_VARIABLE _node_include_rc)
        if(_node_include_rc EQUAL 0 AND EXISTS "${_detected_node_include}/node_api.h")
            set(NODETOOL_NODE_INCLUDE_DIR "${_detected_node_include}" CACHE PATH "Path to Node.js headers containing node_api.h")
        endif()
    endif()

    if(NOT EXISTS "${NODETOOL_NODE_INCLUDE_DIR}/node_api.h")
        message(FATAL_ERROR "node_api.h not found in NODETOOL_NODE_INCLUDE_DIR='${NODETOOL_NODE_INCLUDE_DIR}'. Pass -DNODETOOL_NODE_INCLUDE_DIR=<path>.")
    endif()

    add_library(nodetool_document_cores_napi MODULE napi/document_cores_napi.cpp)
    target_link_libraries(nodetool_document_cores_napi PRIVATE
        nodetool_document_cores_common
        nodetool_workflow_core
        nodetool_script_core
        nodetool_storyboard_core
        nodetool_timeline_core
        nodetool_extra_cores)
    target_include_directories(nodetool_document_cores_napi SYSTEM PRIVATE "${NODETOOL_NODE_INCLUDE_DIR}")
    set_target_properties(nodetool_document_cores_napi PROPERTIES
        PREFIX ""
        SUFFIX ".node")
    if(APPLE)
        target_link_options(nodetool_document_cores_napi PRIVATE "-undefined" "dynamic_lookup")
    endif()
    if(NOT MSVC)
        target_compile_options(nodetool_document_cores_napi PRIVATE -Wall -Wextra -Werror)
    endif()
endif()
