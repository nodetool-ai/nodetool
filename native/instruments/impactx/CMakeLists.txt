# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/ui/ImpactComponents.cpp
    src/ui/ImpactLookAndFeel.cpp
)
add_library(nt_instrument_impactx STATIC ${instrument_sources})
target_include_directories(nt_instrument_impactx PRIVATE src)
target_compile_definitions(nt_instrument_impactx PRIVATE
    createPluginFilter=nt_create_impactx
    JucePlugin_Name="IMPACTX"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_impactx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(ImpactX
        COMPANY_NAME "ImpactX Audio"
        COMPANY_WEBSITE "https://impactx.audio"
        BUNDLE_ID "com.impactxaudio.impactx"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE ImpX
        PLUGIN_CODE Imp1
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "IMPACTX"
    )
    target_sources(ImpactX PRIVATE PluginEntry.cpp)
    target_link_libraries(ImpactX PRIVATE nt_instrument_impactx juce::juce_audio_utils juce::juce_dsp)
endif()
