cmake_minimum_required(VERSION 3.22)
project(RHODEX VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Option to build plugin targets (can be toggled if only running DSP tools)
option(RHODEX_BUILD_PLUGIN "Build JUCE AU/VST3/Standalone plugin targets" ON)
option(RHODEX_BUILD_TOOLS "Build offline DSP verification renderer" ON)

# ==============================================================================
# Pure C++20 Offline DSP Renderer (zero JUCE dependency, instant builds for testing)
# ==============================================================================
if(RHODEX_BUILD_TOOLS)
    add_executable(rhodex_render
        Tools/OfflineRenderer.cpp
    )
    target_include_directories(rhodex_render PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/Source
    )
    target_compile_options(rhodex_render PRIVATE
        $<$<CXX_COMPILER_ID:Clang,AppleClang,GNU>:-O3 -Wall -Wextra -Wpedantic>
    )
endif()

# ==============================================================================
# JUCE 8 Audio Plugin (AU, VST3, Standalone)
# ==============================================================================
if(RHODEX_BUILD_PLUGIN)
    include(FetchContent)

    if(DEFINED RHODEX_JUCE_DIR AND EXISTS "${RHODEX_JUCE_DIR}/CMakeLists.txt")
        message(STATUS "Using local JUCE directory: ${RHODEX_JUCE_DIR}")
        add_subdirectory("${RHODEX_JUCE_DIR}" "${CMAKE_BINARY_DIR}/juce_build" EXCLUDE_FROM_ALL)
    else()
        FetchContent_Declare(
            JUCE
            GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
            GIT_TAG        8.0.12
            GIT_SHALLOW    TRUE
        )
        FetchContent_MakeAvailable(JUCE)
    endif()

    set(RHODEX_FORMATS Standalone VST3)
    if(APPLE)
        list(APPEND RHODEX_FORMATS AU)
    endif()

    juce_add_plugin(Rhodex
        COMPANY_NAME "Rhodex Audio"
        BUNDLE_ID "com.rhodexaudio.rhodex"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE Rhdx
        PLUGIN_CODE Rhx1
        FORMATS ${RHODEX_FORMATS}
        PRODUCT_NAME "RHODEX"
    )

    target_sources(Rhodex PRIVATE
        Source/PluginProcessor.cpp
        Source/PluginProcessor.h
        Source/PluginEditor.cpp
        Source/PluginEditor.h
        Source/DSP/DspUtils.h
        Source/DSP/RhodesParameters.h
        Source/DSP/RhodesVoice.h
        Source/DSP/RhodesSynth.h
        Source/DSP/PreampAndCab.h
        Source/DSP/VintageEffects.h
        Source/UI/RhodesLookAndFeel.h
        Source/UI/ScopeVisualizer.h
    )

    target_include_directories(Rhodex PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/Source
    )

    target_compile_definitions(Rhodex PUBLIC
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
        JUCE_REPORT_APP_USAGE=0
    )

    target_link_libraries(Rhodex
        PRIVATE
            juce::juce_audio_utils
            juce::juce_audio_processors
            juce::juce_dsp
            juce::juce_gui_extra
        PUBLIC
            juce::juce_recommended_config_flags
            juce::juce_recommended_lto_flags
            juce::juce_recommended_warning_flags
    )

    if(RHODEX_BUILD_TOOLS)
        juce_add_console_app(rhodex_demo_exporter
            PRODUCT_NAME "rhodex_demo_exporter"
        )
        target_sources(rhodex_demo_exporter PRIVATE
            Tools/DemoVideoExporter.cpp
            Source/PluginProcessor.cpp
            Source/PluginProcessor.h
            Source/PluginEditor.cpp
            Source/PluginEditor.h
            Source/DSP/DspUtils.h
            Source/DSP/RhodesParameters.h
            Source/DSP/RhodesVoice.h
            Source/DSP/RhodesSynth.h
            Source/DSP/PreampAndCab.h
            Source/DSP/VintageEffects.h
            Source/UI/RhodesLookAndFeel.h
            Source/UI/ScopeVisualizer.h
        )
        target_include_directories(rhodex_demo_exporter PRIVATE
            ${CMAKE_CURRENT_SOURCE_DIR}/Source
        )
        target_compile_definitions(rhodex_demo_exporter PRIVATE
            JUCE_WEB_BROWSER=0
            JUCE_USE_CURL=0
            JUCE_DISPLAY_SPLASH_SCREEN=0
            JUCE_REPORT_APP_USAGE=0
            JUCE_MODAL_LOOPS_PERMITTED=1
            JucePlugin_Name="RHODEX"
        )
        target_link_libraries(rhodex_demo_exporter PRIVATE
            juce::juce_audio_utils
            juce::juce_audio_processors
            juce::juce_dsp
            juce::juce_gui_extra
            juce::juce_recommended_config_flags
        )
    endif()
endif()
