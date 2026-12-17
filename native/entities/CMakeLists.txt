# NodeTool.Entities: the entity panel, its editor and the entity cards. Hosts
# feed the panel an EntitySource. It depends on the UI primitives and
# NodeTool.Media only.
cmake_minimum_required(VERSION 3.28)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    project(NodeToolEntities LANGUAGES C CXX)
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)
    include(CTest)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui Qml Quick QuickControls2 Svg)
    qt_standard_project_setup(REQUIRES 6.12)
endif()

if(NOT TARGET nodetool_ui_primitives)
    add_subdirectory(../ui_primitives ${CMAKE_CURRENT_BINARY_DIR}/ui_primitives)
endif()
if(NOT TARGET nodetool_media)
    # A standalone build does not build the media tests.
    set(_entities_saved_build_testing "${BUILD_TESTING}")
    if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        set(BUILD_TESTING OFF)
    endif()
    add_subdirectory(../media ${CMAKE_CURRENT_BINARY_DIR}/media)
    set(BUILD_TESTING "${_entities_saved_build_testing}")
endif()
set_source_files_properties(qml/EntityKind.qml PROPERTIES QT_QML_SINGLETON_TYPE TRUE)
qt_add_library(nodetool_entities STATIC)
qt_add_qml_module(nodetool_entities
    URI NodeTool.Entities
    RESOURCE_PREFIX /qt/qml
    OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/NodeTool/Entities
    QML_FILES qml/EntityKind.qml qml/EntityCard.qml qml/EntityImagePickerDialog.qml
        qml/EntityEditorDialog.qml qml/EntityPanel.qml
    SOURCES src/EntitySource.h src/EntitySource.cpp)
target_include_directories(nodetool_entities PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(nodetool_entities PUBLIC nodetool_ui_primitives nodetool_media)
target_link_libraries(nodetool_entities PUBLIC Qt6::Core Qt6::Qml Qt6::Quick Qt6::QuickControls2)

# Links the package and its static plugins into an executable, and imports them.
function(nodetool_use_entities target)
    nodetool_use_ui_primitives(${target})
    get_target_property(already_added ${target} NODETOOL_ENTITIES_PLUGIN_IMPORTED)
    if(already_added)
        return()
    endif()
    target_link_libraries(${target} PRIVATE nodetool_entities nodetool_entitiesplugin nodetool_mediaplugin)
    set_property(TARGET ${target} PROPERTY NODETOOL_ENTITIES_PLUGIN_IMPORTED TRUE)
endfunction()

if(BUILD_TESTING)
    find_package(Qt6 6.12 REQUIRED COMPONENTS Test)
    qt_add_executable(entities-tests tests/tst_entities.cpp)
    target_link_libraries(entities-tests PRIVATE Qt6::Test Qt6::Quick)
    nodetool_use_entities(entities-tests)
    add_test(NAME entities-tests COMMAND entities-tests)

    qt_add_executable(tst_entity_panel tests/tst_entity_panel.cpp tests/FakeEntitySource.h)
    target_link_libraries(tst_entity_panel PRIVATE Qt6::Test Qt6::Quick Qt6::QuickControls2)
    nodetool_use_entities(tst_entity_panel)
    add_test(NAME tst_entity_panel COMMAND tst_entity_panel)

    set_target_properties(entities-tests tst_entity_panel PROPERTIES WIN32_EXECUTABLE FALSE MACOSX_BUNDLE FALSE)
    set_tests_properties(entities-tests tst_entity_panel PROPERTIES
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endif()
