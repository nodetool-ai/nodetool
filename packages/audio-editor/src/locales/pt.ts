export default {
  "audio": {
    "couldNotOpen": "Não foi possível abrir o editor de áudio",
    "decodeFailed": "O áudio não pôde ser decodificado.",
    "done": "Concluído",
    "noUrl": "Este recurso de áudio não tem URL para carregar.",
    "fetchFailed": "Falha ao buscar áudio (HTTP {{status}})",
    "dragHint": "Arraste para selecionar, clique para buscar",
    "selection": "Seleção {{start}} – {{end}} · {{duration}}",
    "effectFailed": "Falha no efeito do editor de áudio",
    "webAudioUnavailable": "A API de áudio da Web não está disponível"
  },
  "toolbar": {
    "audioEdits": "Edições de áudio",
    "history": "História",
    "selectionEdits": "Edições de seleção",
    "levelEdits": "Edições de nível",
    "undo": "Desfazer",
    "redo": "Refazer",
    "trim": "Cortar para seleção",
    "delete": "Excluir seleção",
    "silence": "Seleção de silêncio",
    "fadeIn": "Seleção desbotada",
    "fadeOut": "Seleção de fade out",
    "normalize": "Normalizar {{scope}}",
    "amplify": "Amplificar {{scope}}",
    "quieten": "Acalme-se {{scope}}",
    "reverse": "Inverter {{scope}}",
    "normalizeLabel": "Normalizar",
    "amplifyLabel": "Amplificar",
    "quietenLabel": "Acalmar",
    "reverseLabel": "Reverso",
    "effects": "Efeitos",
    "done": "Concluído",
    "save": "Salvar",
    "saving": "Salvando…",
    "saveUnavailable": "Disponível assim que o áudio for carregado",
    "transform": "Transforme com fluxo de trabalho…"
  },
  "transport": {
    "playbackPosition": "Posição de reprodução",
    "transport": "Transporte",
    "stop": "Pare",
    "pause": "Pausa",
    "play": "Jogar",
    "loop": "Ciclo",
    "loopOn": "Ativar loop",
    "loopOff": "Loop desativado",
    "zoom": "Zoom",
    "zoomOut": "Diminuir zoom",
    "waveformZoom": "Zoom da forma de onda",
    "zoomIn": "Ampliar",
    "fit": "Ajustar à janela"
  },
  "effectDialog": {
    "selectionScope": "Aplica-se à seleção.",
    "clipScope": "Aplica-se a todo o clipe.",
    "failureSummary": "O efeito do editor de áudio \"{{effect}}\" falhou",
    "stopPreview": "Parar visualização",
    "preview": "Visualização",
    "reset": "Redefinir",
    "cancel": "Cancelar",
    "applying": "Aplicando…",
    "apply": "Aplicar",
    "previewLimit_one": "A visualização é reproduzida até o primeiro {{count}} segundo.",
    "previewLimit_other": "A visualização é reproduzida até os primeiros {{count}} segundos.",
    "previewLimit_many": "A visualização é reproduzida até os primeiros {{count}} segundos."
  },
  "effects": {
    "params": {
      "mix": "Misturar",
      "low": "Baixo (80 Hz)",
      "lowMid": "Baixo médio (250 Hz)",
      "mid": "Médio (1 kHz)",
      "highMid": "Médio alto (4 kHz)",
      "high": "Alto (12 kHz)",
      "frequency": "Frequência",
      "thresholdDb": "Limite",
      "ratio": "Proporção",
      "kneeDb": "Joelho",
      "attackMs": "Ataque",
      "releaseMs": "Liberar",
      "makeupDb": "Ganho de maquiagem",
      "inputDb": "Ganho de entrada",
      "ceilingDb": "Teto",
      "reductionDb": "Redução",
      "holdMs": "Espera",
      "decay": "Decadência",
      "preDelayMs": "Pré-atraso",
      "tone": "Tom",
      "delayMs": "Atraso",
      "feedback": "Comentários",
      "rateHz": "Taxa",
      "depthMs": "Profundidade",
      "driveDb": "Dirigir",
      "outputDb": "Saída",
      "bits": "Profundidade de bits",
      "downsample": "Reduzir a resolução",
      "depth": "Profundidade",
      "rate": "Velocidade"
    },
    "equalizer": {
      "label": "Equalizador",
      "description": "Aumente ou corte cinco bandas de frequência."
    },
    "low-cut": {
      "label": "Corte baixo",
      "description": "Remova ruídos e zumbidos abaixo de uma frequência (filtro passa-alta)."
    },
    "high-cut": {
      "label": "Corte alto",
      "description": "Remova o chiado e a aspereza acima de uma frequência (filtro passa-baixa)."
    },
    "compressor": {
      "label": "Compressor",
      "description": "Mesmo em partes altas e silenciosas."
    },
    "limiter": {
      "label": "Limitador",
      "description": "Evite que os picos ultrapassem o teto sem cortar."
    },
    "noise-gate": {
      "label": "Portão de ruído",
      "description": "Reduza o ruído de fundo nos intervalos entre os sons."
    },
    "reverb": {
      "label": "Reverberação",
      "description": "Coloque o som em uma sala. A cauda passa pela seleção."
    },
    "echo": {
      "label": "Eco",
      "description": "Repita o som com cópias desbotadas. Ecos passam pela seleção."
    },
    "chorus": {
      "label": "Refrão",
      "description": "Engrosse o som com uma cópia dele mesmo em movimento lento."
    },
    "distortion": {
      "label": "Distorção",
      "description": "Sature e corte o sinal para obter areia e calor."
    },
    "bitcrusher": {
      "label": "Triturador de bits",
      "description": "Grão digital Lo-Fi com menos bits e uma taxa de amostragem mais baixa."
    },
    "tremolo": {
      "label": "Tremolo",
      "description": "Aumente e diminua o volume."
    },
    "change-speed": {
      "label": "Alterar velocidade",
      "description": "Acelere ou desacelere. O tom se move com velocidade, como uma fita."
    },
    "invert": {
      "label": "Inverter",
      "description": "Inverta a polaridade da forma de onda."
    },
    "remove-dc-offset": {
      "label": "Remover deslocamento DC",
      "description": "Centralize uma forma de onda acima ou abaixo de zero."
    },
    "groups": {
      "Tone": "Tom",
      "Dynamics": "Dinâmica",
      "Space": "Espaço",
      "Character": "Personagem",
      "Time": "Hora"
    }
  }
};
