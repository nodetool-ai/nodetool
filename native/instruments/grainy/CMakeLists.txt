# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    Source/DSP/CinematicEffects.cpp
    Source/DSP/GranularEngine.cpp
    Source/DSP/SampleBank.cpp
    Source/PluginEditor.cpp
    Source/PluginProcessor.cpp
    Source/Presets/FactoryPresets.cpp
    Source/UI/AtmosphereXYPad.cpp
    Source/UI/PulseGridView.cpp
    Source/UI/StrataKeyboardView.cpp
    Source/UI/StrataLookAndFeel.cpp
    Source/UI/WaveformCloudView.cpp
)
add_library(nt_instrument_grainy STATIC ${instrument_sources})
target_include_directories(nt_instrument_grainy PRIVATE Source)
target_compile_definitions(nt_instrument_grainy PRIVATE
    createPluginFilter=nt_create_grainy
    JucePlugin_Name="STRATA"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_grainy PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(Strata
        COMPANY_NAME "Strata Audio"
        COMPANY_COPYRIGHT "Copyright 2026 Strata Audio"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE Stra
        PLUGIN_CODE Strg
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "STRATA"
        BUNDLE_ID "com.strataaudio.strata"
    )
    target_sources(Strata PRIVATE PluginEntry.cpp)
    target_link_libraries(Strata PRIVATE nt_instrument_grainy juce::juce_audio_utils juce::juce_dsp)
endif()
