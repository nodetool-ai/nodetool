export default {
  "audio": {
    "couldNotOpen": "Kunne ikke åpne lydredigeringsprogram",
    "decodeFailed": "Lyden kunne ikke dekodes.",
    "done": "Ferdig",
    "noUrl": "Dette lydelementet har ingen URL å laste.",
    "fetchFailed": "Kunne ikke hente lyd (HTTP {{status}})",
    "dragHint": "Dra for å velge, klikk for å søke",
    "selection": "Utvalg {{start}} – {{end}} · {{duration}}",
    "effectFailed": "Lydredigeringseffekten mislyktes",
    "webAudioUnavailable": "Web Audio API er ikke tilgjengelig"
  },
  "toolbar": {
    "audioEdits": "Lydredigeringer",
    "history": "Historie",
    "selectionEdits": "Utvalgsredigeringer",
    "levelEdits": "Nivåredigeringer",
    "undo": "Angre",
    "redo": "Gjenta",
    "trim": "Trim til utvalg",
    "delete": "Slett utvalg",
    "silence": "Stille valg",
    "fadeIn": "Fade i utvalg",
    "fadeOut": "Fade ut utvalget",
    "normalize": "Normaliser {{scope}}",
    "amplify": "Forsterke {{scope}}",
    "quieten": "Stille {{scope}}",
    "reverse": "Omvendt {{scope}}",
    "normalizeLabel": "Normaliser",
    "amplifyLabel": "Forsterke",
    "quietenLabel": "Stille",
    "reverseLabel": "Omvendt",
    "effects": "Effekter",
    "done": "Ferdig",
    "save": "Lagre",
    "saving": "Lagrer …",
    "saveUnavailable": "Tilgjengelig når lyden er lastet inn",
    "transform": "Transformer med arbeidsflyt..."
  },
  "transport": {
    "playbackPosition": "Avspillingsposisjon",
    "transport": "Transport",
    "stop": "Stopp",
    "pause": "Pause",
    "play": "Spill",
    "loop": "Løkke",
    "loopOn": "Sløyfe på",
    "loopOff": "Sløyfe av",
    "zoom": "Zoom",
    "zoomOut": "Zoom ut",
    "waveformZoom": "Bølgeform zoom",
    "zoomIn": "Zoom inn",
    "fit": "Passer til vinduet"
  },
  "effectDialog": {
    "selectionScope": "Gjelder utvalget.",
    "clipScope": "Gjelder hele klippet.",
    "failureSummary": "Lydredigeringseffekten \"{{effect}}\" mislyktes",
    "stopPreview": "Stopp forhåndsvisningen",
    "preview": "Forhåndsvisning",
    "reset": "Tilbakestill",
    "cancel": "Avbryt",
    "applying": "Søker …",
    "apply": "Søk",
    "previewLimit_one": "Forhåndsvisning spilles av opptil det første {{count}} sekundet.",
    "previewLimit_other": "Forhåndsvisning spilles av opptil de første {{count}} sekundene."
  },
  "effects": {
    "params": {
      "mix": "Bland",
      "low": "Lav (80 Hz)",
      "lowMid": "Lav mellom (250 Hz)",
      "mid": "Midt (1 kHz)",
      "highMid": "Høy middels (4 kHz)",
      "high": "Høy (12 kHz)",
      "frequency": "Frekvens",
      "thresholdDb": "Terskel",
      "ratio": "Forhold",
      "kneeDb": "Kne",
      "attackMs": "Angrep",
      "releaseMs": "Slipp",
      "makeupDb": "Makeup gevinst",
      "inputDb": "Inngangsforsterkning",
      "ceilingDb": "Tak",
      "reductionDb": "Reduksjon",
      "holdMs": "Hold",
      "decay": "Forfall",
      "preDelayMs": "Forutsettelse",
      "tone": "Tone",
      "delayMs": "Forsinkelse",
      "feedback": "Tilbakemelding",
      "rateHz": "Vurder",
      "depthMs": "Dybde",
      "driveDb": "Kjør",
      "outputDb": "Utgang",
      "bits": "Litt dybde",
      "downsample": "Nedsample",
      "depth": "Dybde",
      "rate": "Hastighet"
    },
    "equalizer": {
      "label": "Equalizer",
      "description": "Øk eller kutt fem frekvensbånd."
    },
    "low-cut": {
      "label": "Lavt snitt",
      "description": "Fjern rumling og nynning under en frekvens (høypassfilter)."
    },
    "high-cut": {
      "label": "Høyt snitt",
      "description": "Fjern susing og hardhet over en frekvens (lavpassfilter)."
    },
    "compressor": {
      "label": "Kompressor",
      "description": "Selv høyt og stille partier."
    },
    "limiter": {
      "label": "Limiter",
      "description": "Stopp topper fra å gå over et tak uten å klippe."
    },
    "noise-gate": {
      "label": "Støyport",
      "description": "Skru ned bakgrunnsstøy i gapene mellom lydene."
    },
    "reverb": {
      "label": "Reverb",
      "description": "Plasser lyden i et rom. Halen ringer forbi utvalget."
    },
    "echo": {
      "label": "Ekko",
      "description": "Gjenta lyden med falmende kopier. Ekkoer ringer forbi utvalget."
    },
    "chorus": {
      "label": "Kor",
      "description": "Tykk lyden med en sakte bevegelig kopi av seg selv."
    },
    "distortion": {
      "label": "Forvrengning",
      "description": "Mett og klipp signalet for grus og varme."
    },
    "bitcrusher": {
      "label": "Bitcrusher",
      "description": "Lo-fi digital grit fra færre biter og en lavere samplingsfrekvens."
    },
    "tremolo": {
      "label": "Tremolo",
      "description": "Pulser volumet opp og ned."
    },
    "change-speed": {
      "label": "Endre hastighet",
      "description": "Få farten opp eller ned. Tonehøyden beveger seg med hastighet, som tape."
    },
    "invert": {
      "label": "Inverter",
      "description": "Vend bølgeformens polaritet."
    },
    "remove-dc-offset": {
      "label": "Fjern DC offset",
      "description": "Sentrer en bølgeform som er over eller under null."
    },
    "groups": {
      "Tone": "Tone",
      "Dynamics": "Dynamikk",
      "Space": "Plass",
      "Character": "Karakter",
      "Time": "Tid"
    }
  }
};
