cmake_minimum_required(VERSION 3.24)
project(NodeToolQtBridge LANGUAGES CXX)

if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()

set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

find_package(Qt6 REQUIRED COMPONENTS Core)

if(NOT TARGET nodetool_core)
    add_subdirectory(../core core)
endif()

add_library(nodetool_qt_bridge STATIC
    src/receiver.cpp
)
set_target_properties(nodetool_qt_bridge PROPERTIES AUTOMOC ON)
target_include_directories(nodetool_qt_bridge PUBLIC include)
target_compile_features(nodetool_qt_bridge PUBLIC cxx_std_20)
target_link_libraries(nodetool_qt_bridge PUBLIC nodetool_core Qt6::Core)

if(BUILD_TESTING)
    find_package(Qt6 REQUIRED COMPONENTS Test)
    add_executable(tst_qt_bridge tests/tst_qt_bridge.cpp)
    set_target_properties(tst_qt_bridge PROPERTIES AUTOMOC ON)
    target_link_libraries(tst_qt_bridge PRIVATE nodetool_qt_bridge Qt6::Test)
    add_test(NAME qt_bridge COMMAND tst_qt_bridge)
    set_tests_properties(qt_bridge PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen"
        TIMEOUT 60
    )
endif()
