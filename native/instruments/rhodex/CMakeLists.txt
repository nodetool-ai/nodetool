# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    Source/PluginEditor.cpp
    Source/PluginProcessor.cpp
)
add_library(nt_instrument_rhodex STATIC ${instrument_sources})
target_include_directories(nt_instrument_rhodex PRIVATE Source)
target_compile_definitions(nt_instrument_rhodex PRIVATE
    createPluginFilter=nt_create_rhodex
    JucePlugin_Name="RHODEX"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_rhodex PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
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
            FORMATS ${nt_plugin_formats}
            PRODUCT_NAME "RHODEX"
    )
    target_sources(Rhodex PRIVATE PluginEntry.cpp)
    target_link_libraries(Rhodex PRIVATE nt_instrument_rhodex juce::juce_audio_utils juce::juce_dsp)
endif()
