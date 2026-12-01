if(BUILD_TESTING)
  if(GAME_BUILD_PLAYER)
    add_executable(game-golden-image-tests tests/GoldenImageTest.cpp)
    target_link_libraries(game-golden-image-tests PRIVATE game_render)
    target_compile_definitions(game-golden-image-tests PRIVATE
      GAME_GOLDEN_DIR="${CMAKE_CURRENT_SOURCE_DIR}/tests/golden")
    add_test(NAME native-game-golden-images COMMAND game-golden-image-tests)
    if(APPLE)
      set_tests_properties(native-game-golden-images PROPERTIES
        LABELS "player;visual;golden"
        ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    else()
      set_tests_properties(native-game-golden-images PROPERTIES
        LABELS "player;visual;golden"
        ENVIRONMENT "QT_QPA_PLATFORM=xcb;QT_XCB_GL_INTEGRATION=xcb_egl;LIBGL_ALWAYS_SOFTWARE=1")
    endif()
  endif()

  if(NOT GAME_NODE_EXECUTABLE)
    find_program(GAME_NODE_EXECUTABLE NAMES node REQUIRED)
  endif()
  add_test(NAME native-game-clang-format
    COMMAND ${GAME_NODE_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/../../scripts/check-clang-format.mjs)
  set_tests_properties(native-game-clang-format PROPERTIES
    LABELS "lint;format"
    SKIP_RETURN_CODE 77)
endif()
