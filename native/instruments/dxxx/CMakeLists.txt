# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    Source/DSP/DX7Patch.cpp
    Source/DSP/DX7Tables.cpp
    Source/DSP/DX7Voice.cpp
    Source/DSP/EffectsChain.cpp
    Source/DSP/SynthEngine.cpp
    Source/PluginEditor.cpp
    Source/PluginProcessor.cpp
    Source/UI/DX7LookAndFeel.cpp
)
add_library(nt_instrument_dxxx STATIC ${instrument_sources})
target_include_directories(nt_instrument_dxxx PRIVATE Source)
target_compile_definitions(nt_instrument_dxxx PRIVATE
    createPluginFilter=nt_create_dxxx
    JucePlugin_Name="DXXX"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_dxxx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(DXXX
        COMPANY_NAME "DXXX Audio"
        PRODUCT_NAME "DXXX"
        BUNDLE_ID "com.dxxxaudio.dxxx"
        PLUGIN_MANUFACTURER_CODE Dxxx
        PLUGIN_CODE Dxx7
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        FORMATS Standalone AU VST3
        MICROPHONE_PERMISSION_ENABLED FALSE
    )
    target_sources(DXXX PRIVATE PluginEntry.cpp)
    target_link_libraries(DXXX PRIVATE nt_instrument_dxxx juce::juce_audio_utils juce::juce_dsp)
endif()
