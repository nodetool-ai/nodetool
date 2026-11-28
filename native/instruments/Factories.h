#pragma once
#include <juce_audio_processors/juce_audio_processors.h>

// JUCE factory ownership transfers to the caller. Adopt immediately in unique_ptr.
juce::AudioProcessor* JUCE_CALLTYPE nt_create_prophetx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_rhodex();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_hammondx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_grainy();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_dxxx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_dreadx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_junox();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_guitarx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_choirx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_moogx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_bassx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_drumx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_impactx();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_physix();
juce::AudioProcessor* JUCE_CALLTYPE nt_create_worldx();
