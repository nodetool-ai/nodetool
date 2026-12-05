#pragma once

#include "DspUtils.h"
#include "../synth/GuitarParams.h"

namespace guitarx
{

// Polyphase 2x Halfband IIR Allpass Upsampler/Downsampler (HIIR-style steep anti-aliasing)
// Cascaded twice to form a rock-solid, zero-ripple, low-latency 4x oversampler for tube stages.
class Halfband2x
{
public:
    static constexpr int kStages = 3;

    void reset() noexcept
    {
        for (int i = 0; i < kStages; ++i)
        {
            a_z1[i] = a_z2[i] = 0.0;
            b_z1[i] = b_z2[i] = 0.0;
        }
    }

    // Upsample 1 sample -> 2 samples
    // Exact 3+3 elliptic polyphase halfband (-94.85 dB stopband, <0.0001 dB passband ripple up to 0.42*fs)
    // H_HB(z) = 0.5 * (A(z^2) + z^-1 * B(z^2)):
    // out0 (t = 2n) comes from Branch A, out1 (t = 2n+1) comes from Branch B.
    void upsample(double in, double& out0, double& out1) noexcept
    {
        double a = in;
        for (int i = 0; i < kStages; ++i)
        {
            const double y = cA[i] * (a - a_z2[i]) + a_z1[i];
            a_z1[i] = a;
            a_z2[i] = y;
            a = y;
        }

        double b = in;
        for (int i = 0; i < kStages; ++i)
        {
            const double y = cB[i] * (b - b_z2[i]) + b_z1[i];
            b_z1[i] = b;
            b_z2[i] = y;
            b = y;
        }

        out0 = flushDenormal(a);
        out1 = flushDenormal(b);
    }

    // Downsample 2 samples -> 1 sample
    // H_HB(z) = 0.5 * (A(z^2) + z^-1 * B(z^2)):
    // Later sample in1 (t = 2n+1) feeds Branch A, earlier sample in0 (t = 2n, delayed by z^-1) feeds Branch B.
    double downsample(double in0, double in1) noexcept
    {
        double a = in1;
        for (int i = 0; i < kStages; ++i)
        {
            const double y = cA[i] * (a - a_z2[i]) + a_z1[i];
            a_z1[i] = a;
            a_z2[i] = y;
            a = y;
        }

        double b = in0;
        for (int i = 0; i < kStages; ++i)
        {
            const double y = cB[i] * (b - b_z2[i]) + b_z1[i];
            b_z1[i] = b;
            b_z2[i] = y;
            b = y;
        }

        return flushDenormal(0.5 * (a + b));
    }

private:
    static constexpr double cA[kStages] = { 0.045362164348961,  0.3371496879790739, 0.7080641363635384 };
    static constexpr double cB[kStages] = { 0.1680874812345021, 0.5223778543083539, 0.8974455911727734 };

    double a_z1[kStages] = {}, a_z2[kStages] = {};
    double b_z1[kStages] = {}, b_z2[kStages] = {};
};

// Parametric voicing curves per cabinet (the original six-biquad cab models).
// HP + low cabinet resonance stay as IIR stages (long LF decay, exact at every rate);
// the remaining four curves set the overall tilt of the synthesized FIR cabinet response.
struct CabVoicing
{
    Biquad hp, resBump, midVoice, notch, lp1, lp2;

    void set(CabModelType cab, double sr) noexcept
    {
        setCurves(cab, sr, hp, resBump, midVoice, notch, lp1, lp2);
    }

    // Sets coefficients only (filter state is kept, so a live cab switch does not reset the IIR stages)
    static void setCurves(CabModelType cab, double sr, Biquad& hp, Biquad& resBump, Biquad& midVoice,
                          Biquad& notch, Biquad& lp1, Biquad& lp2) noexcept
    {
        switch (cab)
        {
            case CabModelType::Open2x12:
                // Open-back 2x12 Jensen/Alnico: full warm cabinet low-mids, sweet singing top
                hp.setHighpass(65.0, 0.72, sr);
                resBump.setPeak(125.0, 1.15, 3.4, sr);
                midVoice.setPeak(1750.0, 0.95, 1.4, sr);
                notch.setPeak(3450.0, 2.4, -4.2, sr);
                lp1.setLowpass(4800.0, 0.80, sr);
                lp2.setLowpass(5600.0, 0.707, sr);
                break;
            case CabModelType::Tweed1x12:
                // Vintage 1x12 Tweed Combo: warm woody midrange punch, smooth top rolloff
                hp.setHighpass(78.0, 0.80, sr);
                resBump.setPeak(145.0, 1.3, 3.6, sr);
                midVoice.setPeak(680.0, 0.95, 2.8, sr);
                notch.setPeak(2900.0, 2.2, -3.5, sr);
                lp1.setLowpass(4100.0, 0.85, sr);
                lp2.setLowpass(4800.0, 0.707, sr);
                break;
            case CabModelType::Closed4x12:
                // Closed-back 4x12 Celestion V30: tight cabinet thump, focused rock mids
                hp.setHighpass(75.0, 0.95, sr);
                resBump.setPeak(105.0, 1.5, 4.2, sr);
                midVoice.setPeak(2100.0, 1.15, 2.4, sr);
                notch.setPeak(3650.0, 2.8, -6.5, sr);
                lp1.setLowpass(4400.0, 0.95, sr);
                lp2.setLowpass(4800.0, 0.80, sr);
                break;
            case CabModelType::DirectDI:
                // Studio HI-Z Console Direct DI: full-range clarity with gentle warm polish
                hp.setHighpass(34.0, 0.707, sr);
                resBump.setPeak(120.0, 0.9, 1.5, sr);
                midVoice.setPeak(2800.0, 0.8, 0.6, sr);
                notch.setBypass();
                lp1.setLowpass(9800.0, 0.707, sr);
                lp2.setBypass();
                break;
        }
    }
};

// Speaker cabinet convolution with procedurally synthesized minimum-phase IRs (no IR files).
// Each IR is designed once in prepare() from a cone model: the cab's parametric tilt, dense narrow
// cone-breakup peaks and notches above ~1.3 kHz, cone/panel modes in the low mids, open-back
// cancellation ripple, and a steep rolloff above ~5-6 kHz. Direct-form FIR, 512..2048 taps
// (~21 ms at 48 kHz). Cabinet switches crossfade over 20 ms.
class CabinetConvolver
{
public:
    static constexpr int kNumCabs = 4;

    void prepare(double sr)
    {
        sampleRate = sr;
        const int n = static_cast<int>(std::ceil(0.0213 * sr / 16.0)) * 16;
        length = std::clamp(n, 512, 2048);
        for (int c = 0; c < kNumCabs; ++c)
            design(static_cast<CabModelType>(c), irs[static_cast<size_t>(c)]);
        hist.assign(static_cast<size_t>(2 * length), 0.0f);
        fadeLen = std::max(64, static_cast<int>(0.02 * sr));
        reset();
    }

    void reset() noexcept
    {
        std::fill(hist.begin(), hist.end(), 0.0f);
        writePos = 0;
        prevCab = curCab;
        fadePos = fadeLen;
    }

    void select(int cab, bool immediate) noexcept
    {
        cab = std::clamp(cab, 0, kNumCabs - 1);
        if (cab == curCab)
            return;
        prevCab = immediate ? cab : curCab;
        curCab = cab;
        fadePos = immediate ? fadeLen : 0;
    }

    double process(double x) noexcept
    {
        if (hist.empty())
            return x;
        writePos = (writePos == 0 ? length : writePos) - 1;
        const float xf = static_cast<float>(x);
        hist[static_cast<size_t>(writePos)] = xf;
        hist[static_cast<size_t>(writePos + length)] = xf;
        const float* xs = hist.data() + writePos;

        double y = dot(irs[static_cast<size_t>(curCab)].data(), xs, length);
        if (fadePos < fadeLen)
        {
            const double a = 0.5 - 0.5 * std::cos(kPi * static_cast<double>(fadePos + 1) / static_cast<double>(fadeLen));
            y = a * y + (1.0 - a) * dot(irs[static_cast<size_t>(prevCab)].data(), xs, length);
            ++fadePos;
        }
        return flushDenormal(y);
    }

    int getLength() const noexcept { return length; }
    const std::vector<float>& getImpulseResponse(int cab) const noexcept { return irs[static_cast<size_t>(std::clamp(cab, 0, kNumCabs - 1))]; }

private:
    using Cpx = std::complex<double>;

    static float dot(const float* h, const float* x, int n) noexcept
    {
        float acc[8] = {};
        for (int k = 0; k < n; k += 8)
            for (int j = 0; j < 8; ++j)
                acc[j] += h[k + j] * x[k + j];
        return ((acc[0] + acc[4]) + (acc[1] + acc[5])) + ((acc[2] + acc[6]) + (acc[3] + acc[7]));
    }

    static void fft(std::vector<Cpx>& a, bool inverse)
    {
        const size_t n = a.size();
        for (size_t i = 1, j = 0; i < n; ++i)
        {
            size_t bit = n >> 1;
            for (; j & bit; bit >>= 1)
                j ^= bit;
            j ^= bit;
            if (i < j)
                std::swap(a[i], a[j]);
        }
        for (size_t len = 2; len <= n; len <<= 1)
        {
            const double ang = kTwoPi / static_cast<double>(len) * (inverse ? 1.0 : -1.0);
            const Cpx wl(std::cos(ang), std::sin(ang));
            for (size_t i = 0; i < n; i += len)
            {
                Cpx w(1.0, 0.0);
                for (size_t j = 0; j < len / 2; ++j)
                {
                    const Cpx u = a[i + j];
                    const Cpx v = a[i + j + len / 2] * w;
                    a[i + j] = u + v;
                    a[i + j + len / 2] = u - v;
                    w *= wl;
                }
            }
        }
        if (inverse)
            for (auto& v : a)
                v /= static_cast<double>(n);
    }

    struct ConeModel
    {
        bool speaker = true;
        double breakStartHz = 1400.0, breakEndHz = 7800.0, depthDb = 5.5;
        int numModes = 26;
        double rollHz = 5600.0, rollDbPerOct = 18.0;
        double rippleDb = 0.0, rippleSpacingHz = 330.0;
        bool panelModes = false;
        uint32_t seed = 1u;
    };

    static ConeModel coneFor(CabModelType cab) noexcept
    {
        ConeModel m;
        switch (cab)
        {
            case CabModelType::Open2x12:   // alnico/Jensen-style: sweet, moderately jagged top, open-back ripple
                m.breakStartHz = 1400.0; m.breakEndHz = 7800.0; m.depthDb = 4.6; m.numModes = 26;
                m.rollHz = 7000.0; m.rollDbPerOct = 10.0; m.rippleDb = 1.6; m.rippleSpacingHz = 330.0;
                m.seed = 0x2A12C0DEu; break;
            case CabModelType::Tweed1x12:  // small open combo: earlier breakup, darker top, wider ripple
                m.breakStartHz = 1250.0; m.breakEndHz = 7000.0; m.depthDb = 4.5; m.numModes = 22;
                m.rollHz = 6000.0; m.rollDbPerOct = 10.0; m.rippleDb = 1.4; m.rippleSpacingHz = 430.0;
                m.seed = 0x1E12BEEFu; break;
            case CabModelType::Closed4x12: // V30-style: aggressive, deep breakup peaks/notches, closed box panel modes
                m.breakStartHz = 1500.0; m.breakEndHz = 8000.0; m.depthDb = 6.5; m.numModes = 32;
                m.rollHz = 6500.0; m.rollDbPerOct = 10.0; m.panelModes = true;
                m.seed = 0x4C12F00Du; break;
            case CabModelType::DirectDI:
                m.speaker = false; break;
        }
        return m;
    }

    void design(CabModelType cab, std::vector<float>& out) const
    {
        CabVoicing v;
        v.set(cab, sampleRate);
        const ConeModel cone = coneFor(cab);

        int M = 1;
        while (M < length * 16)
            M <<= 1;
        const int half = M / 2;
        const double df = sampleRate / static_cast<double>(M);

        // Narrow cone modes (Gaussian bumps in log-frequency; sigma in octaves = 0.6126 / Q)
        struct Mode { double fc, sigma, gainDb; };
        std::vector<Mode> modes;
        if (cone.speaker)
        {
            FastRng rng(cone.seed);
            auto rnd = [&rng]() { return static_cast<double>(rng.nextUnipolar()); };
            // Cone breakup region: dense, jagged peaks and notches
            for (int i = 0; i < cone.numModes; ++i)
            {
                const double u = (static_cast<double>(i) + 0.5 + 0.85 * (rnd() - 0.5)) / static_cast<double>(cone.numModes);
                const double fc = cone.breakStartHz * std::pow(cone.breakEndHz / cone.breakStartHz, u);
                const double ramp = clampd(std::log2(fc / cone.breakStartHz), 0.0, 1.0);
                const bool notch = rnd() < 0.45;
                const double q = notch ? (10.0 + 18.0 * rnd()) : (5.0 + 9.0 * rnd());
                double g = notch ? -(0.6 + 0.8 * rnd()) * cone.depthDb * 1.1 : (0.4 + 0.6 * rnd()) * cone.depthDb;
                g *= 0.4 + 0.6 * ramp;
                modes.push_back({ fc, 0.6126 / q, g });
            }
            // Residual jaggedness of the rolled-off top end (above the breakup band)
            for (int i = 0; i < 8; ++i)
            {
                const double fc = cone.breakEndHz * std::pow(12000.0 / cone.breakEndHz, (static_cast<double>(i) + rnd()) / 8.0);
                const double q = 4.0 + 6.0 * rnd();
                const double g = (rnd() < 0.5 ? -1.0 : 1.0) * (0.3 + 0.5 * rnd()) * cone.depthDb;
                modes.push_back({ fc, 0.6126 / q, g });
            }
            // Mild non-pistonic cone modes below breakup
            for (int i = 0; i < 5; ++i)
            {
                const double fc = 500.0 * std::pow(cone.breakStartHz / 500.0, (static_cast<double>(i) + rnd()) / 5.0);
                const double q = 3.0 + 3.0 * rnd();
                const double g = (rnd() < 0.5 ? -1.0 : 1.0) * (0.6 + 0.9 * rnd());
                modes.push_back({ fc, 0.6126 / q, g });
            }
            if (cone.panelModes)
            {
                // Closed-box panel/standing-wave modes and 4-speaker interference dips
                for (int i = 0; i < 5; ++i)
                {
                    const double fc = 180.0 * std::pow(900.0 / 180.0, (static_cast<double>(i) + rnd()) / 5.0);
                    const double sign = (i % 2 == 0) ? 1.0 : -1.0;
                    modes.push_back({ fc, 0.6126 / (4.0 + 4.0 * rnd()), sign * (0.8 + 1.2 * rnd()) });
                }
                modes.push_back({ 1100.0, 0.6126 / 3.0, -2.5 });
                modes.push_back({ 1750.0, 0.6126 / 3.0, -2.0 });
            }
        }

        std::vector<double> baseDb(static_cast<size_t>(half + 1));
        std::vector<double> dB(static_cast<size_t>(half + 1));
        for (int k = 0; k <= half; ++k)
        {
            const double f = std::max(1.0, static_cast<double>(k) * df);
            const double mag = v.midVoice.magnitudeAt(f, sampleRate) * v.notch.magnitudeAt(f, sampleRate)
                             * v.lp1.magnitudeAt(f, sampleRate) * v.lp2.magnitudeAt(f, sampleRate);
            const double base = 20.0 * std::log10(std::max(1.0e-6, mag));
            double d = base;
            if (cone.speaker)
            {
                const double lf = std::log2(f);
                for (const auto& m : modes)
                {
                    const double z = (lf - std::log2(m.fc)) / m.sigma;
                    if (std::abs(z) < 6.0)
                        d += m.gainDb * std::exp(-0.5 * z * z);
                }
                if (cone.rippleDb > 0.0)
                {
                    // Open-back front/rear cancellation ripple in the low mids
                    const double w = clampd((f - 100.0) / 120.0, 0.0, 1.0) * std::exp(-f / 1400.0);
                    d += cone.rippleDb * std::cos(kTwoPi * f / cone.rippleSpacingHz) * w;
                }
                // Extra cone rolloff on top of the parametric 4th-order lowpass (soft knee, ~0.25 oct)
                const double x = std::log2(f / cone.rollHz);
                d -= cone.rollDbPerOct * 0.25 * std::log2(1.0 + std::exp2(4.0 * x));
            }
            baseDb[static_cast<size_t>(k)] = base;
            dB[static_cast<size_t>(k)] = std::max(-90.0, d);
        }

        auto weightedGainDb = [&](const std::vector<double>& curveDb) {
            double acc = 0.0, norm = 0.0;
            for (int k = 1; k <= half; ++k)
            {
                const double f = static_cast<double>(k) * df;
                if (f < 100.0 || f > 6000.0)
                    continue;
                // Flat to 600 Hz, -6 dB/oct above: close to the long-term spectrum of a played guitar
                // through a driven amp (most energy sits in the 150 Hz .. 1.5 kHz fundamentals)
                const double fw = std::max(600.0, f);
                const double wgt = 1.0 / (fw * fw);
                acc += std::pow(10.0, curveDb[static_cast<size_t>(k)] / 10.0) * wgt;
                norm += wgt;
            }
            return 10.0 * std::log10(acc / norm);
        };
        const double baseGain = weightedGainDb(baseDb);
        const double corr = baseGain - weightedGainDb(dB);
        for (auto& d : dB)
            d += corr;

        // Minimum-phase reconstruction via the folded real cepstrum
        std::vector<Cpx> buf(static_cast<size_t>(M));
        constexpr double kLn10Over20 = 0.11512925464970229;
        for (int k = 0; k <= half; ++k)
            buf[static_cast<size_t>(k)] = Cpx(dB[static_cast<size_t>(k)] * kLn10Over20, 0.0);
        for (int k = half + 1; k < M; ++k)
            buf[static_cast<size_t>(k)] = buf[static_cast<size_t>(M - k)];
        fft(buf, true);
        for (int n = 1; n < half; ++n)
            buf[static_cast<size_t>(n)] = Cpx(2.0 * buf[static_cast<size_t>(n)].real(), 0.0);
        buf[0] = Cpx(buf[0].real(), 0.0);
        buf[static_cast<size_t>(half)] = Cpx(buf[static_cast<size_t>(half)].real(), 0.0);
        for (int n = half + 1; n < M; ++n)
            buf[static_cast<size_t>(n)] = Cpx(0.0, 0.0);
        fft(buf, false);
        for (auto& c : buf)
            c = std::exp(c);
        fft(buf, true);

        // Truncate with a half-cosine fade over the last 30%
        out.assign(static_cast<size_t>(length), 0.0f);
        const int fadeStart = static_cast<int>(0.7 * length);
        std::vector<double> h(static_cast<size_t>(length));
        for (int n = 0; n < length; ++n)
        {
            double w = 1.0;
            if (n >= fadeStart)
                w = 0.5 + 0.5 * std::cos(kPi * static_cast<double>(n - fadeStart) / static_cast<double>(length - fadeStart));
            h[static_cast<size_t>(n)] = buf[static_cast<size_t>(n)].real() * w;
        }

        // Re-measure the truncated IR and restore the base curve's weighted loudness
        std::fill(buf.begin(), buf.end(), Cpx(0.0, 0.0));
        for (int n = 0; n < length; ++n)
            buf[static_cast<size_t>(n)] = Cpx(h[static_cast<size_t>(n)], 0.0);
        fft(buf, false);
        for (int k = 0; k <= half; ++k)
            dB[static_cast<size_t>(k)] = 20.0 * std::log10(std::max(1.0e-9, std::abs(buf[static_cast<size_t>(k)])));
        const double finalCorr = std::pow(10.0, (baseGain - weightedGainDb(dB)) / 20.0);
        for (int n = 0; n < length; ++n)
            out[static_cast<size_t>(n)] = static_cast<float>(h[static_cast<size_t>(n)] * finalCorr);
    }

    double sampleRate = 48000.0;
    int length = 1024;
    std::array<std::vector<float>, kNumCabs> irs;
    std::vector<float> hist;
    int writePos = 0;
    int curCab = 0;
    int prevCab = 0;
    int fadePos = 0;
    int fadeLen = 960;
};

// 4x Oversampled Tube Amp + Interactive Tone Stack + Convolution Speaker Cabinet (procedural IRs)
class AmpAndCab
{
public:
    void prepare(double sr)
    {
        sampleRate = sr;
        osRate = sr * 4.0;
        // Measure exact 4x polyphase halfband latency in base-rate samples for host PDC
        {
            Halfband2x u1, u2, d2, d1;
            u1.reset(); u2.reset(); d2.reset(); d1.reset();
            double peakVal = 0.0;
            int peakIdx = 1;
            for (int n = 0; n < 32; ++n)
            {
                double s2a = 0.0, s2b = 0.0;
                u1.upsample((n == 0) ? 1.0 : 0.0, s2a, s2b);
                double s4[4];
                u2.upsample(s2a, s4[0], s4[1]);
                u2.upsample(s2b, s4[2], s4[3]);
                const double d2a = d2.downsample(s4[0], s4[1]);
                const double d2b = d2.downsample(s4[2], s4[3]);
                const double y = d1.downsample(d2a, d2b);
                if (std::abs(y) > peakVal)
                {
                    peakVal = std::abs(y);
                    peakIdx = n;
                }
            }
            latencySamples = std::max(1, peakIdx);
        }
        cabConv.prepare(sr);
        reset();
        updateFilters(GuitarParameters{}, true);
    }

    int getLatencySamples() const noexcept { return latencySamples; }

    void reset() noexcept
    {
        upStage1.reset();
        upStage2.reset();
        dnStage2.reset();
        dnStage1.reset();

        inputHp.reset();
        interStageHp1.reset();
        interStageHp2.reset();
        interStageLp1.reset();
        interStageLp2.reset();
        cathodeDc.reset();
        cathodeDc.setCutoff(12.0, osRate);
        powerDc.reset();
        powerDc.setCutoff(12.0, osRate);

        tsLow.reset();
        tsMid.reset();
        tsHigh.reset();
        tsPresence.reset();

        cabHp.reset();
        cabResBump.reset();
        cabConv.reset();

        sagEnv = 0.0;
        firstCabSelect = true;
        lastAmp = -1;
        lastCab = -1;
        lastBass = lastMid = lastTreble = lastPresence = -1.0f;
    }

    float process(float input, const GuitarParameters& params) noexcept
    {
        updateFilters(params, false);

        // 0. Noise floor at the amp input: pickup/cable hiss and mains hum. It goes through the
        //    preamp, so higher gain raises it, as on a real amp. Humbuckers cancel most hum.
        const double noiseAmt = clampd(static_cast<double>(params.ampNoise), 0.0, 1.0);
        if (noiseAmt > 0.0)
        {
            const auto body = static_cast<GuitarBodyType>(params.guitarBody);
            const bool humbucker = (body == GuitarBodyType::LpHumbucker || body == GuitarBodyType::JazzArchtop);
            const double hiss = static_cast<double>(noiseRng.nextBipolar()) * 1.732 * kHissRms;
            humPhase += kTwoPi * 60.0 / sampleRate;
            if (humPhase >= kTwoPi) humPhase -= kTwoPi;
            const double hum = (std::sin(humPhase) + 0.45 * std::sin(2.0 * humPhase)
                                + 0.35 * std::sin(3.0 * humPhase) + 0.18 * std::sin(5.0 * humPhase))
                               * kHumPeak * (humbucker ? 0.25 : 1.0);
            input += static_cast<float>((hiss + hum) * noiseAmt);
        }

        // 1. Upsample 1x -> 2x -> 4x (continuous stage-2 filter across both 2x samples!)
        double s2a = 0.0, s2b = 0.0;
        upStage1.upsample(static_cast<double>(input), s2a, s2b);

        double s4[4];
        upStage2.upsample(s2a, s4[0], s4[1]);
        upStage2.upsample(s2b, s4[2], s4[3]);

        // 2. Process 4x oversampled multi-stage tube preamp + power amp with B+ sag
        for (int i = 0; i < 4; ++i)
            s4[i] = processTube4x(s4[i], params);

        // 3. Downsample 4x -> 2x -> 1x (continuous stage-2 decimator across both 4x pairs!)
        const double d2a = dnStage2.downsample(s4[0], s4[1]);
        const double d2b = dnStage2.downsample(s4[2], s4[3]);
        double sig = dnStage1.downsample(d2a, d2b);

        // 4. Passive Interactive 3-Band Tone Stack + Power Amp Presence (at 1x rate)
        sig = tsLow.process(sig);
        sig = tsMid.process(sig);
        sig = tsHigh.process(sig);
        sig = tsPresence.process(sig);

        // 5. Speaker cabinet: IIR low end (HP + cabinet resonance) + procedural minimum-phase FIR cone response
        sig = cabHp.process(sig);
        sig = cabResBump.process(sig);
        sig = cabConv.process(sig);

        // Output makeup gain matching across amp & cab models
        sig *= outputCompensation;

        return static_cast<float>(flushDenormal(sig));
    }

private:
    // Asymmetric 12AX7 triode waveshaper: warm even harmonics + zero DC operating-point offset at x=0
    static double triodeStage(double x, double bias, double hardness) noexcept
    {
        const double shifted = x + bias;
        const double pos = (shifted > 0.0)
            ? std::tanh(shifted * hardness) / hardness
            : std::tanh(shifted * hardness * 0.78) / (hardness * 0.78);
        const double zeroRef = (bias > 0.0)
            ? std::tanh(bias * hardness) / hardness
            : std::tanh(bias * hardness * 0.78) / (hardness * 0.78);
        return pos - zeroRef;
    }

    double processTube4x(double x, const GuitarParameters& params) noexcept
    {
        const double gain = clampd(static_cast<double>(params.ampGain), 0.0, 1.0);
        const auto model = static_cast<AmpModelType>(params.ampModel);

        // Remove sub-sonic rumble before tube stages to prevent intermodulation mud
        double s = inputHp.process(x);

        switch (model)
        {
            case AmpModelType::TwinClean:
            {
                // High-headroom Fender Twin 6L6 blackface: glassy, warm, zero brittle clipping
                const double drive = 1.05 + 3.2 * gain * gain;
                s = triodeStage(s * drive, 0.05, 0.85);
                s = interStageLp1.process(s);
                // Clean push-pull 6L6 output stage with generous headroom
                s = std::tanh(s * (0.75 + 0.45 * gain)) * 0.96;
                break;
            }
            case AmpModelType::AcChime:
            {
                // Class-A Vox AC30 EL84: chimey, harmonic bloom at edge of breakup
                const double drive = 1.45 + 6.5 * gain * gain;
                s = triodeStage(s * drive, 0.12, 1.00);
                s = interStageHp1.process(s);
                s = interStageLp1.process(s);
                const double sag = 1.0 / (1.0 + 0.35 * sagEnv);
                s = triodeStage(s * (1.15 + 0.95 * gain) * sag, -0.08, 0.98);
                break;
            }
            case AmpModelType::PlexiCrunch:
            {
                // British Marshall Plexi EL34: warm woody crunch without harsh fizz
                const double g1 = 1.85 + 8.5 * gain;
                s = triodeStage(s * g1, 0.12, 1.10);
                s = interStageHp1.process(s);
                s = interStageLp1.process(s);

                const double g2 = 1.25 + 3.2 * gain;
                s = triodeStage(s * g2, -0.14, 1.12);
                s = cathodeDc.process(s);

                const double sag = 1.0 / (1.0 + 0.50 * sagEnv);
                s = std::tanh(s * (1.15 + 0.85 * gain) * sag) * 0.90;
                break;
            }
            case AmpModelType::HighGainLead:
            {
                // Smooth singing cascaded 12AX7 lead with tight lows and zero fizzy buzz
                const double g1 = 2.4 + 10.5 * gain;
                s = triodeStage(s * g1, 0.10, 1.18);
                s = interStageHp1.process(s);
                s = interStageLp1.process(s);

                const double g2 = 1.8 + 4.8 * gain;
                s = triodeStage(s * g2, -0.16, 1.22);
                s = interStageHp2.process(s);
                s = interStageLp2.process(s);

                const double g3 = 1.35 + 2.8 * gain;
                s = triodeStage(s * g3, 0.12, 1.18);
                s = cathodeDc.process(s);

                const double sag = 1.0 / (1.0 + 0.65 * sagEnv);
                s = std::tanh(s * (1.25 + 0.90 * gain) * sag) * 0.88;
                break;
            }
        }

        s = powerDc.process(s);

        // Update B+ power supply sag envelope (~12 ms attack, ~140 ms recovery at 4x rate)
        const double absS = std::abs(s);
        const double sagCoeff = (absS > sagEnv) ? (1.0 / (0.012 * osRate)) : (1.0 / (0.14 * osRate));
        sagEnv = flushDenormal(sagEnv + (absS - sagEnv) * sagCoeff);

        return s;
    }

    void updateFilters(const GuitarParameters& params, bool force) noexcept
    {
        const bool ampChanged = (params.ampModel != lastAmp);
        const bool cabChanged = (params.cabModel != lastCab);
        const bool toneChanged = std::abs(params.ampBass - lastBass) > 0.002f
                              || std::abs(params.ampMid - lastMid) > 0.002f
                              || std::abs(params.ampTreble - lastTreble) > 0.002f
                              || std::abs(params.ampPresence - lastPresence) > 0.002f;

        if (!force && !ampChanged && !cabChanged && !toneChanged)
            return;

        lastAmp = params.ampModel;
        lastCab = params.cabModel;
        lastBass = params.ampBass;
        lastMid = params.ampMid;
        lastTreble = params.ampTreble;
        lastPresence = params.ampPresence;

        const auto amp = static_cast<AmpModelType>(params.ampModel);
        const auto cab = static_cast<CabModelType>(params.cabModel);

        // Inter-stage coupling filters at 4x oversampled rate
        if (force || ampChanged)
        {
            switch (amp)
            {
                case AmpModelType::TwinClean:
                    inputHp.setHighpass(52.0, 0.707, osRate);
                    interStageHp1.setHighpass(45.0, 0.707, osRate);
                    interStageHp2.setBypass();
                    interStageLp1.setLowpass(9500.0, 0.707, osRate);
                    interStageLp2.setBypass();
                    break;
                case AmpModelType::AcChime:
                    inputHp.setHighpass(72.0, 0.707, osRate);
                    interStageHp1.setHighpass(95.0, 0.707, osRate);
                    interStageHp2.setBypass();
                    interStageLp1.setLowpass(7800.0, 0.707, osRate);
                    interStageLp2.setBypass();
                    break;
                case AmpModelType::PlexiCrunch:
                    inputHp.setHighpass(88.0, 0.707, osRate);
                    interStageHp1.setHighpass(140.0, 0.707, osRate);
                    interStageHp2.setBypass();
                    interStageLp1.setLowpass(6200.0, 0.707, osRate);
                    interStageLp2.setBypass();
                    break;
                case AmpModelType::HighGainLead:
                    inputHp.setHighpass(115.0, 0.707, osRate);
                    interStageHp1.setHighpass(210.0, 0.707, osRate);
                    interStageHp2.setHighpass(180.0, 0.707, osRate);
                    interStageLp1.setLowpass(5400.0, 0.707, osRate);
                    interStageLp2.setLowpass(4800.0, 0.707, osRate);
                    break;
            }
        }

        // Interactive passive 3-band tone stack (voiced differently per amp topology!)
        const double bassDb   = (static_cast<double>(params.ampBass)   - 0.5) * 14.0;
        const double midDb    = (static_cast<double>(params.ampMid)    - 0.5) * 14.0;
        const double trebleDb = (static_cast<double>(params.ampTreble) - 0.5) * 14.0;
        const double presDb   = (static_cast<double>(params.ampPresence) - 0.5) * 10.0;

        // Characteristic amp voicing offset + interactive tone stack coupling
        double baseMidScoop = 0.0;
        double midCenterHz = 620.0;
        double trebleFreq = 2400.0;
        switch (amp)
        {
            case AmpModelType::TwinClean:    baseMidScoop = -4.2; midCenterHz = 520.0; trebleFreq = 2800.0; break;
            case AmpModelType::AcChime:      baseMidScoop = -1.5; midCenterHz = 780.0; trebleFreq = 3100.0; break;
            case AmpModelType::PlexiCrunch:  baseMidScoop = +2.4; midCenterHz = 680.0; trebleFreq = 2300.0; break;
            case AmpModelType::HighGainLead: baseMidScoop = +1.2; midCenterHz = 750.0; trebleFreq = 2500.0; break;
        }
        // Passive tone-stack interaction: boosting bass & treble slightly scoops mids
        const double passiveMidInteraction = -0.18 * (bassDb + trebleDb);

        tsLow.setLowShelf(135.0, 0.75, bassDb, sampleRate);
        tsMid.setPeak(midCenterHz, 0.85, baseMidScoop + midDb + passiveMidInteraction, sampleRate);
        tsHigh.setHighShelf(trebleFreq, 0.70, trebleDb, sampleRate);
        tsPresence.setHighShelf(3600.0, 0.80, presDb, sampleRate);

        // Speaker cabinet: IIR low end per cab + crossfaded switch of the precomputed FIR cone response
        if (force || cabChanged)
        {
            Biquad unusedMid, unusedNotch, unusedLp1, unusedLp2;
            CabVoicing::setCurves(cab, sampleRate, cabHp, cabResBump, unusedMid, unusedNotch, unusedLp1, unusedLp2);
            cabConv.select(params.cabModel, force || firstCabSelect);
            firstCabSelect = false;
        }

        // Level-match amp models cleanly across clean -> high-gain presets
        switch (amp)
        {
            case AmpModelType::TwinClean:    outputCompensation = 0.85; break;
            case AmpModelType::AcChime:      outputCompensation = 0.56; break;
            case AmpModelType::PlexiCrunch:  outputCompensation = 0.42; break;
            case AmpModelType::HighGainLead: outputCompensation = 0.36; break;
        }
    }

    double sampleRate = 48000.0;
    double osRate = 192000.0;

    Halfband2x upStage1, upStage2;
    Halfband2x dnStage2, dnStage1;

    Biquad inputHp;
    Biquad interStageHp1, interStageHp2;
    Biquad interStageLp1, interStageLp2;
    DcBlocker cathodeDc, powerDc;

    Biquad tsLow, tsMid, tsHigh, tsPresence;
    Biquad cabHp, cabResBump;
    CabinetConvolver cabConv;
    bool firstCabSelect = true;

    double sagEnv = 0.0;
    static constexpr double kHissRms = 6.0e-5;  // at ampNoise = 1, input-referred
    static constexpr double kHumPeak = 6.0e-5;
    FastRng noiseRng;
    double humPhase = 0.0;
    double outputCompensation = 0.75;
    int latencySamples = 2;

    int lastAmp = -1;
    int lastCab = -1;
    float lastBass = -1.0f, lastMid = -1.0f, lastTreble = -1.0f, lastPresence = -1.0f;
};

} // namespace guitarx
