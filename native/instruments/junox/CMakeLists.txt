# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/ui/JunoControls.cpp
    src/ui/JunoKeyboard.cpp
    src/ui/JunoLookAndFeel.cpp
)
add_library(nt_instrument_junox STATIC ${instrument_sources})
target_include_directories(nt_instrument_junox PRIVATE src)
target_compile_definitions(nt_instrument_junox PRIVATE
    createPluginFilter=nt_create_junox
    JucePlugin_Name="JUNO-X 60"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_junox PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(JunoX
        COMPANY_NAME "JunoX Audio"
        COMPANY_WEBSITE "https://junox.audio"
        BUNDLE_ID "com.junoxaudio.junox"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE JnxA
        PLUGIN_CODE Jnx6
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "JUNO-X 60"
    )
    target_sources(JunoX PRIVATE PluginEntry.cpp)
    target_link_libraries(JunoX PRIVATE nt_instrument_junox juce::juce_audio_utils juce::juce_dsp)
endif()
