export default {
  "common": {
    "save": "Salva",
    "cancel": "Annulla"
  },
  "batch2_25": {
    "common": {
      "apply": "Applicare"
    },
    "audioGain": {
      "title": "Guadagno audio",
      "change": "Cambiare",
      "setGainTo": "Imposta il guadagno su",
      "adjustGainBy": "Regola il guadagno di",
      "gain": "Guadagno",
      "rangeError": "Immettere un valore compreso tra {{min}} e {{max}} dB.",
      "noAudio": "Nessuno dei clip selezionati contiene audio.",
      "appliesToOne": "Si applica alla clip selezionata.",
      "appliesToMany_one": "Si applica alla clip {{count}} con audio.",
      "appliesToMany_other": "Si applica ai clip {{count}} con audio.",
      "appliesToMany_many": "Si applica ai clip {{count}} con audio."
    },
    "pasteAttributes": {
      "title": "Incolla attributi",
      "confirm": "Incolla",
      "from": "Da \"{{name}}\"",
      "empty": "La clip copiata non può contenere nulla che queste clip possano contenere.",
      "groups": {
        "motion": "Movimento (posizione, scala, rotazione, ritaglio, angoli)",
        "opacity": "Opacità e modalità di fusione",
        "effects": "Effetti video",
        "animations": "Animazioni e fotogrammi chiave",
        "speed": "Velocità",
        "volume": "Volume",
        "audioEffects": "Effetti audio"
      }
    },
    "speedDuration": {
      "title": "Velocità/durata della clip",
      "speed": "Velocità",
      "duration": "Durata",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Modifica con scarto, spostamento delle clip finali",
      "multipleClips_one": "Tutte le clip {{count}} assumono questa velocità. La durata segue la lunghezza della clip.",
      "multipleClips_other": "Tutti i clip {{count}} adottano questa velocità. La durata segue la lunghezza di ogni clip.",
      "multipleClips_many": "Tutti i clip {{count}} adottano questa velocità. La durata segue la lunghezza di ogni clip."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Nessuna clip aperta",
        "noClipOpenDescription": "Fare doppio clic su una clip MIDI per modificarne le note qui.",
        "editSelectedClip": "Modifica la clip selezionata",
        "mixer": "Miscelatore",
        "devices": "Dispositivi",
        "pianoRoll": "Rullo di pianoforte",
        "harmony": "Armonia",
        "ariaLabel": "Dock DAW",
        "dock": "Dock"
      },
      "mixer": {
        "title": "Miscelatore",
        "channels": "Canali",
        "emptyTitle": "Nessuna traccia audio o MIDI",
        "emptyDescription": "Aggiungi una traccia audio o MIDI per mixarla qui.",
        "levelEdit": "{{channel}} livello {{level}}, modifica",
        "levelDb": "Livello {{channel}} in dB",
        "channelAriaLabel": "canale {{channel}}",
        "openInstrument": "Apri {{instrument}}",
        "openTrackInstrument": "Apri {{channel}} strumento, {{instrument}}",
        "stereoOut": "Uscita stereo",
        "pan": "{{channel}} pan",
        "unmuteChannel": "Riattiva {{channel}}",
        "muteChannel": "Disattiva {{channel}}",
        "unsolo": "Unsolo",
        "solo": "Solo",
        "unsoloChannel": "Non solo {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "Livello principale",
        "toolbar": "Trasporti",
        "returnToStart": "Ritorna all'inizio",
        "pause": "Pausa",
        "play": "Gioca",
        "stopAndReturn": "Fermati e torna all'inizio",
        "stop": "Fermare",
        "loopOn": "Loop on: riproduce l'intervallo da dentro a fuori",
        "loopOff": "Ripeti la selezione o le barre sullo schermo",
        "loop": "Ciclo",
        "metronomeOn": "Metronomo acceso",
        "metronomeOff": "Metronomo spento",
        "metronome": "Metronomo",
        "position": "Posizione",
        "barsBeatsTicks": "Barre, battiti e tick",
        "timecode": "Codice temporale",
        "tempoBpm": "Tempo in BPM",
        "timeSignature": "Indicazione del tempo",
        "unmute": "Riattiva",
        "mute": "Muto",
        "volume": "Volume",
        "master": "Maestro"
      },
      "effects": {
        "noEditor": "Questo effetto non ha ancora un editor.",
        "add": "Aggiungi un effetto"
      },
      "devices": {
        "loading": "Caricamento {{label}}",
        "channel": "Canale",
        "audio": "Audio",
        "noChannelSelected": "Nessun canale selezionato",
        "noChannelSelectedDescription": "Seleziona una traccia audio o MIDI, oppure la master, per vederne i dispositivi.",
        "deviceChain": "Catena di dispositivi"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Programma",
      "source": "Fonte",
      "timeline": "Cronologia",
      "script": "Copione",
      "inspector": "Ispettore",
      "shot": "Sparato",
      "instruments": "Strumenti",
      "assistant": "Assistente",
      "history": "Storia",
      "code": "Codice",
      "storyboard": "Storyboard",
      "effectControls": "Controllo effetti",
      "motion": "Movimento",
      "color": "Colore",
      "ai": "IA"
    },
    "unavailable": {
      "tracks": "La modalità DAW ha la propria visualizzazione della traccia. Disattivalo (Alt+M) per aprire il pannello Timeline.",
      "source": "Seleziona una risorsa in Risorse per aprirla in Sorgente.",
      "shot": "Seleziona una clip ripresa per aprire il relativo pannello Ripresa.",
      "instruments": "Aggiungi una traccia MIDI per utilizzare gli strumenti.",
      "code": "Questa sequenza temporale non ha codice.",
      "transcript": "Questa sequenza temporale non ha script.",
      "generic": "Il pannello {{panel}} non ha ancora nulla da mostrare."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Opacità",
        "position": "Posizione",
        "scale": "Scala",
        "rotation": "Rotazione",
        "orbit": "Orbita",
        "fieldOfView": "Campo visivo",
        "zoom": "Zoom",
        "cameraPosition": "Posizione",
        "cameraTarget": "Bersaglio",
        "cameraLens": "Obiettivo",
        "cameraRoll": "Rollio"
      },
      "inputs": {
        "opacity": "Opacità",
        "positionX": "Posizione X",
        "positionY": "Posizione Y",
        "scaleX": "Scala X",
        "scaleY": "Scala Y",
        "rotationDegrees": "Rotazione in gradi",
        "cameraAzimuth": "Azimut della fotocamera",
        "cameraElevation": "Elevazione della fotocamera",
        "cameraFieldOfView": "Campo visivo della telecamera",
        "cameraZoom": "Zoom della fotocamera",
        "cameraPositionX": "Posizione della camera X",
        "cameraPositionY": "Posizione della camera Y",
        "cameraPositionZ": "Posizione della camera Z",
        "cameraTargetX": "Bersaglio della camera X",
        "cameraTargetY": "Bersaglio della camera Y",
        "cameraTargetZ": "Bersaglio della camera Z",
        "cameraLens": "Obiettivo della camera in millimetri",
        "cameraRoll": "Rollio della camera in gradi"
      },
      "easing": {
        "linear": "Lineare",
        "easeIn": "Entra facilmente",
        "easeOut": "Rilassati",
        "easeInOut": "Entra e esci facilmente",
        "hold": "Tieni"
      },
      "laneLabel": "{{property}} fotogrammi chiave",
      "keyframeAt": "fotogramma chiave {{property}} a {{time}}",
      "keyframeTooltip": "Trascina per riprogrammare. Fare clic con il tasto destro per facilitare o eliminare.",
      "keyframeMenuLabel": "{{property}} opzioni fotogramma chiave",
      "deleteKeyframe": "Elimina fotogramma chiave",
      "movePlayheadToAnimate": "Sposta la testina di riproduzione sulla clip per animarla",
      "stopAnimatingTooltip": "Interrompi animazione {{property}}",
      "animateTooltip": "Anima {{property}}",
      "stopAnimatingLabel": "Interrompi animazione {{property}}",
      "animateLabel": "Anima {{property}}",
      "previousKeyframe": "Fotogramma chiave precedente",
      "deleteAtPlayhead": "Elimina il fotogramma chiave nella testina di riproduzione",
      "addAtPlayhead": "Aggiungi fotogramma chiave alla testina di riproduzione",
      "deletePropertyKeyframe": "Elimina il fotogramma chiave {{property}}",
      "addPropertyKeyframe": "Aggiungi il fotogramma chiave {{property}}",
      "nextKeyframe": "Fotogramma chiave successivo"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Guadagno",
        "eq3": "Equalizzatore a 3 bande",
        "filter": "Filtra",
        "compressor": "Compressore",
        "colorCorrection": "Colore",
        "videoBlur": "Sfocatura",
        "sharpen": "Affinare",
        "vignette": "Vignetta",
        "chromaKey": "Chiave cromatica",
        "eq": "EQ",
        "ott": "OTT",
        "comp": "Compressore",
        "drive": "Guidare",
        "lab": "Laboratorio",
        "chorus": "Coro",
        "echo": "Eco del nastro",
        "reverb": "Riverbero",
        "limiter": "Limitatore"
      },
      "parameters": {
        "gainDb": "Guadagno",
        "frequency": "Frequenza",
        "q": "Q",
        "attackMs": "Attacco",
        "releaseMs": "Rilascio",
        "kneeDb": "Ginocchio",
        "brightness": "Luminosità",
        "contrast": "Contrasto",
        "saturation": "Saturazione",
        "hue": "Tonalità",
        "temperature": "Temperatura",
        "tint": "Tinta",
        "shadows": "Ombre",
        "highlights": "Punti salienti",
        "radius": "Raggio",
        "amount": "Importo",
        "threshold": "Soglia",
        "intensity": "Intensità",
        "softness": "Morbidezza",
        "tolerance": "Tolleranza",
        "spill": "Fuoriuscita",
        "thresholdDb": "Soglia"
      },
      "mode": "Modalità",
      "filter": {
        "lowPass": "Passa basso",
        "highPass": "Passa alto",
        "bandPass": "Passa banda"
      },
      "eq": {
        "band": "{{band}} banda",
        "bands": {
          "low": "Basso",
          "mid": "Metà",
          "high": "Alto"
        },
        "lowShelf": "Ripiano basso",
        "midPeak": "Mezzo picco",
        "highShelf": "Scaffale alto",
        "curveHelp": "Trascina le maniglie per impostare la frequenza e il guadagno. Scorri sulla maniglia centrale per modificare Q.",
        "curveHint": "Trascina le bande · scorri al centro per Q"
      },
      "frequencyShort": "Freq",
      "q": "Q",
      "compressor": {
        "ratio": "Rapporto",
        "curveHelp": "Trascina T per impostare la soglia, R per impostare il rapporto. Scorri su T per modificare la larghezza del ginocchio.",
        "curveHint": "Trascina T = soglia · R = rapporto · scorri T = ginocchio"
      },
      "chromaKeyColor": "Colore chiave",
      "reorderHelp": "Trascina per riordinare o utilizza Alt + tasti freccia",
      "reorder": "Riordina l'effetto {{label}}",
      "removeHelp": "Rimuovi effetto",
      "remove": "Rimuovi l'effetto {{label}}",
      "fxChain": "Catena FX",
      "dspChain": "Catena DSP",
      "add": "Aggiungi",
      "emptyPrefix": "Nessun effetto. Fare clic",
      "emptySuffix": "per inserirne uno."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Impostazioni del progetto",
        "apply": "Applicare",
        "canvasSize": "Dimensioni della tela",
        "canvasPreset": "Preimpostazione tela",
        "width": "Larghezza",
        "height": "Altezza",
        "frameRate": "Frequenza fotogrammi",
        "frameRatePreset": "Frequenza fotogrammi preimpostata",
        "tempo": "Tempo",
        "beatsPerBar": "Battiti per battuta",
        "beatUnit": "Battere l'unità",
        "beatOneAt": "Batti uno a",
        "zeroOrMore": "0 o più",
        "custom": "Personalizzato…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "Verticale — 1080 × 1920 (9:16)",
          "1080x1080": "Quadrato — 1080 × 1080 (1:1)",
          "1080x1350": "Ritratto — 1080 × 1350 (4:5)"
        },
        "parts_one": "La tua parte {{count}} mantiene le stesse note e suona alla nuova velocità. La clip si estende attorno alla prima battuta. Le immagini e i clip audio rimangono dove sono.",
        "parts_other": "Le tue parti {{count}} mantengono le stesse note e suonano alla nuova velocità. Le clip si estendono attorno alla prima battuta. Le immagini e i clip audio rimangono dove sono.",
        "clips_one": "clip",
        "clips_other": "clip",
        "midiNote_one": "La tua parte {{count}} mantiene le stesse note e viene riprodotta alla nuova velocità: la clip si estende attorno alla prima battuta. Le immagini e i clip audio rimangono dove sono.",
        "midiNote_other": "Le tue parti {{count}} mantengono le stesse note e suonano alla nuova velocità: le clip si estendono attorno alla prima battuta. Le immagini e i clip audio rimangono dove sono.",
        "canvasHelp": "Si applica all'anteprima e al video esportato. Le clip esistenti mantengono la propria risoluzione sorgente e vengono ridimensionate per adattarsi alla tela.",
        "parts_many": "Le tue parti {{count}} mantengono le stesse note e suonano alla nuova velocità. Le clip si estendono attorno alla prima battuta. Le immagini e i clip audio rimangono dove sono.",
        "clips_many": "clip",
        "midiNote_many": "Le tue parti {{count}} mantengono le stesse note e suonano alla nuova velocità: le clip si estendono attorno alla prima battuta. Le immagini e i clip audio rimangono dove sono."
      },
      "adaptFormat": {
        "trackUnavailable": "Traccia prima un soggetto per utilizzare \"Segui oggetto selezionato\".",
        "smartUnavailable": "La ristrutturazione intelligente richiede una traccia del soggetto corrente o un'inquadratura creata per ogni clip visiva. Utilizza Center finché non esistono tali segnali.",
        "title": "Adattare il formato",
        "createPlural_one": "Creare adattamento",
        "createPlural_other": "Creare adattamenti",
        "createSingular": "Creare adattamento",
        "original": "Originale",
        "targetFormats": "Formati di destinazione",
        "strategy": "Strategia",
        "center": "Centro",
        "smartReframe": "Riformulazione intelligente",
        "followObject": "Segui l'oggetto selezionato",
        "reframeSubject": "Riformulare l'argomento",
        "safeMargin": "Margine sicuro",
        "note": "Le nuove sequenze condividono il supporto sorgente. La modifica originale non viene ridimensionata o modificata.",
        "createPlural_many": "Creare adattamenti"
      },
      "history": {
        "saveTypes": {
          "manual": "Manuale",
          "autosave": "Automatico",
          "restore": "Ripristina"
        },
        "restoreVersionLabel": "Ripristina versione {{version}}",
        "deleteVersionLabel": "Elimina versione {{version}}",
        "restore": "Ripristina",
        "delete": "Elimina",
        "saveAction": "salvare una versione",
        "restoreAction": "ripristinare quella versione",
        "deleteAction": "eliminare quella versione",
        "saving": "Salvataggio…",
        "saveVersion": "Salva versione",
        "title": "Storia",
        "loading": "Caricamento versioni",
        "loadError": "Impossibile caricare le versioni",
        "loadErrorSummary": "Impossibile caricare le versioni della sequenza temporale",
        "emptyTitle": "Nessuna versione ancora",
        "emptyDescription": "Salva una versione per eseguire uno snapshot della sequenza a cui puoi tornare.",
        "saveDialogTitle": "Salva una versione",
        "nameLabel": "Nome (facoltativo)",
        "snapshotHelp": "Esegue un'istantanea della sequenza così com'è in questo momento.",
        "restoreQuestion": "Ripristinare?",
        "restoreVersionQuestion": "Ripristinare v{{version}}?",
        "restoreDescription": "Ciò sostituisce le tracce, le clip e i marcatori correnti con quell'istantanea.",
        "restoreHelp": "Per prima cosa viene salvata un'istantanea dello stato corrente, quindi puoi annullare il ripristino da questo elenco.",
        "deleteQuestion": "Eliminare?",
        "deleteVersionQuestion": "Eliminare v{{version}}?",
        "deleteWarning": "Questa azione non può essere annullata."
      },
      "tools": {
        "select": "Seleziona",
        "cut": "Taglia",
        "ripple": {
          "label": "Modifica ondulata",
          "description": "Trascina un bordo. Seguono le clip successive in modo che non si apra alcun intervallo"
        },
        "rippleDescription": "I tagli e le eliminazioni colmano il divario",
        "dropMode": "Modalità di rilascio",
        "overwrite": "Sovrascrivi",
        "overwriteDescription": "Una goccia sostituisce ciò che copre",
        "insert": "Inserisci",
        "insertDescription": "Una goccia spinge le clip successive a destra (o Ctrl+trascina in qualsiasi modalità)",
        "overlap": "Sovrapposizione",
        "overlapDescription": "Una goccia si accumula e si dissolve in modo incrociato",
        "snap": "Scatta",
        "snapDescription": "Tieni premuto Alt mentre trascini per ignorare",
        "bars": "Barre",
        "barsDescription": "Il righello conta le battute e i battiti, non i secondi",
        "gridDivision": "Divisione della griglia",
        "linked": "Collegato",
        "linkedDescription": "Il video e il suo audio si muovono insieme",
        "follow": "Segui",
        "followDescription": "Le tracce scorrono per mantenere visibile la testina di riproduzione durante la riproduzione",
        "trackSelect": {
          "label": "Seleziona traccia",
          "description": "Fare clic per selezionare ogni clip da lì in poi. Shift: solo quella traccia"
        },
        "trackSelectBackward": {
          "label": "Seleziona la traccia all'indietro",
          "description": "Fai clic per selezionare ogni clip fino a quel punto. Shift: solo quella traccia"
        },
        "roll": {
          "label": "Modifica continua",
          "description": "Trascina un taglio. La clip che lo attraversa rinuncia a ciò che guadagna questo"
        },
        "rateStretch": {
          "label": "Valuta l'allungamento",
          "description": "Trascina un bordo. La velocità della clip cambia per riempire la nuova lunghezza"
        },
        "slip": {
          "label": "Scivolare",
          "description": "Trascina una clip per cambiare quale parte della sua sorgente viene riprodotta"
        },
        "slide": {
          "label": "Scivolo",
          "description": "Trascina una clip lungo la sua traccia. Le clip su entrambi i lati rifiniscono a seguire"
        },
        "hand": {
          "label": "Mano",
          "description": "Trascina per scorrere la sequenza temporale"
        },
        "zoom": {
          "label": "Zoom",
          "description": "Fare clic per ingrandire in quel punto. Fare clic tenendo premuto Alt per eseguire lo zoom indietro"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Indietro",
      "cancel": "Annulla",
      "delete": "Elimina",
      "save": "Salva",
      "search": "Cerca"
    },
    "preview": {
      "autoQuality": "Automatico ({{quality}})",
      "exitFullscreen": "Esci dallo schermo intero",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Pieno",
      "fullscreen": "Schermo intero",
      "half": "Metà",
      "goToStart": "Vai all'inizio",
      "goToEnd": "Vai alla fine",
      "loop": "Ciclo",
      "loopOnDescription": "Loop on: la riproduzione ripete l'intervallo da dentro a fuori",
      "loopPlayback": "Riproduzione in loop",
      "mute": "Muto",
      "nextClipBoundary": "Confine della clip successiva",
      "pause": "Pausa",
      "play": "Gioca",
      "previewArea": "Area di anteprima",
      "previewQuality": "Anteprima della qualità",
      "previousClipBoundary": "Confine della clip precedente",
      "quarter": "Quarto",
      "scrubTimeline": "Scrub cronologia",
      "showMatte": "Mostra opaco",
      "showSubjectMatte": "Mostra il mascherino dell'oggetto della clip selezionata invece della cornice",
      "stepBackOneFrame": "Fai un passo indietro di un fotogramma",
      "stepForwardOneFrame": "Fai un passo avanti di un fotogramma",
      "stop": "Fermare",
      "stopAndReturnToStart": "Fermati e torna all'inizio",
      "transport": "Trasporti",
      "unmute": "Riattiva",
      "volume": "Volume",
      "framesPerSecond_many": "{{count}} fps"
    },
    "trackHeader": {
      "clickToRename": "Fare clic per rinominare",
      "deleteTrack": "Elimina traccia",
      "deleteTrackQuestion": "Eliminare la traccia?",
      "dragToReorder": "Trascina per riordinare la traccia",
      "duplicateTrack": "Traccia duplicata",
      "editInstrument": "Modifica strumento",
      "effectsChainEmpty": "Catena di effetti (vuota)",
      "effectsChain_one": "Catena di effetti (effetto {{count}})",
      "effectsChain_other": "Catena di effetti (effetti {{count}})",
      "hideEffectsChain": "Nascondi catena di effetti",
      "hideTrack": "Nascondi traccia",
      "insertTrackAbove": "Inserisci la traccia {{type}} sopra",
      "insertTrackBelow": "Inserisci la traccia {{type}} qui sotto",
      "instrumentFor": "Strumento per {{name}}",
      "presetFor": "Preimpostato per {{name}}",
      "lockTrack": "Blocca traccia",
      "moveToFolder": "Sposta in {{name}}",
      "mute": "Muto",
      "newFolderWithTrack": "Nuova cartella con questa traccia",
      "notTargetedDescription": "Non mirato: modifica la testina di riproduzione e incolla salta questa traccia. Fare clic per scegliere come target.",
      "removeFromFolder": "Rimuovi dalla cartella",
      "rename": "Rinominare",
      "reorderTrack": "Riordina {{name}}",
      "resizeTrackHeight": "Ridimensiona l'altezza della traccia",
      "showEffectsChain": "Mostra catena di effetti",
      "showTrack": "Mostra traccia",
      "solo": "Solo",
      "syncLockOffDescription": "Blocco della sincronizzazione disattivato: le increspature su altre tracce lasciano questa in posizione. Fare clic per attivare.",
      "syncLockOnDescription": "Blocco sincronizzazione attivato: le increspature su altre tracce spostano questa. Fare clic per disattivare.",
      "targetTrack": "Obiettivo {{type}} traccia {{index}}",
      "targetedDescription": "Mirato: le modifiche sulla testina di riproduzione, le modifiche all'origine e l'incolla utilizzano questa traccia. Fai clic per rimuovere la destinazione.",
      "trackAndClipsDeleted": "La traccia \"{{name}}\" e tutti i relativi clip vengono eliminati.",
      "trackName": "Nome della traccia: {{name}}",
      "trackTypeIndex": "{{type}} traccia {{index}}",
      "turnSyncLockOff": "Disattiva il blocco della sincronizzazione",
      "turnSyncLockOn": "Attiva il blocco della sincronizzazione",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Sblocca la traccia \"{{name}}\" e le relative clip per eliminarla",
      "unlockTrack": "Sblocca traccia",
      "unmute": "Riattiva",
      "unsolo": "Unsolo",
      "effectsChain_many": "Catena di effetti (effetti {{count}})"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Decodifica…",
      "decodeFailed": "Decodifica non riuscita: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} campioni",
      "maxFrames_one": "Fotogramma massimo {{count}}",
      "maxFrames_other": "Numero massimo di fotogrammi {{count}}",
      "close": "Chiudi",
      "drawTab": "Disegna",
      "importAudio": "Importa l'audio",
      "name": "Nome",
      "readOnlyHint": "Di sola lettura (di fabbrica). Duplica per modificare.",
      "drawHint": "Trascina per disegnare la cornice selezionata. Il POS si trasforma attraverso i fotogrammi in gioco.",
      "seed": "Seme",
      "sine": "seno",
      "saw": "Ho visto",
      "square": "Quadrato",
      "triangle": "Triangolo",
      "pen": "Penna",
      "smooth": "Liscio",
      "snap": "Scatta",
      "clear": "Chiaro",
      "updateTable": "Aggiorna tabella",
      "createTable": "Crea tabella",
      "file": "Archivio",
      "singleCycle": "Ciclo unico",
      "autoDetect": "Rilevamento automatico",
      "fixedLength": "Lunghezza fissa",
      "cycle": "Ciclo",
      "samplesPerFrame": "campioni/telaio",
      "loadAudioToBegin": "Carica un file audio per iniziare",
      "audioModeHelp": "Ciclo singolo: clip intera = 1 fotogramma. Rilevamento automatico: stima passo, sezione per ciclo. Lunghezza fissa: affetta ogni N campioni. Fino a {{count}} fotogrammi.",
      "loadFrames": "Carica fotogrammi →",
      "previousPreset": "Preimpostazione precedente",
      "presetName": "Nome preimpostato",
      "preset": "Preimpostato",
      "custom": "Personalizzato",
      "factory": "Fabbrica",
      "user": "Utente",
      "unsavedChanges": "Modifiche non salvate",
      "nextPreset": "Preimpostazione successiva",
      "browse": "Sfoglia",
      "save": "Salva",
      "scope": "Ambito",
      "spectrum": "Spettro",
      "midi": "MIDI",
      "voices_one": "Voce",
      "voices_other": "Voci",
      "eqLabel": "Equalizzatore parametrico a quattro bande",
      "fourBand": "4 fascia",
      "bypass": "Bypassare",
      "autoEqTitle": "Auto-EQ: abbina lo spettro a un riferimento",
      "selectEqBand": "Seleziona la banda EQ",
      "selectEqBandNumber": "Seleziona la banda EQ {{count}}",
      "eqResponseLabel": "Risposta dell'equalizzatore. Trascina i nodi per impostare la frequenza e il guadagno.",
      "eqCorrectionTitle": "Correzione che corrisponderebbe esattamente al riferimento",
      "bypassedSuffix": ", bypassato",
      "eqBandDetails": "Banda EQ {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Banda {{count}}: trascina frequenza/guadagno · scorri Q · Shift per fine · fai doppio clic per ripristinare",
      "enableEqBand": "Abilita banda EQ {{count}}",
      "bandNumber": "Banda {{count}}",
      "lowShelf": "Ripiano basso",
      "bell": "Campana",
      "highShelf": "Scaffale alto",
      "resetSelectedBand": "Reimposta la banda selezionata",
      "reset": "Ripristina",
      "maxFrames_many": "Numero massimo di fotogrammi {{count}}",
      "voices_many": "Voci"
    },
    "progressionBrowser": {
      "label": "Browser della progressione di accordi",
      "title": "Progressioni di accordi",
      "inKey": "in {{key}}",
      "keyLabel": "Chiave",
      "searchLabel": "Cerca progressioni di accordi",
      "searchPlaceholder": "Cerca stato d'animo, numeri o accordi",
      "random": "Casuale",
      "done": "Fatto",
      "familyLabel": "Famiglia di progressione",
      "all": "Tutto",
      "listLabel": "Progressioni di accordi",
      "barCount_one": "{{count}} barra",
      "barCount_other": "{{count}} barre",
      "chordCount_one": "{{count}} accordo",
      "chordCount_other": "{{count}} accordi",
      "noMatches": "Nessuna corrispondenza di progressione.",
      "footer": "Fare clic per caricare · ↑ ↓ scorrere l'elenco · Caricando sostituisce {{target}} · Invio / Esc chiude",
      "barCount_many": "{{count}} barre",
      "chordCount_many": "{{count}} accordi"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "SELEZIONATO",
      "root": "RADICE",
      "type": "TIPO",
      "previousInversion": "Inversione precedente",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Prossima inversione",
      "delete": "ELIMINA",
      "inversion_many": "INV {{count}}"
    },
    "bassPatchBrowser": {
      "title": "Patch BL-1",
      "glyphLegend": "onda · filtro · env · lfo",
      "timelineAuditionHint": "La timeline riproduce la patch.",
      "shortAuditionHint": "Una breve linea di basso viene riprodotta sulla selezione.",
      "keysAuditionHint": "Suona i tasti per ascoltare le patch.",
      "wave": "Onda",
      "filter": "Filtra",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "Sostenere",
      "lfoDepth": "Profondità dell'LFO",
      "off": "spento",
      "envelope": "A/D/R"
    },
    "kitMixPanel": {
      "label": "Kit di miscelazione automatica",
      "title": "KIT MISCELA",
      "listening": "ASCOLTO {{percent}}%",
      "error": "ERRORE {{before}} → {{after}} dB",
      "needsTwoPads": "NECESSITA DI DUE PAD SONORA",
      "playThenLearn": "GIOCA CON IL KIT E POI IMPARA",
      "reference": "Riferimento della miscela del kit",
      "amountTitle": "La quantità di movimenti del livello adattato da utilizzare",
      "amount": "Quantità di miscela del kit",
      "stop": "FERMARE",
      "relearn": "RIAPPARARE",
      "learn": "IMPARA",
      "apply": "APPLICARE",
      "undo": "ANNULLA",
      "spectrumLabel": "Spettro del kit rispetto al riferimento",
      "padMovesLabel": "Il livello del pad si sposta",
      "kitEnergy": "{{percent}}% dell'energia del kit",
      "hold": "TIENI"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "MANTENUTO",
        "audition": "AUDIZIONE",
        "variant": "VARIANTE",
        "bKept": "B · MANTENUTO"
      },
      "dialogLabel": "Browser preimpostato",
      "search": "Cerca",
      "searchPresets": "Cerca preimpostazioni",
      "role": "Ruolo",
      "character": "Carattere",
      "collection": "Raccolta",
      "favorites": "preferiti",
      "user": "utente",
      "itemCount": "{{visible}} di {{total}}",
      "noMatches": "Niente corrisponde a questi filtri. Cancella un chip per vedere di più.",
      "removeFavorite": "Rimuovi {{name}} dai preferiti",
      "addFavorite": "Aggiungi {{name}} ai preferiti",
      "untagged": "senza tag",
      "keep": "MANTENERE",
      "revert": "RIPRISTINO",
      "vary": "VARIARE",
      "phrase": "frase",
      "close": "CHIUDERE",
      "trackDeviceStarting": "Il dispositivo di tracciamento si sta avviando.",
      "auditionPhraseOnSelect": "Una breve frase viene riprodotta alla selezione.",
      "playKeysToHear": "Suona i tasti per ascoltare i preset.",
      "wave": "Onda",
      "filter": "Filtra",
      "off": "spento",
      "resonance": "Reso",
      "sustain": "Sostenere",
      "lfoDepth": "Profondità dell'LFO"
    },
    "wavetable": {
      "library": "BIBLIOTECA",
      "tableCount_one": "{{count}} TABELLA",
      "tableCount_other": "{{count}} TABELLE",
      "new": "NUOVO",
      "searchTables": "tabelle di ricerca",
      "factory": "FABBRICA",
      "user": "UTENTE",
      "duplicate": "duplicare",
      "rename": "rinominare",
      "delete": "eliminare",
      "tableCount_many": "{{count}} TABELLE"
    },
    "reverb": {
      "return": "{{source}} RITORNO",
      "liveTail": "CODA VIVA",
      "stereoLevel": "LIVELLO STEREO",
      "history": "3 secondi di STORIA",
      "stereoCorrelationStatus": "Correlazione stereo {{status}}",
      "unavailableInSilence": "indisponibile in silenzio",
      "visualDescription": "{{source}} {{state}}. Ritorno a sinistra {{left}}, ritorno a destra {{right}}. Correlazione stereo {{correlation}}.",
      "active": "attivo",
      "off": "spento",
      "bypassed": "bypassato",
      "visualStereoReverb": "Riverbero stereo visivo{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "RIVERBERO",
      "padSend": "INVIO TAMPONE",
      "sendOff": "INVIA",
      "stereo": "STEREO",
      "bypass": "ESCLUSIONE",
      "stereoReverbTail": "Coda del riverbero stereo",
      "leftReturn": "RITORNO L",
      "rightReturn": "R RITORNO",
      "stereoCorrelation": "Correlazione stereo",
      "correlationTooltip": "Correlazione L/R bagnata: +1 è mono, 0 è decorrelato, −1 è polarità opposta",
      "correlation": "CORRELAZIONE",
      "sharedBusNote": "RITORNO DEL BUS CONDIVISO · I CONTROLLI SI APPLICANO A QUESTO PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Ora corrente",
      "editAria": "{{label}}. Fare clic per digitare un'ora o un offset",
      "editTitle": "Fare clic per digitare un codice temporale o +/- fotogrammi da spostare"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Azioni di controllo",
      "setModulationSource": "Imposta la sorgente di modulazione",
      "routePolarity": "Polarità del percorso",
      "bipolar": "bipolare",
      "remove": "Rimuovi {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} pagine",
      "edit": "MODIFICA",
      "fx": "CATENA FX",
      "lab": "LABORATORIO",
      "padFx": "PADFX",
      "groupFx": "GRUPPO FX"
    },
    "knob": {
      "control": "{{label}} controllo"
    },
    "modSourceChip": {
      "dragToControl": "Trascina {{source}} su un controllo"
    },
    "powerButton": {
      "power": "Potenza"
    },
    "stepper": {
      "previous": "Precedente",
      "next": "Avanti"
    },
    "vSlider": {
      "wavetablePosition": "Posizione Wavetable",
      "position": "POS"
    },
    "dynamics": {
      "low": "BASSO",
      "mid": "METÀ",
      "high": "ALTO",
      "active": "attivo",
      "bypassed": "bypassato",
      "ottAria": "OTT {{state}}. Guadagno umido basso, medio e alto: {{gains}} dB.",
      "compressorAria": "Compressore {{state}}. Ingresso {{input}}, uscita {{output}} dBFS. Riduzione del guadagno {{reduction}} dB.",
      "audioActivity": "{{kind}} attività audio",
      "input": "NEL",
      "output": "FUORI",
      "auto": "AUTOMATICO",
      "autoCompensation": "Compensazione automatica del livello misurata",
      "gainReduction": "Riduzione del guadagno prima della compensazione automatica"
    },
    "autoComp": {
      "listening": "ASCOLTO {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "TROPPO TRANQUILLO PER QUESTO STILE",
      "playThenLearn": "GIOCA, POI IMPARA",
      "style": "Stile di composizione automatica",
      "depthHelp": "Ridimensiona la riduzione del guadagno dello stile",
      "depth": "Profondità di compensazione automatica",
      "histogram": "Istogramma del livello di ingresso, soglia {{threshold}} dB",
      "stop": "FERMARE",
      "relearn": "RIAPPARARE",
      "learn": "IMPARA",
      "apply": "APPLICARE",
      "undo": "ANNULLA",
      "styles": {
        "glue": "COLLA",
        "glueHint": "Coesione delicata degli autobus, passaggio dei transitori",
        "punch": "PUNZONE",
        "punchHint": "L'attacco lento lascia passare il colpo, il recupero è veloce",
        "level": "LIVELLO",
        "levelHint": "Uniformare una parte che salta tra il forte e il silenzioso",
        "peaks": "PICCHI",
        "peaksHint": "Cattura solo i successi più forti",
        "squash": "ZUCCA",
        "squashHint": "Pompaggio denso ed evidente"
      }
    },
    "autoEq": {
      "noSignalTap": "NESSUN SEGNALE PRESA",
      "listening": "ASCOLTO {{percent}}%",
      "moves": "{{change}} dB DI MOSSE",
      "playThenLearn": "GIOCA, POI IMPARA",
      "reference": "Riferimento EQ automatico",
      "amountHelp": "Quanta differenza misurata correggere",
      "amount": "Quantità di equalizzazione automatica",
      "stop": "FERMARE",
      "relearn": "RIAPPARARE",
      "learn": "IMPARA",
      "apply": "APPLICARE",
      "undo": "ANNULLA",
      "references": {
        "mix": "MIX · MODERNO",
        "mixHint": "Inclinazione bilanciata del club/master elettronico",
        "warm": "MISCELARE · CALDO",
        "warmHint": "Alto più scuro, basso più pieno",
        "bright": "MIX · LUMINOSO",
        "brightHint": "Presenza e aria in avanti",
        "dub": "MIX · DUB",
        "dubHint": "Sub profondo, top morbido e scuro",
        "pink": "PIATTO · ROSA",
        "pinkHint": "Uguale energia per ottava",
        "drums": "PARTE · TAMBURI",
        "drumsHint": "Peso elevato, medi stretti, parte superiore aperta",
        "bass": "PARTE · BASSO",
        "bassHint": "Solida fascia bassa, piccola parte superiore",
        "lead": "PARTE · PIOMBO",
        "leadHint": "Messa a fuoco centrale, lontano dai bassi",
        "pad": "PARTE · PAD",
        "padHint": "Morbido e largo, fascia bassa assottigliata"
      }
    },
    "chorus": {
      "title": "Coro",
      "stereo": "STEREO",
      "dry": "ASCIUTTO",
      "bypass": "ESCLUSIONE",
      "active": "attivo",
      "bypassed": "bypassato",
      "aria": "Coro {{state}}. Anteprima della modulazione su due secondi, non un misuratore dal vivo. Frequenza {{rate}} Hz. Ritardo sinistro 12 più o meno {{left}} millisecondi; ritardo destro 17 più o meno {{right}} millisecondi. Mescolare {{mix}} per cento.",
      "modulation": "MODULAZIONE",
      "delay": "RITARDO"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "attivo",
      "bright": "luminoso",
      "bypass": "ESCLUSIONE",
      "bypassed": "bypassato",
      "dark": "buio",
      "neutral": "neutrale",
      "remove": "rimuovere"
    },
    "drive": {
      "ariaLabel": "Guidare",
      "chartAriaLabel": "{{type}} saturazione {{state}}, quantità {{amount}} percentuale, miscela {{mix}} percentuale. Tono {{tone}}. Curva di trasferimento e risposta del tono bagnato.",
      "hardClipping": "Ritaglio duro",
      "saturation": "4× SATURAZIONE",
      "saturationType": "Tipo di saturazione",
      "smoothClipping": "Ritaglio morbido e fluido",
      "tapeSaturation": "Saturazione arrotondata in stile nastro",
      "transferMix": "TRASFERIMENTO/MIX",
      "wetTone": "TONO BAGNATO"
    },
    "dynamics": {
      "autoCompTitle": "Auto-comp: impara il livello di ingresso e imposta il compressore",
      "autoGainFootnote": "GUADAGNO AUTOMATICO · GR PRIMA DI AUTO · ~3 s STORIA",
      "compressorAriaLabel": "Compressore",
      "input": "NEL",
      "keyedFootnote": "CHIAVE · NESSUN GUADAGNO AUTOMATICO · GR DA TASTO",
      "levelGain": "LIVELLO / ± GUADAGNO",
      "ottAriaLabel": "Dinamica multibanda OTT",
      "ottFootnote": "120 Hz / 2,5 kHz · GUADAGNO BAGNATO PRIMA DELL'AUTO · ±24 dB VISUALIZZA",
      "output": "FUORI",
      "sidechainOffline": "SOLO SQ-4 – NESSUNA CHIAVE QUI",
      "sidechain": "CATENA LATERALE",
      "sidechainSource": "Sorgente della catena laterale del compressore",
      "softKnee": "GINOCCHIO MORBIDO",
      "threeBand": "3 BANDE"
    },
    "envelope": {
      "pages": "{{title}} pagine"
    },
    "filter": {
      "controls": "Controlli del filtro",
      "power": "{{filter}} potenza",
      "title": "FILTRI"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO: un cambio di nota mono mantiene gli inviluppi in movimento; off li riattiva",
      "monoMode": "modalità mono",
      "octaveDown": "ottava sotto",
      "octaveUp": "un'ottava su"
    },
    "lab": {
      "ariaLabel": "Effetti di laboratorio",
      "chartAriaLabel": "Immagine del parametro {{name}}, non un misuratore in tempo reale",
      "tagline": {
        "crush": "DECIMATORE DI BIT + TASSO, OROLOGIO TERRIBILE",
        "reso": "QUATTRO PETTINI ANELLO SU UNA CORDA",
        "shift": "CAMBIAMENTO DI FREQUENZA, SPIRALE 1/16 ECHI",
        "spray": "NUVOLA DI GRANI INCESTATI, sparsa + ROVESCIATA",
        "glitch": "RIPETIZIONE DEL BEAT SINCRONIZZATA CON LA DRIFT DEL NASTRO"
      }
    },
    "lfo": {
      "show": "mostra LFO {{number}}",
      "slot": "Slot LFO {{slot}}"
    },
    "matrix": {
      "addRoute": "AGGIUNGI PERCORSO",
      "empty": "Nessun percorso di modulazione ancora.",
      "macros": "Macro",
      "polarityTitle": "UNI spinge in una direzione, BI oscilla in entrambe le direzioni",
      "removeRoute": "Rimuovi percorso {{route}}",
      "routeAmount": "Importo percorso {{route}}",
      "routeAuxSource": "Instrada la sorgente aux {{route}}",
      "routeDestination": "Destinazione percorso {{route}}",
      "routePolarity": "Polarità del percorso {{route}}",
      "routeSource": "Origine percorso {{route}}",
      "routes": "Percorsi di modulazione",
      "sources": "Sorgenti di modulazione",
      "title": "MATRICE MOD"
    },
    "osc": {
      "editWavetable": "modifica la tabella wave",
      "importDrawWavetable": "importare/disegnare wavetable"
    },
    "echo": {
      "beatDivision": "Divisione del battito eco",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Ora {{time}}. Ritorno a sinistra {{left}}, ritorno a destra {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Ora {{time}}. Ritorno a sinistra {{left}}, ritorno a destra {{right}}. Deriva del nastro {{drift}}.",
      "delay": "Ritardo",
      "driftTitle": "Modulazione effettiva della testata del ritardo da wow e flutter",
      "drift": "DERIVA",
      "history": "~3 s STORIA",
      "levelDrift": "LIVELLO/DERIVA",
      "liveReturn": "RITORNO IN DIRETTA",
      "pingPongReturn": "RITORNO PING-PONG",
      "returnAndDrift": "Ritorno e deriva dell'eco del nastro stereo",
      "routing": "Instradamento dell'eco",
      "pingPong": "PING PONG",
      "stereo": "STEREO",
      "stereoTapeEcho": "Eco del nastro stereo",
      "sync": "SINCRONIZZAZIONE",
      "syncedTimeTitle": "Il tempo segue la divisione del battito selezionata",
      "tapeEcho": "Eco del nastro",
      "time": "TEMPO",
      "visualizerAriaLabel": "{{name}} visualizzatore"
    },
    "wavetable": {
      "frames": "Cornici",
      "deleteFrame": "Elimina cornice",
      "addFrame": "Aggiungi cornice"
    },
    "limiter": {
      "ariaLabel": "Limitatore",
      "caption": "Soffitto {{ceiling}} dB",
      "displayAria": "Limitatore: picco di ingresso {{input}} dB, picco di uscita {{output}} dB, riduzione del guadagno {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "AUDIO",
      "browse": "SFOGLIA",
      "off": "SPENTO",
      "output": "USCITA",
      "save": "SALVA",
      "scope": "AMBITO",
      "unsavedChanges": "modifiche non salvate"
    },
    "knob": {
      "control": "{{label}} controllo"
    },
    "stepper": {
      "next": "Avanti",
      "previous": "Precedente"
    },
    "slider": {
      "wavetablePosition": "Posizione Wavetable"
    },
    "filter": {
      "power": "Potenza del filtro",
      "title": "FILTRO"
    },
    "modulation": {
      "destination": "Destinazione mod {{route}}",
      "envDecay": "MOD ENV DEC {{value}}",
      "routeHint": "INSTRADARE UNA SORGENTE A QUALSIASI PAD PARAM",
      "source": "Sorgente mod {{route}}",
      "title": "MOD"
    },
    "pads": {
      "hint": "CLICCA PER ASCOLTARE · FARE DOPPIO CLIC SUL NOME PER RINOMINARE",
      "rename": "Rinomina pad {{number}}",
      "selectedOutput": "Uscita pad selezionata",
      "title": "PASTIGLIE"
    },
    "patch": {
      "label": "PATCH",
      "name": "Nome della toppa",
      "next": "Prossima patch",
      "padPatch": "PATCH DEL PAD",
      "previous": "Patch precedente",
      "selection": "Selezione della toppa"
    },
    "kit": {
      "label": "KIT",
      "name": "Nome del kit",
      "next": "Prossimo kit",
      "previous": "Kit precedente",
      "selection": "Selezione del kit"
    },
    "fx": {
      "delay": "RITARDO",
      "group": "GRUPPO FX",
      "groupChannelStrip": "Striscia di canale del gruppo batteria DR-1",
      "groupChannelStripTitle": "STRISCIA DEL CANALE DEL GRUPPO TAMBURO",
      "pad": "PADFX",
      "padInsert": "INSERTO PAD FX",
      "pingPong": "PING PONG",
      "postMix": "POST MISCELA",
      "power": "{{label}} potenza",
      "scope": "Ambito FX",
      "selectedPadEffects": "Effetti pad selezionati dal DR-1",
      "useGroupToLearn": "USA GLI FX DI GRUPPO PER IMPARARE"
    },
    "bass": {
      "voiceMode": "MONO · ULTIMA NOTA\nSCIVOLI CAVALCA L'ENVS"
    },
    "keys": {
      "key": "Chiave {{number}}",
      "playingHint": "LEGATO = SLIDE · SHIFT = ACCENTO",
      "startHint": "GIOCARE UN TASTO PER AVVIARE IL DISPOSITIVO",
      "title": "CHIAVI"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Aggiungi traccia",
      "track": "Traccia",
      "newTrackFolder": "Nuova cartella della traccia",
      "types": {
        "video": "Video",
        "audio": "Audio",
        "overlay": "Sovrapposizione",
        "subtitle": "Sottotitolo",
        "midi": "MIDI",
        "chord": "Traccia di accordi"
      }
    },
    "rangeMenu": {
      "cut": "Taglia sezione",
      "copy": "Copia sezione",
      "paste": "Incolla sezione alla testina di riproduzione",
      "delete": "Elimina sezione",
      "insertSilence": "Inserisci silenzio",
      "duplicate": "Duplica sezione",
      "clear": "Cancella intervallo",
      "overlay": "Intervallo selezionato su tutte le tracce",
      "splitAtEdges": "Dividi clip ai bordi dell'intervallo",
      "setLocators": "Imposta punti di inizio e fine sull'intervallo"
    },
    "clipMenu": {
      "insertSilence": "Inserisci silenzio prima della selezione",
      "deleteSection": "Elimina sezione su tutte le tracce",
      "duplicateSection": "Duplica sezione su tutte le tracce",
      "splitAtPlayhead": "Dividi in playhead",
      "editNotes": "Modifica note",
      "editVideo": "Modifica video...",
      "duplicate": "Duplicato",
      "splitKeepNotes": "Dividi, mantieni le note a cavallo",
      "repeat": "Ripeti…",
      "repeatTitle": "Ripeti clip",
      "repeatConfirm": "Ripeti",
      "renameConfirm": "Rinomina",
      "copies": "Copie",
      "rename": "Rinomina…",
      "renameTitle": "Rinomina clip",
      "name": "Nome",
      "color": "Colore…",
      "colorTitle": "Colore clip",
      "noColor": "Nessun colore",
      "removeTransition": "Rimuovi la transizione",
      "crossFadeIn": "Dissolvenza incrociata in entrata",
      "removeFades": "Rimuovi le dissolvenze",
      "fadeInOut": "Dissolvenza in entrata e in uscita",
      "detectBeats": "Rileva i battiti",
      "regenerateClip": "Rigenera come nuova clip",
      "unlock": "Sblocca",
      "lock": "Bloccare",
      "enable": "Abilita",
      "disable": "Disabilita",
      "replaceClip": "Sostituisci clip...",
      "sendToWorkflow": "Invia al flusso di lavoro...",
      "sendClipsToWorkflow_one": "Invia clip {{count}} al flusso di lavoro…",
      "sendClipsToWorkflow_other": "Invia clip {{count}} al flusso di lavoro…",
      "openNodeEditor": "Apri nell'editor del nodo",
      "unlink": "Scollega",
      "delete": "Elimina",
      "sendClipsToWorkflow_many": "Invia clip {{count}} al flusso di lavoro…"
    },
    "fadeShapes": {
      "fadeIn": "Forma in dissolvenza",
      "fadeOut": "Forma in dissolvenza",
      "labels": {
        "linear": "Lineare",
        "sCurve": "Curva a S",
        "plus3dB": "+3dB",
        "minus3dB": "-3dB"
      },
      "hints": {
        "linear": "Una rampa dritta in piano.",
        "sCurve": "Facilitato ad entrambe le estremità, dritto al centro.",
        "plus3dB": "Più forte al centro: mantiene il livello durante una dissolvenza incrociata.",
        "minus3dB": "Più silenzioso nella parte centrale: la parte morbida della dissolvenza dura più a lungo."
      }
    },
    "script": {
      "add": "Aggiungi sceneggiatura",
      "remove": "Rimuovi la sceneggiatura"
    },
    "controls": {
      "timelineView": "Visualizzazione sequenza temporale",
      "timelineZoom": "Zoom della sequenza temporale",
      "zoomOut": "Riduci la sequenza temporale",
      "horizontalZoom": "Zoom orizzontale",
      "zoomIn": "Ingrandisci la sequenza temporale",
      "zoomToFit": "Zoom per adattare",
      "trackHeight": "Altezza della traccia",
      "decreaseTrackHeight": "Diminuire l'altezza della traccia",
      "verticalZoom": "Zoom verticale",
      "increaseTrackHeight": "Aumenta l'altezza della pista"
    },
    "folder": {
      "expand": "Espandi cartella {{name}}",
      "collapse": "Comprimi cartella {{name}}",
      "name": "Nome della cartella: {{name}}",
      "renameHint": "Fare doppio clic per rinominare la cartella",
      "trackCount_one": "{{count}} traccia",
      "trackCount_other": "{{count}} tracce",
      "options": "Opzioni cartella per {{name}}",
      "rename": "Rinomina cartella",
      "ungroup": "Separa le tracce",
      "trackCount_many": "{{count}} tracce"
    },
    "vst": {
      "desktopOnly": "Gli strumenti VST vengono riprodotti nell'app desktop NodeTool. Nel browser questa traccia è silenziosa.",
      "checking": "Alla ricerca dell'host VST",
      "hostMissing": "L'host VST non è installato.",
      "plugin": "Strumento VST",
      "choose": "Scegli un plug-in",
      "missingPlugin": "{{name}} (non installato qui)",
      "scanning": "Scansione delle cartelle dei plug-in",
      "none": "Nessuno strumento VST3 è stato trovato nelle cartelle dei plug-in standard.",
      "openWindow": "Apri la finestra del plug-in",
      "closeWindow": "Chiudi la finestra del plug-in",
      "rescan": "Nuova scansione",
      "hint": "Le modifiche al suono apportate nella finestra del plug-in vengono salvate con la timeline. Le clip vengono renderizzate tramite il plug-in durante la riproduzione."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Fotogramma chiave a {{time}}",
      "dragToMove": "Trascina per spostare questo fotogramma chiave"
    },
    "playhead": {
      "label": "Testina di riproduzione"
    },
    "scrollbar": {
      "horizontal": "Scorri la sequenza temporale orizzontalmente"
    },
    "ruler": {
      "marker": "Marcatore",
      "markerSeekHint": "{{label}}: fai clic per cercare",
      "markerAt": "{{label}} alle {{time}}",
      "deleteMarker": "Elimina indicatore {{label}}",
      "barsHint": "Righello delle misure: fai clic o trascina per impostare la testina di riproduzione",
      "timeHint": "Righello temporale: fai clic o trascina per impostare la testina di riproduzione",
      "rangeStart": "Inizio intervallo",
      "rangeEnd": "Fine intervallo"
    },
    "clip": {
      "fallbackName": "Clip {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(disabilitato)",
      "fadeIn": "Dissolvenza in {{seconds}} secondi",
      "fadeOut": "Dissolvenza in chiusura {{seconds}} secondi",
      "transitionLength": "Lunghezza della transizione",
      "openEntranceAnimation": "Apri i controlli di animazione dell'ingresso",
      "openExitAnimation": "Apri i controlli dell'animazione di uscita",
      "openLoopAnimation": "Controlli di animazione a ciclo aperto ed enfasi",
      "loopHandle": "Trascina per ripetere la clip in loop",
      "trimStart": "Inizio clip taglio",
      "trimEnd": "Tagliare l'estremità della clip",
      "locked": "Clip bloccata"
    },
    "trackLane": {
      "locked": "Questa traccia è bloccata.",
      "singleAsset": "Rilascia una risorsa alla volta su una traccia.",
      "unsupportedMedia": "Impossibile importare \"{{name}}\": tipo di supporto non supportato.",
      "audio": "un audio",
      "videoOrOverlay": "un video o una sovrapposizione",
      "incompatibleMedia": "Impossibile rilasciare la risorsa {{mediaType}} su questa traccia {{trackType}}: utilizza la traccia {{expected}}.",
      "textClipName": "Testo",
      "textClipContent": "Testo",
      "label": "Traccia: {{name}}"
    },
    "tracks": {
      "region": "Tiene traccia della regione",
      "undo": "Annulla ({{shortcut}})",
      "undoLabel": "Annulla",
      "redo": "Ripeti ({{shortcut}})",
      "redoLabel": "Rifare",
      "generate": "Genera",
      "keyboardShortcuts": "Scorciatoie da tastiera (?)",
      "resizeHeaders": "Ridimensiona le intestazioni delle tracce",
      "title": "Tracce",
      "count": "{{count}} tracce"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Trasformare",
      "reset": "Ripristina",
      "rotate180": "Ruota di 180°",
      "rotate90CW": "Ruota di 90° in senso orario",
      "rotate90CCW": "Ruota di 90° in senso antiorario",
      "flipHorizontal": "Capovolgi in orizzontale",
      "flipVertical": "Capovolgi verticalmente"
    },
    "reframeFocus": {
      "focusPoint": "Riinquadrare il punto AF"
    },
    "tracking": {
      "selectSubject": "Seleziona l'oggetto del monitoraggio",
      "trackedSubject": "Oggetto tracciato",
      "instructions": "Trascina attorno a un argomento. Invio crea una casella. I tasti freccia lo spostano. I tasti Alt e freccia lo ridimensionano. Shift utilizza passaggi più grandi. Elimina lo cancella. L'Escape interrompe la selezione."
    },
    "transformGizmo": {
      "handlesLabel": "Maniglie di trasformazione: i tasti freccia spostano la clip (Shift per 10 px), il punto si ripristina"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "Sintetizzatore basso BL-1"
    },
    "wt1": {
      "ariaLabel": "Sintetizzatore wavetable WT-1",
      "notPlaying": "Questa traccia non riproduce WT-1."
    },
    "wt1Body": {
      "pagesLabel": "Pagine WT-1",
      "tabs": {
        "edit": "MODIFICA",
        "fx": "CATENA FX",
        "lab": "LABORATORIO"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "AMP ENV",
        "modEnv": "AMBIENTE MOD"
      }
    },
    "fxDevice": {
      "ariaLabel": "dispositivo {{name}}"
    },
    "fxControls": {
      "power": "{{label}} potenza",
      "previous": "Precedente",
      "next": "Avanti"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Traccia accordi {{track}}: fai clic su un punto vuoto per aggiungere un accordo",
        "chordAriaLabel": "{{chord}} accordo",
        "empty": "CLICCA PER AGGIUNGERE UN ACCORDO · O CARICARE UNA PROGRESSIONE",
        "progression": "PROGRESSIONE",
        "snap": "Scatto dell'accordo",
        "bar": "BAR",
        "beat": "BATTIRE",
        "target": "GLI ACCORDI NELLE BARRE VISIBILI"
      },
      "scaleStrip": {
        "title": "SCALA",
        "modeLabel": "Modalità scala",
        "modes": {
          "off": "SPENTO",
          "key": "CHIAVE",
          "chords": "ACCORDI"
        },
        "keyField": "CHIAVE",
        "keyAriaLabel": "Chiave di scala",
        "homeField": "CASA",
        "scaleField": "SCALA",
        "typeAriaLabel": "Tipo di scala",
        "autoOption": "AUTOMATICO",
        "keyHint": "LE NOTE SCRIVTE SCATTONO DURANTE LA RIPRODUZIONE",
        "chordsHint": "OGNI ACCORDO IMPOSTA LA SCALA · GAP UTILIZZARE HOME"
      },
      "chordRows": {
        "showNumerals": "Mostra come numeri romani",
        "preview": "Anteprima",
        "tabHint": "Tab: accordo successivo, Maiusc+Tab: precedente",
        "signature": "Tempo",
        "chord": "Accordo",
        "menu": "Azioni sugli accordi",
        "applyProgression": "Applica progressione...",
        "detect": "Rileva gli accordi dalla selezione",
        "transpose": "Trasponi accordi...",
        "clear": "Cancella accordi",
        "empty": "Ancora nessun accordo. Chiedi una progressione all'assistente oppure sceglila tu.",
        "selectClip": "Seleziona prima una clip MIDI o audio.",
        "noTimeline": "Nessuna timeline aperta.",
        "pickerMode": "Tipo di accordi",
        "triads": "Triadi",
        "sevenths": "Accordi di settima",
        "symbol": "Simbolo dell'accordo",
        "semitones": "Semitoni",
        "transposeApply": "Trasponi",
        "target": "LA TRACCIA DEGLI ACCORDI"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTRO AD · AMP ADSR",
      "filter": "FILTRO",
      "accent": "ACCENTO",
      "amp": "AMP"
    },
    "filter": {
      "title": "FILTRO",
      "responseLabel": "LFO + ENV → CUT"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "SUB",
      "shape": "FORMA",
      "octave": "OTT"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "AMP ENV",
        "note": "AHD · ONE-SHOT"
      },
      "devicePages": "DR-1 pagine",
      "tabs": {
        "edit": "MODIFICA",
        "padFx": "PADFX",
        "groupFx": "GRUPPO FX"
      },
      "noise": {
        "title": "RUMORE/SQUILLO"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "PAD"
      },
      "pitchEnv": {
        "title": "PIAZZOLA ENV"
      },
      "position": "POS",
      "sample": {
        "title": "CAMPIONE"
      },
      "fx": {
        "allPads": "TUTTI I 16 PASTIGLIE"
      },
      "kitBrowser": {
        "title": "Kit DR-1",
        "glyphLegend": "cassa · rullante · cappello · tom",
        "audioOff": "Avvia l'audio della timeline per ascoltare i kit.",
        "timelinePlaying": "La sequenza temporale riproduce il kit.",
        "auditionPlaying": "Un groove di una battuta viene riprodotto sulla selezione.",
        "playPads": "Suona i pad per ascoltare i kit.",
        "kick": "CALCIO",
        "snare": "RULLANTE",
        "hat": "CAPPELLO",
        "toms": "TOMS",
        "kickDecay": "Calci il decadimento",
        "snareDecay": "Decadimento del rullante",
        "hatDecay": "Decadimento del cappello",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "Patch per pad DR-1",
        "glyphLegend": "intonazione · amp · filtro · sorgente",
        "audioOff": "Avvia l'audio della timeline per ascoltare le patch.",
        "timelinePlaying": "La timeline riproduce il pad.",
        "auditionPlaying": "Tre colpi del pad selezionato vengono riprodotti alla selezione.",
        "playPad": "Suona il pad per ascoltare le patch.",
        "pitch": "PASSO",
        "amp": "AMP",
        "filter": "FILTRO",
        "source": "FONTE",
        "pitchEnv": "Piazzola ambiente",
        "ampDecay": "Decadimento dell'amplificatore",
        "oscSample": "Osc/campione",
        "noiseRing": "Rumore/squillo",
        "off": "spento"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Trascina qui i contenuti multimediali dalla Libreria o aggiungi una traccia per iniziare."
    },
    "preview": {
      "failureSummary": "Anteprima della sequenza temporale non riuscita",
      "retry": "Riprova l'anteprima",
      "automaticRecoveryFailed": "Il ripristino automatico non è riuscito. La tua sequenza temporale è invariata.",
      "restarting": "Riavvio dell'anteprima…",
      "videoFailure": "L'anteprima del video ha interrotto la decodifica. Verifica che il video sorgente sia disponibile e riproducibile.",
      "mediaFailure": "Impossibile caricare il supporto di anteprima. Controlla la connessione e la risorsa di origine.",
      "rendererFailure": "Il renderer di anteprima ha smesso di funzionare. Riprova l'anteprima o ricarica questa scheda.",
      "stale": "stantio",
      "bakeUnplayable": "bake ingiocabile: live 3D",
      "generating": "generando…",
      "renderingUnavailable": "Rendering dell'anteprima non disponibile",
      "noMediaAt": "Nessun supporto su {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "MODIFICA",
        "fxChain": "CATENA FX"
      },
      "pages": "{{device}} pagine",
      "controls": {
        "noise": "Rumore"
      },
      "wavetableEditor": {
        "title": "TABELLA WAVE → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ CUTOFF · BLOCCATO A BARRA",
        "accentSlide": "ACCENTO · DIAPOSITIVA",
        "accentHint": "VELOCITÀ ≥ ACC VEL = ACCENT · OVERLAP = SLIDE"
      },
      "effects": {
        "drive": "Guidare",
        "chorus": "Coro"
      },
      "actions": {
        "ok": "Va bene"
      },
      "presetBrowser": {
        "title": "Preimpostazioni WT-1"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Aggiungi testo",
      "addMidiClip": "Aggiungi clip MIDI",
      "addGeneratedClipHere": "Aggiungi la clip generata qui...",
      "closeGap": "Chiudere il divario",
      "addBlockoutSet": "Aggiungi set di blockout",
      "addBlockoutSetFailed": "Impossibile aggiungere il set di blockout: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Trasforma con il flusso di lavoro…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Miscelatore",
      "clips": "Clip su questa traccia"
    },
    "params": {
      "volume": "Volume",
      "pan": "Pan",
      "opacity": "Opacità",
      "scale": "Scala",
      "positionX": "Posizione X",
      "positionY": "Posizione Y",
      "rotation": "Rotazione",
      "brightness": "Luminosità",
      "contrast": "Contrasto",
      "saturation": "Saturazione",
      "hue": "Tonalità",
      "blur": "Sfocatura"
    },
    "showLanes": "Mostra corsie di automazione",
    "hideLanes": "Nascondi corsie di automazione",
    "addLane": "Automatizzare un parametro",
    "turnOff": "Spegni la corsia",
    "turnOn": "Attiva la corsia",
    "removeLane": "Rimuovi corsia",
    "missingTarget": "Dispositivo rimosso",
    "laneLabel": "Corsia di automazione: {{name}}",
    "deletePoint": "Elimina punto",
    "showAutomation": "Show automation",
    "mode": "Automation mode",
    "parameter": "Automation parameter",
    "modes": {
      "off": "Off",
      "read": "Read",
      "touch": "Touch",
      "latch": "Latch",
      "write": "Write"
    }
  },
  "stepSequencer": {
    "cmd": {
      "cut": "Cut",
      "copy": "Copy",
      "paste": "Paste",
      "pasteSteps": "Paste Steps",
      "repeatStep": "Repeat Step",
      "clearStep": "Clear Step",
      "toggleStep": "Toggle Step",
      "copyRow": "Copy Row",
      "pasteRow": "Paste Row",
      "pasteNewRow": "Paste to New Row",
      "pasteRowSettings": "Paste Row Settings",
      "duplicateRow": "Duplicate Row with Next Assignment",
      "deleteRow": "Delete Row",
      "deleteUnusedRows": "Delete Unused Rows",
      "clearRow": "Clear Row",
      "clearModeRow": "Clear Current Mode for Row",
      "renameRow": "Rename Row",
      "soloRow": "Solo Row",
      "muteRow": "Mute Row",
      "clearPattern": "Clear Pattern",
      "clearModeAll": "Clear Current Mode for All Rows",
      "clearModeNoteRows": "Clear Current Edit Mode for Note Rows",
      "clearModeAutomationRows": "Clear Current Edit Mode for Automation Rows",
      "transposeUp": "Transpose +1 Semitone",
      "transposeDown": "Transpose -1 Semitone",
      "transposeOctaveUp": "Transpose +1 Octave",
      "transposeOctaveDown": "Transpose -1 Octave",
      "rotatePatternLeft": "Rotate Pattern Left",
      "rotatePatternRight": "Rotate Pattern Right",
      "rotateRowLeft": "Rotate Row Left",
      "rotateRowRight": "Rotate Row Right",
      "rotateModeLeft": "Rotate Current Mode Values Left",
      "rotateModeRight": "Rotate Current Mode Values Right",
      "randomizeRows": "Randomize Selected Rows",
      "randomizeAll": "Randomize All Rows",
      "randomizeSteps": "Randomize Selected Steps",
      "patternRateUp": "Increase Pattern Step Rate",
      "patternRateDown": "Decrease Pattern Step Rate",
      "rowRateUp": "Increase Row Step Rate",
      "rowRateDown": "Decrease Row Step Rate",
      "loopStartUp": "Move Loop Start Right",
      "loopStartDown": "Move Loop Start Left",
      "loopEndUp": "Move Loop End Right",
      "loopEndDown": "Move Loop End Left",
      "mono": "Mono Mode",
      "savePattern": "Save Pattern",
      "saveTemplate": "Save Template",
      "storeDefaultTemplate": "Store as Default Pattern Template",
      "revertDefaultTemplate": "Revert to Default Pattern Template",
      "liveRecord": "Live Pattern Recording",
      "learnAdd": "Learn (Add)",
      "nextMode": "Next Edit Mode",
      "previousMode": "Previous Edit Mode",
      "showSubrows": "Show Subrows",
      "hideSubrows": "Hide Subrows",
      "showAllSubrows": "Show Subrows for All Rows",
      "hideAllSubrows": "Hide Subrows for All Rows",
      "browser": "Show Pattern Browser",
      "inspector": "Show Local Inspector",
      "nextPage": "Next Page",
      "moveLeft": "Select Previous Step",
      "moveRight": "Select Next Step",
      "moveUp": "Select Step Above",
      "moveDown": "Select Step Below",
      "extendLeft": "Extend Selection Left",
      "extendRight": "Extend Selection Right",
      "mode": {
        "onOff": "On/Off",
        "velocity": "Velocity / Value",
        "gate": "Gate",
        "tie": "Tie",
        "note": "Note",
        "octave": "Octave",
        "repeat": "Repeat",
        "chance": "Chance",
        "offset": "Offset",
        "stepRate": "Step Rate",
        "skip": "Skip",
        "loop": "Loop"
      },
      "patternPlayback": {
        "forward": "Pattern Playback: Forward",
        "backward": "Pattern Playback: Backward",
        "pingPong": "Pattern Playback: Ping-Pong",
        "pendulum": "Pattern Playback: Pendulum",
        "wander": "Pattern Playback: Wander",
        "shuffle": "Pattern Playback: Shuffle",
        "random": "Pattern Playback: Random"
      },
      "rowPlayback": {
        "forward": "Row Playback: Forward",
        "backward": "Row Playback: Backward",
        "pingPong": "Row Playback: Ping-Pong",
        "pendulum": "Row Playback: Pendulum",
        "wander": "Row Playback: Wander",
        "shuffle": "Row Playback: Shuffle",
        "random": "Row Playback: Random"
      },
      "extendUp": "Estendi selezione in alto",
      "extendDown": "Estendi selezione in basso"
    },
    "browser": {
      "patterns": "Patterns",
      "templates": "Templates",
      "factory": "Factory",
      "user": "User",
      "empty": "Nothing here yet.",
      "search": "Search patterns",
      "actions": "Pattern actions",
      "untitled": "Untitled Pattern",
      "useProjectKey": "Use Project Key",
      "newFolder": "New Folder",
      "renameFolder": "Rename Folder",
      "deleteFolder": "Delete Folder",
      "folderName": "Folder name",
      "folderActions": "Folder actions"
    }
  },
  "timelineRedesign": {
    "preview": {
      "moreOptions": "Opzioni anteprima",
      "stepFrameHint": "←/→ fotogramma",
      "volume": "Volume"
    },
    "toolbar": {
      "moreTools": "Altri strumenti",
      "view": "Vista",
      "barsRuler": "Righello battute",
      "trackHeight": "Altezza traccia"
    },
    "trackHeader": {
      "moreActions": "Azioni traccia",
      "targetTrack": "Traccia di destinazione",
      "syncLock": "Blocco sincronizzazione",
      "effectsChain": "Catena effetti",
      "automation": "Automazione"
    }
  }
};
