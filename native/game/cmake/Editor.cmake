find_package(Qt6 6.12 REQUIRED COMPONENTS QuickControls2 QuickShapes Network Svg)

option(GAME_EDITOR_CHAT "Enable NodeTool.Chat assistant panel in game editor" ON)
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

if(NOT TARGET nodetool_log_panel)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../log-panel"
                   "${CMAKE_CURRENT_BINARY_DIR}/log-panel"
                   EXCLUDE_FROM_ALL)
endif()

if(NOT TARGET nodetool_media)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../media"
                   "${CMAKE_CURRENT_BINARY_DIR}/media"
                   EXCLUDE_FROM_ALL)
endif()

if(NOT TARGET nodetool_files)
  set(GAME_SAVED_BUILD_TESTING_FILES ${BUILD_TESTING})
  set(BUILD_TESTING OFF)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../files"
                   "${CMAKE_CURRENT_BINARY_DIR}/files"
                   EXCLUDE_FROM_ALL)
  set(BUILD_TESTING ${GAME_SAVED_BUILD_TESTING_FILES})
endif()

if(NOT TARGET nodetool_project_folder)
  set(GAME_SAVED_BUILD_TESTING_PF ${BUILD_TESTING})
  set(BUILD_TESTING OFF)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../project-folder"
                   "${CMAKE_CURRENT_BINARY_DIR}/project-folder"
                   EXCLUDE_FROM_ALL)
  set(BUILD_TESTING ${GAME_SAVED_BUILD_TESTING_PF})
endif()

if(NOT TARGET nodetool_commands)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../commands"
                   "${CMAKE_CURRENT_BINARY_DIR}/commands"
                   EXCLUDE_FROM_ALL)
endif()

if(NOT TARGET nodetool_code_editor)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../code-editor"
                   "${CMAKE_CURRENT_BINARY_DIR}/code-editor"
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
# Host mode (A4a) reaches Documents and MediaStore through the shared host
# composition. Each foundation project is added once, without its tests. App host
# comes before chat, so that documents is built with its server backend.
macro(game_add_foundation target dir)
  if(NOT TARGET ${target})
    set(GAME_SAVED_BUILD_TESTING ${BUILD_TESTING})
    set(BUILD_TESTING OFF)
    add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../${dir}"
                     "${CMAKE_CURRENT_BINARY_DIR}/${dir}"
                     EXCLUDE_FROM_ALL)
    set(BUILD_TESTING ${GAME_SAVED_BUILD_TESTING})
  endif()
endmacro()
game_add_foundation(nodetool_qt_bridge qt-bridge)
game_add_foundation(nodetool_app_host app-host)

if(GAME_EDITOR_CHAT)
  find_package(Qt6 6.12 QUIET COMPONENTS WebSockets QuickTest)
  if(TARGET Qt6::WebSockets AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/../chat/CMakeLists.txt")
    if(NOT TARGET nodetool_chat)
      add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../chat"
                       "${CMAKE_CURRENT_BINARY_DIR}/chat"
                       EXCLUDE_FROM_ALL)
    endif()
    game_add_foundation(nodetool_chat_local chat-local)
    set(GAME_EDITOR_HAS_CHAT ON)
  endif()
endif()

if(NOT TARGET nodetool_core)
  # The core suite runs in its own project, keep its tests out of this one.
  set(GAME_SAVED_BUILD_TESTING ${BUILD_TESTING})
  set(BUILD_TESTING OFF)
  add_subdirectory("${CMAKE_CURRENT_SOURCE_DIR}/../core"
                   "${CMAKE_CURRENT_BINARY_DIR}/nodetool-core"
                   EXCLUDE_FROM_ALL)
  set(BUILD_TESTING ${GAME_SAVED_BUILD_TESTING})
endif()

# Storage seam of the editor (game-editor-migration A1). The only editor code
# that reads or writes the game document. It links foundation libraries, the
# headless game libraries do not.

add_library(game_editor_host STATIC
  src/editor/host/DatabaseSnapshot.cpp
  src/editor/host/DatabaseSnapshot.h
  src/editor/host/EditorFiles.cpp
  src/editor/host/EditorFiles.h
  src/editor/host/EditorMode.cpp
  src/editor/host/EditorMode.h
  src/editor/host/EditorMultiplayerHost.cpp
  src/editor/host/EditorMultiplayerHost.h
  src/editor/host/FileGameStore.cpp
  src/editor/host/FileGameStore.h
  src/editor/host/GameAssetStage.cpp
  src/editor/host/GameAssetStage.h
  src/editor/host/GameHost.cpp
  src/editor/host/HostGameAssetStage.cpp
  src/editor/host/HostGameAssetStage.h
  src/editor/host/GameHost.h
  src/editor/host/GameStore.h
  src/editor/host/GameWorkspaceModel.cpp
  src/editor/host/GameWorkspaceModel.h
  src/editor/host/HostGameStore.cpp
  src/editor/host/HostGameStore.h
)
target_include_directories(game_editor_host PUBLIC src)
target_link_libraries(game_editor_host PUBLIC game_core game_replication nodetool_core nodetool_net nodetool_server_session
  nodetool_documents nodetool_media_store nodetool_qt_bridge nodetool_app_host
  nodetool_files nodetool_media_library Qt6::Core Qt6::Gui Qt6::Network)
target_link_libraries(game_editor_host PRIVATE gr_sqlite)
# Local mode (A6a) opens the documents and reads module bundles the build tree makes.
get_target_property(GAME_DOCUMENTS_MODULE_DIR nodetool_documents_local NODETOOL_DOCUMENTS_MODULE_DIR)
get_target_property(GAME_READS_MODULE_DIR nodetool_rows_local NODETOOL_ROWS_MODULE_DIR)
target_compile_definitions(game_editor_host PRIVATE
  GAME_DOCUMENTS_MODULE_DIR="${GAME_DOCUMENTS_MODULE_DIR}"
  GAME_READS_MODULE_DIR="${GAME_READS_MODULE_DIR}")
add_dependencies(game_editor_host documents_write_module_bundle rows_read_module_bundle)

add_library(game_editor_model
  src/editor/AddableComponentModel.cpp
  src/editor/AddableComponentModel.h
  src/editor/AnimationGraphModel.cpp
  src/editor/AnimationGraphModel.h
  src/editor/AssetBrowserModel.cpp
  src/editor/AssetBrowserModel.h
  src/editor/ConsoleTarget.h
  src/editor/EditorController.cpp
  src/editor/EditorController.h
  src/editor/EntityTreeModel.cpp
  src/editor/EntityTreeModel.h
  src/editor/GameAppMenu.cpp
  src/editor/GameAppMenu.h
  src/editor/GameAssetThumbnailProvider.cpp
  src/editor/GameAssetThumbnailProvider.h
  src/editor/GameChatHost.cpp
  src/editor/GameChatHost.h
  src/editor/GameCommands.cpp
  src/editor/GameCommands.h
  src/editor/InspectorModel.cpp
  src/editor/InspectorModel.h
  src/editor/MultiplayerPlayerModel.cpp
  src/editor/MultiplayerPlayerModel.h
  src/editor/ParticleEmitterModel.cpp
  src/editor/ParticleEmitterModel.h
  src/editor/ProfilerSampleModel.cpp
  src/editor/ProfilerSampleModel.h
  src/editor/SceneListModel.cpp
  src/editor/SceneListModel.h
  src/editor/ScriptListModel.cpp
  src/editor/ScriptListModel.h)
target_include_directories(game_editor_model PUBLIC src)
target_link_libraries(game_editor_model PUBLIC game_core game_editor_host game_render nodetool_log_panel nodetool_commands Qt6::Network)
if(GAME_EDITOR_HAS_MEDIA_PLAYER)
  target_compile_definitions(game_editor_model PUBLIC GAME_EDITOR_HAS_MEDIA_PLAYER=1)
endif()
if(GAME_EDITOR_HAS_CHAT)
  target_compile_definitions(game_editor_model PUBLIC GAME_EDITOR_HAS_CHAT=1)
endif()

qt_add_library(game_editor_qml STATIC)
set(GAME_EDITOR_QML_NAMES
  Editor
  EditorContent
  GameMenuBar
  GameToolbar
  ProjectSelector
  GameNoticesBar
  GameStatusBar
  HierarchyPanel
  GameFilesPanel
  ViewportPanel
  ViewportToolbar
  OrientationGizmo3D
  InspectorPanel
  ComponentFieldRow
  ParticleEditor
  ScriptsPanel
  AssetsPanel
  GameLibraryPanel
  ConsolePanel
  ProfilerPanel
  AnimationGraphPanel
  SceneSettingsSection
  CollisionMatrixEditor
  GameSettingsTab
  GameAssistantPanel)
if(GAME_EDITOR_HAS_MEDIA_PLAYER)
  list(APPEND GAME_EDITOR_QML_NAMES AudioPreviewEmbed)
endif()
if(GAME_EDITOR_HAS_CHAT)
  list(APPEND GAME_EDITOR_QML_NAMES AssistantChatEmbed)
endif()
set(GAME_EDITOR_QML_FILES "")
foreach(qml_name IN LISTS GAME_EDITOR_QML_NAMES)
  set_source_files_properties(qml/${qml_name}.qml PROPERTIES QT_RESOURCE_ALIAS ${qml_name}.qml)
  list(APPEND GAME_EDITOR_QML_FILES qml/${qml_name}.qml)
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
    ${GAME_EDITOR_QML_FILES})
target_link_libraries(game_editor_qml PUBLIC
  game_editor_model
  nodetool_ui_primitives
  nodetool_dock
  nodetool_files
  nodetool_filesplugin
  nodetool_project_folder
  nodetool_project_folderplugin
  nodetool_media
  nodetool_mediaplugin
  nodetool_code_editor
  nodetool_commandsplugin
  nodetool_log_panelplugin
  Qt6::QuickControls2
  Qt6::QuickShapes)
if(GAME_EDITOR_HAS_MEDIA_PLAYER)
  target_link_libraries(game_editor_qml PUBLIC nodetool_media_player nodetool_media_playerplugin)
endif()
if(GAME_EDITOR_HAS_CHAT)
  target_link_libraries(game_editor_qml PUBLIC nodetool_chat nodetool_chatplugin nodetool_model_pickerplugin)
endif()

if(GAME_EDITOR_HAS_CHAT)
  # The assistant's connection to its server or in-process backend (A5).
  add_library(game_editor_chat STATIC
    src/editor/GameChatConnection.cpp
    src/editor/GameChatConnection.h)
  target_link_libraries(game_editor_chat PUBLIC game_editor_host nodetool_chat nodetool_chat_local nodetool_qt_bridge)
endif()

add_executable(game-editor src/editor/Main.cpp)
target_link_libraries(game-editor PRIVATE game_editor_qml game_editor_qmlplugin Qt6::QuickControls2)
if(GAME_EDITOR_HAS_CHAT)
  target_link_libraries(game-editor PRIVATE game_editor_chat)
endif()
if(COMMAND nodetool_app_host_ship_daemon)
  nodetool_app_host_ship_daemon(game-editor)
endif()
nodetool_use_dock(game-editor)
nodetool_use_code_editor(game-editor)

if(BUILD_TESTING)
  add_executable(game-store-tests tests/GameStoreTest.cpp)
  target_link_libraries(game-store-tests PRIVATE game_editor_model Qt6::Test)
  add_test(NAME native-game-store COMMAND game-store-tests)
  add_executable(game-asset-stage-tests tests/GameAssetStageTest.cpp)
  target_link_libraries(game-asset-stage-tests PRIVATE game_editor_host Qt6::Test)
  add_test(NAME native-game-asset-stage COMMAND game-asset-stage-tests)
  game_add_foundation(nodetool_documents_fake documents)
  add_executable(game-host-store-tests tests/HostGameStoreTest.cpp)
  target_link_libraries(game-host-store-tests PRIVATE game_editor_model nodetool_documents_fake Qt6::Test)
  add_test(NAME native-game-host-store COMMAND game-host-store-tests)
  add_executable(game-host-asset-stage-tests tests/HostGameAssetStageTest.cpp)
  target_link_libraries(game-host-asset-stage-tests PRIVATE game_editor_host Qt6::Test)
  add_test(NAME native-game-host-asset-stage COMMAND game-host-asset-stage-tests)
  set_tests_properties(native-game-host-asset-stage PROPERTIES LABELS "player;editor" ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
  # Local mode (A6) against a scratch database the documents write fixture makes.
  if(NOT NODETOOL_DOCUMENTS_NODE)
    find_program(NODETOOL_DOCUMENTS_NODE node REQUIRED)
  endif()
  add_executable(game-host-local-tests tests/LocalGameHostTest.cpp)
  target_link_libraries(game-host-local-tests PRIVATE game_editor_model gr_sqlite Qt6::Test)
  target_compile_definitions(game-host-local-tests PRIVATE
    GAME_NODE_EXECUTABLE="${NODETOOL_DOCUMENTS_NODE}"
    GAME_WRITE_FIXTURE_SCRIPT="${CMAKE_CURRENT_SOURCE_DIR}/../documents/tests/make-write-fixture.mjs")
  add_test(NAME native-game-host-local COMMAND game-host-local-tests)
  set(_game_host_local_env "QT_QPA_PLATFORM=offscreen")
  if(TARGET nodetool-daemon)
    add_dependencies(game-host-local-tests nodetool-daemon)
    list(APPEND _game_host_local_env "NODETOOL_DAEMON_PATH=$<TARGET_FILE:nodetool-daemon>")
  endif()
  set_tests_properties(native-game-host-local PROPERTIES LABELS "player;editor" TIMEOUT 300
    ENVIRONMENT "${_game_host_local_env}")
  add_executable(game-editor-mode-tests tests/EditorModeTest.cpp)
  target_link_libraries(game-editor-mode-tests PRIVATE game_editor_host Qt6::Network Qt6::Test)
  add_test(NAME native-game-editor-mode COMMAND game-editor-mode-tests)
  set_tests_properties(native-game-editor-mode PROPERTIES LABELS "editor")
  set_tests_properties(native-game-host-store PROPERTIES LABELS "player;editor" ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
  set_tests_properties(native-game-store native-game-asset-stage PROPERTIES LABELS "player;editor" ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

  add_executable(game-editor-tests tests/EditorTest.cpp)
  target_link_libraries(game-editor-tests PRIVATE game_editor_model Qt6::Test)
  add_test(NAME native-game-editor COMMAND game-editor-tests)
  set_tests_properties(native-game-editor PROPERTIES LABELS "player;editor" ENVIRONMENT "QT_QPA_PLATFORM=offscreen")

  add_executable(game-editor-multiplayer-tests tests/EditorMultiplayerTest.cpp)
  target_link_libraries(game-editor-multiplayer-tests PRIVATE game_editor_model game_editor_host game_replication Qt6::Test)
  target_compile_definitions(game-editor-multiplayer-tests PRIVATE
    GAME_SERVER_EXECUTABLE="$<TARGET_FILE:game-server>"
    GAME_PLAYGROUND_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/benchmarks/multiplayer-playground.json")
  add_test(NAME native-game-editor-multiplayer COMMAND game-editor-multiplayer-tests)
  set_tests_properties(native-game-editor-multiplayer PROPERTIES LABELS "player;editor;network" TIMEOUT 120
    ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
  add_test(NAME native-game-editor-ui COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/editor_ui_test.py $<TARGET_FILE:game-editor>)
  set_tests_properties(native-game-editor-ui PROPERTIES LABELS "player;editor")

  add_executable(game-editor-gesture-tests tests/EditorGestureTest.cpp)
  target_link_libraries(game-editor-gesture-tests PRIVATE game_editor_qml game_editor_qmlplugin Qt6::QuickControls2 Qt6::Test)
  nodetool_use_dock(game-editor-gesture-tests)
  nodetool_use_code_editor(game-editor-gesture-tests)
  add_test(NAME native-game-editor-gestures COMMAND game-editor-gesture-tests)
  if(APPLE)
    set_tests_properties(native-game-editor-gestures PROPERTIES LABELS "player;editor" ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
  else()
    set_tests_properties(native-game-editor-gestures PROPERTIES LABELS "player;editor" ENVIRONMENT "QT_QPA_PLATFORM=xcb;QT_XCB_GL_INTEGRATION=xcb_egl;LIBGL_ALWAYS_SOFTWARE=1")
  endif()

  add_executable(game-chat-host-tests tests/GameChatHostTest.cpp)
  target_link_libraries(game-chat-host-tests PRIVATE game_editor_qml game_editor_qmlplugin Qt6::QuickControls2 Qt6::Test)
  if(GAME_EDITOR_HAS_CHAT)
    target_link_libraries(game-chat-host-tests PRIVATE game_editor_chat Qt6::WebSockets)
  endif()
  nodetool_use_dock(game-chat-host-tests)
  nodetool_use_code_editor(game-chat-host-tests)
  add_test(NAME native-game-chat-host COMMAND game-chat-host-tests)
  # Offscreen on every platform, so the sanitizer jobs start it without a display.
  # Clear QSG_RHI_BACKEND because the Qt offscreen QPA plugin cannot create a Vulkan surface.
  set_tests_properties(native-game-chat-host PROPERTIES LABELS "player;editor"
    ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QSG_RHI_BACKEND=;LIBGL_ALWAYS_SOFTWARE=1")
  if(GAME_SANITIZERS OR CMAKE_CXX_FLAGS MATCHES "-fsanitize=[^ ]*address")
    # Prebuilt Qt omits frame pointers; collect the Qt Quick pixmap-reader
    # startup frames only on this QML-rendering test so pure C++ tests stay fast.
    set_property(TEST native-game-chat-host APPEND PROPERTY ENVIRONMENT_MODIFICATION
      "ASAN_OPTIONS=string_append::fast_unwind_on_malloc=0:malloc_context_size=16"
      "LSAN_OPTIONS=string_append::fast_unwind_on_malloc=0:malloc_context_size=16")
  endif()
  if(CMAKE_CXX_FLAGS MATCHES "-fsanitize=[^ ]*thread")
    # Run Mesa llvmpipe serially under TSan so uninstrumented rasterizer and
    # shader-cache threads do not race or trigger called_from_lib unload aborts.
    set_property(TEST native-game-chat-host APPEND PROPERTY ENVIRONMENT
      "LP_NUM_THREADS=0" "MESA_SHADER_CACHE_DISABLE=true")
  endif()

  game_add_foundation(nodetool_rows_fake rows)
  add_executable(game-workspace-menus-tests tests/GameWorkspaceAndMenusTest.cpp)
  target_link_libraries(game-workspace-menus-tests PRIVATE game_editor_qml game_editor_qmlplugin nodetool_rows_fake gr_sqlite Qt6::QuickControls2 Qt6::Test)
  nodetool_use_dock(game-workspace-menus-tests)
  nodetool_use_code_editor(game-workspace-menus-tests)
  add_test(NAME native-game-workspace-menus COMMAND game-workspace-menus-tests)
  set_tests_properties(native-game-workspace-menus PROPERTIES LABELS "player;editor"
    ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QSG_RHI_BACKEND=;LIBGL_ALWAYS_SOFTWARE=1")
  if(GAME_SANITIZERS OR CMAKE_CXX_FLAGS MATCHES "-fsanitize=[^ ]*address")
    set_property(TEST native-game-workspace-menus APPEND PROPERTY ENVIRONMENT_MODIFICATION
      "ASAN_OPTIONS=string_append::fast_unwind_on_malloc=0:malloc_context_size=16"
      "LSAN_OPTIONS=string_append::fast_unwind_on_malloc=0:malloc_context_size=16")
  endif()
  if(CMAKE_CXX_FLAGS MATCHES "-fsanitize=[^ ]*thread")
    set_property(TEST native-game-workspace-menus APPEND PROPERTY ENVIRONMENT
      "LP_NUM_THREADS=0" "MESA_SHADER_CACHE_DISABLE=true")
  endif()
endif()
qt_finalize_target(game-editor)
