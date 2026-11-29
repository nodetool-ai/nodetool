include_guard(GLOBAL)
include(FetchContent)
# Header-only persistent containers (Boost license). An offline checkout may be
# supplied through FETCHCONTENT_SOURCE_DIR_IMMER.
if(NOT TARGET immer)
    FetchContent_Declare(immer
        GIT_REPOSITORY https://github.com/arximboldi/immer.git
        GIT_TAG v0.9.1
        GIT_SHALLOW TRUE
        SOURCE_SUBDIR immer)
    FetchContent_MakeAvailable(immer)
    add_library(immer INTERFACE)
    target_include_directories(immer SYSTEM INTERFACE "${immer_SOURCE_DIR}")
endif()
