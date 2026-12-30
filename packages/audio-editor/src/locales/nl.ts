export default {
  "audio": {
    "couldNotOpen": "Kan de audio-editor niet openen",
    "decodeFailed": "Audio kon niet worden gedecodeerd.",
    "done": "Klaar",
    "noUrl": "Dit audio-item heeft geen URL om te laden.",
    "fetchFailed": "Kan audio niet ophalen (HTTP {{status}})",
    "dragHint": "Sleep om te selecteren, klik om te zoeken",
    "selection": "Selectie {{start}} – {{end}} · {{duration}}",
    "effectFailed": "Audio-editoreffect mislukt",
    "webAudioUnavailable": "Webaudio-API is niet beschikbaar"
  },
  "toolbar": {
    "audioEdits": "Audiobewerkingen",
    "history": "Geschiedenis",
    "selectionEdits": "Selectiebewerkingen",
    "levelEdits": "Niveaubewerkingen",
    "undo": "Ongedaan maken",
    "redo": "Opnieuw uitvoeren",
    "trim": "Bijsnijden naar selectie",
    "delete": "Selectie verwijderen",
    "silence": "Stilte selectie",
    "fadeIn": "Fade in selectie",
    "fadeOut": "Selectie uitfaden",
    "normalize": "Normaliseren {{scope}}",
    "amplify": "Versterk {{scope}}",
    "quieten": "Rustiger maken {{scope}}",
    "reverse": "Omgekeerd {{scope}}",
    "normalizeLabel": "Normaliseren",
    "amplifyLabel": "Versterken",
    "quietenLabel": "Rustiger worden",
    "reverseLabel": "Omgekeerd",
    "effects": "Effecten",
    "done": "Klaar",
    "save": "Opslaan",
    "saving": "Opslaan…",
    "saveUnavailable": "Beschikbaar zodra de audio is geladen",
    "transform": "Transformeer met workflow…"
  },
  "transport": {
    "playbackPosition": "Afspeelpositie",
    "transport": "Vervoer",
    "stop": "Stop",
    "pause": "Pauze",
    "play": "Spelen",
    "loop": "Lus",
    "loopOn": "Loop aan",
    "loopOff": "Loop uit",
    "zoom": "Zoomen",
    "zoomOut": "Uitzoomen",
    "waveformZoom": "Golfvormzoom",
    "zoomIn": "Zoom in",
    "fit": "Passend bij raam"
  },
  "effectDialog": {
    "selectionScope": "Geldt voor de selectie.",
    "clipScope": "Geldt voor de hele clip.",
    "failureSummary": "Audio-editoreffect \"{{effect}}\" mislukt",
    "stopPreview": "Voorbeeld stoppen",
    "preview": "Voorbeeld",
    "reset": "Opnieuw instellen",
    "cancel": "Annuleer",
    "applying": "Toepassen…",
    "apply": "Toepassen",
    "previewLimit_one": "Het voorbeeld wordt afgespeeld tot de eerste {{count}} seconde.",
    "previewLimit_other": "Het voorbeeld wordt afgespeeld tot de eerste {{count}} seconden."
  },
  "effects": {
    "params": {
      "mix": "Mengen",
      "low": "Laag (80 Hz)",
      "lowMid": "Laag midden (250 Hz)",
      "mid": "Midden (1 kHz)",
      "highMid": "Hoog midden (4 kHz)",
      "high": "Hoog (12 kHz)",
      "frequency": "Frequentie",
      "thresholdDb": "Drempel",
      "ratio": "Verhouding",
      "kneeDb": "Knie",
      "attackMs": "Aanval",
      "releaseMs": "Laat los",
      "makeupDb": "Make-up winst",
      "inputDb": "Ingangsversterking",
      "ceilingDb": "Plafond",
      "reductionDb": "Reductie",
      "holdMs": "Houd vast",
      "decay": "Verval",
      "preDelayMs": "Voorvertraging",
      "tone": "Toon",
      "delayMs": "Vertraging",
      "feedback": "Feedback",
      "rateHz": "Beoordeel",
      "depthMs": "Diepte",
      "driveDb": "Rijd",
      "outputDb": "Uitvoer",
      "bits": "Beetje diepte",
      "downsample": "Downsamplen",
      "depth": "Diepte",
      "rate": "Snelheid"
    },
    "equalizer": {
      "label": "Equalizer",
      "description": "Versterk of verlaag vijf frequentiebanden."
    },
    "low-cut": {
      "label": "Laag uitgesneden",
      "description": "Verwijder gerommel en gebrom onder een frequentie (hoogdoorlaatfilter)."
    },
    "high-cut": {
      "label": "Hoge snit",
      "description": "Verwijder gesis en hardheid boven een frequentie (laagdoorlaatfilter)."
    },
    "compressor": {
      "label": "Compressor",
      "description": "Zelfs luide en rustige delen."
    },
    "limiter": {
      "label": "Begrenzer",
      "description": "Voorkom dat pieken boven een plafond uitkomen zonder te clippen."
    },
    "noise-gate": {
      "label": "Lawaai poort",
      "description": "Verlaag het achtergrondgeluid in de ruimtes tussen geluiden."
    },
    "reverb": {
      "label": "Galm",
      "description": "Plaats het geluid in een kamer. De staart ringen voorbij de selectie."
    },
    "echo": {
      "label": "Echo",
      "description": "Herhaal het geluid met vervagende kopieën. Echo's klinken voorbij de selectie."
    },
    "chorus": {
      "label": "Koor",
      "description": "Maak het geluid dikker met een langzaam bewegende kopie van zichzelf."
    },
    "distortion": {
      "label": "Vervorming",
      "description": "Verzadig en clip het signaal voor grit en warmte."
    },
    "bitcrusher": {
      "label": "Bitbreker",
      "description": "Lo-fi digitale grit van minder bits en een lagere samplefrequentie."
    },
    "tremolo": {
      "label": "Tremelo",
      "description": "Pulseer het volume omhoog en omlaag."
    },
    "change-speed": {
      "label": "Verander de snelheid",
      "description": "Versnellen of vertragen. De toonhoogte beweegt met snelheid, net als tape."
    },
    "invert": {
      "label": "Omkeren",
      "description": "Draai de polariteit van de golfvorm om."
    },
    "remove-dc-offset": {
      "label": "DC-offset verwijderen",
      "description": "Centreer een golfvorm die boven of onder nul ligt."
    },
    "groups": {
      "Tone": "Toon",
      "Dynamics": "Dynamiek",
      "Space": "Ruimte",
      "Character": "Karakter",
      "Time": "Tijd"
    }
  }
};
