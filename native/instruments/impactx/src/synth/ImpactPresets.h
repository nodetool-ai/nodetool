#pragma once

#include "ImpactSequencer.h"
#include "ImpactTypes.h"

#include <array>
#include <string_view>

namespace impactx
{

struct KitPreset
{
    const char* name;
    const char* category;
    std::array<PadParams, kNumPads> pads;
    MasterParams master;
    StepPattern pattern;
};

namespace detail
{

inline std::array<PadParams, kNumPads> makeBasePads() noexcept
{
    std::array<PadParams, kNumPads> p{};

    // 0: O-DAIKO (Sub War Drum)
    p[0] = { 0.0f, 0.65f, 0.72f, 0.25f, 0.28f,  0.00f, 0.42f, 0.92f, false, false, VoiceCharacter::Default };
    // 1: TAIKO ENS (Ensemble Flam)
    p[1] = { 0.0f, 0.55f, 0.76f, 0.68f, 0.25f,  0.00f, 0.48f, 0.88f, false, false, VoiceCharacter::Default };
    // 2: GRAN CASSA (Surdo / Bass Drum)
    p[2] = { 0.0f, 0.72f, 0.58f, 0.20f, 0.18f, -0.08f, 0.55f, 0.88f, false, false, VoiceCharacter::Default };
    // 3: TOMS / RIM (War Toms / Sticks)
    p[3] = { 0.0f, 0.45f, 0.78f, 0.55f, 0.22f,  0.14f, 0.36f, 0.84f, false, false, VoiceCharacter::Default };

    // 4: ANVIL SLAM (Steel Impact)
    p[4] = { 0.0f, 0.56f, 0.85f, 0.52f, 0.36f, -0.22f, 0.52f, 0.82f, false, false, VoiceCharacter::Default };
    // 5: SCRAP PIPE (Pipe / Brake Drum)
    p[5] = { 0.0f, 0.48f, 0.78f, 0.48f, 0.32f,  0.26f, 0.44f, 0.80f, false, false, VoiceCharacter::Default };
    // 6: GONG SWELL (Tam-Tam Bloom)
    p[6] = { 0.0f, 0.78f, 0.45f, 0.75f, 0.35f,  0.00f, 0.66f, 0.82f, false, false, VoiceCharacter::Default };
    // 7: BOWED METAL (Horror Stinger)
    p[7] = { 0.0f, 0.68f, 0.35f, 0.62f, 0.38f,  0.12f, 0.70f, 0.78f, false, false, VoiceCharacter::Default };

    // 8: SUB DROP (Seismic 808 Drop)
    p[8] = { 0.0f, 0.65f, 0.55f, 0.20f, 0.30f,  0.00f, 0.12f, 0.90f, false, false, VoiceCharacter::Default };
    // 9: BRAAAM (Zimmer-Style Hybrid Brass)
    p[9] = { 0.0f, 0.62f, 0.68f, 0.72f, 0.48f,  0.00f, 0.52f, 0.86f, false, false, VoiceCharacter::Default };
    // 10: RISER BOOM (Reverse Swell)
    p[10] = { 0.0f, 0.45f, 0.62f, 0.68f, 0.32f, 0.00f, 0.54f, 0.80f, false, false, VoiceCharacter::Default };
    // 11: WHOOSH HIT (Doppler Pass-By)
    p[11] = { 0.0f, 0.48f, 0.68f, 0.82f, 0.30f, 0.00f, 0.46f, 0.84f, false, false, VoiceCharacter::Default };

    return p;
}

inline StepPattern makePattern(std::initializer_list<std::pair<int, const char*>> lanes) noexcept
{
    StepPattern pat{};
    for (const auto& [pad, str] : lanes)
    {
        for (int s = 0; s < kNumSteps && str[s] != '\0'; ++s)
        {
            const char c = str[s];
            if (c == 'X')      pat.setStep(pad, s, 1.00f);
            else if (c == 'x') pat.setStep(pad, s, 0.76f);
            else if (c == 'o') pat.setStep(pad, s, 0.54f);
            else if (c == '.') pat.setStep(pad, s, 0.00f);
        }
    }
    return pat;
}

} // namespace detail

inline const std::array<KitPreset, kNumPresets>& getFactoryPresets() noexcept
{
    static const std::array<KitPreset, kNumPresets> presets = []()
    {
        std::array<KitPreset, kNumPresets> arr{};

        // 01 Epic Action Trailer
        {
            auto p = detail::makeBasePads();
            MasterParams m{ StageSpace::ScoringStage, 0.52f, 0.50f, 0.58f, 0.36f, 0.84f, ChromaticTarget::Braaam, 118.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X.....x...X....." },
                { 1, "..o.x..o..o.x.x." },
                { 3, "...o..o..o..o.xx" },
                { 4, "....X.......X..." },
                { 8, "X..............." },
                { 9, "X.......x......." }
            });
            arr[0] = { "01 Epic Action Trailer", "Trailer", p, m, pat };
        }

        // 02 Dune Desert War Drums
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = -3.0f; p[0].decay = 0.80f; p[0].flamSpread = 0.45f;
            p[1].tuneSemitones = -2.0f; p[1].flamSpread = 0.88f; p[1].drive = 0.42f;
            p[2].tuneSemitones = -4.0f; p[2].decay = 0.85f; p[2].stageSend = 0.68f;
            p[3].tuneSemitones = -2.0f; p[3].flamSpread = 0.78f;
            p[6].tuneSemitones = -3.0f; p[6].decay = 0.88f;
            p[9].tuneSemitones = -3.0f; p[9].drive = 0.62f; p[9].decay = 0.75f;
            MasterParams m{ StageSpace::Colosseum, 0.68f, 0.58f, 0.78f, 0.44f, 0.84f, ChromaticTarget::Braaam, 96.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X..x..X...x.X..." },
                { 1, "x.o.x.o.x.o.x.xx" },
                { 2, "X.......X......." },
                { 6, "X..............." },
                { 9, "........X......." }
            });
            arr[1] = { "02 Dune Desert War Drums", "Epic", p, m, pat };
        }

        // 03 Sci-Fi Cyberpunk Slams
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = -2.0f; p[0].drive = 0.55f; p[0].punch = 0.88f;
            p[3].character = VoiceCharacter::Alternate; p[3].tuneSemitones = 2.0f; p[3].drive = 0.48f;
            p[4].tuneSemitones = 3.0f; p[4].drive = 0.68f; p[4].punch = 0.92f;
            p[5].character = VoiceCharacter::Alternate; p[5].drive = 0.62f;
            p[8].drive = 0.62f; p[8].punch = 0.78f;
            p[9].drive = 0.76f; p[9].flamSpread = 0.85f;
            p[11].drive = 0.58f; p[11].punch = 0.85f;
            MasterParams m{ StageSpace::ScoringStage, 0.62f, 0.68f, 0.52f, 0.34f, 0.84f, ChromaticTarget::Braaam, 126.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X...x...X..x...." },
                { 3, "..o...o...o...ox" },
                { 4, "....X.......X..." },
                { 5, "..x...o...x..o.." },
                { 8, "X.......x......." },
                { 11, "..............X." }
            });
            arr[2] = { "03 Sci-Fi Cyberpunk Slams", "Sci-Fi", p, m, pat };
        }

        // 04 Samurai Taiko Dojo
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = 1.0f; p[0].decay = 0.58f; p[0].punch = 0.86f; p[0].flamSpread = 0.18f;
            p[1].tuneSemitones = 2.0f; p[1].flamSpread = 0.82f; p[1].punch = 0.88f;
            p[3].character = VoiceCharacter::Alternate; // Crisp Bachi Rim / Stick Ensemble!
            p[3].tuneSemitones = 0.0f; p[3].punch = 0.92f; p[3].flamSpread = 0.65f; p[3].decay = 0.38f;
            p[6].tuneSemitones = 2.0f; p[6].decay = 0.75f;
            MasterParams m{ StageSpace::Studio, 0.38f, 0.42f, 0.42f, 0.28f, 0.85f, ChromaticTarget::Braaam, 132.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X.....X...X....." },
                { 1, "x.x.X.x.x.x.X.xx" },
                { 3, "..X...o..X..o.X." },
                { 2, "X.......x......." }
            });
            arr[3] = { "04 Samurai Taiko Dojo", "Taiko", p, m, pat };
        }

        // 05 Dark Thriller Sub Tension
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = -5.0f; p[0].decay = 0.82f; p[0].punch = 0.48f;
            p[2].tuneSemitones = -4.0f; p[2].decay = 0.90f;
            p[7].tuneSemitones = -3.0f; p[7].decay = 0.86f; p[7].stageSend = 0.82f;
            p[8].tuneSemitones = -2.0f; p[8].decay = 0.85f; p[8].drive = 0.36f;
            p[10].decay = 0.65f; p[10].punch = 0.30f;
            MasterParams m{ StageSpace::Cathedral, 0.72f, 0.46f, 0.74f, 0.48f, 0.83f, ChromaticTarget::SubDrop, 88.0f, SequencerIntensity::Medium, false };
            auto pat = detail::makePattern({
                { 0, "X.......o......." },
                { 2, "......x........." },
                { 7, "....x..........." },
                { 8, "X..............."},
                { 11, "............x..." }
            });
            arr[4] = { "05 Dark Thriller Sub Tension", "Thriller", p, m, pat };
        }

        // 06 Industrial Scrapyard
        {
            auto p = detail::makeBasePads();
            p[0].drive = 0.65f; p[0].punch = 0.85f;
            p[3].character = VoiceCharacter::Alternate; p[3].drive = 0.58f;
            p[4].tuneSemitones = -2.0f; p[4].drive = 0.72f; p[4].decay = 0.68f; p[4].flamSpread = 0.66f;
            p[5].tuneSemitones = -3.0f; p[5].drive = 0.68f; p[5].decay = 0.62f;
            p[6].drive = 0.60f; p[6].flamSpread = 0.82f;
            MasterParams m{ StageSpace::ScoringStage, 0.50f, 0.72f, 0.56f, 0.38f, 0.84f, ChromaticTarget::Braaam, 122.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X...x.....X....." },
                { 4, "....X..o....X..." },
                { 5, "x.o...x.o.x...xx" },
                { 3, "..x...x...x...x." },
                { 6, "X..............." }
            });
            arr[5] = { "06 Industrial Scrapyard", "Industrial", p, m, pat };
        }

        // 07 Hans Braaam Showcase
        {
            auto p = detail::makeBasePads();
            p[9].tuneSemitones = -2.0f; p[9].decay = 0.78f; p[9].punch = 0.76f; p[9].flamSpread = 0.86f; p[9].drive = 0.62f; p[9].stageSend = 0.68f; p[9].level = 0.94f;
            p[8].tuneSemitones = -1.0f; p[8].decay = 0.76f; p[8].drive = 0.40f;
            p[0].tuneSemitones = -2.0f; p[0].decay = 0.72f;
            p[10].decay = 0.55f; p[10].punch = 0.72f;
            MasterParams m{ StageSpace::Colosseum, 0.66f, 0.60f, 0.80f, 0.44f, 0.84f, ChromaticTarget::Braaam, 94.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 9, "X.......X......." },
                { 8, "X..............." },
                { 0, "X.....x...X...x." },
                { 4, "........X......." },
                { 11, "......x.......x." }
            });
            arr[6] = { "07 Hans Braaam Showcase", "Trailer", p, m, pat };
        }

        // 08 Nordic Viking Ritual
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = -4.0f; p[0].decay = 0.84f; p[0].flamSpread = 0.55f; p[0].drive = 0.38f;
            p[1].tuneSemitones = -3.0f; p[1].flamSpread = 0.92f; p[1].decay = 0.68f;
            p[2].tuneSemitones = -3.0f; p[2].decay = 0.88f;
            p[3].tuneSemitones = -4.0f; p[3].flamSpread = 0.74f;
            p[4].tuneSemitones = -5.0f; p[4].decay = 0.74f;
            MasterParams m{ StageSpace::Colosseum, 0.62f, 0.54f, 0.84f, 0.48f, 0.84f, ChromaticTarget::Braaam, 102.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X...o.X...o.X..." },
                { 1, "..x...x..x..x.xx" },
                { 2, "X.......X......." },
                { 3, "o..o..o..o..o..o" },
                { 4, "....x.......X..." }
            });
            arr[7] = { "08 Nordic Viking Ritual", "Tribal", p, m, pat };
        }

        // 09 Horror Bowed Metal
        {
            auto p = detail::makeBasePads();
            p[7].tuneSemitones = 2.0f; p[7].decay = 0.90f; p[7].flamSpread = 0.88f; p[7].drive = 0.52f; p[7].stageSend = 0.85f; p[7].level = 0.90f;
            p[6].tuneSemitones = -2.0f; p[6].decay = 0.92f; p[6].drive = 0.55f; p[6].stageSend = 0.80f;
            p[5].tuneSemitones = 4.0f; p[5].decay = 0.76f; p[5].stageSend = 0.74f;
            p[8].tuneSemitones = -3.0f; p[8].decay = 0.88f;
            MasterParams m{ StageSpace::Cathedral, 0.55f, 0.42f, 0.88f, 0.56f, 0.82f, ChromaticTarget::BowedMetal, 80.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 7, "X.......x......." },
                { 6, "....x..........." },
                { 8, "X..............." },
                { 5, "..........o...x." },
                { 11, "..............X." }
            });
            arr[8] = { "09 Horror Bowed Metal", "Horror", p, m, pat };
        }

        // 10 Spy Chase Percussion
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = 2.0f; p[0].decay = 0.40f; p[0].punch = 0.88f;
            p[1].tuneSemitones = 3.0f; p[1].decay = 0.36f; p[1].flamSpread = 0.52f; p[1].punch = 0.90f;
            p[3].character = VoiceCharacter::Alternate; p[3].tuneSemitones = 3.0f; p[3].decay = 0.28f; p[3].punch = 0.94f;
            p[5].character = VoiceCharacter::Alternate; p[5].decay = 0.32f; p[5].punch = 0.88f;
            MasterParams m{ StageSpace::Studio, 0.42f, 0.62f, 0.36f, 0.22f, 0.85f, ChromaticTarget::Braaam, 142.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X..x..X...x.X..." },
                { 1, "x.o.x.o.x.o.x.o." },
                { 3, "..X...X...X...XX" },
                { 5, "....x.......x.o." }
            });
            arr[9] = { "10 Spy Chase Percussion", "Action", p, m, pat };
        }

        // 11 Colosseum Gran Cassa
        {
            auto p = detail::makeBasePads();
            p[2].tuneSemitones = -2.0f; p[2].decay = 0.92f; p[2].punch = 0.68f; p[2].flamSpread = 0.48f; p[2].stageSend = 0.72f; p[2].level = 0.95f;
            p[0].tuneSemitones = -3.0f; p[0].decay = 0.84f; p[0].stageSend = 0.64f;
            p[1].flamSpread = 0.86f; p[1].stageSend = 0.62f;
            p[6].decay = 0.90f; p[6].stageSend = 0.78f;
            MasterParams m{ StageSpace::Colosseum, 0.64f, 0.48f, 0.86f, 0.50f, 0.84f, ChromaticTarget::Braaam, 100.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 2, "X.....X...X....." },
                { 0, "X.......X......." },
                { 1, "....x..o....x.xx" },
                { 6, "X..............." }
            });
            arr[10] = { "11 Colosseum Gran Cassa", "Orchestral", p, m, pat };
        }

        // 12 Minimalist Noir Pulse
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = -2.0f; p[0].decay = 0.46f; p[0].punch = 0.52f; p[0].drive = 0.16f;
            p[3].tuneSemitones = -1.0f; p[3].decay = 0.35f; p[3].flamSpread = 0.25f;
            p[8].decay = 0.58f; p[8].drive = 0.20f;
            p[5].decay = 0.36f; p[5].stageSend = 0.52f;
            MasterParams m{ StageSpace::Studio, 0.48f, 0.35f, 0.44f, 0.28f, 0.84f, ChromaticTarget::SubDrop, 106.0f, SequencerIntensity::Low, false };
            auto pat = detail::makePattern({
                { 0, "X...o...X...o..." },
                { 3, "..o...o...o...o." },
                { 8, "X..............." },
                { 5, "......x......." }
            });
            arr[11] = { "12 Minimalist Noir Pulse", "Thriller", p, m, pat };
        }

        // 13 Titan Seismic Drops
        {
            auto p = detail::makeBasePads();
            p[8].tuneSemitones = -3.0f; p[8].decay = 0.92f; p[8].punch = 0.76f; p[8].drive = 0.54f; p[8].level = 0.95f;
            p[0].tuneSemitones = -5.0f; p[0].decay = 0.85f; p[0].punch = 0.82f;
            p[4].tuneSemitones = -4.0f; p[4].drive = 0.58f; p[4].stageSend = 0.68f;
            p[9].tuneSemitones = -4.0f; p[9].drive = 0.66f;
            MasterParams m{ StageSpace::Cathedral, 0.84f, 0.64f, 0.72f, 0.38f, 0.83f, ChromaticTarget::SubDrop, 92.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 8, "X.......x......." },
                { 0, "X.......X......." },
                { 4, "....X.......X..." },
                { 9, "X..............." }
            });
            arr[12] = { "13 Titan Seismic Drops", "Trailer", p, m, pat };
        }

        // 14 Orchestral Battle Kit
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = 0.0f; p[0].flamSpread = 0.42f;
            p[1].flamSpread = 0.84f; p[1].punch = 0.84f;
            p[2].decay = 0.80f; p[2].stageSend = 0.62f;
            p[3].flamSpread = 0.68f; p[3].punch = 0.82f;
            p[4].stageSend = 0.58f;
            p[6].decay = 0.84f; p[6].stageSend = 0.72f;
            MasterParams m{ StageSpace::ScoringStage, 0.50f, 0.52f, 0.66f, 0.42f, 0.85f, ChromaticTarget::Braaam, 128.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X..x..X...x..x.." },
                { 1, "x.x.x.x.x.x.x.xx" },
                { 2, "X.......X......." },
                { 3, "..X...o...X..oX." },
                { 4, "....X.......X..." }
            });
            arr[13] = { "14 Orchestral Battle Kit", "Orchestral", p, m, pat };
        }

        // 15 Tension Risers & Whooshes
        {
            auto p = detail::makeBasePads();
            p[10].decay = 0.60f; p[10].punch = 0.84f; p[10].flamSpread = 0.86f; p[10].drive = 0.46f; p[10].stageSend = 0.66f; p[10].level = 0.92f;
            p[11].decay = 0.52f; p[11].punch = 0.88f; p[11].flamSpread = 0.95f; p[11].drive = 0.44f; p[11].stageSend = 0.60f; p[11].level = 0.92f;
            p[6].decay = 0.88f; p[6].flamSpread = 0.90f;
            p[8].decay = 0.78f; p[8].punch = 0.72f;
            MasterParams m{ StageSpace::Colosseum, 0.58f, 0.56f, 0.78f, 0.48f, 0.84f, ChromaticTarget::Braaam, 108.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 10, "X..............." },
                { 11, "....X.......X..." },
                { 8,  "........X......." },
                { 0,  "........X...x..." },
                { 6,  "........x......." }
            });
            arr[14] = { "15 Tension Risers & Whooshes", "FX", p, m, pat };
        }

        // 16 Hybrid Trailer Tutti
        {
            auto p = detail::makeBasePads();
            p[0].tuneSemitones = -2.0f; p[0].punch = 0.86f; p[0].drive = 0.42f;
            p[1].flamSpread = 0.90f; p[1].punch = 0.88f; p[1].drive = 0.36f;
            p[2].tuneSemitones = -2.0f; p[2].decay = 0.82f;
            p[3].flamSpread = 0.75f; p[3].punch = 0.86f;
            p[4].drive = 0.54f; p[4].punch = 0.90f;
            p[6].decay = 0.84f; p[6].flamSpread = 0.86f;
            p[8].drive = 0.46f; p[8].decay = 0.76f;
            p[9].drive = 0.64f; p[9].flamSpread = 0.88f; p[9].decay = 0.72f;
            p[10].punch = 0.80f; p[10].decay = 0.50f;
            p[11].punch = 0.82f; p[11].flamSpread = 0.92f;
            MasterParams m{ StageSpace::Colosseum, 0.66f, 0.66f, 0.74f, 0.42f, 0.84f, ChromaticTarget::Braaam, 120.0f, SequencerIntensity::Epic, false };
            auto pat = detail::makePattern({
                { 0, "X.....X...X....." },
                { 1, "x.o.x.o.x.o.x.xx" },
                { 4, "....X.......X..." },
                { 8, "X..............." },
                { 9, "X.......X......." },
                { 11, "..............X." }
            });
            arr[15] = { "16 Hybrid Trailer Tutti", "Trailer", p, m, pat };
        }

        return arr;
    }();
    return presets;
}

} // namespace impactx
