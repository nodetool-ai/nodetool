#pragma once

#include "GuitarParams.h"
#include <array>
#include <string>

namespace guitarx
{

struct GuitarPreset
{
    const char* name;
    const char* category;
    GuitarParameters params;
};

inline const std::array<GuitarPreset, 16>& getFactoryPresets()
{
    static const std::array<GuitarPreset, 16> kPresets = {{
        // 01 Spaghetti Western Twang
        {
            "01 Spaghetti Western Twang", "Western",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::TeleTwang);
                p.pickupPos = static_cast<int>(PickupPosition::Bridge);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 12.0f;
                p.swellMs = 380.0f;
                p.guitarTone = 0.90f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::TwinClean);
                p.ampGain = 0.34f;
                p.ampBass = 0.48f;
                p.ampMid = 0.44f;
                p.ampTreble = 0.72f;
                p.ampPresence = 0.64f;
                p.feedback = 0.0f;
                p.cabModel = static_cast<int>(CabModelType::Open2x12);
                p.master = 0.78f;
                p.tremEnabled = true;
                p.tremRate = 4.6f;
                p.tremDepth = 0.62f;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 285.0f;
                p.delayFeedback = 0.30f;
                p.delayMix = 0.22f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.70f;
                p.reverbMix = 0.42f;
                return p;
            }()
        },

        // 02 Post-Rock Shimmer Swell
        {
            "02 Post-Rock Shimmer Swell", "Ambient",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::StratSingleCoil);
                p.pickupPos = static_cast<int>(PickupPosition::NeckMid);
                p.playMode = static_cast<int>(PlayMode::Swell);
                p.strumMs = 18.0f;
                p.swellMs = 620.0f;
                p.guitarTone = 0.80f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::AcChime);
                p.ampGain = 0.36f;
                p.ampBass = 0.50f;
                p.ampMid = 0.54f;
                p.ampTreble = 0.68f;
                p.ampPresence = 0.60f;
                p.feedback = 0.12f;
                p.cabModel = static_cast<int>(CabModelType::Open2x12);
                p.master = 0.78f;
                p.tremEnabled = false;
                p.chorusEnabled = true;
                p.chorusRate = 0.65f;
                p.chorusDepth = 0.48f;
                p.delayEnabled = true;
                p.delayTimeMs = 460.0f;
                p.delayFeedback = 0.56f;
                p.delayMix = 0.36f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Shimmer);
                p.reverbDecay = 0.86f;
                p.reverbMix = 0.58f;
                return p;
            }()
        },

        // 03 Noir Midnight Archtop
        {
            "03 Noir Midnight Archtop", "Noir Jazz",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::JazzArchtop);
                p.pickupPos = static_cast<int>(PickupPosition::Neck);
                p.playMode = static_cast<int>(PlayMode::Finger);
                p.strumMs = 22.0f;
                p.swellMs = 400.0f;
                p.guitarTone = 0.42f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::TwinClean);
                p.ampGain = 0.24f;
                p.ampBass = 0.62f;
                p.ampMid = 0.58f;
                p.ampTreble = 0.38f;
                p.ampPresence = 0.34f;
                p.feedback = 0.0f;
                p.cabModel = static_cast<int>(CabModelType::Tweed1x12);
                p.master = 0.80f;
                p.tremEnabled = true;
                p.tremRate = 2.4f;
                p.tremDepth = 0.28f;
                p.chorusEnabled = false;
                p.delayEnabled = false;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.54f;
                p.reverbMix = 0.30f;
                return p;
            }()
        },

        // 04 Indie Clean Strat
        {
            "04 Indie Clean Strat", "Indie",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::StratSingleCoil);
                p.pickupPos = static_cast<int>(PickupPosition::BridgeMid);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 15.0f;
                p.swellMs = 350.0f;
                p.guitarTone = 0.86f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::AcChime);
                p.ampGain = 0.30f;
                p.ampBass = 0.52f;
                p.ampMid = 0.50f;
                p.ampTreble = 0.66f;
                p.ampPresence = 0.58f;
                p.feedback = 0.0f;
                p.cabModel = static_cast<int>(CabModelType::Open2x12);
                p.master = 0.76f;
                p.tremEnabled = false;
                p.chorusEnabled = true;
                p.chorusRate = 1.15f;
                p.chorusDepth = 0.42f;
                p.delayEnabled = true;
                p.delayTimeMs = 330.0f;
                p.delayFeedback = 0.34f;
                p.delayMix = 0.24f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.52f;
                p.reverbMix = 0.28f;
                return p;
            }()
        },

        // 05 Surf Spring Drip
        {
            "05 Surf Spring Drip", "Surf",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::StratSingleCoil);
                p.pickupPos = static_cast<int>(PickupPosition::Bridge);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 8.0f;
                p.swellMs = 300.0f;
                p.guitarTone = 0.96f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::TwinClean);
                p.ampGain = 0.32f;
                p.ampBass = 0.46f;
                p.ampMid = 0.42f;
                p.ampTreble = 0.78f;
                p.ampPresence = 0.72f;
                p.feedback = 0.0f;
                p.cabModel = static_cast<int>(CabModelType::Open2x12);
                p.master = 0.78f;
                p.tremEnabled = false;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 115.0f;
                p.delayFeedback = 0.20f;
                p.delayMix = 0.22f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.84f;
                p.reverbMix = 0.56f;
                return p;
            }()
        },

        // 06 Baritone Desert Tremolo
        {
            "06 Baritone Desert Tremolo", "Western",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::BaritoneWestern);
                p.pickupPos = static_cast<int>(PickupPosition::BridgeMid);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 16.0f;
                p.swellMs = 400.0f;
                p.guitarTone = 0.82f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::TwinClean);
                p.ampGain = 0.42f;
                p.ampBass = 0.64f;
                p.ampMid = 0.46f;
                p.ampTreble = 0.68f;
                p.ampPresence = 0.56f;
                p.feedback = 0.0f;
                p.cabModel = static_cast<int>(CabModelType::Open2x12);
                p.master = 0.78f;
                p.tremEnabled = true;
                p.tremRate = 3.5f;
                p.tremDepth = 0.76f;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 420.0f;
                p.delayFeedback = 0.40f;
                p.delayMix = 0.28f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.74f;
                p.reverbMix = 0.44f;
                return p;
            }()
        },

        // 07 Blues Edge of Breakup
        {
            "07 Blues Edge of Breakup", "Blues",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::StratSingleCoil);
                p.pickupPos = static_cast<int>(PickupPosition::Neck);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 12.0f;
                p.swellMs = 350.0f;
                p.guitarTone = 0.74f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::AcChime);
                p.ampGain = 0.58f;
                p.ampBass = 0.58f;
                p.ampMid = 0.62f;
                p.ampTreble = 0.58f;
                p.ampPresence = 0.50f;
                p.feedback = 0.10f;
                p.cabModel = static_cast<int>(CabModelType::Tweed1x12);
                p.master = 0.74f;
                p.tremEnabled = false;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 140.0f;
                p.delayFeedback = 0.22f;
                p.delayMix = 0.18f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.50f;
                p.reverbMix = 0.28f;
                return p;
            }()
        },

        // 08 British Plexi Anthem
        {
            "08 British Plexi Anthem", "Rock",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::LpHumbucker);
                p.pickupPos = static_cast<int>(PickupPosition::Bridge);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 10.0f;
                p.swellMs = 320.0f;
                p.guitarTone = 0.84f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::PlexiCrunch);
                p.ampGain = 0.68f;
                p.ampBass = 0.56f;
                p.ampMid = 0.68f;
                p.ampTreble = 0.66f;
                p.ampPresence = 0.60f;
                p.feedback = 0.18f;
                p.cabModel = static_cast<int>(CabModelType::Closed4x12);
                p.master = 0.72f;
                p.tremEnabled = false;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 340.0f;
                p.delayFeedback = 0.28f;
                p.delayMix = 0.20f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.45f;
                p.reverbMix = 0.22f;
                return p;
            }()
        },

        // 09 Ambient E-Bow Pad
        {
            "09 Ambient E-Bow Pad", "Ambient",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::LpHumbucker);
                p.pickupPos = static_cast<int>(PickupPosition::Neck);
                p.playMode = static_cast<int>(PlayMode::Swell);
                p.strumMs = 24.0f;
                p.swellMs = 950.0f;
                p.guitarTone = 0.68f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::AcChime);
                p.ampGain = 0.48f;
                p.ampBass = 0.56f;
                p.ampMid = 0.54f;
                p.ampTreble = 0.58f;
                p.ampPresence = 0.52f;
                p.feedback = 0.42f;
                p.cabModel = static_cast<int>(CabModelType::Open2x12);
                p.master = 0.76f;
                p.tremEnabled = false;
                p.chorusEnabled = true;
                p.chorusRate = 0.42f;
                p.chorusDepth = 0.58f;
                p.delayEnabled = true;
                p.delayTimeMs = 540.0f;
                p.delayFeedback = 0.62f;
                p.delayMix = 0.40f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Shimmer);
                p.reverbDecay = 0.90f;
                p.reverbMix = 0.64f;
                return p;
            }()
        },

        // 10 Palm Mute Thriller Riff
        {
            "10 Palm Mute Thriller Riff", "Thriller",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::TeleTwang);
                p.pickupPos = static_cast<int>(PickupPosition::Bridge);
                p.playMode = static_cast<int>(PlayMode::PalmMute);
                p.strumMs = 4.0f;
                p.swellMs = 250.0f;
                p.guitarTone = 0.78f;
                p.palmMute = 0.55f;
                p.ampModel = static_cast<int>(AmpModelType::PlexiCrunch);
                p.ampGain = 0.56f;
                p.ampBass = 0.62f;
                p.ampMid = 0.52f;
                p.ampTreble = 0.64f;
                p.ampPresence = 0.56f;
                p.feedback = 0.0f;
                p.cabModel = static_cast<int>(CabModelType::Closed4x12);
                p.master = 0.78f;
                p.tremEnabled = false;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 240.0f;
                p.delayFeedback = 0.36f;
                p.delayMix = 0.26f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.40f;
                p.reverbMix = 0.18f;
                return p;
            }()
        },

        // 11 Warm Telecaster Drama
        {
            "11 Warm Telecaster Drama", "Drama",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::TeleTwang);
                p.pickupPos = static_cast<int>(PickupPosition::NeckMid);
                p.playMode = static_cast<int>(PlayMode::Finger);
                p.strumMs = 18.0f;
                p.swellMs = 400.0f;
                p.guitarTone = 0.64f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::TwinClean);
                p.ampGain = 0.36f;
                p.ampBass = 0.58f;
                p.ampMid = 0.56f;
                p.ampTreble = 0.54f;
                p.ampPresence = 0.46f;
                p.feedback = 0.0f;
                p.cabModel = static_cast<int>(CabModelType::Tweed1x12);
                p.master = 0.78f;
                p.tremEnabled = false;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 390.0f;
                p.delayFeedback = 0.42f;
                p.delayMix = 0.28f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Shimmer);
                p.reverbDecay = 0.72f;
                p.reverbMix = 0.36f;
                return p;
            }()
        },

        // 12 Classic Les Paul Sustain
        {
            "12 Classic Les Paul Sustain", "Rock",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::LpHumbucker);
                p.pickupPos = static_cast<int>(PickupPosition::Neck);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 10.0f;
                p.swellMs = 350.0f;
                p.guitarTone = 0.72f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::PlexiCrunch);
                p.ampGain = 0.76f;
                p.ampBass = 0.54f;
                p.ampMid = 0.72f;
                p.ampTreble = 0.60f;
                p.ampPresence = 0.52f;
                p.feedback = 0.32f;
                p.cabModel = static_cast<int>(CabModelType::Closed4x12);
                p.master = 0.72f;
                p.tremEnabled = false;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 380.0f;
                p.delayFeedback = 0.38f;
                p.delayMix = 0.24f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.58f;
                p.reverbMix = 0.28f;
                return p;
            }()
        },

        // 13 Feedback Drone Lead
        {
            "13 Feedback Drone Lead", "Lead",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::LpHumbucker);
                p.pickupPos = static_cast<int>(PickupPosition::Bridge);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 6.0f;
                p.swellMs = 300.0f;
                p.guitarTone = 0.80f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::HighGainLead);
                p.ampGain = 0.86f;
                p.ampBass = 0.54f;
                p.ampMid = 0.68f;
                p.ampTreble = 0.64f;
                p.ampPresence = 0.58f;
                p.feedback = 0.78f;
                p.cabModel = static_cast<int>(CabModelType::Closed4x12);
                p.master = 0.70f;
                p.tremEnabled = false;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 410.0f;
                p.delayFeedback = 0.48f;
                p.delayMix = 0.30f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Shimmer);
                p.reverbDecay = 0.78f;
                p.reverbMix = 0.38f;
                return p;
            }()
        },

        // 14 Shoegaze Reverse Wash
        {
            "14 Shoegaze Reverse Wash", "Shoegaze",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::StratSingleCoil);
                p.pickupPos = static_cast<int>(PickupPosition::Middle);
                p.playMode = static_cast<int>(PlayMode::Swell);
                p.strumMs = 20.0f;
                p.swellMs = 520.0f;
                p.guitarTone = 0.76f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::PlexiCrunch);
                p.ampGain = 0.66f;
                p.ampBass = 0.50f;
                p.ampMid = 0.58f;
                p.ampTreble = 0.66f;
                p.ampPresence = 0.56f;
                p.feedback = 0.25f;
                p.cabModel = static_cast<int>(CabModelType::Open2x12);
                p.master = 0.72f;
                p.tremEnabled = true;
                p.tremRate = 5.2f;
                p.tremDepth = 0.38f;
                p.chorusEnabled = true;
                p.chorusRate = 1.45f;
                p.chorusDepth = 0.74f;
                p.delayEnabled = true;
                p.delayTimeMs = 310.0f;
                p.delayFeedback = 0.64f;
                p.delayMix = 0.42f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Shimmer);
                p.reverbDecay = 0.88f;
                p.reverbMix = 0.60f;
                return p;
            }()
        },

        // 15 Folk Electric Arpeggio
        {
            "15 Folk Electric Arpeggio", "Indie Folk",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::StratSingleCoil);
                p.pickupPos = static_cast<int>(PickupPosition::NeckMid);
                p.playMode = static_cast<int>(PlayMode::Finger);
                p.strumMs = 16.0f;
                p.swellMs = 350.0f;
                p.guitarTone = 0.80f;
                p.palmMute = 0.0f;
                p.ampModel = static_cast<int>(AmpModelType::TwinClean);
                p.ampGain = 0.22f;
                p.ampBass = 0.54f;
                p.ampMid = 0.54f;
                p.ampTreble = 0.64f;
                p.ampPresence = 0.54f;
                p.feedback = 0.0f;
                p.cabModel = static_cast<int>(CabModelType::DirectDI);
                p.master = 0.76f;
                p.tremEnabled = false;
                p.chorusEnabled = true;
                p.chorusRate = 0.55f;
                p.chorusDepth = 0.26f;
                p.delayEnabled = true;
                p.delayTimeMs = 290.0f;
                p.delayFeedback = 0.28f;
                p.delayMix = 0.20f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.56f;
                p.reverbMix = 0.30f;
                return p;
            }()
        },

        // 16 Action Trailer Power Chord
        {
            "16 Action Trailer Power Chord", "Action",
            [] {
                GuitarParameters p;
                p.guitarBody = static_cast<int>(GuitarBodyType::LpHumbucker);
                p.pickupPos = static_cast<int>(PickupPosition::Bridge);
                p.playMode = static_cast<int>(PlayMode::Pick);
                p.strumMs = 6.0f;
                p.swellMs = 260.0f;
                p.guitarTone = 0.88f;
                p.palmMute = 0.14f;
                p.ampModel = static_cast<int>(AmpModelType::HighGainLead);
                p.ampGain = 0.90f;
                p.ampBass = 0.62f;
                p.ampMid = 0.58f;
                p.ampTreble = 0.70f;
                p.ampPresence = 0.68f;
                p.feedback = 0.24f;
                p.cabModel = static_cast<int>(CabModelType::Closed4x12);
                p.master = 0.74f;
                p.tremEnabled = false;
                p.chorusEnabled = false;
                p.delayEnabled = true;
                p.delayTimeMs = 220.0f;
                p.delayFeedback = 0.24f;
                p.delayMix = 0.16f;
                p.reverbEnabled = true;
                p.reverbMode = static_cast<int>(ReverbModeType::Spring);
                p.reverbDecay = 0.46f;
                p.reverbMix = 0.20f;
                return p;
            }()
        }
    }};

    return kPresets;
}

} // namespace guitarx
