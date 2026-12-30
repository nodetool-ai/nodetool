export default {
  "audio": {
    "couldNotOpen": "No se pudo abrir el editor de audio",
    "decodeFailed": "No se pudo decodificar el audio.",
    "done": "hecho",
    "noUrl": "Este recurso de audio no tiene URL para cargar.",
    "fetchFailed": "No se pudo recuperar el audio (HTTP {{status}})",
    "dragHint": "Arrastra para seleccionar, haz clic para buscar",
    "selection": "Selección {{start}} – {{end}} · {{duration}}",
    "effectFailed": "El efecto del editor de audio falló",
    "webAudioUnavailable": "La API de audio web no está disponible"
  },
  "toolbar": {
    "audioEdits": "ediciones de audio",
    "history": "Historia",
    "selectionEdits": "Ediciones de selección",
    "levelEdits": "Ediciones de nivel",
    "undo": "Deshacer",
    "redo": "Rehacer",
    "trim": "Recortar a la selección",
    "delete": "Eliminar selección",
    "silence": "Selección de silencio",
    "fadeIn": "Desvanecimiento en la selección",
    "fadeOut": "Selección desvanecida",
    "normalize": "Normalizar {{scope}}",
    "amplify": "Amplificar {{scope}}",
    "quieten": "Silenciar {{scope}}",
    "reverse": "Invertir {{scope}}",
    "normalizeLabel": "normalizar",
    "amplifyLabel": "amplificar",
    "quietenLabel": "tranquilizar",
    "reverseLabel": "revertir",
    "effects": "Efectos",
    "done": "hecho",
    "save": "Guardar",
    "saving": "Guardando…",
    "saveUnavailable": "Disponible una vez cargado el audio",
    "transform": "Transforme con el flujo de trabajo..."
  },
  "transport": {
    "playbackPosition": "Posición de reproducción",
    "transport": "Transporte",
    "stop": "Detener",
    "pause": "Pausa",
    "play": "Jugar",
    "loop": "Bucle",
    "loopOn": "Bucle encendido",
    "loopOff": "bucle fuera",
    "zoom": "Ampliar",
    "zoomOut": "alejar",
    "waveformZoom": "Zoom de forma de onda",
    "zoomIn": "Acercar",
    "fit": "Ajustar a la ventana"
  },
  "effectDialog": {
    "selectionScope": "Se aplica a la selección.",
    "clipScope": "Se aplica a todo el clip.",
    "failureSummary": "Error del efecto del editor de audio \"{{effect}}\"",
    "stopPreview": "Detener vista previa",
    "preview": "Vista previa",
    "reset": "Reiniciar",
    "cancel": "Cancelar",
    "applying": "Aplicando…",
    "apply": "Aplicar",
    "previewLimit_one": "La vista previa se reproduce hasta el primer {{count}} segundo.",
    "previewLimit_other": "La vista previa se reproduce hasta los primeros {{count}} segundos.",
    "previewLimit_many": "La vista previa se reproduce hasta los primeros {{count}} segundos."
  },
  "effects": {
    "params": {
      "mix": "Mezclar",
      "low": "Bajo (80 Hz)",
      "lowMid": "Medios bajos (250 Hz)",
      "mid": "Medio (1kHz)",
      "highMid": "Medios altos (4 kHz)",
      "high": "Alto (12 kHz)",
      "frequency": "Frecuencia",
      "thresholdDb": "umbral",
      "ratio": "proporción",
      "kneeDb": "rodilla",
      "attackMs": "ataque",
      "releaseMs": "Lanzamiento",
      "makeupDb": "Ganancia de maquillaje",
      "inputDb": "Ganancia de entrada",
      "ceilingDb": "techo",
      "reductionDb": "Reducción",
      "holdMs": "Espera",
      "decay": "decadencia",
      "preDelayMs": "Pre-retraso",
      "tone": "tono",
      "delayMs": "Retraso",
      "feedback": "Comentarios",
      "rateHz": "Tarifa",
      "depthMs": "Profundidad",
      "driveDb": "conducir",
      "outputDb": "Salida",
      "bits": "Profundidad de bits",
      "downsample": "Reducir la resolución",
      "depth": "Profundidad",
      "rate": "Velocidad"
    },
    "equalizer": {
      "label": "Ecualizador",
      "description": "Aumenta o corta cinco bandas de frecuencia."
    },
    "low-cut": {
      "label": "corte bajo",
      "description": "Elimina los ruidos y zumbidos por debajo de una frecuencia (filtro de paso alto)."
    },
    "high-cut": {
      "label": "corte alto",
      "description": "Elimina el silbido y la aspereza por encima de una frecuencia (filtro de paso bajo)."
    },
    "compressor": {
      "label": "Compresor",
      "description": "Incluso en zonas ruidosas y silenciosas."
    },
    "limiter": {
      "label": "limitador",
      "description": "Evite que los picos superen el techo sin recortarse."
    },
    "noise-gate": {
      "label": "Puerta de ruido",
      "description": "Baje el ruido de fondo en los espacios entre sonidos."
    },
    "reverb": {
      "label": "reverberación",
      "description": "Coloca el sonido en una habitación. La cola suena más allá de la selección."
    },
    "echo": {
      "label": "eco",
      "description": "Repita el sonido con copias que se desvanecen. Los ecos resuenan más allá de la selección."
    },
    "chorus": {
      "label": "Coro",
      "description": "Espesa el sonido con una copia de sí mismo que se mueve lentamente."
    },
    "distortion": {
      "label": "distorsión",
      "description": "Satura y recorta la señal para obtener agallas y calidez."
    },
    "bitcrusher": {
      "label": "trituradora de bits",
      "description": "Valor digital de baja fidelidad con menos bits y una frecuencia de muestreo más baja."
    },
    "tremolo": {
      "label": "Trémolo",
      "description": "Sube y baja el volumen."
    },
    "change-speed": {
      "label": "Cambiar velocidad",
      "description": "Acelerar o desacelerar. El tono se mueve con velocidad, como la cinta."
    },
    "invert": {
      "label": "invertir",
      "description": "Invierte la polaridad de la forma de onda."
    },
    "remove-dc-offset": {
      "label": "Eliminar compensación de CC",
      "description": "Centra una forma de onda que se encuentre por encima o por debajo de cero."
    },
    "groups": {
      "Tone": "tono",
      "Dynamics": "Dinámica",
      "Space": "espacio",
      "Character": "Personaje",
      "Time": "tiempo"
    }
  }
};
