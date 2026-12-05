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

find_package(Qt6 REQUIRED COMPONENTS Core)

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
endforeach()
if(NOT TARGET nodetool_rows_local)
    set(NODETOOL_ROWS_BUILD_LOCAL ON)
    set(NODETOOL_ROWS_BUILD_SERVER ON)
    _app_host_add(nodetool_rows_local rows)
endif()
_app_host_add(nodetool_server_session server-session)
_app_host_add(nodetool_media_store media-store)
_app_host_add(nodetool_settings settings)
_app_host_add(nodetool_secrets secrets)

# The shared host composition (D2 of docs/plans/native-apps/node-editor-migration.md).
add_library(nodetool_app_host STATIC src/app_host.cpp)
target_include_directories(nodetool_app_host PUBLIC include)
target_compile_features(nodetool_app_host PUBLIC cxx_std_20)
target_link_libraries(nodetool_app_host
    PUBLIC nodetool_core nodetool_datastore nodetool_documents nodetool_rows nodetool_media_store
           nodetool_settings nodetool_secrets nodetool_server_session Qt6::Core
    PRIVATE nodetool_documents_local nodetool_documents_server nodetool_rows_local nodetool_rows_server)
if(NOT MSVC)
    target_compile_options(nodetool_app_host PRIVATE -Wall -Wextra)
endif()

if(BUILD_TESTING)
    find_package(Qt6 REQUIRED COMPONENTS Test Network)
    add_executable(tst_app_host tests/tst_app_host.cpp)
    set_target_properties(tst_app_host PROPERTIES AUTOMOC ON)
    target_link_libraries(tst_app_host PRIVATE nodetool_app_host Qt6::Test Qt6::Network)
    add_test(NAME app_host COMMAND tst_app_host)
    set_tests_properties(app_host PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen" TIMEOUT 120)
endif()
