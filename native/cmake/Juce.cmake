include_guard(GLOBAL)
include(FetchContent)
# One JUCE revision for the instruments and host. An offline checkout may be
# supplied through FETCHCONTENT_SOURCE_DIR_JUCE.
FetchContent_Declare(JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG 8.0.17-security
    GIT_SHALLOW TRUE)
FetchContent_MakeAvailable(JUCE)
