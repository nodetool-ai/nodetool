// Offline 2D Orthotropic Kirchhoff-Love Sitka Spruce Soundboard FDTD IR Generator
// Solves:
//   d_tt u = -kx^2 d_xxxx u - 2*kxy^2 d_xxyy u - ky^2 d_yyyy u
//            - 2*sigma0 d_t. u + 2*sigma1 d_t- (d_xx + d_yy) u + f_bridge(x,y,t)
// on an asymmetric grand-piano-shaped 2D plate with clamped rim boundaries,
// integrating radiated surface velocity to a stereo pair of virtual microphones.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace
{

constexpr double kPi = 3.14159265358979323846;

void writeWavStereoFloat(const std::string& path,
                         const std::vector<float>& left,
                         const std::vector<float>& right,
                         int sampleRate)
{
    const uint32_t numFrames  = static_cast<uint32_t>(left.size());
    const uint16_t numChan    = 2;
    const uint16_t bitsPerSmp = 32; // IEEE float
    const uint32_t byteRate   = static_cast<uint32_t>(sampleRate) * numChan * (bitsPerSmp / 8);
    const uint16_t blockAlign = numChan * (bitsPerSmp / 8);
    const uint32_t dataSize   = numFrames * blockAlign;
    const uint32_t riffSize   = 36 + dataSize;

    std::ofstream out(path, std::ios::binary);
    auto w16 = [&](uint16_t v) { out.write(reinterpret_cast<const char*>(&v), 2); };
    auto w32 = [&](uint32_t v) { out.write(reinterpret_cast<const char*>(&v), 4); };

    out.write("RIFF", 4);
    w32(riffSize);
    out.write("WAVE", 4);

    out.write("fmt ", 4);
    w32(16);
    w16(3); // IEEE float
    w16(numChan);
    w32(static_cast<uint32_t>(sampleRate));
    w32(byteRate);
    w16(blockAlign);
    w16(bitsPerSmp);

    out.write("data", 4);
    w32(dataSize);

    for (uint32_t i = 0; i < numFrames; ++i)
    {
        out.write(reinterpret_cast<const char*>(&left[i]), 4);
        out.write(reinterpret_cast<const char*>(&right[i]), 4);
    }
}

} // namespace

int main(int argc, char** argv)
{
    const std::string outPath = (argc > 1) ? argv[1] : "/Users/mg/dev/physix/ir/spruce_soundboard_fdtd.wav";

    constexpr int    sampleRate  = 48000;
    constexpr double durationSec = 0.65;
    constexpr int    numSamples  = static_cast<int>(sampleRate * durationSec);
    constexpr double k           = 1.0 / static_cast<double>(sampleRate);

    // Physical Sitka spruce concert grand soundboard parameters
    constexpr double Lx      = 1.42;  // meters (along spruce grain)
    constexpr double Ly      = 1.12;  // meters (across grain, rib-stiffened)
    constexpr double H       = 0.0085;// 8.5 mm spruce thickness
    constexpr double rho     = 430.0; // kg/m^3 Sitka spruce density
    constexpr double Ex      = 12.5e9;// Pa along grain
    constexpr double Ey      = 3.9e9; // Pa across grain (with spruce ribs)
    constexpr double nu2     = 0.04;

    const double kx2  = (Ex * H * H) / (12.0 * rho * (1.0 - nu2));
    const double ky2  = (Ey * H * H) / (12.0 * rho * (1.0 - nu2));
    const double kxy2 = 0.72 * std::sqrt(kx2 * ky2);

    // Realistic wooden damping (spruce internal loss -> warm ~0.55s woody decay, not metallic!)
    constexpr double sigma0 = 5.2;    // 1/s
    constexpr double sigma1 = 0.016;  // m^2/s frequency-dependent viscoelastic wood loss

    // Exact 2D orthotropic biharmonic + viscoelastic CFL stability bound
    const double kTot2 = kx2 + 2.0 * kxy2 + ky2;
    const double hMin  = std::sqrt(0.5 * (4.0 * sigma1 * k
                                          + std::sqrt(16.0 * sigma1 * sigma1 * k * k + 16.0 * k * k * kTot2)));
    const double h     = hMin * 1.04; // 4% safety margin for strict discrete energy stability

    const int Nx = static_cast<int>(std::floor(Lx / h)) + 1;
    const int Ny = static_cast<int>(std::floor(Ly / h)) + 1;
    const size_t gridSize = static_cast<size_t>(Nx * Ny);

    std::cout << "2D Spruce Soundboard FDTD: grid=" << Nx << "x" << Ny
              << " (h=" << h * 1000.0 << " mm), kx2=" << kx2 << ", ky2=" << ky2 << "\n";

    // Build grand-piano-shaped mask (curved bentside breaks rectangular mode degeneracy!)
    std::vector<uint8_t> inside(gridSize, 0);
    for (int j = 2; j < Ny - 2; ++j)
    {
        const double yn = static_cast<double>(j) / static_cast<double>(Ny - 1);
        for (int i = 2; i < Nx - 2; ++i)
        {
            const double xn = static_cast<double>(i) / static_cast<double>(Nx - 1);
            // Grand piano outline: straight spine on left (xn=0), curved bentside on upper-right
            const double bentsideLimit = 0.96 - 0.34 * std::pow(std::max(0.0, yn - 0.25) / 0.75, 1.45);
            if (xn <= bentsideLimit)
                inside[static_cast<size_t>(j * Nx + i)] = 1;
        }
    }

    // Precompute stereo Rayleigh-integral virtual microphone radiation weights
    // Mic L over bass/mid bridge, Mic R over mid/treble soundboard
    const double micLx = 0.32 * Lx, micLy = 0.45 * Ly, micZ = 0.38;
    const double micRx = 0.68 * Lx, micRy = 0.40 * Ly;

    std::vector<double> wMicL(gridSize, 0.0);
    std::vector<double> wMicR(gridSize, 0.0);
    for (int j = 2; j < Ny - 2; ++j)
    {
        const double y = j * h;
        for (int i = 2; i < Nx - 2; ++i)
        {
            const size_t idx = static_cast<size_t>(j * Nx + i);
            if (!inside[idx])
                continue;
            const double x = i * h;
            const double rL = std::sqrt((x - micLx) * (x - micLx) + (y - micLy) * (y - micLy) + micZ * micZ);
            const double rR = std::sqrt((x - micRx) * (x - micRx) + (y - micRy) * (y - micRy) + micZ * micZ);
            wMicL[idx] = 1.0 / rL;
            wMicR[idx] = 1.0 / rR;
        }
    }

    // Bridge excitation patch (mid-bridge area)
    const int bx = static_cast<int>(0.44 * Nx);
    const int by = static_cast<int>(0.36 * Ny);

    // Precompute FDTD stencil coefficients
    const double invDen = 1.0 / (1.0 + sigma0 * k);
    const double invH4  = 1.0 / (h * h * h * h);
    const double invH2  = 1.0 / (h * h);
    const double cx     = -kx2 * k * k * invH4 * invDen;
    const double cy     = -ky2 * k * k * invH4 * invDen;
    const double cxy    = -2.0 * kxy2 * k * k * invH4 * invDen;
    const double cs1    = 2.0 * sigma1 * k * invH2 * invDen;
    const double cCurr  = 2.0 * invDen;
    const double cPrev  = -(1.0 - sigma0 * k) * invDen;

    std::vector<double> uPrev(gridSize, 0.0);
    std::vector<double> uCurr(gridSize, 0.0);
    std::vector<double> uNext(gridSize, 0.0);

    std::vector<float> outL(static_cast<size_t>(numSamples), 0.0f);
    std::vector<float> outR(static_cast<size_t>(numSamples), 0.0f);

    // 1.2 ms raised-cosine bridge excitation pulse (bandwidth-limited, crisp woody impulse)
    constexpr int pulseLen = 28;

    for (int n = 0; n < numSamples; ++n)
    {
        double fPulse = 0.0;
        if (n < pulseLen)
            fPulse = 0.5 * (1.0 - std::cos(2.0 * kPi * static_cast<double>(n) / static_cast<double>(pulseLen - 1)));

        double sumL = 0.0;
        double sumR = 0.0;

        for (int j = 2; j < Ny - 2; ++j)
        {
            const int row = j * Nx;
            for (int i = 2; i < Nx - 2; ++i)
            {
                const size_t idx = static_cast<size_t>(row + i);
                if (!inside[idx])
                    continue;

                const double u0   = uCurr[idx];
                const double uL1  = uCurr[idx - 1];
                const double uR1  = uCurr[idx + 1];
                const double uL2  = uCurr[idx - 2];
                const double uR2  = uCurr[idx + 2];
                const double uD1  = uCurr[idx - static_cast<size_t>(Nx)];
                const double uU1  = uCurr[idx + static_cast<size_t>(Nx)];
                const double uD2  = uCurr[idx - static_cast<size_t>(2 * Nx)];
                const double uU2  = uCurr[idx + static_cast<size_t>(2 * Nx)];

                const double uUL  = uCurr[idx + static_cast<size_t>(Nx) - 1];
                const double uUR  = uCurr[idx + static_cast<size_t>(Nx) + 1];
                const double uDL  = uCurr[idx - static_cast<size_t>(Nx) - 1];
                const double uDR  = uCurr[idx - static_cast<size_t>(Nx) + 1];

                // Biharmonic stencils
                const double d4x  = uL2 - 4.0 * uL1 + 6.0 * u0 - 4.0 * uR1 + uR2;
                const double d4y  = uD2 - 4.0 * uD1 + 6.0 * u0 - 4.0 * uU1 + uU2;
                const double d2xy = (uUL + uUR + uDL + uDR) - 2.0 * (uL1 + uR1 + uD1 + uU1) + 4.0 * u0;

                // Viscoelastic backward-time Laplacian
                const double lapCurr = (uL1 + uR1 + uD1 + uU1) - 4.0 * u0;
                const double lapPrev = (uPrev[idx - 1] + uPrev[idx + 1]
                                        + uPrev[idx - static_cast<size_t>(Nx)]
                                        + uPrev[idx + static_cast<size_t>(Nx)]) - 4.0 * uPrev[idx];

                double val = cCurr * u0 + cPrev * uPrev[idx]
                             + cx * d4x + cy * d4y + cxy * d2xy
                             + cs1 * (lapCurr - lapPrev);

                // Distributed bridge force patch (3x3 Gaussian-like kernel)
                if (fPulse > 0.0 && std::abs(i - bx) <= 1 && std::abs(j - by) <= 1)
                {
                    const double w = (i == bx && j == by) ? 0.40 : 0.075;
                    val += w * fPulse * 1.0e-4;
                }

                uNext[idx] = val;

                // Radiated acoustic pressure ~ integrated surface velocity
                const double vel = (val - u0) * static_cast<double>(sampleRate);
                sumL += vel * wMicL[idx];
                sumR += vel * wMicR[idx];
            }
        }

        uPrev.swap(uCurr);
        uCurr.swap(uNext);

        // Smooth fade-out on last 40 ms so IR tail ends cleanly at 0.0
        double env = 1.0;
        const int fadeLen = static_cast<int>(0.04 * sampleRate);
        if (n > numSamples - fadeLen)
        {
            const double t = static_cast<double>(numSamples - n) / static_cast<double>(fadeLen);
            env = 0.5 * (1.0 - std::cos(kPi * t));
        }

        outL[static_cast<size_t>(n)] = static_cast<float>(sumL * env);
        outR[static_cast<size_t>(n)] = static_cast<float>(sumR * env);
    }

    // DC-block and normalize peak to 0.75 (plus tiny direct-bridge clarity impulse at sample 0)
    double dcXL = 0.0, dcYL = 0.0, dcXR = 0.0, dcYR = 0.0;
    double peak = 1.0e-12;
    for (int n = 0; n < numSamples; ++n)
    {
        const double xL = outL[static_cast<size_t>(n)];
        const double yL = xL - dcXL + 0.996 * dcYL;
        dcXL = xL; dcYL = yL;

        const double xR = outR[static_cast<size_t>(n)];
        const double yR = xR - dcXR + 0.996 * dcYR;
        dcXR = xR; dcYR = yR;

        outL[static_cast<size_t>(n)] = static_cast<float>(yL);
        outR[static_cast<size_t>(n)] = static_cast<float>(yR);
        peak = std::max({ peak, std::abs(yL), std::abs(yR) });
    }

    const float norm = static_cast<float>(0.75 / peak);
    for (int n = 0; n < numSamples; ++n)
    {
        outL[static_cast<size_t>(n)] *= norm;
        outR[static_cast<size_t>(n)] *= norm;
    }

    // Add subtle 12% direct bridge transient at sample 0 for crisp piano attack definition
    outL[0] += 0.12f;
    outR[0] += 0.12f;

    writeWavStereoFloat(outPath, outL, outR, sampleRate);
    std::cout << "Wrote 2D Spruce Soundboard IR (" << numSamples << " frames @ "
              << sampleRate << " Hz) to: " << outPath << "\n";
    return 0;
}
