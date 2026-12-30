export default {
  "common": {
    "save": "Guardar",
    "cancel": "Cancelar"
  },
  "batch2_25": {
    "common": {
      "apply": "Aplicar"
    },
    "audioGain": {
      "title": "ganancia de audio",
      "change": "Cambiar",
      "setGainTo": "Establecer ganancia en",
      "adjustGainBy": "Ajustar la ganancia por",
      "gain": "Ganar",
      "rangeError": "Introduzca un valor de {{min}} a {{max}} dB.",
      "noAudio": "Ninguno de los clips seleccionados tiene sonido.",
      "appliesToOne": "Se aplica al clip seleccionado.",
      "appliesToMany_one": "Se aplica al clip {{count}} con sonido.",
      "appliesToMany_other": "Se aplica a clips {{count}} con sonido.",
      "appliesToMany_many": "Se aplica a clips {{count}} con sonido."
    },
    "pasteAttributes": {
      "title": "Pegar atributos",
      "confirm": "Pegar",
      "from": "De \"{{name}}\"",
      "empty": "El clip copiado no tiene nada que estos clips puedan soportar.",
      "groups": {
        "motion": "Movimiento (posición, escala, rotación, recorte, esquinas)",
        "opacity": "Opacidad y modo de fusión.",
        "effects": "Efectos de vídeo",
        "animations": "Animaciones y fotogramas clave.",
        "speed": "Velocidad",
        "volume": "Volumen",
        "audioEffects": "efectos de audio"
      }
    },
    "speedDuration": {
      "title": "Velocidad/duración del clip",
      "speed": "Velocidad",
      "duration": "Duración",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Edición ondulada, desplazamiento de clips finales",
      "multipleClips_one": "Todo el clip {{count}} toma esta velocidad. La duración sigue la propia duración del clip.",
      "multipleClips_other": "Todos los clips {{count}} toman esta velocidad. La duración sigue la propia duración de cada clip.",
      "multipleClips_many": "Todos los clips {{count}} toman esta velocidad. La duración sigue la propia duración de cada clip."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Ningún clip abierto",
        "noClipOpenDescription": "Haga doble clic en un clip MIDI para editar sus notas aquí.",
        "editSelectedClip": "Editar el clip seleccionado",
        "mixer": "mezclador",
        "devices": "Dispositivos",
        "pianoRoll": "rollo de piano",
        "harmony": "Armonía",
        "ariaLabel": "base DAW",
        "dock": "Muelle"
      },
      "mixer": {
        "title": "mezclador",
        "channels": "Canales",
        "emptyTitle": "Sin pistas de audio o MIDI",
        "emptyDescription": "Agregue una pista de audio o MIDI para mezclarla aquí.",
        "levelEdit": "{{channel}} nivel {{level}}, editar",
        "levelDb": "{{channel}} nivel en dB",
        "channelAriaLabel": "{{channel}} canal",
        "openInstrument": "Abrir {{instrument}}",
        "openTrackInstrument": "Abra el instrumento {{channel}}, {{instrument}}",
        "stereoOut": "Salida estéreo",
        "pan": "{{channel}} bandeja",
        "unmuteChannel": "Activar el silencio {{channel}}",
        "muteChannel": "Silenciar {{channel}}",
        "unsolo": "solo",
        "solo": "en solitario",
        "unsoloChannel": "Sin solo {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "nivel maestro",
        "toolbar": "Transporte",
        "returnToStart": "volver al inicio",
        "pause": "Pausa",
        "play": "Jugar",
        "stopAndReturn": "Parar y volver al inicio.",
        "stop": "Detener",
        "loopOn": "Loop on: reproduce el rango de dentro a fuera",
        "loopOff": "Repetir la selección o las barras en la pantalla.",
        "loop": "Bucle",
        "metronomeOn": "Metrónomo encendido",
        "metronomeOff": "Metrónomo apagado",
        "metronome": "metrónomo",
        "position": "Posición",
        "barsBeatsTicks": "Compases, ritmos y ticks",
        "timecode": "Código de tiempo",
        "tempoBpm": "Tempo en BPM",
        "timeSignature": "Tipo de compás",
        "unmute": "Dejar de silenciar",
        "mute": "Silenciar",
        "volume": "Volumen",
        "master": "Maestro"
      },
      "effects": {
        "noEditor": "Este efecto aún no tiene editor.",
        "add": "Añadir un efecto"
      },
      "devices": {
        "loading": "Cargando {{label}}",
        "channel": "canal",
        "audio": "Audio",
        "noChannelSelected": "Ningún canal seleccionado",
        "noChannelSelectedDescription": "Seleccione una pista de audio o MIDI, o la maestra, para ver sus dispositivos.",
        "deviceChain": "Cadena de dispositivos"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Programa",
      "source": "Fuente",
      "timeline": "Línea de tiempo",
      "script": "Guión",
      "inspector": "inspectora",
      "shot": "Disparo",
      "instruments": "Instrumentos",
      "assistant": "Asistente",
      "history": "Historia",
      "code": "Código",
      "storyboard": "Guión gráfico",
      "effectControls": "Controles de efectos",
      "motion": "Movimiento",
      "color": "Color",
      "ai": "IA"
    },
    "unavailable": {
      "tracks": "El modo DAW tiene su propia vista de pista. Desactívelo (Alt+M) para abrir el panel Línea de tiempo.",
      "source": "Seleccione un activo en Activos para abrirlo en Fuente.",
      "shot": "Seleccione un clip de toma para abrir su panel Toma.",
      "instruments": "Agregue una pista MIDI para usar instrumentos.",
      "code": "Esta línea de tiempo no tiene código.",
      "transcript": "Esta línea de tiempo no tiene guión.",
      "generic": "El panel {{panel}} no tiene nada que mostrar todavía."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Opacidad",
        "position": "Posición",
        "scale": "Escala",
        "rotation": "Rotación",
        "orbit": "órbita",
        "fieldOfView": "Campo de visión",
        "zoom": "Ampliar",
        "cameraPosition": "Posición",
        "cameraTarget": "Objetivo",
        "cameraLens": "Lente",
        "cameraRoll": "Alabeo"
      },
      "inputs": {
        "opacity": "Opacidad",
        "positionX": "Posición X",
        "positionY": "Posición Y",
        "scaleX": "Escala X",
        "scaleY": "Escala Y",
        "rotationDegrees": "Rotación en grados",
        "cameraAzimuth": "Acimut de la cámara",
        "cameraElevation": "Elevación de la cámara",
        "cameraFieldOfView": "Campo de visión de la cámara",
        "cameraZoom": "zoom de la cámara",
        "cameraPositionX": "Posición de la cámara X",
        "cameraPositionY": "Posición de la cámara Y",
        "cameraPositionZ": "Posición de la cámara Z",
        "cameraTargetX": "Objetivo de la cámara X",
        "cameraTargetY": "Objetivo de la cámara Y",
        "cameraTargetZ": "Objetivo de la cámara Z",
        "cameraLens": "Lente de la cámara en milímetros",
        "cameraRoll": "Alabeo de la cámara en grados"
      },
      "easing": {
        "linear": "lineal",
        "easeIn": "Facilidad en",
        "easeOut": "Relájese",
        "easeInOut": "Fácil entrada y salida",
        "hold": "Espera"
      },
      "laneLabel": "{{property}} fotogramas clave",
      "keyframeAt": "{{property}} fotograma clave en {{time}}",
      "keyframeTooltip": "Arrastre para volver a cronometrar. Haga clic derecho para facilitar o eliminar.",
      "keyframeMenuLabel": "{{property}} opciones de fotogramas clave",
      "deleteKeyframe": "Eliminar fotograma clave",
      "movePlayheadToAnimate": "Mueve el cabezal de reproducción sobre el clip para animarlo.",
      "stopAnimatingTooltip": "Deja de animar {{property}}",
      "animateTooltip": "Animar {{property}}",
      "stopAnimatingLabel": "Deja de animar {{property}}",
      "animateLabel": "Animar {{property}}",
      "previousKeyframe": "fotograma clave anterior",
      "deleteAtPlayhead": "Eliminar fotograma clave en el cabezal de reproducción",
      "addAtPlayhead": "Agregar fotograma clave en el cabezal de reproducción",
      "deletePropertyKeyframe": "Eliminar fotograma clave {{property}}",
      "addPropertyKeyframe": "Añadir fotograma clave {{property}}",
      "nextKeyframe": "Siguiente fotograma clave"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Ganar",
        "eq3": "Ecualizador de 3 bandas",
        "filter": "Filtrar",
        "compressor": "Compresor",
        "colorCorrection": "Color",
        "videoBlur": "Desenfoque",
        "sharpen": "afilar",
        "vignette": "viñeta",
        "chromaKey": "Clave de croma",
        "eq": "Ecualizador",
        "ott": "OTT",
        "comp": "Compresor",
        "drive": "conducir",
        "lab": "laboratorio",
        "chorus": "Coro",
        "echo": "Eco de cinta",
        "reverb": "reverberación",
        "limiter": "limitador"
      },
      "parameters": {
        "gainDb": "Ganar",
        "frequency": "Frecuencia",
        "q": "q",
        "attackMs": "ataque",
        "releaseMs": "Lanzamiento",
        "kneeDb": "rodilla",
        "brightness": "Brillo",
        "contrast": "Contraste",
        "saturation": "Saturación",
        "hue": "tono",
        "temperature": "Temperatura",
        "tint": "tinte",
        "shadows": "Sombras",
        "highlights": "Lo más destacado",
        "radius": "Radio",
        "amount": "Cantidad",
        "threshold": "umbral",
        "intensity": "intensidad",
        "softness": "suavidad",
        "tolerance": "Tolerancia",
        "spill": "Derrame",
        "thresholdDb": "umbral"
      },
      "mode": "Modo",
      "filter": {
        "lowPass": "paso bajo",
        "highPass": "paso alto",
        "bandPass": "paso de banda"
      },
      "eq": {
        "band": "{{band}} banda",
        "bands": {
          "low": "Bajo",
          "mid": "medio",
          "high": "Alto"
        },
        "lowShelf": "estante bajo",
        "midPeak": "Pico medio",
        "highShelf": "estante alto",
        "curveHelp": "Arrastra los controles para configurar la frecuencia y la ganancia. Desplácese por el mango central para cambiar Q.",
        "curveHint": "Arrastre bandas · desplácese hacia la mitad para Q"
      },
      "frequencyShort": "frecuencia",
      "q": "q",
      "compressor": {
        "ratio": "proporción",
        "curveHelp": "Arrastre T para establecer el umbral, R para establecer la relación. Desplácese por T para cambiar el ancho de la rodilla.",
        "curveHint": "Arrastrar T = umbral · R = relación · desplazar T = rodilla"
      },
      "chromaKeyColor": "Color clave",
      "reorderHelp": "Arrastra para reordenar o usa Alt + teclas de flecha",
      "reorder": "Reordenar efecto {{label}}",
      "removeHelp": "Quitar efecto",
      "remove": "Eliminar el efecto {{label}}",
      "fxChain": "cadena de divisas",
      "dspChain": "cadena DSP",
      "add": "Añadir",
      "emptyPrefix": "Sin efectos. Haga clic",
      "emptySuffix": "para insertar uno."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Configuración del proyecto",
        "apply": "Aplicar",
        "canvasSize": "Tamaño del lienzo",
        "canvasPreset": "Preajuste de lienzo",
        "width": "Ancho",
        "height": "Altura",
        "frameRate": "Velocidad de fotogramas",
        "frameRatePreset": "Preajuste de velocidad de fotogramas",
        "tempo": "tempo",
        "beatsPerBar": "Latidos por compás",
        "beatUnit": "unidad de ritmo",
        "beatOneAt": "Vencer a uno en",
        "zeroOrMore": "0 o más",
        "custom": "Personalizado…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD: 3840 × 2160 (16:9)",
          "1080x1920": "Vertical: 1080 × 1920 (9:16)",
          "1080x1080": "Cuadrado: 1080 × 1080 (1:1)",
          "1080x1350": "Retrato: 1080 × 1350 (4:5)"
        },
        "parts_one": "Su parte {{count}} mantiene las mismas notas y se reproduce a la nueva velocidad. El clip se extiende alrededor del primer tiempo. Los clips de imagen y audio permanecen donde están.",
        "parts_other": "Tus partes {{count}} mantienen las mismas notas y se reproducen a una nueva velocidad. Los clips se extienden alrededor del primer tiempo. Los clips de imagen y audio permanecen donde están.",
        "clips_one": "clip",
        "clips_other": "clips",
        "midiNote_one": "Tu parte {{count}} mantiene las mismas notas y se reproduce a una nueva velocidad: el clip se extiende alrededor del primer tiempo. Los clips de imagen y audio permanecen donde están.",
        "midiNote_other": "Tus partes de {{count}} mantienen las mismas notas y se reproducen a una nueva velocidad: los clips se extienden alrededor del primer tiempo. Los clips de imagen y audio permanecen donde están.",
        "canvasHelp": "Se aplica a la vista previa y al video exportado. Los clips existentes mantienen su propia resolución original y se escalan para ajustarse al lienzo.",
        "parts_many": "Tus partes {{count}} mantienen las mismas notas y se reproducen a una nueva velocidad. Los clips se extienden alrededor del primer tiempo. Los clips de imagen y audio permanecen donde están.",
        "clips_many": "clips",
        "midiNote_many": "Tus partes de {{count}} mantienen las mismas notas y se reproducen a una nueva velocidad: los clips se extienden alrededor del primer tiempo. Los clips de imagen y audio permanecen donde están."
      },
      "adaptFormat": {
        "trackUnavailable": "Realice un seguimiento de un sujeto primero para utilizar \"Seguir objeto seleccionado\".",
        "smartUnavailable": "El reencuadre inteligente necesita una pista de tema actual o un encuadre creado por el autor para cada clip visual. Utilice Centro hasta que existan esas señales.",
        "title": "Adaptar formato",
        "createPlural_one": "Crear adaptación",
        "createPlural_other": "Crear adaptaciones",
        "createSingular": "Crear adaptación",
        "original": "Originales",
        "targetFormats": "Formatos de destino",
        "strategy": "Estrategia",
        "center": "Centro",
        "smartReframe": "Replanteo inteligente",
        "followObject": "Seguir el objeto seleccionado",
        "reframeSubject": "Replantear el tema",
        "safeMargin": "Margen seguro",
        "note": "Las nuevas secuencias comparten los medios de origen. La edición original no cambia de tamaño ni cambia.",
        "createPlural_many": "Crear adaptaciones"
      },
      "history": {
        "saveTypes": {
          "manual": "manuales",
          "autosave": "Automático",
          "restore": "Restaurar"
        },
        "restoreVersionLabel": "Restaurar versión {{version}}",
        "deleteVersionLabel": "Eliminar versión {{version}}",
        "restore": "Restaurar",
        "delete": "Eliminar",
        "saveAction": "guardar una versión",
        "restoreAction": "restaurar esa versión",
        "deleteAction": "eliminar esa versión",
        "saving": "Guardando…",
        "saveVersion": "Guardar versión",
        "title": "Historia",
        "loading": "Cargando versiones",
        "loadError": "No se pudieron cargar versiones",
        "loadErrorSummary": "Las versiones de la línea de tiempo no se pudieron cargar",
        "emptyTitle": "Aún no hay versiones",
        "emptyDescription": "Guarde una versión para tomar una instantánea de la secuencia a la que puede volver.",
        "saveDialogTitle": "guardar una versión",
        "nameLabel": "Nombre (opcional)",
        "snapshotHelp": "Captura la secuencia tal como está ahora.",
        "restoreQuestion": "¿Restaurar?",
        "restoreVersionQuestion": "¿Restaurar v{{version}}?",
        "restoreDescription": "Esto reemplaza las pistas, clips y marcadores actuales con esa instantánea.",
        "restoreHelp": "Primero se guarda una instantánea del estado actual, por lo que puede deshacer la restauración desde esta lista.",
        "deleteQuestion": "¿Eliminar?",
        "deleteVersionQuestion": "¿Eliminar v{{version}}?",
        "deleteWarning": "Esta acción no se puede deshacer."
      },
      "tools": {
        "select": "Seleccionar",
        "cut": "cortar",
        "ripple": {
          "label": "Edición ondulada",
          "description": "Arrastra un borde. Siguen clips posteriores para que no se abra ningún espacio."
        },
        "rippleDescription": "Los recortes y eliminaciones cierran la brecha",
        "dropMode": "Modo de caída",
        "overwrite": "Sobrescribir",
        "overwriteDescription": "Una gota reemplaza lo que cubre",
        "insert": "Insertar",
        "insertDescription": "Una caída empuja los clips posteriores hacia la derecha (o Ctrl+arrastrar en cualquier modo)",
        "overlap": "superposición",
        "overlapDescription": "Una gota se acumula y se desvanece",
        "snap": "chasquido",
        "snapDescription": "Mantenga presionada la tecla Alt mientras arrastra para omitir",
        "bars": "bares",
        "barsDescription": "El gobernante cuenta compases y tiempos, no segundos.",
        "gridDivision": "División de cuadrícula",
        "linked": "vinculado",
        "linkedDescription": "El vídeo y su audio se mueven juntos",
        "follow": "Seguir",
        "followDescription": "Las pistas se desplazan para mantener el cabezal de reproducción a la vista durante la reproducción.",
        "trackSelect": {
          "label": "Seleccionar pista",
          "description": "Haga clic para seleccionar cada clip a partir de ahí. Shift: solo esa pista"
        },
        "trackSelectBackward": {
          "label": "Seleccionar pista hacia atrás",
          "description": "Haga clic para seleccionar cada clip hasta allí. Shift: solo esa pista"
        },
        "roll": {
          "label": "Edición rodante",
          "description": "Arrastra un corte. El clip que lo cruza renuncia a lo que este gana."
        },
        "rateStretch": {
          "label": "Estiramiento de tarifas",
          "description": "Arrastra un borde. La velocidad del clip cambia para llenar la nueva duración."
        },
        "slip": {
          "label": "Resbalón",
          "description": "Arrastre un clip para cambiar qué parte de su fuente se reproduce"
        },
        "slide": {
          "label": "diapositiva",
          "description": "Arrastre un clip a lo largo de su pista. Los clips en cada lado se recortan a continuación."
        },
        "hand": {
          "label": "mano",
          "description": "Arrastra para desplazarte por la línea de tiempo"
        },
        "zoom": {
          "label": "Ampliar",
          "description": "Haga clic para ampliar ese punto. Alt-clic aleja el zoom"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Atrás",
      "cancel": "Cancelar",
      "delete": "Eliminar",
      "save": "Guardar",
      "search": "Buscar"
    },
    "preview": {
      "autoQuality": "Automático ({{quality}})",
      "exitFullscreen": "Salir de pantalla completa",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "completo",
      "fullscreen": "Pantalla completa",
      "half": "la mitad",
      "goToStart": "ir a empezar",
      "goToEnd": "ir al final",
      "loop": "Bucle",
      "loopOnDescription": "Bucle activado: la reproducción repite el rango de entrada a salida",
      "loopPlayback": "Reproducción en bucle",
      "mute": "Silenciar",
      "nextClipBoundary": "Límite del siguiente clip",
      "pause": "Pausa",
      "play": "Jugar",
      "previewArea": "Área de vista previa",
      "previewQuality": "Calidad de vista previa",
      "previousClipBoundary": "Límite del clip anterior",
      "quarter": "Cuarto",
      "scrubTimeline": "Línea de tiempo de limpieza",
      "showMatte": "Mostrar mate",
      "showSubjectMatte": "Mostrar el tema mate del clip seleccionado en lugar del fotograma",
      "stepBackOneFrame": "Retroceder un fotograma",
      "stepForwardOneFrame": "Avanza un fotograma",
      "stop": "Detener",
      "stopAndReturnToStart": "Parar y volver al inicio.",
      "transport": "Transporte",
      "unmute": "Dejar de silenciar",
      "volume": "Volumen",
      "framesPerSecond_many": "{{count}} fps"
    },
    "trackHeader": {
      "clickToRename": "Haga clic para cambiar el nombre",
      "deleteTrack": "Eliminar pista",
      "deleteTrackQuestion": "¿Eliminar pista?",
      "dragToReorder": "Arrastra para reordenar la pista",
      "duplicateTrack": "Pista duplicada",
      "editInstrument": "Editar instrumento",
      "effectsChainEmpty": "Cadena de efectos (vacía)",
      "effectsChain_one": "Cadena de efectos (efecto {{count}})",
      "effectsChain_other": "Cadena de efectos (efectos {{count}})",
      "hideEffectsChain": "Ocultar cadena de efectos",
      "hideTrack": "Ocultar pista",
      "insertTrackAbove": "Inserte la pista {{type}} arriba",
      "insertTrackBelow": "Inserte la pista {{type}} a continuación",
      "instrumentFor": "Instrumento para {{name}}",
      "presetFor": "Preestablecido para {{name}}",
      "lockTrack": "Bloquear pista",
      "moveToFolder": "Mover a {{name}}",
      "mute": "Silenciar",
      "newFolderWithTrack": "Nueva carpeta con esta pista.",
      "notTargetedDescription": "No dirigido: las ediciones en el cabezal de reproducción y el pegado omiten esta pista. Haga clic para apuntar.",
      "removeFromFolder": "Quitar de la carpeta",
      "rename": "Cambiar nombre",
      "reorderTrack": "Reordenar {{name}}",
      "resizeTrackHeight": "Cambiar el tamaño de la altura de la pista",
      "showEffectsChain": "Mostrar cadena de efectos",
      "showTrack": "Mostrar pista",
      "solo": "en solitario",
      "syncLockOffDescription": "Bloqueo de sincronización desactivado: las ondas en otras pistas dejan esta en su lugar. Haga clic para encender.",
      "syncLockOnDescription": "Bloqueo de sincronización activado: las ondas en otras pistas mueven esta. Haga clic para apagar.",
      "targetTrack": "Objetivo {{type}} pista {{index}}",
      "targetedDescription": "Dirigido: las ediciones en el cabezal de reproducción, las ediciones de origen y el pegado utilizan esta pista. Haga clic para desorientar.",
      "trackAndClipsDeleted": "Se elimina la pista \"{{name}}\" y todos sus clips.",
      "trackName": "Nombre de la pista: {{name}}",
      "trackTypeIndex": "{{type}} pista {{index}}",
      "turnSyncLockOff": "Desactivar el bloqueo de sincronización",
      "turnSyncLockOn": "Activar el bloqueo de sincronización",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Desbloquea la pista \"{{name}}\" y sus clips para eliminarla",
      "unlockTrack": "Desbloquear pista",
      "unmute": "Dejar de silenciar",
      "unsolo": "solo",
      "effectsChain_many": "Cadena de efectos (efectos {{count}})"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Decodificando…",
      "decodeFailed": "Error de decodificación: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} muestras",
      "maxFrames_one": "Trama máxima {{count}}",
      "maxFrames_other": "Máximo de fotogramas {{count}}",
      "close": "Cerrar",
      "drawTab": "Dibujar",
      "importAudio": "Importar audio",
      "name": "Nombre",
      "readOnlyHint": "Sólo lectura (fábrica). Duplicar para editar.",
      "drawHint": "Arrastre para dibujar el marco seleccionado. POS se transforma a través de fotogramas en juego.",
      "seed": "semilla",
      "sine": "seno",
      "saw": "vio",
      "square": "cuadrado",
      "triangle": "Triangulo",
      "pen": "bolígrafo",
      "smooth": "Suave",
      "snap": "chasquido",
      "clear": "Borrar",
      "updateTable": "Actualizar tabla",
      "createTable": "Crear tabla",
      "file": "Archivo",
      "singleCycle": "ciclo único",
      "autoDetect": "Detección automática",
      "fixedLength": "Longitud fija",
      "cycle": "ciclo",
      "samplesPerFrame": "muestras / marco",
      "loadAudioToBegin": "Cargue un archivo de audio para comenzar",
      "audioModeHelp": "Ciclo único: clip completo = 1 fotograma. Detección automática: estimación del paso, corte por ciclo. Longitud fija: corte cada N muestras. Hasta {{count}} fotogramas.",
      "loadFrames": "Cargar marcos →",
      "previousPreset": "Preestablecido anterior",
      "presetName": "Nombre preestablecido",
      "preset": "Preestablecido",
      "custom": "personalizado",
      "factory": "Fábrica",
      "user": "Usuario",
      "unsavedChanges": "Cambios no guardados",
      "nextPreset": "Siguiente preajuste",
      "browse": "Navegar",
      "save": "Guardar",
      "scope": "Alcance",
      "spectrum": "Espectro",
      "midi": "midi",
      "voices_one": "Voz",
      "voices_other": "Voces",
      "eqLabel": "Ecualizador paramétrico de cuatro bandas",
      "fourBand": "4 bandas",
      "bypass": "bypass",
      "autoEqTitle": "Auto-EQ: hace coincidir el espectro con una referencia",
      "selectEqBand": "Seleccione la banda del ecualizador",
      "selectEqBandNumber": "Seleccione la banda del ecualizador {{count}}",
      "eqResponseLabel": "Respuesta del ecualizador. Arrastre los nodos para establecer la frecuencia y la ganancia.",
      "eqCorrectionTitle": "Corrección que coincidiría exactamente con la referencia.",
      "bypassedSuffix": ", ignorado",
      "eqBandDetails": "Banda de ecualización {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Banda {{count}}: frecuencia de arrastre/ganancia · desplazamiento Q · Mayús para fino · doble clic para restablecer",
      "enableEqBand": "Habilitar banda de ecualización {{count}}",
      "bandNumber": "Banda {{count}}",
      "lowShelf": "estante bajo",
      "bell": "campana",
      "highShelf": "estante alto",
      "resetSelectedBand": "Restablecer banda seleccionada",
      "reset": "Reiniciar",
      "maxFrames_many": "Máximo de fotogramas {{count}}",
      "voices_many": "Voces"
    },
    "progressionBrowser": {
      "label": "Navegador de progresión de acordes",
      "title": "Progresiones de acordes",
      "inKey": "en {{key}}",
      "keyLabel": "clave",
      "searchLabel": "Buscar progresiones de acordes",
      "searchPlaceholder": "Buscar estado de ánimo, números o acordes",
      "random": "Aleatorio",
      "done": "hecho",
      "familyLabel": "familia de progresión",
      "all": "Todos",
      "listLabel": "Progresiones de acordes",
      "barCount_one": "{{count}} barra",
      "barCount_other": "{{count}} barras",
      "chordCount_one": "{{count}} acorde",
      "chordCount_other": "{{count}} acordes",
      "noMatches": "No hay partidos de progresión.",
      "footer": "Haga clic para cargar · ↑ ↓ recorra la lista · Cargando reemplaza {{target}} · Enter / Esc cierra",
      "barCount_many": "{{count}} barras",
      "chordCount_many": "{{count}} acordes"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "SELECCIONADO",
      "root": "RAÍZ",
      "type": "TIPO",
      "previousInversion": "Inversión anterior",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Próxima inversión",
      "delete": "BORRAR",
      "inversion_many": "INV {{count}}"
    },
    "bassPatchBrowser": {
      "title": "Parches BL-1",
      "glyphLegend": "onda · filtro · env · lfo",
      "timelineAuditionHint": "La línea de tiempo reproduce el parche.",
      "shortAuditionHint": "Se reproduce una breve línea de bajo en la selección.",
      "keysAuditionHint": "Toca las teclas para escuchar parches.",
      "wave": "Ola",
      "filter": "Filtrar",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "sostener",
      "lfoDepth": "Profundidad del LFO",
      "off": "apagado",
      "envelope": "A/D/R"
    },
    "kitMixPanel": {
      "label": "Kit de mezcla automática",
      "title": "MEZCLA DE KITS",
      "listening": "ESCUCHANDO {{percent}}%",
      "error": "ERROR {{before}} → {{after}} dB",
      "needsTwoPads": "NECESITA DOS ALMOHADILLAS DE SONIDO",
      "playThenLearn": "JUEGA EL KIT, LUEGO APRENDE",
      "reference": "Referencia de mezcla del kit",
      "amountTitle": "¿Cuánto del nivel instalado se mueve para usar?",
      "amount": "Cantidad de mezcla del kit",
      "stop": "DETENER",
      "relearn": "REAPRENDER",
      "learn": "APRENDER",
      "apply": "APLICAR",
      "undo": "DESHACER",
      "spectrumLabel": "Espectro del kit contra la referencia.",
      "padMovesLabel": "Movimientos a nivel de pad",
      "kitEnergy": "{{percent}}% de la energía del kit",
      "hold": "MANTENER"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "MANTENIDO",
        "audition": "AUDICIÓN",
        "variant": "VARIANTE",
        "bKept": "B · MANTENIDO"
      },
      "dialogLabel": "Navegador preestablecido",
      "search": "Buscar",
      "searchPresets": "Buscar ajustes preestablecidos",
      "role": "Rol",
      "character": "Personaje",
      "collection": "Colección",
      "favorites": "favoritos",
      "user": "usuario",
      "itemCount": "{{visible}} de {{total}}",
      "noMatches": "Nada coincide con estos filtros. Borre un chip para ver más.",
      "removeFavorite": "Eliminar {{name}} de favoritos",
      "addFavorite": "Añadir {{name}} a favoritos",
      "untagged": "sin etiquetar",
      "keep": "MANTENER",
      "revert": "REVERTIR",
      "vary": "VARIAR",
      "phrase": "frase",
      "close": "CERRAR",
      "trackDeviceStarting": "El dispositivo de seguimiento se está iniciando.",
      "auditionPhraseOnSelect": "Se reproduce una frase corta al seleccionar.",
      "playKeysToHear": "Toque las teclas para escuchar ajustes preestablecidos.",
      "wave": "Ola",
      "filter": "Filtrar",
      "off": "apagado",
      "resonance": "Reso",
      "sustain": "sostener",
      "lfoDepth": "Profundidad del LFO"
    },
    "wavetable": {
      "library": "BIBLIOTECA",
      "tableCount_one": "{{count}} TABLA",
      "tableCount_other": "{{count}} TABLAS",
      "new": "NUEVO",
      "searchTables": "tablas de búsqueda",
      "factory": "FÁBRICA",
      "user": "USUARIO",
      "duplicate": "duplicar",
      "rename": "cambiar el nombre",
      "delete": "eliminar",
      "tableCount_many": "{{count}} TABLAS"
    },
    "reverb": {
      "return": "{{source}} VOLVER",
      "liveTail": "COLA VIVA",
      "stereoLevel": "NIVEL ESTÉREO",
      "history": "3 s HISTORIA",
      "stereoCorrelationStatus": "Correlación estéreo {{status}}",
      "unavailableInSilence": "no disponible en silencio",
      "visualDescription": "{{source}} {{state}}. Retorno a la izquierda {{left}}, retorno a la derecha {{right}}. Correlación estéreo {{correlation}}.",
      "active": "activo",
      "off": "apagado",
      "bypassed": "omitido",
      "visualStereoReverb": "Reverberación estéreo visual{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "REVERBENCIA",
      "padSend": "ENVIAR PAD",
      "sendOff": "ENVIAR",
      "stereo": "ESTÉREO",
      "bypass": "DESVIACIÓN",
      "stereoReverbTail": "Cola de reverberación estéreo",
      "leftReturn": "L VOLVER",
      "rightReturn": "R VOLVER",
      "stereoCorrelation": "Correlación estéreo",
      "correlationTooltip": "Correlación L/R húmeda: +1 es mono, 0 está descorrelacionado, −1 es polaridad opuesta",
      "correlation": "CORRELACIÓN",
      "sharedBusNote": "REGRESO EN AUTOBÚS COMPARTIDO · LOS CONTROLES SE APLICAN A ESTE PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Hora actual",
      "editAria": "{{label}}. Haga clic para escribir una hora o un desplazamiento",
      "editTitle": "Haga clic para escribir un código de tiempo o +/- cuadros para mover"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Acciones de control",
      "setModulationSource": "Establecer fuente de modulación",
      "routePolarity": "Polaridad de ruta",
      "bipolar": "bipolar",
      "remove": "Eliminar {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} páginas",
      "edit": "EDITAR",
      "fx": "CADENA DE FX",
      "lab": "LABORATORIO",
      "padFx": "PAD FX",
      "groupFx": "FX DE GRUPO"
    },
    "knob": {
      "control": "control {{label}}"
    },
    "modSourceChip": {
      "dragToControl": "Arrastre {{source}} a un control"
    },
    "powerButton": {
      "power": "poder"
    },
    "stepper": {
      "previous": "Anterior",
      "next": "Siguiente"
    },
    "vSlider": {
      "wavetablePosition": "Posición de la tabla de ondas",
      "position": "punto de venta"
    },
    "dynamics": {
      "low": "BAJO",
      "mid": "MEDIO",
      "high": "ALTA",
      "active": "activo",
      "bypassed": "omitido",
      "ottAria": "OTT {{state}}. Ganancia húmeda baja, media y alta: {{gains}} dB.",
      "compressorAria": "Compresor {{state}}. Entrada {{input}}, salida {{output}} dBFS. Reducción de ganancia {{reduction}} dB.",
      "audioActivity": "{{kind}} actividad de audio",
      "input": "EN",
      "output": "FUERA",
      "auto": "AUTOMÁTICO",
      "autoCompensation": "Compensación automática del nivel medido",
      "gainReduction": "Reducción de ganancia antes de la compensación automática"
    },
    "autoComp": {
      "listening": "ESCUCHANDO {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "DEMASIADO SILENCIOSO PARA ESTE ESTILO",
      "playThenLearn": "JUEGA Y LUEGO APRENDE",
      "style": "Estilo de autocompilación",
      "depthHelp": "Escala la reducción de ganancia del estilo.",
      "depth": "Profundidad de autocomp.",
      "histogram": "Histograma de nivel de entrada, umbral {{threshold}} dB",
      "stop": "DETENER",
      "relearn": "REAPRENDER",
      "learn": "APRENDER",
      "apply": "APLICAR",
      "undo": "DESHACER",
      "styles": {
        "glue": "PEGAMENTO",
        "glueHint": "Cohesión suave del autobús, paso de transeúntes",
        "punch": "PUÑETAZO",
        "punchHint": "El ataque lento deja pasar el golpe y la recuperación es rápida.",
        "level": "NIVEL",
        "levelHint": "Iguala una parte que salta entre ruidoso y silencioso",
        "peaks": "PICOS",
        "peaksHint": "Capta solo los éxitos más fuertes",
        "squash": "CALABAZA",
        "squashHint": "Bombeo denso y evidente"
      }
    },
    "autoEq": {
      "noSignalTap": "SIN GRIFO DE SEÑAL",
      "listening": "ESCUCHANDO {{percent}}%",
      "moves": "{{change}} dB DE MOVIMIENTOS",
      "playThenLearn": "JUEGA Y LUEGO APRENDE",
      "reference": "Referencia de ecualizador automático",
      "amountHelp": "¿Qué parte de la diferencia medida se debe corregir?",
      "amount": "Cantidad de ecualizador automático",
      "stop": "DETENER",
      "relearn": "REAPRENDER",
      "learn": "APRENDER",
      "apply": "APLICAR",
      "undo": "DESHACER",
      "references": {
        "mix": "MEZCLA · MODERNO",
        "mixHint": "Club equilibrado/inclinación maestra electrónica",
        "warm": "MEZCLAR · CALIENTE",
        "warmHint": "Parte superior más oscura, gama baja más completa",
        "bright": "MEZCLA · BRILLANTE",
        "brightHint": "Presencia delantera y aire.",
        "dub": "MEZCLAR · DOBLAR",
        "dubHint": "Sub profundo, tapa suave y oscura.",
        "pink": "PLANO · ROSA",
        "pinkHint": "Igual energía por octava",
        "drums": "PARTE · BATERÍAS",
        "drumsHint": "Peso de patada, medios ajustados, parte superior abierta",
        "bass": "PARTE · BAJO",
        "bassHint": "Gama baja sólida, parte superior pequeña",
        "lead": "PARTE · PLOMO",
        "leadHint": "Enfoque medio, sin graves",
        "pad": "PIEZA · ALMOHADILLA",
        "padHint": "Suave y ancho, graves adelgazados"
      }
    },
    "chorus": {
      "title": "Coro",
      "stereo": "ESTÉREO",
      "dry": "SECO",
      "bypass": "DESVIACIÓN",
      "active": "activo",
      "bypassed": "omitido",
      "aria": "Coro {{state}}. Vista previa de la modulación durante dos segundos, no un medidor en vivo. Tasa {{rate}} Hz. Retraso izquierdo 12 más o menos {{left}} milisegundos; retraso derecho 17 más o menos {{right}} milisegundos. Mezcle {{mix}} por ciento.",
      "modulation": "MODULACIÓN",
      "delay": "RETRASO"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "activo",
      "bright": "brillante",
      "bypass": "DESVIACIÓN",
      "bypassed": "omitido",
      "dark": "oscuro",
      "neutral": "neutral",
      "remove": "eliminar"
    },
    "drive": {
      "ariaLabel": "conducir",
      "chartAriaLabel": "{{type}} saturación {{state}}, cantidad {{amount}} por ciento, mezcla {{mix}} por ciento. Tono {{tone}}. Curva de transferencia y respuesta de tono húmedo.",
      "hardClipping": "recorte duro",
      "saturation": "4× SATURACIÓN",
      "saturationType": "tipo de saturación",
      "smoothClipping": "Recorte suave y liso",
      "tapeSaturation": "Saturación estilo cinta redondeada",
      "transferMix": "TRANSFERIR / MEZCLAR",
      "wetTone": "TONO HÚMEDO"
    },
    "dynamics": {
      "autoCompTitle": "Autocomp: aprenda el nivel de entrada y configure el compresor",
      "autoGainFootnote": "GANANCIA AUTOMÁTICA · GR ANTES DE AUTO · ~3 s HISTORIAL",
      "compressorAriaLabel": "Compresor",
      "input": "EN",
      "keyedFootnote": "CON LLAVE · SIN GANANCIA AUTOMÁTICA · GR DESDE LLAVE",
      "levelGain": "NIVEL / ± GANANCIA",
      "ottAriaLabel": "Dinámica multibanda OTT",
      "ottFootnote": "120 Hz / 2,5 kHz · GANANCIA HÚMEDA ANTES DE AUTO · ±24 dB VISTA",
      "output": "FUERA",
      "sidechainOffline": "SQ-4 SOLAMENTE - NO HAY LLAVE AQUÍ",
      "sidechain": "CADENA LATERAL",
      "sidechainSource": "Fuente de cadena lateral del compresor",
      "softKnee": "RODILLA SUAVE",
      "threeBand": "3 BANDAS"
    },
    "envelope": {
      "pages": "{{title}} páginas"
    },
    "filter": {
      "controls": "Controles de filtro",
      "power": "{{filter}} potencia",
      "title": "FILTROS"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO: un cambio de nota mono mantiene los sobres funcionando; apagado los reactiva",
      "monoMode": "modo mono",
      "octaveDown": "octava abajo",
      "octaveUp": "octava arriba"
    },
    "lab": {
      "ariaLabel": "efectos de laboratorio",
      "chartAriaLabel": "{{name}} imagen de parámetro, no un medidor en vivo",
      "tagline": {
        "crush": "BIT + DECIMADOR DE VELOCIDAD, RELOJ NERVIOSO",
        "reso": "CUATRO PEINES SUENAN EN UN ACORDE",
        "shift": "CAMBIO DE FRECUENCIA, ESPIRAL 1/16 ECO",
        "spray": "NUBE DE GRANO INCLINADA, DISPERSADA + INVERTIDA",
        "glitch": "REPETICIÓN DE RITMO SINCRONIZADA CON EL TEMPO CON TAPE DRIFT"
      }
    },
    "lfo": {
      "show": "mostrar LFO {{number}}",
      "slot": "Ranura LFO {{slot}}"
    },
    "matrix": {
      "addRoute": "AÑADIR RUTA",
      "empty": "Aún no hay rutas de modulación.",
      "macros": "macros",
      "polarityTitle": "UNI empuja en una dirección, BI oscila en ambas direcciones",
      "removeRoute": "Eliminar ruta {{route}}",
      "routeAmount": "Ruta {{route}} monto",
      "routeAuxSource": "Ruta {{route}} fuente auxiliar",
      "routeDestination": "Ruta {{route}} destino",
      "routePolarity": "Ruta {{route}} polaridad",
      "routeSource": "Ruta {{route}} fuente",
      "routes": "Rutas de modulación",
      "sources": "Fuentes de modulación",
      "title": "MATRIZ MODIFICADORA"
    },
    "osc": {
      "editWavetable": "editar tabla de ondas",
      "importDrawWavetable": "importar/dibujar tabla de ondas"
    },
    "echo": {
      "beatDivision": "División de eco beat",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Hora {{time}}. Retorno a la izquierda {{left}}, retorno a la derecha {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Hora {{time}}. Retorno a la izquierda {{left}}, retorno a la derecha {{right}}. Desvío de cinta {{drift}}.",
      "delay": "Retraso",
      "driftTitle": "Modulación real del cabezal de retardo de wow y flutter",
      "drift": "DERIVA",
      "history": "~3 s HISTORIA",
      "levelDrift": "NIVEL / DERIVA",
      "liveReturn": "REGRESO EN VIVO",
      "pingPongReturn": "REGRESO DEL PING-PONG",
      "returnAndDrift": "Retorno y deriva del eco de la cinta estéreo",
      "routing": "enrutamiento de eco",
      "pingPong": "ping pong",
      "stereo": "ESTÉREO",
      "stereoTapeEcho": "Eco de cinta estéreo",
      "sync": "SINCRONIZACIÓN",
      "syncedTimeTitle": "El tiempo sigue la división de tiempos seleccionada",
      "tapeEcho": "Eco de cinta",
      "time": "TIEMPO",
      "visualizerAriaLabel": "{{name}} visualizador"
    },
    "wavetable": {
      "frames": "Marcos",
      "deleteFrame": "Eliminar marco",
      "addFrame": "Agregar marco"
    },
    "limiter": {
      "ariaLabel": "limitador",
      "caption": "Techo {{ceiling}} dB",
      "displayAria": "Limitador: pico de entrada {{input}} dB, pico de salida {{output}} dB, reducción de ganancia {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "AUDIO",
      "browse": "NAVEGAR",
      "off": "APAGADO",
      "output": "SALIDA",
      "save": "GUARDAR",
      "scope": "ALCANCE",
      "unsavedChanges": "cambios no guardados"
    },
    "knob": {
      "control": "control {{label}}"
    },
    "stepper": {
      "next": "Siguiente",
      "previous": "Anterior"
    },
    "slider": {
      "wavetablePosition": "Posición de la tabla de ondas"
    },
    "filter": {
      "power": "Potencia del filtro",
      "title": "FILTRO"
    },
    "modulation": {
      "destination": "Mod {{route}} destino",
      "envDecay": "MOD ENV DIC {{value}}",
      "routeHint": "ENRUTAR UNA FUENTE A CUALQUIER PARAM DE PAD",
      "source": "Mod {{route}} fuente",
      "title": "MODO"
    },
    "pads": {
      "hint": "HAGA CLIC PARA ESCUCHAR · HAGA DOBLE CLIC EN EL NOMBRE PARA RENOMBRAR",
      "rename": "Cambiar el nombre del panel {{number}}",
      "selectedOutput": "Salida del pad seleccionado",
      "title": "ALMOHADILLAS"
    },
    "patch": {
      "label": "PARCHE",
      "name": "Nombre del parche",
      "next": "Próximo parche",
      "padPatch": "PARCHE DE ALMOHADILLA",
      "previous": "Parche anterior",
      "selection": "Selección de parche"
    },
    "kit": {
      "label": "EQUIPO",
      "name": "Nombre del kit",
      "next": "Siguiente kit",
      "previous": "Equipación anterior",
      "selection": "Selección de kits"
    },
    "fx": {
      "delay": "RETRASO",
      "group": "FX DE GRUPO",
      "groupChannelStrip": "Canal del grupo de batería DR-1",
      "groupChannelStripTitle": "TANDA DE CANAL DEL GRUPO DE TAMBOR",
      "pad": "PAD FX",
      "padInsert": "INSERCIÓN DE PAD FX",
      "pingPong": "PING PONG",
      "postMix": "POST MEZCLA",
      "power": "{{label}} potencia",
      "scope": "alcance de divisas",
      "selectedPadEffects": "Efectos de pad seleccionados del DR-1",
      "useGroupToLearn": "UTILIZA FX DE GRUPO PARA APRENDER"
    },
    "bass": {
      "voiceMode": "MONO · ÚLTIMA NOTA\nDIAPOSITIVAS MONTAN LOS ENVS"
    },
    "keys": {
      "key": "Clave {{number}}",
      "playingHint": "LEGATO = DESLIZAR · SHIFT = ACENTO",
      "startHint": "TOCA UNA TECLA PARA INICIAR EL DISPOSITIVO",
      "title": "LLAVES"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Añadir pista",
      "track": "Seguimiento",
      "newTrackFolder": "Nueva carpeta de pistas",
      "types": {
        "video": "Vídeo",
        "audio": "Audio",
        "overlay": "Superposición",
        "subtitle": "Subtítulo",
        "midi": "midi",
        "chord": "Pista de acordes"
      }
    },
    "rangeMenu": {
      "cut": "Cortar sección",
      "copy": "Copiar sección",
      "paste": "Pegar sección en el cabezal de reproducción",
      "delete": "Eliminar sección",
      "insertSilence": "Insertar silencio",
      "duplicate": "Duplicar sección",
      "clear": "Limpiar rango",
      "overlay": "Rango seleccionado en todas las pistas",
      "splitAtEdges": "Dividir clips en los bordes del rango",
      "setLocators": "Establecer puntos de entrada y salida al rango"
    },
    "clipMenu": {
      "insertSilence": "Insertar silencio antes de la selección",
      "deleteSection": "Eliminar sección en todas las pistas",
      "duplicateSection": "Duplicar sección en todas las pistas",
      "splitAtPlayhead": "Dividir en el cabezal de reproducción",
      "editNotes": "Editar notas",
      "editVideo": "Editar vídeo…",
      "duplicate": "Duplicar",
      "splitKeepNotes": "Dividir y continuar notas que cruzan",
      "repeat": "Repetir…",
      "repeatTitle": "Repetir clip",
      "repeatConfirm": "Repetir",
      "renameConfirm": "Renombrar",
      "copies": "Copias",
      "rename": "Renombrar…",
      "renameTitle": "Renombrar clip",
      "name": "Nombre",
      "color": "Color…",
      "colorTitle": "Color del clip",
      "noColor": "Sin color",
      "removeTransition": "Eliminar transición",
      "crossFadeIn": "Fundido cruzado en",
      "removeFades": "Eliminar desvanecimientos",
      "fadeInOut": "Aparece y desaparece",
      "detectBeats": "Detectar latidos",
      "regenerateClip": "Regenerar como nuevo clip",
      "unlock": "Desbloquear",
      "lock": "Bloquear",
      "enable": "Habilitar",
      "disable": "Desactivar",
      "replaceClip": "Reemplace el clip…",
      "sendToWorkflow": "Enviar al flujo de trabajo…",
      "sendClipsToWorkflow_one": "Enviar clip {{count}} al flujo de trabajo...",
      "sendClipsToWorkflow_other": "Enviar clips {{count}} al flujo de trabajo...",
      "openNodeEditor": "Abrir en el editor de nodos",
      "unlink": "Desvincular",
      "delete": "Eliminar",
      "sendClipsToWorkflow_many": "Enviar clips {{count}} al flujo de trabajo..."
    },
    "fadeShapes": {
      "fadeIn": "Forma que se desvanece",
      "fadeOut": "Forma desvanecida",
      "labels": {
        "linear": "lineal",
        "sCurve": "curva S",
        "plus3dB": "+3dB",
        "minus3dB": "-3dB"
      },
      "hints": {
        "linear": "Una rampa recta en nivel.",
        "sCurve": "Alisado en ambos extremos, recto por el medio.",
        "plus3dB": "Más fuerte en el medio: mantiene el nivel en un desvanecimiento cruzado.",
        "minus3dB": "Más silencioso en el medio: la parte suave del desvanecimiento dura más."
      }
    },
    "script": {
      "add": "Agregar guión",
      "remove": "Eliminar guión"
    },
    "controls": {
      "timelineView": "Vista de línea de tiempo",
      "timelineZoom": "Zoom de línea de tiempo",
      "zoomOut": "Alejar la línea de tiempo",
      "horizontalZoom": "Zoom horizontal",
      "zoomIn": "Ampliar la línea de tiempo",
      "zoomToFit": "Ampliar para ajustar",
      "trackHeight": "Altura de la pista",
      "decreaseTrackHeight": "Disminuir la altura de la pista",
      "verticalZoom": "Zoom vertical",
      "increaseTrackHeight": "Aumentar la altura de la pista"
    },
    "folder": {
      "expand": "Expandir carpeta {{name}}",
      "collapse": "Contraer carpeta {{name}}",
      "name": "Nombre de carpeta: {{name}}",
      "renameHint": "Haga doble clic para cambiar el nombre de la carpeta",
      "trackCount_one": "{{count}} pista",
      "trackCount_other": "{{count}} pistas",
      "options": "Opciones de carpeta para {{name}}",
      "rename": "Cambiar nombre de carpeta",
      "ungroup": "Desagrupar pistas",
      "trackCount_many": "{{count}} pistas"
    },
    "vst": {
      "desktopOnly": "Los instrumentos VST se reproducen en la aplicación de escritorio NodeTool. En el navegador esta pista está en silencio.",
      "checking": "Buscando el host VST",
      "hostMissing": "El host VST no está instalado.",
      "plugin": "instrumento VST",
      "choose": "Elija un complemento",
      "missingPlugin": "{{name}} (no instalado aquí)",
      "scanning": "Escanear carpetas de complementos",
      "none": "No se encontraron instrumentos VST3 en las carpetas de complementos estándar.",
      "openWindow": "Abrir ventana de complemento",
      "closeWindow": "Cerrar ventana de complemento",
      "rescan": "Volver a escanear",
      "hint": "Los cambios de sonido realizados en la ventana del complemento se guardan con la línea de tiempo. Los clips se renderizan a través del complemento cuando se reproducen."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Fotograma clave en {{time}}",
      "dragToMove": "Arrastra para mover este fotograma clave"
    },
    "playhead": {
      "label": "Cabezal de reproducción"
    },
    "scrollbar": {
      "horizontal": "Desplazar la línea de tiempo horizontalmente"
    },
    "ruler": {
      "marker": "marcador",
      "markerSeekHint": "{{label}} — haga clic para buscar",
      "markerAt": "{{label}} en {{time}}",
      "deleteMarker": "Eliminar marcador {{label}}",
      "barsHint": "Regla de compases: haz clic o arrastra para configurar el cursor de reproducción",
      "timeHint": "Regla de tiempo: haz clic o arrastra para configurar el cursor de reproducción",
      "rangeStart": "Inicio del rango",
      "rangeEnd": "Fin del rango"
    },
    "clip": {
      "fallbackName": "Clip {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(deshabilitado)",
      "fadeIn": "Se desvanece en {{seconds}} segundos",
      "fadeOut": "Desaparecer {{seconds}} segundos",
      "transitionLength": "Longitud de transición",
      "openEntranceAnimation": "Controles de animación de entrada abiertos.",
      "openExitAnimation": "Abrir controles de animación de salida",
      "openLoopAnimation": "Controles de animación de bucle abierto y énfasis.",
      "loopHandle": "Arrastra para repetir el clip en bucle",
      "trimStart": "Inicio del clip de recorte",
      "trimEnd": "Extremo del clip recortado",
      "locked": "Clip bloqueado"
    },
    "trackLane": {
      "locked": "Esta pista está bloqueada.",
      "singleAsset": "Coloca un activo a la vez en una pista.",
      "unsupportedMedia": "No se puede importar \"{{name}}\": tipo de medio no compatible.",
      "audio": "un audio",
      "videoOrOverlay": "un video o superposición",
      "incompatibleMedia": "No se puede colocar el recurso {{mediaType}} en esta pista {{trackType}}; use la pista {{expected}}.",
      "textClipName": "Texto",
      "textClipContent": "Texto",
      "label": "Pista: {{name}}"
    },
    "tracks": {
      "region": "Región de pistas",
      "undo": "Deshacer ({{shortcut}})",
      "undoLabel": "Deshacer",
      "redo": "Rehacer ({{shortcut}})",
      "redoLabel": "Rehacer",
      "generate": "generar",
      "keyboardShortcuts": "Atajos de teclado (?)",
      "resizeHeaders": "Cambiar el tamaño de los encabezados de las pistas",
      "title": "Pistas",
      "count": "{{count}} pistas"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "transformar",
      "reset": "Reiniciar",
      "rotate180": "Girar 180°",
      "rotate90CW": "Girar 90° en sentido horario",
      "rotate90CCW": "Girar 90° CCW",
      "flipHorizontal": "Voltear horizontalmente",
      "flipVertical": "Voltear verticalmente"
    },
    "reframeFocus": {
      "focusPoint": "Replantear el punto de enfoque"
    },
    "tracking": {
      "selectSubject": "Seleccionar sujeto de seguimiento",
      "trackedSubject": "Asunto rastreado",
      "instructions": "Arrastre alrededor de un tema. Enter crea un cuadro. Las teclas de flecha lo mueven. Las teclas Alt y flecha cambian su tamaño. Shift utiliza pasos más grandes. Eliminar lo borra. Escape detiene la selección."
    },
    "transformGizmo": {
      "handlesLabel": "Controladores de transformación: las teclas de flecha mueven el clip (Mayús para 10 px), el período se restablece"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "Sintetizador de bajo BL-1"
    },
    "wt1": {
      "ariaLabel": "Sintetizador de tabla de ondas WT-1",
      "notPlaying": "Esta pista no reproduce WT-1."
    },
    "wt1Body": {
      "pagesLabel": "Páginas WT-1",
      "tabs": {
        "edit": "EDITAR",
        "fx": "CADENA DE FX",
        "lab": "LABORATORIO"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "ENVÍO AMP",
        "modEnv": "ENVÍO MOD"
      }
    },
    "fxDevice": {
      "ariaLabel": "{{name}} dispositivo"
    },
    "fxControls": {
      "power": "{{label}} potencia",
      "previous": "Anterior",
      "next": "Siguiente"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Pista de acordes {{track}}: haga clic en un lugar vacío para agregar un acorde",
        "chordAriaLabel": "{{chord}} acorde",
        "empty": "HAGA CLIC PARA AÑADIR UN ACORDE · O CARGAR UNA PROGRESIÓN",
        "progression": "PROGRESIÓN",
        "snap": "chasquido de acordes",
        "bar": "BARRA",
        "beat": "GOLPE",
        "target": "LOS ACORDES EN LAS BARRAS VISIBLES"
      },
      "scaleStrip": {
        "title": "ESCALA",
        "modeLabel": "Modo de escala",
        "modes": {
          "off": "APAGADO",
          "key": "CLAVE",
          "chords": "ACUERDOS"
        },
        "keyField": "CLAVE",
        "keyAriaLabel": "Tecla de escala",
        "homeField": "INICIO",
        "scaleField": "ESCALA",
        "typeAriaLabel": "Tipo de escala",
        "autoOption": "AUTOMÁTICO",
        "keyHint": "LAS NOTAS ESCRITAS SE APLICAN EN LA REPRODUCCIÓN",
        "chordsHint": "CADA ACORDE MARCA LA ESCALA · HUECOS UTILIZAR INICIO"
      },
      "chordRows": {
        "showNumerals": "Mostrar como números romanos",
        "preview": "Vista previa",
        "tabHint": "Tab: acorde siguiente, Mayús+Tab: anterior",
        "signature": "Compás",
        "chord": "Acorde",
        "menu": "Acciones de acordes",
        "applyProgression": "Aplicar progresión...",
        "detect": "Detectar acordes de la selección",
        "transpose": "Transponer acordes...",
        "clear": "Borrar acordes",
        "empty": "Aún no hay acordes. Pide una progresión al asistente o elige una.",
        "selectClip": "Selecciona primero un clip MIDI o de audio.",
        "noTimeline": "No hay ninguna línea de tiempo abierta.",
        "pickerMode": "Tipo de acorde",
        "triads": "Tríadas",
        "sevenths": "Acordes de séptima",
        "symbol": "Símbolo de acorde",
        "semitones": "Semitonos",
        "transposeApply": "Transponer",
        "target": "LA PISTA DE ACORDES"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTRAR ANUNCIO · AMP ADSR",
      "filter": "FILTRO",
      "accent": "ACENTO",
      "amp": "amplificador"
    },
    "filter": {
      "title": "FILTRO",
      "responseLabel": "LFO + ENV → CORTAR"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "SUB",
      "shape": "FORMA",
      "octave": "octubre"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "ENVÍO AMP",
        "note": "AHD · UN DISPARO"
      },
      "devicePages": "Páginas DR-1",
      "tabs": {
        "edit": "EDITAR",
        "padFx": "PAD FX",
        "groupFx": "FX DE GRUPO"
      },
      "noise": {
        "title": "RUIDO/ANILLO"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "ALMOHADILLA"
      },
      "pitchEnv": {
        "title": "ENTORNO DE TONO"
      },
      "position": "punto de venta",
      "sample": {
        "title": "MUESTRA"
      },
      "fx": {
        "allPads": "LAS 16 ALMOHADILLAS"
      },
      "kitBrowser": {
        "title": "Equipos DR-1",
        "glyphLegend": "patada · trampa · sombrero · timbales",
        "audioOff": "Inicie el audio de la línea de tiempo para escuchar kits.",
        "timelinePlaying": "La línea de tiempo reproduce el kit.",
        "auditionPlaying": "Se reproduce un ritmo de un compás al seleccionar.",
        "playPads": "Toque los pads para escuchar los kits.",
        "kick": "PATADA",
        "snare": "trampa",
        "hat": "SOMBRERO",
        "toms": "TOMAS",
        "kickDecay": "decadencia de patada",
        "snareDecay": "decadencia de la trampa",
        "hatDecay": "decadencia del sombrero",
        "tempo": "tempo"
      },
      "padPatchBrowser": {
        "title": "Parches de pad DR-1",
        "glyphLegend": "tono · amplificador · filtro · fuente",
        "audioOff": "Inicie el audio de la línea de tiempo para escuchar parches.",
        "timelinePlaying": "La línea de tiempo reproduce el pad.",
        "auditionPlaying": "Se reproducen tres golpes del pad seleccionado al seleccionar.",
        "playPad": "Toque el pad para escuchar parches.",
        "pitch": "TONO",
        "amp": "amplificador",
        "filter": "FILTRO",
        "source": "FUENTE",
        "pitchEnv": "entorno de tono",
        "ampDecay": "Decaimiento del amplificador",
        "oscSample": "Osc/muestra",
        "noiseRing": "Ruido / timbre",
        "off": "apagado"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Arrastre el contenido multimedia aquí desde la Biblioteca o agregue una pista para comenzar."
    },
    "preview": {
      "failureSummary": "Error en la vista previa de la línea de tiempo",
      "retry": "Reintentar vista previa",
      "automaticRecoveryFailed": "La recuperación automática falló. Su línea de tiempo no ha cambiado.",
      "restarting": "Reiniciando la vista previa…",
      "videoFailure": "La vista previa del video dejó de decodificarse. Verifique que el video fuente esté disponible y reproducible.",
      "mediaFailure": "No se pudieron cargar los medios de vista previa. Verifique su conexión y el activo de origen.",
      "rendererFailure": "El renderizador de vista previa dejó de funcionar. Vuelva a intentar la vista previa o vuelva a cargar esta pestaña.",
      "stale": "rancio",
      "bakeUnplayable": "hornear injugable - 3D en vivo",
      "generating": "generando…",
      "renderingUnavailable": "Vista previa de renderizado no disponible",
      "noMediaAt": "No hay medios en {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "EDITAR",
        "fxChain": "CADENA DE FX"
      },
      "pages": "{{device}} páginas",
      "controls": {
        "noise": "Ruido"
      },
      "wavetableEditor": {
        "title": "TABLA DE ONDAS → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ CORTE · BARRA BLOQUEADA",
        "accentSlide": "ACENTO · DIAPOSITIVA",
        "accentHint": "VELOCIDAD ≥ ACC VEL = ACENTO · SUPERPOSICIÓN = DESLIZAMIENTO"
      },
      "effects": {
        "drive": "conducir",
        "chorus": "Coro"
      },
      "actions": {
        "ok": "bien"
      },
      "presetBrowser": {
        "title": "Preajustes de WT-1"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Agregar texto",
      "addMidiClip": "Agregar clip MIDI",
      "addGeneratedClipHere": "Agregue el clip generado aquí...",
      "closeGap": "Cerrar la brecha",
      "addBlockoutSet": "Añadir set de blockout",
      "addBlockoutSetFailed": "No se pudo añadir el set de blockout: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Transforme con el flujo de trabajo..."
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "mezclador",
      "clips": "Clips en esta pista"
    },
    "params": {
      "volume": "Volumen",
      "pan": "sartén",
      "opacity": "Opacidad",
      "scale": "Escala",
      "positionX": "Posición X",
      "positionY": "Posición Y",
      "rotation": "Rotación",
      "brightness": "Brillo",
      "contrast": "Contraste",
      "saturation": "Saturación",
      "hue": "tono",
      "blur": "Desenfoque"
    },
    "showLanes": "Mostrar carriles de automatización",
    "hideLanes": "Ocultar carriles de automatización",
    "addLane": "Automatizar un parámetro",
    "turnOff": "Desviar el carril",
    "turnOn": "Activar carril",
    "removeLane": "Quitar carril",
    "missingTarget": "Dispositivo eliminado",
    "laneLabel": "Línea de automatización: {{name}}",
    "deletePoint": "Eliminar punto",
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
      "extendUp": "Ampliar selección hacia arriba",
      "extendDown": "Ampliar selección hacia abajo"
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
      "moreOptions": "Opciones de vista previa",
      "stepFrameHint": "←/→ fotograma",
      "volume": "Volumen"
    },
    "toolbar": {
      "moreTools": "Más herramientas",
      "view": "Vista",
      "barsRuler": "Regla de compases",
      "trackHeight": "Altura de pista"
    },
    "trackHeader": {
      "moreActions": "Acciones de pista",
      "targetTrack": "Pista de destino",
      "syncLock": "Bloqueo de sincronización",
      "effectsChain": "Cadena de efectos",
      "automation": "Automatización"
    }
  }
};
