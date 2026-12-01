#pragma once

// The keyframe rows as data: which curve properties a row keys, where each input reads its
// static value, the effect parameters a stopwatch can key and the fixed effect groups. The
// JSON helpers (Keyframes.cpp) and the typed keyframe edits (KeyframeRules.cpp) share them.
//
// Thread affinity: immutable data and pure functions. Any thread.

#include <QString>
#include <QStringList>

#include <limits>
#include <optional>
#include <span>
#include <vector>

namespace nt::keyframes::spec {

// One input field of a row: the curve property it keys and the static value it composes with.
struct Input {
    QString property;
    // "", "position", "scale", "anchor", "crop", "camera" or "effect:<effectId>".
    QString group;
    QString member;
    double defaultValue = 0;
    double min = -std::numeric_limits<double>::infinity();
    double max = std::numeric_limits<double>::infinity();
};
std::vector<Input> inputs(const QString& row);
// A field of the clip itself, rather than of its transform.
bool onClip(const Input& input);

// A video effect parameter that a stopwatch can key, with its catalog value and bounds.
struct EffectParam {
    const char* type;
    const char* key;
    double fallback;
    double min;
    double max;
    // The schema takes only whole numbers here, so the static value has to be one.
    bool whole = false;
};
std::span<const EffectParam> effectParams();
const EffectParam* findEffectParam(const QString& type, const QString& key);

// How a property's keyed value composes with its static value.
bool multiply(const QString& property);
bool replace(const QString& property);
double identity(const QString& property);
double compose(const QString& property, double base, double value);
// The key value that composes to `composed`. Nothing when a multiplier's base is zero.
std::optional<double> inverse(const QString& property, double base, double composed);

// The fields and curves that the enable switch of a fixed effect group moves aside.
struct FixedGroup {
    QStringList fields;
    QStringList curveProperties;
};
std::optional<FixedGroup> fixedGroup(const QString& group);

}  // namespace nt::keyframes::spec
