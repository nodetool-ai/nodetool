cmake_minimum_required(VERSION 3.24)

if(NOT TARGET nodetool_document_cores_common)
    set(_qt_json_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    set(NODETOOL_DOCUMENT_CORES_BUILD_NAPI OFF)
    set(NODETOOL_DOCUMENT_CORES_BUILD_CLI OFF)
    add_subdirectory(../document-cores ${CMAKE_CURRENT_BINARY_DIR}/document_cores EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_qt_json_saved_build_testing}")
endif()

set(QT_NO_PRIVATE_MODULE_WARNING ON)
find_package(Qt6 6.12 REQUIRED COMPONENTS Core Qml QmlPrivate)

qt_add_library(nodetool_qt_json STATIC
    DocumentJson.h
    OrderedJson.h
    OrderedJson.cpp)
target_link_libraries(nodetool_qt_json PUBLIC
    nodetool_document_cores_common
    Qt6::Core)
target_include_directories(nodetool_qt_json PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}
    ${CMAKE_CURRENT_SOURCE_DIR}/..)

qt_add_library(nodetool_qt_qml_json STATIC
    QmlJson.h
    QmlJson.cpp)
target_link_libraries(nodetool_qt_qml_json PUBLIC
    nodetool_qt_json
    Qt6::Core
    Qt6::Qml
    PRIVATE
    Qt6::QmlPrivate)
target_include_directories(nodetool_qt_qml_json PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}
    ${CMAKE_CURRENT_SOURCE_DIR}/..)

if(BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test)
    qt_add_executable(tst_orderedjson tests/tst_orderedjson.cpp)
    target_link_libraries(tst_orderedjson PRIVATE nodetool_qt_json Qt6::Test)
    add_test(NAME tst_orderedjson COMMAND tst_orderedjson)

    qt_add_executable(tst_qmljson tests/tst_qmljson.cpp)
    target_link_libraries(tst_qmljson PRIVATE nodetool_qt_qml_json Qt6::Test)
    add_test(NAME tst_qmljson COMMAND tst_qmljson)
endif()
