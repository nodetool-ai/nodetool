#include <juce_audio_processors/juce_audio_processors.h>
juce::AudioProcessor* JUCE_CALLTYPE nt_create_hammondx();
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return nt_create_hammondx(); }
