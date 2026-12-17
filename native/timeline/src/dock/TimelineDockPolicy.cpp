#include "TimelineDockPolicy.h"

#include <map>

namespace nt::dock {
namespace {

const QStringList& sidePanels() {
    static const QStringList panels{"inspector", "effectControls", "motion", "color", "shot", "instruments",
                                    "assistant", "ai", "history", "code"};
    return panels;
}

// The left panels a native preset lists, so it can hide them. A panel that is not
// built yet is simply not shown: the group falls back to its next panel.
const QStringList& nativeLeftPanels() {
    static const QStringList panels{"transcript", "storyboard", "script", "entities", "markers", "files", "assets", "effects"};
    return panels;
}

// Panels only this editor has, which a ported preset would otherwise show. Review leaves the
// right side empty for the picture. The music panel belongs to the Music workspace
// (docs/MUSIC-MODE.md section 15), and Music leaves out the picture tools.
QStringList nativeHidden(const QString& name) {
    static const std::map<QString, QStringList> hidden{
        {"Editing", {"music", "trackEffects", "harmony"}},
        {"Script", {"music", "trackEffects", "harmony"}},
        {"Assistant", {"music", "trackEffects", "harmony"}},
        {"Review", {"effectControls", "effects", "motion", "ai", "assistantReview", "color", "audio", "music", "trackEffects", "harmony"}},
        {"Color", {"music", "trackEffects", "harmony"}},
        {"Audio", {"music", "trackEffects", "harmony"}},
        {"Music", {"effectControls", "motion", "ai", "color", "scopes", "trackEffects"}}};
    const auto it = hidden.find(name);
    return it != hidden.end() ? it->second : QStringList();
}

DockGroupState group(const QString& id, const QStringList& panels, const QString& active,
                     std::optional<double> weight = std::nullopt) {
    return DockGroupState{id, panels, active, weight};
}

// Port of createPreset in web/src/stores/timeline/TimelineDockLayout.ts.
DockLayoutState createWebLayout(const QString& name) {
    DockLayoutState layout;
    layout.regions["left"] = {group("left-main", {"transcript", "storyboard"}, "transcript")};
    layout.regions["right"] = {group("right-main", sidePanels(), "inspector")};
    layout.regions["bottom"] = {group("bottom-main", {"tracks"}, "tracks")};
    layout.regions["viewport"] = {group("viewport-program", {"program"}, "program", 1.6),
                                  group("viewport-source", {"source"}, "source", 1.0)};
    layout.sizes = DockSizes{320, 360, 300};
    if (name == "Script") {
        layout.sizes = DockSizes{480, 320, 240};
        layout.hidden = {"source"};
    }
    if (name == "Assistant") {
        layout.regions["right"].front().activePanelId = "assistant";
        layout.sizes = DockSizes{320, 520, 260};
        layout.hidden = {"transcript", "storyboard", "source"};
    }
    if (name == "Review") {
        layout.sizes = DockSizes{320, 360, 220};
        layout.hidden = QStringList{"transcript", "storyboard", "source"} + sidePanels();
    }
    return layout;
}

// Color and Audio: the controls lead the right group, and the work area sits beside the program monitor.
void applyNativePreset(DockLayoutState& layout, const QString& name) {
    const QString workArea = name == "Color" ? "scopes" : "mixer";
    const QString controls = name == "Color" ? "color" : "audio";
    QStringList right{controls};
    for (const QString& id : sidePanels()) {
        if (id != controls) { right.append(id); }
    }
    layout.regions["left"].front() = group("left-main", nativeLeftPanels(), nativeLeftPanels().front());
    layout.regions["right"].front().panels = right;
    layout.regions["right"].front().activePanelId = controls;
    layout.regions["viewport"][1].panels = {"source", workArea};
    layout.regions["viewport"][1].activePanelId = workArea;
    layout.sizes = DockSizes{320, 400, 280};
    layout.hidden = nativeLeftPanels() + QStringList{"source"};
}

// Music (UI-4): the tracks fill the work area, the music panel is on the right, the mixer
// below and the Files panel on the left. The program monitor sits above the music panel. The
// editor leaves it out while the sequence has no video track (DockCanvas.suppressedIds),
// since a layout must place it.
void applyMusicPreset(DockLayoutState& layout) {
    layout.regions["left"].front() = group("left-main", nativeLeftPanels(), "files");
    layout.regions["right"] = {group("right-program", {"program"}, "program", 0.8),
                               group("right-main", QStringList{"music"} + sidePanels(), "music", 1.6)};
    layout.regions["viewport"] = {group("viewport-tracks", {"tracks", "source"}, "tracks")};
    layout.regions["bottom"] = {group("bottom-main", {"mixer"}, "mixer")};
    layout.sizes = DockSizes{320, 400, 260};
    // The panels for picture work stay in the group, hidden, so the layout menu can show them.
    layout.hidden = {"transcript", "storyboard", "script", "entities", "source"};
}

DockLayoutState createLayout(const QString& name) {
    DockLayoutState layout = createWebLayout(name);
    if (name == "Music") {
        applyMusicPreset(layout);
    } else if (name == "Color" || name == "Audio") {
        applyNativePreset(layout, name);
    }
    return layout;
}

} // namespace

const QStringList& webWorkspaceNames() {
    static const QStringList names{"Editing", "Script", "Assistant", "Review"};
    return names;
}

const QStringList& workspaceNames() {
    static const QStringList names = webWorkspaceNames() + QStringList{"Color", "Audio", "Music"};
    return names;
}

DockHostPolicy makeTimelineDockPolicy() {
    DockHostPolicy policy;
    policy.editorLabel = QStringLiteral("timeline");
    policy.persistKeyPrefix = QStringLiteral("nodetool.timeline-layout.v1");
    policy.requiredPanels = {QStringLiteral("tracks")};
    policy.presets = workspaceNames();
    policy.bottomMaxRatio = 0.75;
    policy.createPreset = createLayout;
    // The tab a native panel takes its place beside when a layout first meets it.
    policy.panelNeighbours = {{"effectControls", "inspector"}, {"motion", "effectControls"}, {"effects", "assets"},
                              {"ai", "assistant"}, {"assistantReview", "ai"},
                              {"stepEditor", "pianoRoll"}, {"harmony", "stepEditor"}};
    policy.presetHiddenPanels = nativeHidden;
    // A fresh Script workspace opens on the scripts panel.
    policy.presetFocusPanels = {{"Script", "script"}};
    return policy;
}

} // namespace nt::dock
