export default {
  "audio": {
    "couldNotOpen": "Det gick inte att öppna ljudredigeraren",
    "decodeFailed": "Ljudet kunde inte avkodas.",
    "done": "Klart",
    "noUrl": "Den här ljudtillgången har ingen URL att ladda.",
    "fetchFailed": "Det gick inte att hämta ljud (HTTP {{status}})",
    "dragHint": "Dra för att välja, klicka för att söka",
    "selection": "Urval {{start}} – {{end}} · {{duration}}",
    "effectFailed": "Ljudredigeringseffekten misslyckades",
    "webAudioUnavailable": "Web Audio API är inte tillgängligt"
  },
  "toolbar": {
    "audioEdits": "Ljudredigeringar",
    "history": "Historia",
    "selectionEdits": "Urvalsredigeringar",
    "levelEdits": "Nivåredigeringar",
    "undo": "Ångra",
    "redo": "Gör om",
    "trim": "Trimma till urval",
    "delete": "Ta bort val",
    "silence": "Tysta val",
    "fadeIn": "Tona i urval",
    "fadeOut": "Tona ut urval",
    "normalize": "Normalisera {{scope}}",
    "amplify": "Förstärka {{scope}}",
    "quieten": "Tysta {{scope}}",
    "reverse": "Omvänd {{scope}}",
    "normalizeLabel": "Normalisera",
    "amplifyLabel": "Förstärka",
    "quietenLabel": "Tysta",
    "reverseLabel": "Omvänd",
    "effects": "Effekter",
    "done": "Klart",
    "save": "Spara",
    "saving": "Sparar...",
    "saveUnavailable": "Tillgängligt när ljudet har laddats",
    "transform": "Förvandla med arbetsflöde..."
  },
  "transport": {
    "playbackPosition": "Uppspelningsposition",
    "transport": "Transport",
    "stop": "Sluta",
    "pause": "Pausa",
    "play": "Spela",
    "loop": "Slinga",
    "loopOn": "Slinga på",
    "loopOff": "Slinga av",
    "zoom": "Zooma",
    "zoomOut": "Zooma ut",
    "waveformZoom": "Vågformszoom",
    "zoomIn": "Zooma in",
    "fit": "Passar till fönstret"
  },
  "effectDialog": {
    "selectionScope": "Gäller urvalet.",
    "clipScope": "Gäller hela klippet.",
    "failureSummary": "Ljudredigeringseffekten \"{{effect}}\" misslyckades",
    "stopPreview": "Stoppa förhandsgranskningen",
    "preview": "Förhandsgranska",
    "reset": "Återställ",
    "cancel": "Avbryt",
    "applying": "Ansöker...",
    "apply": "Ansök",
    "previewLimit_one": "Förhandsgranskningen spelas upp till den första {{count}} sekunden.",
    "previewLimit_other": "Förhandsgranskningen spelas upp till de första {{count}} sekunderna."
  },
  "effects": {
    "params": {
      "mix": "Blanda",
      "low": "Låg (80 Hz)",
      "lowMid": "Låg mellan (250 Hz)",
      "mid": "Mellan (1 kHz)",
      "highMid": "Hög mellan (4 kHz)",
      "high": "Hög (12 kHz)",
      "frequency": "Frekvens",
      "thresholdDb": "Tröskel",
      "ratio": "Förhållande",
      "kneeDb": "Knä",
      "attackMs": "Attack",
      "releaseMs": "Släpp",
      "makeupDb": "Sminkvinst",
      "inputDb": "Ingångsförstärkning",
      "ceilingDb": "Tak",
      "reductionDb": "Reduktion",
      "holdMs": "Vänta",
      "decay": "Förfall",
      "preDelayMs": "Fördröjning",
      "tone": "Tone",
      "delayMs": "Fördröjning",
      "feedback": "Feedback",
      "rateHz": "Betygsätt",
      "depthMs": "Djup",
      "driveDb": "Kör",
      "outputDb": "Utgång",
      "bits": "Lite djup",
      "downsample": "Nedprov",
      "depth": "Djup",
      "rate": "Hastighet"
    },
    "equalizer": {
      "label": "Equalizer",
      "description": "Förstärk eller skär av fem frekvensband."
    },
    "low-cut": {
      "label": "Lågt snitt",
      "description": "Ta bort mullret och brum under en frekvens (högpassfilter)."
    },
    "high-cut": {
      "label": "Högt snitt",
      "description": "Ta bort väsande och hårdhet över en frekvens (lågpassfilter)."
    },
    "compressor": {
      "label": "Kompressor",
      "description": "Även högljudda och tysta delar."
    },
    "limiter": {
      "label": "Begränsare",
      "description": "Stoppa toppar från att gå över ett tak utan att klippa."
    },
    "noise-gate": {
      "label": "Noise gate",
      "description": "Sänk bakgrundsljudet i mellanrummen mellan ljuden."
    },
    "reverb": {
      "label": "Reverb",
      "description": "Placera ljudet i ett rum. Svansen ringer förbi urvalet."
    },
    "echo": {
      "label": "Echo",
      "description": "Upprepa ljudet med blekande kopior. Ekon ringer förbi urvalet."
    },
    "chorus": {
      "label": "Refräng",
      "description": "Förtjocka ljudet med en långsamt rörlig kopia av sig själv."
    },
    "distortion": {
      "label": "Distorsion",
      "description": "Mätta och klipp signalen för grus och värme."
    },
    "bitcrusher": {
      "label": "Bitcrusher",
      "description": "Lo-fi digital grit från färre bitar och en lägre samplingshastighet."
    },
    "tremolo": {
      "label": "Tremolo",
      "description": "Pulsera volymen upp och ner."
    },
    "change-speed": {
      "label": "Ändra hastighet",
      "description": "Snabba upp eller sakta ner. Tonhöjden rör sig med hastighet, som tejp."
    },
    "invert": {
      "label": "Invertera",
      "description": "Vänd på vågformens polaritet."
    },
    "remove-dc-offset": {
      "label": "Ta bort DC offset",
      "description": "Centrera en vågform som ligger över eller under noll."
    },
    "groups": {
      "Tone": "Tone",
      "Dynamics": "Dynamik",
      "Space": "Utrymme",
      "Character": "Karaktär",
      "Time": "Tid"
    }
  }
};
