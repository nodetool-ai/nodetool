#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <complex>

namespace choirx
{

enum class VoiceSection : int
{
    AutoSATB = 0,
    Soprano = 1,
    Alto = 2,
    Tenor = 3,
    Bass = 4,
    Boys = 5,
    Solo = 6
};

struct FormantParams
{
    std::array<float, 5> freqHz { 680.0f, 1120.0f, 2580.0f, 3050.0f, 3550.0f };
    std::array<float, 5> bwHz   { 80.0f,  95.0f,   130.0f,  145.0f,  180.0f  };
    std::array<float, 5> gainDb { 0.0f,  -5.0f,   -11.0f,  -13.0f,  -19.0f   };
    float nasalNotchAmt = 0.0f; // 0..1 active around MM hum
};

// Accurate Sundberg / choral singing-voice formant database for 6 vowels
// 2D Vowel Plane Layout:
//   (0.0, 0.0) = OO (/u/)   |  (0.5, 0.0) = MM (Nasal Hum)  |  (1.0, 0.0) = EE (/i/)
//   (0.0, 1.0) = OH (/o/)   |  (0.5, 1.0) = AH (/ɑ/)        |  (1.0, 1.0) = EH (/ɛ/)
struct VowelDatabase
{
    static constexpr FormantParams kOO {
        { 310.0f,  690.0f, 2420.0f, 2900.0f, 3350.0f },
        {  60.0f,   75.0f,  125.0f,  145.0f,  180.0f },
        {   0.0f,   -8.5f,  -17.0f,  -19.5f,  -25.0f },
        0.0f
    };

    static constexpr FormantParams kMM {
        { 265.0f, 1050.0f, 2250.0f, 2850.0f, 3300.0f },
        {  68.0f,  145.0f,  180.0f,  200.0f,  220.0f },
        {   0.0f,  -17.0f,  -24.0f,  -28.0f,  -33.0f },
        1.0f
    };

    static constexpr FormantParams kEE {
        { 290.0f, 2250.0f, 2950.0f, 3450.0f, 4050.0f },
        {  60.0f,  115.0f,  145.0f,  165.0f,  200.0f },
        {   0.0f,   -4.5f,   -7.5f,  -11.0f,  -17.0f },
        0.0f
    };

    static constexpr FormantParams kOH {
        { 440.0f,  820.0f, 2520.0f, 2950.0f, 3450.0f },
        {  68.0f,   82.0f,  130.0f,  145.0f,  180.0f },
        {   0.0f,   -5.0f,  -12.0f,  -14.5f,  -21.0f },
        0.0f
    };

    static constexpr FormantParams kAH {
        { 680.0f, 1120.0f, 2580.0f, 3050.0f, 3550.0f },
        {  82.0f,   96.0f,  130.0f,  145.0f,  180.0f },
        {   0.0f,   -3.0f,   -7.5f,   -9.5f,  -16.0f },
        0.0f
    };

    static constexpr FormantParams kEH {
        { 550.0f, 1820.0f, 2560.0f, 3150.0f, 3700.0f },
        {  76.0f,  108.0f,  135.0f,  150.0f,  190.0f },
        {   0.0f,   -3.5f,   -8.0f,  -11.0f,  -17.5f },
        0.0f
    };

    static inline FormantParams lerpFormants(const FormantParams& a, const FormantParams& b, float t) noexcept
    {
        FormantParams out;
        const float u = std::clamp(t, 0.0f, 1.0f);
        for (size_t i = 0; i < 5; ++i)
        {
            // Log-Hz interpolation for natural acoustic formant glides
            out.freqHz[i] = a.freqHz[i] * std::pow(b.freqHz[i] / a.freqHz[i], u);
            out.bwHz[i]   = a.bwHz[i]   * std::pow(b.bwHz[i]   / a.bwHz[i], u);
            out.gainDb[i] = a.gainDb[i] + u * (b.gainDb[i] - a.gainDb[i]);
        }
        out.nasalNotchAmt = a.nasalNotchAmt + u * (b.nasalNotchAmt - a.nasalNotchAmt);
        return out;
    }

    static inline FormantParams sampleVowelPlane(float x, float y) noexcept
    {
        const float xc = std::clamp(x, 0.0f, 1.0f);
        const float yc = std::clamp(y, 0.0f, 1.0f);

        FormantParams top, bot;
        if (xc <= 0.5f)
        {
            const float ux = xc * 2.0f;
            top = lerpFormants(kOO, kMM, ux);
            bot = lerpFormants(kOH, kAH, ux);
        }
        else
        {
            const float ux = (xc - 0.5f) * 2.0f;
            top = lerpFormants(kMM, kEE, ux);
            bot = lerpFormants(kAH, kEH, ux);
        }
        return lerpFormants(top, bot, yc);
    }

    // Compute vocal tract scaling factor for Voice Section + MIDI note (smooth Auto-SATB!)
    static inline float computeSectionTractScale(VoiceSection section, float midiNote) noexcept
    {
        switch (section)
        {
            case VoiceSection::Bass:    return 0.83f;
            case VoiceSection::Tenor:   return 0.94f;
            case VoiceSection::Alto:    return 1.07f;
            case VoiceSection::Soprano: return 1.22f;
            case VoiceSection::Boys:    return 1.32f;
            case VoiceSection::Solo:
            {
                // Smooth solo voice register shift from warm tenor/alto to soaring soprano
                const float u = std::clamp((midiNote - 55.0f) / 24.0f, 0.0f, 1.0f);
                return 0.96f + u * 0.25f;
            }
            case VoiceSection::AutoSATB:
            default:
            {
                // Register-aware SATB choir crossfade:
                // < E3 (52): Bass (0.83)
                // E3-C4 (52-60): Bass -> Tenor (0.94)
                // C4-A4 (60-69): Tenor -> Alto (1.07)
                // > A4 (69+): Alto -> Soprano (1.22)
                if (midiNote <= 48.0f) return 0.83f;
                if (midiNote <= 56.0f)
                {
                    const float u = (midiNote - 48.0f) / 8.0f;
                    return 0.83f + u * (0.94f - 0.83f);
                }
                if (midiNote <= 65.0f)
                {
                    const float u = (midiNote - 56.0f) / 9.0f;
                    return 0.94f + u * (1.07f - 0.94f);
                }
                if (midiNote <= 74.0f)
                {
                    const float u = (midiNote - 65.0f) / 9.0f;
                    return 1.07f + u * (1.22f - 1.07f);
                }
                return 1.22f;
            }
        }
    }

    // Build fully sculpted formant parameters incorporating section, gender/tract shift,
    // per-singer individual scatter, effort (singer's formant boost!), and soprano F1 tuning.
    static inline FormantParams computeEffectiveFormants(float vowelX,
                                                         float vowelY,
                                                         VoiceSection section,
                                                         float midiNote,
                                                         float tractShift,
                                                         float effort,
                                                         float singerScatter = 1.0f) noexcept
    {
        FormantParams fp = sampleVowelPlane(vowelX, vowelY);

        const float sectionScale = computeSectionTractScale(section, midiNote);
        const float genderScale = std::pow(2.0f, std::clamp(tractShift, -0.45f, 0.45f) * 0.72f);
        const float totalScale = std::clamp(sectionScale * genderScale * singerScatter, 0.52f, 1.85f);

        // Fundamental frequency for soprano F1 jaw-opening tracking
        const float f0 = 440.0f * std::pow(2.0f, (midiNote - 69.0f) / 12.0f);

        // Boys & Solo slight bandwidth/character tweaks
        const float bwMult = (section == VoiceSection::Solo) ? 0.88f
                           : (section == VoiceSection::Boys) ? 1.08f
                                                             : 1.0f;

        for (size_t i = 0; i < 5; ++i)
        {
            // F1 & F2 shift strongly with tract length; F3-F5 shift slightly less to preserve natural singer's formant zone
            const float formScale = (i < 2) ? totalScale : (1.0f + (totalScale - 1.0f) * 0.72f);
            fp.freqHz[i] = std::clamp(fp.freqHz[i] * formScale, 160.0f, 6800.0f);
            fp.bwHz[i]   = std::clamp(fp.bwHz[i] * std::sqrt(formScale) * bwMult, 42.0f, 520.0f);
        }

        // Authentic Soprano F1 Tuning (Sundberg): when f0 approaches/exceeds F1, singers open their jaw
        // so F1 tracks ~1.06 * f0, keeping high notes luminous and resonant!
        if (f0 * 1.06f > fp.freqHz[0] && fp.nasalNotchAmt < 0.6f)
        {
            const float targetF1 = std::min(1150.0f, f0 * 1.06f);
            fp.freqHz[0] = fp.freqHz[0] + 0.72f * (targetF1 - fp.freqHz[0]);
            if (fp.freqHz[1] < fp.freqHz[0] * 1.25f)
                fp.freqHz[1] = fp.freqHz[0] * 1.25f;
        }

        // Singer's Formant Cluster (~2.6-3.2 kHz F3 & F4) blooms dynamically with vocal effort!
        // Soft pp singing rolls off upper formants; fortissimo projects symphonic brilliance.
        const float effortNorm = std::clamp(effort, 0.0f, 1.0f);
        const float boysSoften = (section == VoiceSection::Boys) ? -3.5f : 0.0f;
        const float soloBoost  = (section == VoiceSection::Solo) ? +1.8f : 0.0f;
        const float nasalAtten = 1.0f - 0.75f * fp.nasalNotchAmt;

        fp.gainDb[1] += (effortNorm - 0.5f) * 3.0f;
        fp.gainDb[2] += ((effortNorm - 0.45f) * 7.5f + boysSoften + soloBoost) * nasalAtten;
        fp.gainDb[3] += ((effortNorm - 0.45f) * 9.0f + boysSoften + soloBoost) * nasalAtten;
        fp.gainDb[4] += ((effortNorm - 0.50f) * 8.0f + boysSoften) * nasalAtten;

        return fp;
    }

    // Analytical magnitude response (in dB) of the 5-formant parallel bank for real-time UI curve display
    static inline float evaluateResponseDb(const FormantParams& fp, float freqHz) noexcept
    {
        std::complex<double> sum(0.0, 0.0);
        const double f = static_cast<double>(freqHz);

        for (size_t i = 0; i < 5; ++i)
        {
            const double fc = static_cast<double>(fp.freqHz[i]);
            const double bw = static_cast<double>(fp.bwHz[i]);
            const double q = std::max(1.2, fc / std::max(25.0, bw));
            const double gLin = std::pow(10.0, static_cast<double>(fp.gainDb[i]) / 20.0);
            const double sign = (i % 2 == 0) ? 1.0 : -1.0;

            // Continuous-time resonant bandpass transfer function: H(jw) = (j*w/(Q*wc)) / (1 - (w/wc)^2 + j*w/(Q*wc))
            const double r = f / fc;
            const std::complex<double> num(0.0, r / q);
            const std::complex<double> den(1.0 - r * r, r / q);
            sum += (sign * gLin) * (num / den);
        }

        // Subtle nasal antiformant notch around 1100 Hz when humming (MM)
        double mag = std::abs(sum);
        if (fp.nasalNotchAmt > 0.01f)
        {
            const double rn = f / 1120.0;
            const double notchDist = std::abs(rn - 1.0);
            const double notchGain = 1.0 - static_cast<double>(fp.nasalNotchAmt) * 0.72 * std::exp(-notchDist * notchDist * 14.0);
            mag *= notchGain;
        }

        // Gentle chest warmth lift below 280 Hz
        const double chestBoost = 1.0 + 0.16 / (1.0 + (f / 260.0) * (f / 260.0));
        mag *= chestBoost;

        return static_cast<float>(20.0 * std::log10(std::max(1.0e-5, mag)));
    }
};

// Zero-Delay Feedback / Cytomic TPT State-Variable Bandpass Resonator (double precision)
struct SvfBandpass
{
    double g = 0.1;
    double k = 0.2;
    double a1 = 0.0;
    double a2 = 0.0;
    double a3 = 0.0;
    double gain = 1.0;
    double ic1eq = 0.0;
    double ic2eq = 0.0;

    void reset() noexcept
    {
        ic1eq = 0.0;
        ic2eq = 0.0;
    }

    inline void setParams(float freqHz, float bwHz, float gainLin, double sampleRate) noexcept
    {
        const double maxF = sampleRate * 0.44;
        const double fc = std::clamp(static_cast<double>(freqHz), 60.0, maxF);
        const double q = std::clamp(fc / std::max(28.0, static_cast<double>(bwHz)), 1.2, 24.0);

        g = std::tan(3.14159265358979323846 * fc / sampleRate);
        k = 1.0 / q;
        a1 = 1.0 / (1.0 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
        // Scale by k so bandpass peak gain at fc equals gainLin!
        gain = static_cast<double>(gainLin) * k;
    }

    inline float process(float v0In) noexcept
    {
        const double v0 = static_cast<double>(v0In);
        const double v3 = v0 - ic2eq;
        const double v1 = a1 * ic1eq + a2 * v3;
        const double v2 = ic2eq + a2 * ic1eq + a3 * v3;
        ic1eq = 2.0 * v1 - ic1eq;
        ic2eq = 2.0 * v2 - ic2eq;
        if (std::abs(ic1eq) < 1.0e-24 || !std::isfinite(ic1eq)) ic1eq = 0.0;
        if (std::abs(ic2eq) < 1.0e-24 || !std::isfinite(ic2eq)) ic2eq = 0.0;
        return static_cast<float>(v1 * gain);
    }
};

// 5-Formant Parallel Vocal-Tract Resonator Bank + Nasal Antiformant & Chest Warmth
class FormantBank
{
public:
    void prepare(double sampleRate) noexcept
    {
        sr = std::max(8000.0, sampleRate);
        chestAlpha = 1.0f - std::exp(-6.2831853f * 260.0f / static_cast<float>(sr));
        reset();
    }

    void reset() noexcept
    {
        for (auto& f : filters)
            f.reset();
        nasalNotch.reset();
        chestLp = 0.0f;
        nasalAmt = 0.0f;
    }

    void update(const FormantParams& fp) noexcept
    {
        for (size_t i = 0; i < 5; ++i)
        {
            const float gLin = std::pow(10.0f, fp.gainDb[i] * 0.05f);
            // Alternating polarity (+ - + - +) mimics vocal tract cascade phase and avoids inter-formant dips
            const float sign = (i % 2 == 0) ? 1.0f : -1.0f;
            filters[i].setParams(fp.freqHz[i], fp.bwHz[i], sign * gLin, sr);
        }

        nasalAmt = fp.nasalNotchAmt;
        if (nasalAmt > 0.01f)
            nasalNotch.setParams(1120.0f, 340.0f, 1.0f, sr);
    }

    inline float process(float x) noexcept
    {
        float y = filters[0].process(x)
                + filters[1].process(x)
                + filters[2].process(x)
                + filters[3].process(x)
                + filters[4].process(x);

        // Apply gentle nasal antiformant notch when morphing into MM hum
        if (nasalAmt > 0.01f)
        {
            const float bp = nasalNotch.process(y);
            y -= bp * (0.70f * nasalAmt);
        }

        // Subtle warm chest resonance floor
        chestLp += chestAlpha * (y - chestLp);
        if (std::abs(chestLp) < 1.0e-20f || !std::isfinite(chestLp)) chestLp = 0.0f;
        return (y + chestLp * 0.12f) * 1.45f;
    }

private:
    double sr = 48000.0;
    std::array<SvfBandpass, 5> filters;
    SvfBandpass nasalNotch;
    float chestLp = 0.0f;
    float chestAlpha = 0.03f;
    float nasalAmt = 0.0f;
};

} // namespace choirx
