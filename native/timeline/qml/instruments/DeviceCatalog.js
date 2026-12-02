.pragma library
// Entries for the instrument and effect menus: built-in devices first, then VST3 plug-ins.
// Each entry is {key, section, label, detail, kind, type, plugin}.

const BUILTIN = "Built-in"
const SYNTHS = "Synths"
const PLUGINS = "Plug-ins"

const INSTRUMENTS = [
    { type: "drum", label: "Drum Sampler", detail: "808 and UZU kits" },
    { type: "bass", label: "Analog Bass", detail: "Mono ladder bass" },
    { type: "wavetable", label: "Wavetable", detail: "WT-1 synth" },
    { type: "sampler", label: "Sampler", detail: "Multisample zones" },
    { type: "modal", label: "Modal", detail: "Mallets and percussion" },
    { type: "subtractive", label: "Subtractive", detail: "Default synth" }
]

// The in-process JUCE synths. `device` matches nt::jucebridge::devices().
const JUCE_INSTRUMENTS = [
    { device: "prophetx", label: "ProphetX", detail: "Poly analog" },
    { device: "junox", label: "JunoX", detail: "Poly analog with chorus" },
    { device: "moogx", label: "MoogX", detail: "Mono ladder lead" },
    { device: "bassx", label: "BassX", detail: "Bass synth" },
    { device: "dxxx", label: "DXXX", detail: "FM synth" },
    { device: "dreadx", label: "DreadX", detail: "Dark drone synth" },
    { device: "grainy", label: "Grainy", detail: "Granular synth" },
    { device: "rhodex", label: "RhodeX", detail: "Electric piano" },
    { device: "hammondx", label: "HammondX", detail: "Tonewheel organ" },
    { device: "physix-piano", label: "Physix Piano", detail: "Physical model" },
    { device: "physix-strings", label: "Physix Strings", detail: "Physical model" },
    { device: "physix-brass", label: "Physix Brass", detail: "Physical model" },
    { device: "physix-percussion", label: "Physix Percussion", detail: "Physical model" },
    { device: "physix-plucked", label: "Physix Plucked", detail: "Physical model" },
    { device: "guitarx", label: "GuitarX", detail: "Guitar model" },
    { device: "choirx", label: "ChoirX", detail: "Choir" },
    { device: "worldx", label: "WorldX", detail: "World instruments" },
    { device: "drumx", label: "DrumX", detail: "Drum machine" },
    { device: "impactx", label: "ImpactX", detail: "Cinematic hits" }
]

function instrumentLabel(instrument) {
    const type = instrument && instrument.type ? instrument.type : "subtractive"
    if (type === "juce") {
        const device = instrument.device === "physix" ? "physix-piano" : instrument.device
        for (const entry of JUCE_INSTRUMENTS) {
            if (entry.device === device) return entry.label
        }
        return instrument.device || "JUCE"
    }
    if (type === "vst") return instrument.plugin && instrument.plugin.name ? instrument.plugin.name : "VST3 Instrument"
    for (const entry of INSTRUMENTS) {
        if (entry.type === type) return entry.label
    }
    return type
}

function pluginKey(plugin) {
    return String(plugin.uid || plugin.path || plugin.name || "").replace(/[^A-Za-z0-9_-]/g, "")
}

function pluginEntries(plugins, placeholderLabel) {
    const out = []
    const list = plugins || []
    for (let i = 0; i < list.length; ++i) {
        const plugin = list[i]
        out.push({ key: "vst-" + pluginKey(plugin), section: PLUGINS, label: plugin.name || "VST3",
                   detail: plugin.vendor || "", kind: "vst", type: "vst", plugin: plugin })
    }
    if (out.length === 0) {
        out.push({ key: "vst", section: PLUGINS, label: placeholderLabel, detail: "Choose the plug-in in the device",
                   kind: "vst", type: "vst", plugin: null })
    }
    return out
}

function instrumentEntries(vstInstruments) {
    const out = INSTRUMENTS.map(entry => ({ key: entry.type, section: BUILTIN, label: entry.label, detail: entry.detail,
                                            kind: "builtin", type: entry.type, plugin: null }))
    const synths = JUCE_INSTRUMENTS.map(entry => ({ key: "juce-" + entry.device, section: SYNTHS, label: entry.label,
                                                    detail: entry.detail, kind: "juce", type: "juce",
                                                    device: entry.device, plugin: null }))
    return out.concat(synths, pluginEntries(vstInstruments, "VST3 Instrument"))
}

// `types` lists the built-in effect types, `labels` maps a type to its name, and `fableKinds`
// marks the FableSynth types. `vstEffects` is null for a list without plug-ins.
function effectEntries(types, labels, fableKinds, vstEffects) {
    const out = types.map(type => ({ key: type, section: BUILTIN, label: labels[type] || type, detail: "",
                                     kind: fableKinds.indexOf(type) >= 0 ? "fable" : "builtin",
                                     type: type, plugin: null }))
    return vstEffects === null ? out : out.concat(pluginEntries(vstEffects, "VST3 Plugin"))
}

// Filters by label, detail or section and inserts one header line before each section.
function filter(entries, query) {
    const q = String(query || "").trim().toLowerCase()
    const out = []
    let section = ""
    for (const entry of entries) {
        if (q !== "" && (entry.label + " " + entry.detail + " " + entry.section).toLowerCase().indexOf(q) < 0) continue
        if (entry.section !== section) {
            section = entry.section
            out.push({ key: "header-" + section, kind: "header", label: section, detail: "", section: section })
        }
        out.push(entry)
    }
    return out
}

function firstItem(lines) {
    for (const line of lines) {
        if (line.kind !== "header") return line
    }
    return null
}
