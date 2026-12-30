export default {
  "audio": {
    "couldNotOpen": "Impossibile aprire l'editor audio",
    "decodeFailed": "Impossibile decodificare l'audio.",
    "done": "Fatto",
    "noUrl": "Questa risorsa audio non ha URL da caricare.",
    "fetchFailed": "Impossibile recuperare l'audio (HTTP {{status}})",
    "dragHint": "Trascina per selezionare, fai clic per cercare",
    "selection": "Selezione {{start}} – {{end}} · {{duration}}",
    "effectFailed": "L'effetto dell'editor audio non è riuscito",
    "webAudioUnavailable": "L'API Web Audio non è disponibile"
  },
  "toolbar": {
    "audioEdits": "Modifiche audio",
    "history": "Storia",
    "selectionEdits": "Modifiche alla selezione",
    "levelEdits": "Modifiche al livello",
    "undo": "Annulla",
    "redo": "Rifare",
    "trim": "Taglia alla selezione",
    "delete": "Elimina la selezione",
    "silence": "Selezione del silenzio",
    "fadeIn": "Dissolvenza nella selezione",
    "fadeOut": "Selezione in dissolvenza",
    "normalize": "Normalizza {{scope}}",
    "amplify": "Amplifica {{scope}}",
    "quieten": "Abbassa {{scope}}",
    "reverse": "Inverti {{scope}}",
    "normalizeLabel": "Normalizzare",
    "amplifyLabel": "Amplificare",
    "quietenLabel": "Calmati",
    "reverseLabel": "Inverso",
    "effects": "Effetti",
    "done": "Fatto",
    "save": "Salva",
    "saving": "Salvataggio…",
    "saveUnavailable": "Disponibile una volta caricato l'audio",
    "transform": "Trasforma con il flusso di lavoro…"
  },
  "transport": {
    "playbackPosition": "Posizione di riproduzione",
    "transport": "Trasporti",
    "stop": "Fermare",
    "pause": "Pausa",
    "play": "Gioca",
    "loop": "Ciclo",
    "loopOn": "Continua il ciclo",
    "loopOff": "Chiudi il ciclo",
    "zoom": "Zoom",
    "zoomOut": "Rimpicciolisci",
    "waveformZoom": "Zoom della forma d'onda",
    "zoomIn": "Ingrandisci",
    "fit": "Adatta alla finestra"
  },
  "effectDialog": {
    "selectionScope": "Si applica alla selezione.",
    "clipScope": "Si applica all'intero clip.",
    "failureSummary": "Effetto dell'editor audio \"{{effect}}\" non riuscito",
    "stopPreview": "Interrompi l'anteprima",
    "preview": "Anteprima",
    "reset": "Ripristina",
    "cancel": "Annulla",
    "applying": "Applicazione…",
    "apply": "Applicare",
    "previewLimit_one": "L'anteprima viene riprodotta fino al primo {{count}} secondo.",
    "previewLimit_other": "L'anteprima viene riprodotta fino ai primi {{count}} secondi.",
    "previewLimit_many": "L'anteprima viene riprodotta fino ai primi {{count}} secondi."
  },
  "effects": {
    "params": {
      "mix": "Mescolare",
      "low": "Basso (80 Hz)",
      "lowMid": "Medio-basso (250 Hz)",
      "mid": "Medio (1 kHz)",
      "highMid": "Medio alto (4 kHz)",
      "high": "Alto (12 kHz)",
      "frequency": "Frequenza",
      "thresholdDb": "Soglia",
      "ratio": "Rapporto",
      "kneeDb": "Ginocchio",
      "attackMs": "Attacco",
      "releaseMs": "Rilascio",
      "makeupDb": "Guadagno del trucco",
      "inputDb": "Guadagno in ingresso",
      "ceilingDb": "Soffitto",
      "reductionDb": "Riduzione",
      "holdMs": "Tieni",
      "decay": "Decadimento",
      "preDelayMs": "Pre-ritardo",
      "tone": "Tono",
      "delayMs": "Ritardo",
      "feedback": "Feedback",
      "rateHz": "Vota",
      "depthMs": "Profondità",
      "driveDb": "Guidare",
      "outputDb": "Uscita",
      "bits": "Profondità di bit",
      "downsample": "Sottocampionamento",
      "depth": "Profondità",
      "rate": "Velocità"
    },
    "equalizer": {
      "label": "Equalizzatore",
      "description": "Aumenta o taglia cinque bande di frequenza."
    },
    "low-cut": {
      "label": "Taglio basso",
      "description": "Rimuove rimbombi e ronzii al di sotto di una frequenza (filtro passa-alto)."
    },
    "high-cut": {
      "label": "Taglio alto",
      "description": "Rimuove sibili e asprezze al di sopra di una frequenza (filtro passa-basso)."
    },
    "compressor": {
      "label": "Compressore",
      "description": "Anche ad alta voce e parti silenziose."
    },
    "limiter": {
      "label": "Limitatore",
      "description": "Impedisce ai picchi di superare il soffitto senza sovraccaricarsi."
    },
    "noise-gate": {
      "label": "Cancello antirumore",
      "description": "Abbassa il rumore di fondo negli intervalli tra i suoni."
    },
    "reverb": {
      "label": "Riverbero",
      "description": "Posiziona il suono in una stanza. La coda risuona oltre la selezione."
    },
    "echo": {
      "label": "Eco",
      "description": "Ripeti il suono con copie sbiadite. Gli echi risuonano oltre la selezione."
    },
    "chorus": {
      "label": "Coro",
      "description": "Addensare il suono con una copia di se stesso in lento movimento."
    },
    "distortion": {
      "label": "Distorsione",
      "description": "Satura e ritaglia il segnale per grinta e calore."
    },
    "bitcrusher": {
      "label": "Bitcrusher",
      "description": "Grana digitale lo-fi con meno bit e una frequenza di campionamento inferiore."
    },
    "tremolo": {
      "label": "Tremolo",
      "description": "Alza e abbassa il volume."
    },
    "change-speed": {
      "label": "Cambia velocità",
      "description": "Accelera o rallenta. L'intonazione si muove con velocità, come il nastro."
    },
    "invert": {
      "label": "Inverti",
      "description": "Invertire la polarità della forma d'onda."
    },
    "remove-dc-offset": {
      "label": "Rimuovi l'offset CC",
      "description": "Centrare una forma d'onda che si trova sopra o sotto lo zero."
    },
    "groups": {
      "Tone": "Tono",
      "Dynamics": "Dinamica",
      "Space": "Spazio",
      "Character": "Carattere",
      "Time": "Tempo"
    }
  }
};
