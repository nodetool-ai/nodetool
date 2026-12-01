find_package(Qt6 6.12 REQUIRED COMPONENTS QuickControls2 Network Svg)

option(GAME_EDITOR_CHAT "Enable NodeTool.Chat assistant panel in game editor" OFF)
option(GAME_EDITOR_MEDIA_PLAYER "Enable Qt Multimedia preview in game editor" ON)

if(NOT TARGET nodetool_ui_primitives)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../ui_primitives"
                   "${CMAKE_CURRENT_BINARY_DIR}/ui_primitives"
                   EXCLUDE_FROM_ALL)
endif()

if(NOT TARGET nodetool_dock)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../dock"
                   "${CMAKE_CURRENT_BINARY_DIR}/dock"
                   EXCLUDE_FROM_ALL)
endif()

set(GAME_EDITOR_HAS_MEDIA_PLAYER OFF)
if(GAME_EDITOR_MEDIA_PLAYER)
  find_package(Qt6 6.12 QUIET COMPONENTS Multimedia)
  if(TARGET Qt6::Multimedia AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/../media-player/CMakeLists.txt")
    if(NOT TARGET nodetool_media_player)
      add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../media-player"
                       "${CMAKE_CURRENT_BINARY_DIR}/media-player"
                       EXCLUDE_FROM_ALL)
    endif()
    set(GAME_EDITOR_HAS_MEDIA_PLAYER ON)
  endif()
endif()

set(GAME_EDITOR_HAS_CHAT OFF)
if(GAME_EDITOR_CHAT)
  find_package(Qt6 6.12 QUIET COMPONENTS WebSockets QuickTest)
  if(TARGET Qt6::WebSockets AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/../chat/CMakeLists.txt")
    if(NOT TARGET nodetool_chat)
      add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../chat"
                       "${CMAKE_CURRENT_BINARY_DIR}/chat"
                       EXCLUDE_FROM_ALL)
    endif()
    set(GAME_EDITOR_HAS_CHAT ON)
  endif()
endif()

add_library(game_editor_model
  src/editor/AddableComponentModel.cpp
  src/editor/AddableComponentModel.h
  src/editor/EditorController.cpp
  src/editor/EditorController.h
  src/editor/EntityTreeModel.cpp
  src/editor/EntityTreeModel.h
  src/editor/InspectorModel.cpp
  src/editor/InspectorModel.h
  src/editor/SceneListModel.cpp
  src/editor/SceneListModel.h)
target_include_directories(game_editor_model PUBLIC src)
target_link_libraries(game_editor_model PUBLIC game_core game_render Qt6::Network)

qt_add_library(game_editor_qml STATIC)
foreach(qml_name
    Editor
    GameToolbar
    GameNoticesBar
    GameStatusBar
    HierarchyPanel
    ViewportPanel
    ViewportToolbar
    InspectorPanel
    ComponentFieldRow)
  set_source_files_properties(qml/${qml_name}.qml PROPERTIES QT_RESOURCE_ALIAS ${qml_name}.qml)
endforeach()
qt_add_qml_module(game_editor_qml
  URI NodeTool.GameEditor
  VERSION 1.0
  RESOURCE_PREFIX "/qt/qml"
  OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/NodeTool/GameEditor"
  NO_CACHEGEN
  SOURCES
    src/editor/EditorBootstrap.h
    src/editor/EditorBootstrap.cpp
  QML_FILES
    qml/Editor.qml
    qml/GameToolbar.qml
    qml/GameNoticesBar.qml
    qml/GameStatusBar.qml
    qml/HierarchyPanel.qml
    qml/ViewportPanel.qml
    qml/ViewportToolbar.qml
    qml/InspectorPanel.qml
    qml/ComponentFieldRow.qml)
target_link_libraries(game_editor_qml PUBLIC
  game_editor_model
  nodetool_ui_primitives
  nodetool_dock
  Qt6::QuickControls2)
if(GAME_EDITOR_HAS_MEDIA_PLAYER)
  target_link_libraries(game_editor_qml PUBLIC nodetool_media_player nodetool_media_playerplugin)
  target_compile_definitions(game_editor_qml PUBLIC GAME_EDITOR_HAS_MEDIA_PLAYER=1)
endif()
if(GAME_EDITOR_HAS_CHAT)
  target_link_libraries(game_editor_qml PUBLIC nodetool_chat nodetool_chatplugin nodetool_model_pickerplugin)
  target_compile_definitions(game_editor_qml PUBLIC GAME_EDITOR_HAS_CHAT=1)
endif()

add_executable(game-editor src/editor/Main.cpp)
target_link_libraries(game-editor PRIVATE game_editor_qml game_editor_qmlplugin Qt6::QuickControls2)
nodetool_use_dock(game-editor)

if(BUILD_TESTING)
  add_executable(game-editor-tests tests/EditorTest.cpp)
  target_link_libraries(game-editor-tests PRIVATE game_editor_model Qt6::Test)
  add_test(NAME native-game-editor COMMAND game-editor-tests)
  set_tests_properties(native-game-editor PROPERTIES LABELS "player;editor" ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
  add_test(NAME native-game-editor-ui COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/editor_ui_test.py $<TARGET_FILE:game-editor>)
  set_tests_properties(native-game-editor-ui PROPERTIES LABELS "player;editor")

  add_executable(game-editor-gesture-tests tests/EditorGestureTest.cpp)
  target_link_libraries(game-editor-gesture-tests PRIVATE game_editor_qml game_editor_qmlplugin Qt6::QuickControls2 Qt6::Test)
  nodetool_use_dock(game-editor-gesture-tests)
  add_test(NAME native-game-editor-gestures COMMAND game-editor-gesture-tests)
  set_tests_properties(native-game-editor-gestures PROPERTIES LABELS "player;editor")
endif()
qt_finalize_target(game-editor)
