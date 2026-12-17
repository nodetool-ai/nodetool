find_package(Qt6 6.12 REQUIRED COMPONENTS Core Gui GuiPrivate Quick Qml ShaderTools Test)
if(Qt6_VERSION VERSION_GREATER_EQUAL 6.13)
  message(FATAL_ERROR "Native game QRhi renderer requires the tested Qt 6.12 minor version")
endif()
set(CMAKE_AUTOMOC ON)
add_library(game_render src/render/GameViewport.cpp src/render/GameViewport.h src/render/RenderCommon.h src/render/RenderProfile.cpp src/render/RenderProfile.h src/render/Scene2D.cpp src/render/Scene2D.h)
target_include_directories(game_render PUBLIC src)
target_link_libraries(game_render PUBLIC game_document Qt6::Quick Qt6::GuiPrivate)
qt_add_shaders(game_render game_shaders PREFIX "/game" BASE "${CMAKE_CURRENT_SOURCE_DIR}/src/render" FILES
  src/render/shaders/sprite.vert src/render/shaders/sprite.frag src/render/shaders/shadow.vert src/render/shaders/shadow.frag src/render/shaders/mesh.vert src/render/shaders/mesh.frag src/render/shaders/hud.vert src/render/shaders/hud.frag src/render/shaders/editor_overlay.vert src/render/shaders/editor_overlay.frag)
if(TARGET game_assets)
  target_link_libraries(game_render PUBLIC game_assets)
endif()
if(TARGET game_animation)
  target_link_libraries(game_render PUBLIC game_animation)
endif()
add_executable(game-player src/player/Main.cpp src/player/BlacksiteCup.cpp)
target_link_libraries(game-player PRIVATE game_render game_core game_player_audio game_assets Qt6::Qml Threads::Threads)
if(BUILD_TESTING)
  find_package(Python3 COMPONENTS Interpreter REQUIRED)
  add_executable(game-render-tests tests/RenderTest.cpp)
  target_link_libraries(game-render-tests PRIVATE game_render Qt6::Test)
  add_test(NAME native-game-player-unit COMMAND game-render-tests)
  set_tests_properties(native-game-player-unit PROPERTIES LABELS player ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
  add_executable(game-viewport-tests tests/GameViewportTest.cpp)
  target_link_libraries(game-viewport-tests PRIVATE game_render Qt6::Test)
  add_test(NAME native-game-viewport COMMAND game-viewport-tests)
  if(APPLE)
    set_tests_properties(native-game-viewport PROPERTIES LABELS "player;visual")
  else()
    set_tests_properties(native-game-viewport PROPERTIES LABELS "player;visual" ENVIRONMENT "QT_QPA_PLATFORM=xcb;QT_XCB_GL_INTEGRATION=xcb_egl;LIBGL_ALWAYS_SOFTWARE=1")
  endif()
  add_executable(game-render-profile-tests tests/RenderProfileTest.cpp)
  target_link_libraries(game-render-profile-tests PRIVATE game_render game_core Qt6::Test)
  target_compile_definitions(game-render-profile-tests PRIVATE
    GAME_PLAYGROUND_FULL_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/benchmarks/multiplayer-playground-full.json")
  add_test(NAME native-game-render-profile COMMAND game-render-profile-tests)
  if(APPLE)
    set_tests_properties(native-game-render-profile PROPERTIES LABELS "player;visual")
  else()
    set_tests_properties(native-game-render-profile PROPERTIES LABELS "player;visual" ENVIRONMENT "QT_QPA_PLATFORM=xcb;QT_XCB_GL_INTEGRATION=xcb_egl;LIBGL_ALWAYS_SOFTWARE=1")
  endif()
  add_executable(game-blacksite-presentation-tests
    tests/BlacksitePresentationTest.cpp src/player/BlacksiteCup.cpp)
  target_link_libraries(game-blacksite-presentation-tests PRIVATE game_replication Qt6::Gui)
  add_test(NAME native-game-blacksite-presentation COMMAND game-blacksite-presentation-tests)
  set_tests_properties(native-game-blacksite-presentation PROPERTIES LABELS "player;network")

  add_executable(game-player-input-tests tests/PlayerInputTest.cpp)
  target_link_libraries(game-player-input-tests PRIVATE game_document Threads::Threads)
  add_test(NAME native-game-player-input COMMAND game-player-input-tests)
  set_tests_properties(native-game-player-input PROPERTIES LABELS "player;input")
  add_test(NAME native-game-player2d-audio COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player2d_audio_test.py $<TARGET_FILE:game-player>)
  set_tests_properties(native-game-player2d-audio PROPERTIES LABELS "player;2d;audio")
  add_test(NAME native-game-player2d COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player2d_test.py $<TARGET_FILE:game-player>)
  set_tests_properties(native-game-player2d PROPERTIES LABELS "player;2d")
  add_test(NAME native-game-player2d-live-input COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player2d_live_input_test.py $<TARGET_FILE:game-player>)
  set_tests_properties(native-game-player2d-live-input PROPERTIES LABELS "player;2d;input")
  if(UNIX AND NOT APPLE)
    add_test(NAME native-game-player-camera-input COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player_camera_input_test.py $<TARGET_FILE:game-player>)
    set_tests_properties(native-game-player-camera-input PROPERTIES LABELS "player;camera;input")
  endif()
  add_test(NAME native-game-player-camera COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player_camera_test.py $<TARGET_FILE:game-player>)
  set_tests_properties(native-game-player-camera PROPERTIES LABELS "player;camera")
  add_test(NAME native-game-player COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player_test.py $<TARGET_FILE:game-player>)
  set_tests_properties(native-game-player PROPERTIES LABELS player)
endif()

# The environment renderer is opt-in; the established fixed renderer and 2D
# renderer retain their existing pipelines for documents without this contract.
target_sources(game_render PRIVATE
  src/render/EditorOverlayState.h
  src/render/EditorOverlayPass3D.cpp src/render/EditorOverlayPass3D.h
  src/render/Scene3D.cpp src/render/Scene3D.h
  src/render/Scene3DPassTypes.h
  src/render/ShadowPass3D.cpp src/render/ShadowPass3D.h
  src/render/Prepass3D.cpp src/render/Prepass3D.h
  src/render/GtaoPass3D.cpp src/render/GtaoPass3D.h
  src/render/ForwardPbrPass3D.cpp src/render/ForwardPbrPass3D.h
  src/render/Sky3D.cpp src/render/Sky3D.h
  src/render/Hud3D.cpp src/render/Hud3D.h
  src/render/Effects3D.cpp src/render/Effects3D.h
  src/render/Decals3D.cpp src/render/Decals3D.h
  src/render/PostFX3D.cpp src/render/PostFX3D.h)
qt_add_shaders(game_render game_pbr_shaders GLSL "300 es,330" PREFIX "/game" BASE "${CMAKE_CURRENT_SOURCE_DIR}/src/render" FILES
  src/render/shaders/sky_filter.vert src/render/shaders/sky_cube_to_uv.frag src/render/shaders/sky_pmrem.frag
  src/render/shaders/sky_background.vert src/render/shaders/sky_background.frag src/render/shaders/sky_background_color.frag
  src/render/shaders/pbr.vert src/render/shaders/pbr_skinned.vert src/render/shaders/pbr_instanced.vert src/render/shaders/pbr.frag src/render/shaders/pbr_opaque.frag src/render/shaders/pbr_transparent.frag
  src/render/shaders/pbr_shadow.vert src/render/shaders/pbr_shadow_skinned.vert src/render/shaders/pbr_shadow_instanced.vert src/render/shaders/pbr_shadow.frag
  src/render/shaders/entity_id.vert src/render/shaders/entity_id_skinned.vert src/render/shaders/entity_id_instanced.vert src/render/shaders/entity_id.frag
  src/render/shaders/gtao.frag src/render/shaders/gtao_denoise.frag
  src/render/shaders/scene_copy.vert src/render/shaders/scene_copy.frag src/render/shaders/scene_hud.frag
  src/render/shaders/particles.vert src/render/shaders/particles.frag
  src/render/shaders/postfx.vert src/render/shaders/postfx.frag
  src/render/shaders/postfx_smaa_edges.vert src/render/shaders/postfx_smaa_edges.frag
  src/render/shaders/postfx_smaa_weights.vert src/render/shaders/postfx_smaa_weights.frag
  src/render/shaders/postfx_smaa_blend.vert src/render/shaders/postfx_smaa_blend.frag)
qt_add_resources(game_render game_postfx_assets PREFIX "/game" BASE "${CMAKE_CURRENT_SOURCE_DIR}/assets" FILES
  assets/native-smaa-area.png assets/native-smaa-search.png assets/native-smaa.json assets/native-dfg.rg16f assets/native-dfg.json)
if(BUILD_TESTING)
  add_executable(game-decals3d-tests tests/Decals3DTest.cpp)
  target_link_libraries(game-decals3d-tests PRIVATE game_render)
  add_test(NAME native-game-decals3d COMMAND game-decals3d-tests)
  set_tests_properties(native-game-decals3d PROPERTIES LABELS "player;visual")
endif()
if(BUILD_TESTING)
  add_executable(game-hud3d-tests tests/Hud3DTest.cpp)
  target_link_libraries(game-hud3d-tests PRIVATE game_render)
  add_test(NAME native-game-hud3d COMMAND game-hud3d-tests)
  set_tests_properties(native-game-hud3d PROPERTIES LABELS "player;visual" ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
  add_executable(game-effects3d-tests tests/Effects3DTest.cpp)
  target_link_libraries(game-effects3d-tests PRIVATE game_render)
  add_test(NAME native-game-effects3d COMMAND game-effects3d-tests)
  set_tests_properties(native-game-effects3d PROPERTIES LABELS "player;visual")
  add_executable(game-postfx-tests tests/PostFXTest.cpp)
  target_link_libraries(game-postfx-tests PRIVATE game_render Qt6::Test)
  add_test(NAME native-game-postfx COMMAND game-postfx-tests)
  set_tests_properties(native-game-postfx PROPERTIES LABELS "player;visual" ENVIRONMENT "QT_QPA_PLATFORM=xcb;QT_XCB_GL_INTEGRATION=xcb_egl;LIBGL_ALWAYS_SOFTWARE=1")
endif()
if(BUILD_TESTING)
  add_executable(game-render-probe tests/RenderProbe.cpp)
  target_link_libraries(game-render-probe PRIVATE game_render Qt6::Qml)
  target_compile_definitions(game-render-probe PRIVATE GAME_FRAME_SCHEMA="${CMAKE_CURRENT_SOURCE_DIR}/generated/frame.schema.json")
  add_executable(game-material-render-tests tests/MaterialRenderTest.cpp)
  target_link_libraries(game-material-render-tests PRIVATE game_render Qt6::Qml)
  if(UNIX AND NOT APPLE)
    foreach(backend IN ITEMS vulkan opengl)
      add_test(NAME native-game-material-render-${backend} COMMAND game-material-render-tests)
      set_tests_properties(native-game-material-render-${backend} PROPERTIES
        LABELS "player;visual;3d;materials"
        ENVIRONMENT "QT_QPA_PLATFORM=xcb;QT_XCB_GL_INTEGRATION=xcb_egl;LIBGL_ALWAYS_SOFTWARE=1;QSG_RHI_BACKEND=${backend}")
    endforeach()
  endif()
endif()
if(BUILD_TESTING)
  add_test(NAME native-game-render-probe-boundary COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/render_probe_test.py $<TARGET_FILE:game-render-probe>)
  set_tests_properties(native-game-render-probe-boundary PROPERTIES LABELS "player;visual")
endif()
if(BUILD_TESTING)
  add_test(NAME native-game-player3d-material COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player3d_material_test.py $<TARGET_FILE:game-player>)
  set_tests_properties(native-game-player3d-material PROPERTIES LABELS "player;visual;3d")
  add_test(NAME native-game-player3d-selected-scene COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player3d_selected_scene_test.py $<TARGET_FILE:game-player>)
  set_tests_properties(native-game-player3d-selected-scene PROPERTIES LABELS "player;visual;3d")
endif()
if(BUILD_TESTING)
  add_executable(game-sky3d-tests tests/Sky3DTest.cpp)
  target_link_libraries(game-sky3d-tests PRIVATE game_render)
  target_compile_definitions(game-sky3d-tests PRIVATE NATIVE_GAME_EMBEDDED_SKY_TEST=1)
  add_test(NAME native-game-sky3d COMMAND game-sky3d-tests)
  if(APPLE)
    set_tests_properties(native-game-sky3d PROPERTIES LABELS "player;visual" ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
  else()
    set_tests_properties(native-game-sky3d PROPERTIES LABELS "player;visual" ENVIRONMENT "QT_QPA_PLATFORM=xcb;QT_XCB_GL_INTEGRATION=xcb_egl;LIBGL_ALWAYS_SOFTWARE=1")
  endif()
endif()
if(BUILD_TESTING)
  add_test(NAME native-game-player3d-particle-batches COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player3d_particle_batches_test.py $<TARGET_FILE:game-render-probe>)
  set_tests_properties(native-game-player3d-particle-batches PROPERTIES LABELS "player;visual;3d;particles")
endif()
if(BUILD_TESTING)
  add_executable(game-particle-mesh-lifetime-tests tests/ParticleMeshLifetimeTest.cpp)
  target_link_libraries(game-particle-mesh-lifetime-tests PRIVATE game_render)
  add_test(NAME native-game-particle-mesh-lifetime COMMAND game-particle-mesh-lifetime-tests)
  set_tests_properties(native-game-particle-mesh-lifetime PROPERTIES LABELS "player;visual;3d;particles" ENVIRONMENT "QT_QPA_PLATFORM=xcb;QT_XCB_GL_INTEGRATION=xcb_egl;LIBGL_ALWAYS_SOFTWARE=1")
endif()
if(BUILD_TESTING AND UNIX AND NOT APPLE)
  add_test(NAME native-game-sky3d-gpu COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/sky3d_gpu_test.py $<TARGET_FILE:game-sky3d-tests>)
  set_tests_properties(native-game-sky3d-gpu PROPERTIES LABELS "player;visual;3d;sky")
endif()
if(BUILD_TESTING AND UNIX AND NOT APPLE)
  add_test(NAME native-game-player3d-anisotropic COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/tests/player3d_anisotropic_test.py $<TARGET_FILE:game-player>)
  set_tests_properties(native-game-player3d-anisotropic PROPERTIES LABELS "player;visual;3d")
endif()
