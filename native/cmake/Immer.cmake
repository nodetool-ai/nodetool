include_guard(GLOBAL)
include(FetchContent)
# Header-only persistent containers (Boost license). An offline checkout may be
# supplied through FETCHCONTENT_SOURCE_DIR_IMMER.
if(NOT TARGET immer)
    FetchContent_Declare(immer
        GIT_REPOSITORY https://github.com/arximboldi/immer.git
        GIT_TAG v0.9.1
        GIT_SHALLOW TRUE
        # v0.9.1 is the latest release and constructs inner nodes in blocks
        # smaller than the node type when the element is large. The patch
        # sizes them to the node. A FETCHCONTENT_SOURCE_DIR_IMMER checkout
        # is used as is, without the patch.
        PATCH_COMMAND sh -c "git apply --reverse --check '${CMAKE_CURRENT_LIST_DIR}/immer-inner-node-size.patch' 2>/dev/null || git apply '${CMAKE_CURRENT_LIST_DIR}/immer-inner-node-size.patch'"
        SOURCE_SUBDIR immer)
    FetchContent_MakeAvailable(immer)
    add_library(immer INTERFACE)
    target_include_directories(immer SYSTEM INTERFACE "${immer_SOURCE_DIR}")
endif()
