add_library(game_animation STATIC
  src/core/WorkerPool.cpp
  src/presentation/AnimationSystem.cpp
)
target_include_directories(game_animation PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(game_animation PUBLIC game_types game_assets Threads::Threads)
if(BUILD_TESTING)
  add_executable(game-animation-tests tests/AnimationSystemTest.cpp)
  target_link_libraries(game-animation-tests PRIVATE game_animation)
  add_test(NAME native-game-animation COMMAND game-animation-tests)
  set_tests_properties(native-game-animation PROPERTIES LABELS "core;animation")
endif()
