export default {
  "common": {
    "save": "Salvar",
    "cancel": "Cancelar"
  },
  "batch2_25": {
    "common": {
      "apply": "Aplicar"
    },
    "audioGain": {
      "title": "Ganho de áudio",
      "change": "Mudança",
      "setGainTo": "Defina o ganho como",
      "adjustGainBy": "Ajuste o ganho em",
      "gain": "Ganho",
      "rangeError": "Insira um valor de {{min}} a {{max}} dB.",
      "noAudio": "Nenhum dos clipes selecionados possui som.",
      "appliesToOne": "Aplica-se ao clipe selecionado.",
      "appliesToMany_one": "Aplica-se ao clipe {{count}} com som.",
      "appliesToMany_other": "Aplica-se a clipes {{count}} com som.",
      "appliesToMany_many": "Aplica-se a clipes {{count}} com som."
    },
    "pasteAttributes": {
      "title": "Colar atributos",
      "confirm": "Colar",
      "from": "De \"{{name}}\"",
      "empty": "O clipe copiado não contém nada que esses clipes possam suportar.",
      "groups": {
        "motion": "Movimento (posição, escala, rotação, corte, cantos)",
        "opacity": "Opacidade e modo de mesclagem",
        "effects": "Efeitos de vídeo",
        "animations": "Animações e quadros-chave",
        "speed": "Velocidade",
        "volume": "Volume",
        "audioEffects": "Efeitos de áudio"
      }
    },
    "speedDuration": {
      "title": "Velocidade/duração do clipe",
      "speed": "Velocidade",
      "duration": "Duração",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "Edição ondulada, mudança de clipes finais",
      "multipleClips_one": "Todos os clipes {{count}} assumem essa velocidade. A duração segue a duração do clipe.",
      "multipleClips_other": "Todos os clipes {{count}} têm essa velocidade. A duração segue a duração de cada clipe.",
      "multipleClips_many": "Todos os clipes {{count}} têm essa velocidade. A duração segue a duração de cada clipe."
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "Nenhum clipe aberto",
        "noClipOpenDescription": "Clique duas vezes em um clipe MIDI para editar suas notas aqui.",
        "editSelectedClip": "Edite o clipe selecionado",
        "mixer": "Misturador",
        "devices": "Dispositivos",
        "pianoRoll": "Rolo de piano",
        "harmony": "Harmonia",
        "ariaLabel": "Doca DAW",
        "dock": "Doca"
      },
      "mixer": {
        "title": "Misturador",
        "channels": "Canais",
        "emptyTitle": "Sem faixas de áudio ou MIDI",
        "emptyDescription": "Adicione uma faixa de áudio ou MIDI para mixá-la aqui.",
        "levelEdit": "{{channel}} nível {{level}}, editar",
        "levelDb": "Nível {{channel}} em dB",
        "channelAriaLabel": "{{channel}} canal",
        "openInstrument": "Abra {{instrument}}",
        "openTrackInstrument": "Abra o instrumento {{channel}}, {{instrument}}",
        "stereoOut": "Saída estéreo",
        "pan": "{{channel}} panela",
        "unmuteChannel": "Ativar som {{channel}}",
        "muteChannel": "Silenciar {{channel}}",
        "unsolo": "Dessolo",
        "solo": "Sozinho",
        "unsoloChannel": "Soltar {{channel}}",
        "soloChannel": "Solo {{channel}}"
      },
      "transport": {
        "masterLevel": "Nível mestre",
        "toolbar": "Transporte",
        "returnToStart": "Voltar para começar",
        "pause": "Pausa",
        "play": "Jogar",
        "stopAndReturn": "Pare e volte para começar",
        "stop": "Pare",
        "loopOn": "Loop ativado: reproduz a faixa de entrada para saída",
        "loopOff": "Faça um loop na seleção ou nas barras na tela",
        "loop": "Ciclo",
        "metronomeOn": "Metrônomo ativado",
        "metronomeOff": "Metrônomo desativado",
        "metronome": "Metrônomo",
        "position": "Posição",
        "barsBeatsTicks": "Barras, batidas e tiques",
        "timecode": "Código de tempo",
        "tempoBpm": "Tempo em BPM",
        "timeSignature": "Assinatura de compasso",
        "unmute": "Ativar som",
        "mute": "Mudo",
        "volume": "Volume",
        "master": "Mestre"
      },
      "effects": {
        "noEditor": "Este efeito ainda não tem editor.",
        "add": "Adicione um efeito"
      },
      "devices": {
        "loading": "Carregando {{label}}",
        "channel": "Canal",
        "audio": "Áudio",
        "noChannelSelected": "Nenhum canal selecionado",
        "noChannelSelectedDescription": "Selecione uma trilha de áudio ou MIDI, ou o master, para ver seus dispositivos.",
        "deviceChain": "Cadeia de dispositivos"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "Programa",
      "source": "Fonte",
      "timeline": "Linha do tempo",
      "script": "Roteiro",
      "inspector": "Inspetor",
      "shot": "Tiro",
      "instruments": "Instrumentos",
      "assistant": "Assistente",
      "history": "História",
      "code": "Código",
      "storyboard": "Roteiro",
      "effectControls": "Controles de efeito",
      "motion": "Movimento",
      "color": "Cor",
      "ai": "IA"
    },
    "unavailable": {
      "tracks": "O modo DAW possui sua própria visualização de trilha. Desligue-o (Alt+M) para abrir o painel Linha do tempo.",
      "source": "Selecione um ativo em Ativos para abri-lo na Origem.",
      "shot": "Selecione um clipe de cena para abrir seu painel Shot.",
      "instruments": "Adicione uma trilha MIDI para usar instrumentos.",
      "code": "Esta linha do tempo não tem código.",
      "transcript": "Esta linha do tempo não tem script.",
      "generic": "O painel {{panel}} ainda não tem nada para mostrar."
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "Opacidade",
        "position": "Posição",
        "scale": "Escala",
        "rotation": "Rotação",
        "orbit": "Órbita",
        "fieldOfView": "Campo de visão",
        "zoom": "Zoom",
        "cameraPosition": "Posição",
        "cameraTarget": "Alvo",
        "cameraLens": "Lente",
        "cameraRoll": "Rolagem"
      },
      "inputs": {
        "opacity": "Opacidade",
        "positionX": "Posição X",
        "positionY": "Posição Y",
        "scaleX": "Escala X",
        "scaleY": "Escala Y",
        "rotationDegrees": "Rotação em graus",
        "cameraAzimuth": "Azimute da câmera",
        "cameraElevation": "Elevação da câmera",
        "cameraFieldOfView": "Campo de visão da câmera",
        "cameraZoom": "Zoom da câmera",
        "cameraPositionX": "Posição da câmera X",
        "cameraPositionY": "Posição da câmera Y",
        "cameraPositionZ": "Posição da câmera Z",
        "cameraTargetX": "Alvo da câmera X",
        "cameraTargetY": "Alvo da câmera Y",
        "cameraTargetZ": "Alvo da câmera Z",
        "cameraLens": "Lente da câmera em milímetros",
        "cameraRoll": "Rolagem da câmera em graus"
      },
      "easing": {
        "linear": "linear",
        "easeIn": "Facilidade",
        "easeOut": "Facilite",
        "easeInOut": "Facilidade de entrada e saída",
        "hold": "Espera"
      },
      "laneLabel": "{{property}} quadros-chave",
      "keyframeAt": "{{property}} quadro-chave em {{time}}",
      "keyframeTooltip": "Arraste para reprogramar. Clique com o botão direito para facilitar ou excluir.",
      "keyframeMenuLabel": "{{property}} opções de quadro-chave",
      "deleteKeyframe": "Excluir quadro-chave",
      "movePlayheadToAnimate": "Mova o cursor de reprodução sobre o clipe para animar",
      "stopAnimatingTooltip": "Pare de animar {{property}}",
      "animateTooltip": "Animar {{property}}",
      "stopAnimatingLabel": "Pare de animar {{property}}",
      "animateLabel": "Animar {{property}}",
      "previousKeyframe": "Quadro-chave anterior",
      "deleteAtPlayhead": "Excluir quadro-chave no playhead",
      "addAtPlayhead": "Adicionar quadro-chave no playhead",
      "deletePropertyKeyframe": "Excluir quadro-chave {{property}}",
      "addPropertyKeyframe": "Adicionar quadro-chave {{property}}",
      "nextKeyframe": "Próximo quadro-chave"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "Ganho",
        "eq3": "Equalizador de 3 bandas",
        "filter": "Filtro",
        "compressor": "Compressor",
        "colorCorrection": "Cor",
        "videoBlur": "Desfoque",
        "sharpen": "Afiar",
        "vignette": "Vinheta",
        "chromaKey": "Chroma key",
        "eq": "equalização",
        "ott": "OTT",
        "comp": "Compressor",
        "drive": "Dirigir",
        "lab": "Laboratório",
        "chorus": "Refrão",
        "echo": "Eco de fita",
        "reverb": "Reverberação",
        "limiter": "Limitador"
      },
      "parameters": {
        "gainDb": "Ganho",
        "frequency": "Frequência",
        "q": "P",
        "attackMs": "Ataque",
        "releaseMs": "Liberar",
        "kneeDb": "Joelho",
        "brightness": "Brilho",
        "contrast": "Contraste",
        "saturation": "Saturação",
        "hue": "Matiz",
        "temperature": "Temperatura",
        "tint": "Matiz",
        "shadows": "Sombras",
        "highlights": "Destaques",
        "radius": "Raio",
        "amount": "Quantidade",
        "threshold": "Limite",
        "intensity": "Intensidade",
        "softness": "Suavidade",
        "tolerance": "Tolerância",
        "spill": "Derramamento",
        "thresholdDb": "Limite"
      },
      "mode": "Modo",
      "filter": {
        "lowPass": "Passa-baixa",
        "highPass": "Passa-alta",
        "bandPass": "Passa-banda"
      },
      "eq": {
        "band": "Banda {{band}}",
        "bands": {
          "low": "Baixo",
          "mid": "Meio",
          "high": "Alto"
        },
        "lowShelf": "Prateleira baixa",
        "midPeak": "Pico médio",
        "highShelf": "Prateleira alta",
        "curveHelp": "Arraste as alças para definir a frequência e o ganho. Role na alça intermediária para alterar Q.",
        "curveHint": "Arraste as bandas · role até o meio para Q"
      },
      "frequencyShort": "Frequência",
      "q": "P",
      "compressor": {
        "ratio": "Proporção",
        "curveHelp": "Arraste T para definir o limite, R para definir a proporção. Role em T para alterar a largura do joelho.",
        "curveHint": "Arrastar T = limite · R = proporção · rolar T = joelho"
      },
      "chromaKeyColor": "Cor chave",
      "reorderHelp": "Arraste para reordenar ou use Alt + teclas de seta",
      "reorder": "Reordenar o efeito {{label}}",
      "removeHelp": "Remover efeito",
      "remove": "Remover efeito {{label}}",
      "fxChain": "Cadeia de câmbio",
      "dspChain": "Cadeia DSP",
      "add": "Adicionar",
      "emptyPrefix": "Sem efeitos. Clique",
      "emptySuffix": "para inserir um."
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "Configurações do projeto",
        "apply": "Aplicar",
        "canvasSize": "Tamanho da tela",
        "canvasPreset": "Predefinição de tela",
        "width": "Largura",
        "height": "Altura",
        "frameRate": "Taxa de quadros",
        "frameRatePreset": "Predefinição de taxa de quadros",
        "tempo": "Tempo",
        "beatsPerBar": "Batidas por compasso",
        "beatUnit": "Unidade de batida",
        "beatOneAt": "Bata um em",
        "zeroOrMore": "0 ou mais",
        "custom": "Personalizado…",
        "resolutions": {
          "1920x1080": "1080p — 1920×1080 (16:9)",
          "1280x720": "720p — 1280×720 (16:9)",
          "3840x2160": "4K UHD – 3840×2160 (16:9)",
          "1080x1920": "Vertical - 1080 × 1920 (9:16)",
          "1080x1080": "Quadrado — 1080 × 1080 (1:1)",
          "1080x1350": "Retrato — 1080 × 1350 (4:5)"
        },
        "parts_one": "Sua parte {{count}} mantém as mesmas notas e toca na nova velocidade. O clipe se estende pela primeira batida. Os clipes de imagem e áudio permanecem onde estão.",
        "parts_other": "Suas partes {{count}} mantêm as mesmas notas e tocam na nova velocidade. Os clipes se estendem em torno do primeiro tempo. Os clipes de imagem e áudio permanecem onde estão.",
        "clips_one": "clipe",
        "clips_other": "clipes",
        "midiNote_one": "Sua parte {{count}} mantém as mesmas notas e toca na nova velocidade – o clipe se estende em torno da primeira batida. Os clipes de imagem e áudio permanecem onde estão.",
        "midiNote_other": "Suas partes {{count}} mantêm as mesmas notas e tocam na nova velocidade – os clipes se estendem em torno da primeira batida. Os clipes de imagem e áudio permanecem onde estão.",
        "canvasHelp": "Aplica-se à visualização e ao vídeo exportado. Os clipes existentes mantêm sua própria resolução de origem e são dimensionados para caber na tela.",
        "parts_many": "Suas partes {{count}} mantêm as mesmas notas e tocam na nova velocidade. Os clipes se estendem em torno do primeiro tempo. Os clipes de imagem e áudio permanecem onde estão.",
        "clips_many": "clipes",
        "midiNote_many": "Suas partes {{count}} mantêm as mesmas notas e tocam na nova velocidade – os clipes se estendem em torno da primeira batida. Os clipes de imagem e áudio permanecem onde estão."
      },
      "adaptFormat": {
        "trackUnavailable": "Rastreie um assunto primeiro para usar “Seguir objeto selecionado”.",
        "smartUnavailable": "A reformulação inteligente precisa de uma faixa de assunto atual ou enquadramento de autoria para cada clipe visual. Use Center até que esses sinais existam.",
        "title": "Adaptar formato",
        "createPlural_one": "Criar adaptação",
        "createPlural_other": "Crie adaptações",
        "createSingular": "Criar adaptação",
        "original": "Originais",
        "targetFormats": "Formatos de destino",
        "strategy": "Estratégia",
        "center": "Centro",
        "smartReframe": "Reestruturação inteligente",
        "followObject": "Seguir objeto selecionado",
        "reframeSubject": "Reestruturar o assunto",
        "safeMargin": "Margem segura",
        "note": "Novas sequências compartilham a mídia de origem. A edição original não é redimensionada ou alterada.",
        "createPlural_many": "Crie adaptações"
      },
      "history": {
        "saveTypes": {
          "manual": "Manuais",
          "autosave": "Automático",
          "restore": "Restaurar"
        },
        "restoreVersionLabel": "Restaurar versão {{version}}",
        "deleteVersionLabel": "Excluir versão {{version}}",
        "restore": "Restaurar",
        "delete": "Excluir",
        "saveAction": "salvar uma versão",
        "restoreAction": "restaurar essa versão",
        "deleteAction": "exclua essa versão",
        "saving": "Salvando…",
        "saveVersion": "Salvar versão",
        "title": "História",
        "loading": "Carregando versões",
        "loadError": "Não foi possível carregar versões",
        "loadErrorSummary": "As versões da linha do tempo não foram carregadas",
        "emptyTitle": "Ainda não há versões",
        "emptyDescription": "Salve uma versão para capturar a sequência à qual você pode voltar.",
        "saveDialogTitle": "Salvar uma versão",
        "nameLabel": "Nome (opcional)",
        "snapshotHelp": "Captura a sequência como está agora.",
        "restoreQuestion": "Restaurar?",
        "restoreVersionQuestion": "Restaurar v{{version}}?",
        "restoreDescription": "Isso substitui as trilhas, clipes e marcadores atuais por aquele instantâneo.",
        "restoreHelp": "Um instantâneo do estado atual é salvo primeiro, para que você possa desfazer a restauração desta lista.",
        "deleteQuestion": "Excluir?",
        "deleteVersionQuestion": "Excluir v{{version}}?",
        "deleteWarning": "Esta ação não pode ser desfeita."
      },
      "tools": {
        "select": "Selecione",
        "cut": "Cortar",
        "ripple": {
          "label": "Edição de ondulação",
          "description": "Arraste uma borda. Os clipes posteriores seguem para que nenhuma lacuna seja aberta"
        },
        "rippleDescription": "Cortes e exclusões fecham a lacuna",
        "dropMode": "Modo de queda",
        "overwrite": "Substituir",
        "overwriteDescription": "Uma gota substitui o que cobre",
        "insert": "Inserir",
        "insertDescription": "Uma gota empurra os clipes posteriores para a direita (ou Ctrl+arrastar em qualquer modo)",
        "overlap": "Sobreposição",
        "overlapDescription": "Um drop stack e cross-fades",
        "snap": "Snap",
        "snapDescription": "Segure Alt enquanto arrasta para ignorar",
        "bars": "Barras",
        "barsDescription": "A régua conta compassos e batidas, não segundos",
        "gridDivision": "Divisão de grade",
        "linked": "Vinculado",
        "linkedDescription": "O vídeo e seu áudio se movem juntos",
        "follow": "Siga",
        "followDescription": "As faixas rolam para manter o indicador de reprodução visível durante a reprodução",
        "trackSelect": {
          "label": "Seleção de trilha",
          "description": "Clique para selecionar todos os clipes a partir daí. Shift: apenas essa faixa"
        },
        "trackSelectBackward": {
          "label": "Faixa selecionada para trás",
          "description": "Clique para selecionar todos os clipes até lá. Shift: apenas essa faixa"
        },
        "roll": {
          "label": "Edição contínua",
          "description": "Arraste um corte. O clipe mostra o que este ganha"
        },
        "rateStretch": {
          "label": "Taxa de alongamento",
          "description": "Arraste uma borda. A velocidade do clipe muda para preencher a nova duração"
        },
        "slip": {
          "label": "Deslizamento",
          "description": "Arraste um clipe para alterar qual parte de sua origem é reproduzida"
        },
        "slide": {
          "label": "Deslizar",
          "description": "Arraste um clipe ao longo de sua trilha. Os clipes em ambos os lados são cortados a seguir"
        },
        "hand": {
          "label": "Mão",
          "description": "Arraste para rolar a linha do tempo"
        },
        "zoom": {
          "label": "Zoom",
          "description": "Clique para ampliar nesse ponto. Alt-clique diminui o zoom"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "Voltar",
      "cancel": "Cancelar",
      "delete": "Excluir",
      "save": "Salvar",
      "search": "Pesquisar"
    },
    "preview": {
      "autoQuality": "Automático ({{quality}})",
      "exitFullscreen": "Sair da tela cheia",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "Completo",
      "fullscreen": "Tela cheia",
      "half": "Metade",
      "goToStart": "Vá para começar",
      "goToEnd": "Ir para o fim",
      "loop": "Ciclo",
      "loopOnDescription": "Loop ativado: a reprodução repete a faixa de entrada para saída",
      "loopPlayback": "Reprodução em loop",
      "mute": "Mudo",
      "nextClipBoundary": "Limite do próximo clipe",
      "pause": "Pausa",
      "play": "Jogar",
      "previewArea": "Área de visualização",
      "previewQuality": "Qualidade de visualização",
      "previousClipBoundary": "Limite do clipe anterior",
      "quarter": "Trimestre",
      "scrubTimeline": "Linha do tempo de limpeza",
      "showMatte": "Mostrar fosco",
      "showSubjectMatte": "Mostrar o assunto do clipe selecionado em vez do quadro",
      "stepBackOneFrame": "Retroceda um quadro",
      "stepForwardOneFrame": "Avance um quadro",
      "stop": "Pare",
      "stopAndReturnToStart": "Pare e volte para começar",
      "transport": "Transporte",
      "unmute": "Ativar som",
      "volume": "Volume",
      "framesPerSecond_many": "{{count}} fps"
    },
    "trackHeader": {
      "clickToRename": "Clique para renomear",
      "deleteTrack": "Excluir faixa",
      "deleteTrackQuestion": "Excluir faixa?",
      "dragToReorder": "Arraste para reordenar a faixa",
      "duplicateTrack": "Faixa duplicada",
      "editInstrument": "Editar instrumento",
      "effectsChainEmpty": "Cadeia de efeitos (vazia)",
      "effectsChain_one": "Cadeia de efeitos (efeito {{count}})",
      "effectsChain_other": "Cadeia de efeitos (efeitos {{count}})",
      "hideEffectsChain": "Ocultar cadeia de efeitos",
      "hideTrack": "Ocultar trilha",
      "insertTrackAbove": "Insira a faixa {{type}} acima",
      "insertTrackBelow": "Insira a faixa {{type}} abaixo",
      "instrumentFor": "Instrumento para {{name}}",
      "presetFor": "Predefinição para {{name}}",
      "lockTrack": "Bloquear faixa",
      "moveToFolder": "Mover para {{name}}",
      "mute": "Mudo",
      "newFolderWithTrack": "Nova pasta com esta faixa",
      "notTargetedDescription": "Não direcionado: as edições no playhead e a colagem ignoram esta faixa. Clique para segmentar.",
      "removeFromFolder": "Remover da pasta",
      "rename": "Renomear",
      "reorderTrack": "Reordenar {{name}}",
      "resizeTrackHeight": "Redimensionar a altura da trilha",
      "showEffectsChain": "Mostrar cadeia de efeitos",
      "showTrack": "Mostrar trilha",
      "solo": "Sozinho",
      "syncLockOffDescription": "Bloqueio de sincronização desativado: ondulações em outras faixas deixam esta no lugar. Clique para ligar.",
      "syncLockOnDescription": "Bloqueio de sincronização ativado: ondulações em outras faixas movem esta. Clique para desligar.",
      "targetTrack": "Destino {{type}} faixa {{index}}",
      "targetedDescription": "Direcionado: edições no playhead, edições de origem e colagem usam esta faixa. Clique para desmarcar.",
      "trackAndClipsDeleted": "A faixa \"{{name}}\" e todos os seus clipes são excluídos.",
      "trackName": "Nome da faixa: {{name}}",
      "trackTypeIndex": "{{type}} faixa {{index}}",
      "turnSyncLockOff": "Desativar o bloqueio de sincronização",
      "turnSyncLockOn": "Ativar bloqueio de sincronização",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "Desbloqueie a faixa \"{{name}}\" e seus clipes para excluí-la",
      "unlockTrack": "Desbloquear faixa",
      "unmute": "Ativar som",
      "unsolo": "Dessolo",
      "effectsChain_many": "Cadeia de efeitos (efeitos {{count}})"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "Decodificação…",
      "decodeFailed": "Falha na decodificação: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} amostras",
      "maxFrames_one": "Máximo quadro {{count}}",
      "maxFrames_other": "Máximo de quadros {{count}}",
      "close": "Fechar",
      "drawTab": "Desenhar",
      "importAudio": "Importar áudio",
      "name": "Nome",
      "readOnlyHint": "Somente leitura (fábrica). Duplicar para editar.",
      "drawHint": "Arraste para desenhar o quadro selecionado. O PDV se transforma em frames durante o jogo.",
      "seed": "Semente",
      "sine": "Seno",
      "saw": "Vi",
      "square": "Quadrado",
      "triangle": "Triângulo",
      "pen": "Caneta",
      "smooth": "Suave",
      "snap": "Snap",
      "clear": "Limpar",
      "updateTable": "Atualizar tabela",
      "createTable": "Criar tabela",
      "file": "Arquivo",
      "singleCycle": "Ciclo único",
      "autoDetect": "Detecção automática",
      "fixedLength": "Comprimento fixo",
      "cycle": "Ciclo",
      "samplesPerFrame": "amostras/quadro",
      "loadAudioToBegin": "Carregue um arquivo de áudio para começar",
      "audioModeHelp": "Ciclo único: clipe inteiro = 1 quadro. Detecção automática: estimativa de pitch, fatia por ciclo. Comprimento fixo: corte cada N amostras. Até {{count}} quadros.",
      "loadFrames": "Carregar quadros →",
      "previousPreset": "Predefinição anterior",
      "presetName": "Nome predefinido",
      "preset": "Predefinido",
      "custom": "Personalizado",
      "factory": "Fábrica",
      "user": "Usuário",
      "unsavedChanges": "Alterações não salvas",
      "nextPreset": "Próxima predefinição",
      "browse": "Navegar",
      "save": "Salvar",
      "scope": "Escopo",
      "spectrum": "Espectro",
      "midi": "MIDI",
      "voices_one": "Voz",
      "voices_other": "Vozes",
      "eqLabel": "Equalizador paramétrico de quatro bandas",
      "fourBand": "4 banda",
      "bypass": "Ignorar",
      "autoEqTitle": "Auto-EQ: combine o espectro com uma referência",
      "selectEqBand": "Selecione a banda EQ",
      "selectEqBandNumber": "Selecione a banda EQ {{count}}",
      "eqResponseLabel": "Resposta de equalização. Arraste os nós para definir a frequência e o ganho.",
      "eqCorrectionTitle": "Correção que corresponderia exatamente à referência",
      "bypassedSuffix": ", ignorado",
      "eqBandDetails": "Banda de equalização {{count}}, {{frequency}}, {{gain}}, Q {{q}}{{state}}",
      "eqBandInstructions": "Banda {{count}}: arraste frequência / ganho · role Q · Shift para fino · clique duas vezes para redefinir",
      "enableEqBand": "Habilitar banda EQ {{count}}",
      "bandNumber": "Banda {{count}}",
      "lowShelf": "Prateleira baixa",
      "bell": "Sino",
      "highShelf": "Prateleira alta",
      "resetSelectedBand": "Redefinir banda selecionada",
      "reset": "Redefinir",
      "maxFrames_many": "Máximo de quadros {{count}}",
      "voices_many": "Vozes"
    },
    "progressionBrowser": {
      "label": "Navegador de progressão de acordes",
      "title": "Progressões de acordes",
      "inKey": "em {{key}}",
      "keyLabel": "Chave",
      "searchLabel": "Pesquisar progressões de acordes",
      "searchPlaceholder": "Pesquise humor, números ou acordes",
      "random": "Aleatório",
      "done": "Concluído",
      "familyLabel": "Família de progressão",
      "all": "Todos",
      "listLabel": "Progressões de acordes",
      "barCount_one": "Barra {{count}}",
      "barCount_other": "{{count}} barras",
      "chordCount_one": "Acorde {{count}}",
      "chordCount_other": "{{count}} acordes",
      "noMatches": "Nenhuma correspondência de progressão.",
      "footer": "Clique para carregar · ↑ ↓ percorrer a lista · Carregando substitui {{target}} · Enter / Esc fecha",
      "barCount_many": "{{count}} barras",
      "chordCount_many": "{{count}} acordes"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "SELECIONADO",
      "root": "RAIZ",
      "type": "TIPO",
      "previousInversion": "Inversão anterior",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "Próxima inversão",
      "delete": "EXCLUIR",
      "inversion_many": "INV {{count}}"
    },
    "bassPatchBrowser": {
      "title": "Patches BL-1",
      "glyphLegend": "onda · filtro · ambiente · lfo",
      "timelineAuditionHint": "A linha do tempo reproduz o patch.",
      "shortAuditionHint": "Uma curta linha de baixo toca no select.",
      "keysAuditionHint": "Toque as teclas para ouvir os patches.",
      "wave": "Onda",
      "filter": "Filtro",
      "env": "ENV",
      "lfo": "LFO",
      "reso": "Reso",
      "sustain": "Sustentar",
      "lfoDepth": "Profundidade do LFO",
      "off": "desligado",
      "envelope": "A/D/R"
    },
    "kitMixPanel": {
      "label": "Kit de mixagem automática",
      "title": "MISTURA DE KIT",
      "listening": "OUVINDO {{percent}}%",
      "error": "ERRO {{before}} → {{after}} dB",
      "needsTwoPads": "PRECISA DE DOIS PADS DE SOM",
      "playThenLearn": "JOGUE O KIT, DEPOIS APRENDA",
      "reference": "Referência de mixagem de kit",
      "amountTitle": "Quanto do nível ajustado se move para uso",
      "amount": "Quantidade de mistura do kit",
      "stop": "PARAR",
      "relearn": "RAPRENDER",
      "learn": "APRENDA",
      "apply": "APLICAR",
      "undo": "DESFAZER",
      "spectrumLabel": "Espectro do kit em relação à referência",
      "padMovesLabel": "Movimentos de nível de pad",
      "kitEnergy": "{{percent}}% da energia do kit",
      "hold": "ESPERAR"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "MANTIDO",
        "audition": "AUDIÇÃO",
        "variant": "VARIANTE",
        "bKept": "B · MANTIDO"
      },
      "dialogLabel": "Navegador predefinido",
      "search": "Pesquisar",
      "searchPresets": "Predefinições de pesquisa",
      "role": "Função",
      "character": "Personagem",
      "collection": "Coleção",
      "favorites": "favoritos",
      "user": "usuário",
      "itemCount": "{{visible}} de {{total}}",
      "noMatches": "Nada corresponde a esses filtros. Limpe um chip para ver mais.",
      "removeFavorite": "Remover {{name}} dos favoritos",
      "addFavorite": "Adicione {{name}} aos favoritos",
      "untagged": "sem etiqueta",
      "keep": "MANTER",
      "revert": "REVERTER",
      "vary": "VARIAR",
      "phrase": "frase",
      "close": "FECHAR",
      "trackDeviceStarting": "O dispositivo de rastreamento está iniciando.",
      "auditionPhraseOnSelect": "Uma frase curta é reproduzida na seleção.",
      "playKeysToHear": "Toque as teclas para ouvir predefinições.",
      "wave": "Onda",
      "filter": "Filtro",
      "off": "desligado",
      "resonance": "Reso",
      "sustain": "Sustentar",
      "lfoDepth": "Profundidade do LFO"
    },
    "wavetable": {
      "library": "BIBLIOTECA",
      "tableCount_one": "{{count}} TABELA",
      "tableCount_other": "{{count}} TABELAS",
      "new": "NOVO",
      "searchTables": "tabelas de pesquisa",
      "factory": "FÁBRICA",
      "user": "USUÁRIO",
      "duplicate": "duplicar",
      "rename": "renomear",
      "delete": "excluir",
      "tableCount_many": "{{count}} TABELAS"
    },
    "reverb": {
      "return": "{{source}} RETORNO",
      "liveTail": "CAUDA AO VIVO",
      "stereoLevel": "NÍVEL ESTÉREO",
      "history": "3 HISTÓRIA",
      "stereoCorrelationStatus": "Correlação estéreo {{status}}",
      "unavailableInSilence": "indisponível em silêncio",
      "visualDescription": "{{source}} {{state}}. Retorno à esquerda {{left}}, retorno à direita {{right}}. Correlação estéreo {{correlation}}.",
      "active": "ativo",
      "off": "desligado",
      "bypassed": "ignorado",
      "visualStereoReverb": "Reverberação estéreo visual{{context}}",
      "contextSuffix": ", {{context}}",
      "title": "REVERB",
      "padSend": "ENVIO DE PAD",
      "sendOff": "ENVIAR",
      "stereo": "ESTÉREO",
      "bypass": "Ignorar",
      "stereoReverbTail": "Cauda de reverberação estéreo",
      "leftReturn": "RETORNO",
      "rightReturn": "R RETORNO",
      "stereoCorrelation": "Correlação estéreo",
      "correlationTooltip": "Correlação L/R úmida: +1 é mono, 0 é descorrelacionado, −1 é polaridade oposta",
      "correlation": "CORRELAÇÃO",
      "sharedBusNote": "RETORNO DE ÔNIBUS COMPARTILHADO · OS CONTROLES APLICAM-SE A ESTE PAD"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "Hora atual",
      "editAria": "{{label}}. Clique para digitar uma hora ou um deslocamento",
      "editTitle": "Clique para digitar um timecode ou +/- frames para mover"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "Ações de controle",
      "setModulationSource": "Definir fonte de modulação",
      "routePolarity": "Polaridade da rota",
      "bipolar": "bipolar",
      "remove": "Remover {{route}}"
    },
    "deviceTabs": {
      "pages": "{{device}} páginas",
      "edit": "EDITAR",
      "fx": "CADEIA FX",
      "lab": "LABORATÓRIO",
      "padFx": "PAD FX",
      "groupFx": "GRUPO FX"
    },
    "knob": {
      "control": "Controle {{label}}"
    },
    "modSourceChip": {
      "dragToControl": "Arraste {{source}} para um controle"
    },
    "powerButton": {
      "power": "Poder"
    },
    "stepper": {
      "previous": "Anterior",
      "next": "Próximo"
    },
    "vSlider": {
      "wavetablePosition": "Posição da tabela ondulada",
      "position": "PDV"
    },
    "dynamics": {
      "low": "BAIXO",
      "mid": "MEADO",
      "high": "ALTO",
      "active": "ativo",
      "bypassed": "ignorado",
      "ottAria": "OTT {{state}}. Ganho úmido baixo, médio e alto: {{gains}} dB.",
      "compressorAria": "Compressor {{state}}. Entrada {{input}}, saída {{output}} dBFS. Redução de ganho {{reduction}} dB.",
      "audioActivity": "{{kind}} atividade de áudio",
      "input": "DENTRO",
      "output": "FORA",
      "auto": "AUTOMÁTICO",
      "autoCompensation": "Compensação de nível automática medida",
      "gainReduction": "Redução de ganho antes da compensação automática"
    },
    "autoComp": {
      "listening": "OUVINDO {{percent}}%",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "MUITO SILENCIOSO PARA ESTE ESTILO",
      "playThenLearn": "JOGUE E APRENDA",
      "style": "Estilo de compensação automática",
      "depthHelp": "Dimensiona a redução de ganho do estilo",
      "depth": "Profundidade de compensação automática",
      "histogram": "Histograma de nível de entrada, limite {{threshold}} dB",
      "stop": "PARAR",
      "relearn": "RAPRENDER",
      "learn": "APRENDA",
      "apply": "APLICAR",
      "undo": "DESFAZER",
      "styles": {
        "glue": "COLA",
        "glueHint": "Coesão suave do ônibus, passagem de transientes",
        "punch": "SOCO",
        "punchHint": "O ataque lento deixa o golpe passar, recuperação rápida",
        "level": "NÍVEL",
        "levelHint": "Equilibre uma parte que oscila entre alto e baixo",
        "peaks": "PICOS",
        "peaksHint": "Pegue apenas os hits mais altos",
        "squash": "ABÓBORA",
        "squashHint": "Bombeamento denso e óbvio"
      }
    },
    "autoEq": {
      "noSignalTap": "SEM TOQUE DE SINAL",
      "listening": "OUVINDO {{percent}}%",
      "moves": "{{change}} dB DE MOVIMENTOS",
      "playThenLearn": "JOGUE E APRENDA",
      "reference": "Referência de equalização automática",
      "amountHelp": "Quanto da diferença medida deve ser corrigida",
      "amount": "Quantidade de equalização automática",
      "stop": "PARAR",
      "relearn": "RAPRENDER",
      "learn": "APRENDA",
      "apply": "APLICAR",
      "undo": "DESFAZER",
      "references": {
        "mix": "MISTURAR · MODERNO",
        "mixHint": "Taco balanceado/inclinação mestre eletrônica",
        "warm": "MISTURAR · QUENTE",
        "warmHint": "Topo mais escuro, graves mais cheios",
        "bright": "MISTURAR · BRILHANTE",
        "brightHint": "Presença avançada e ar",
        "dub": "MIX · DUB",
        "dubHint": "Sub profundo, top macio e escuro",
        "pink": "PLANO · ROSA",
        "pinkHint": "Energia igual por oitava",
        "drums": "PARTE · TAMBORES",
        "drumsHint": "Peso de chute, médios apertados, topo aberto",
        "bass": "PARTE · BAIXO",
        "bassHint": "Low end sólido, top pequeno",
        "lead": "PARTE · LIDERAR",
        "leadHint": "Foco médio, livre de graves",
        "pad": "PARTE · ALMOFADA",
        "padHint": "Macio e largo, grave afinado"
      }
    },
    "chorus": {
      "title": "Refrão",
      "stereo": "ESTÉREO",
      "dry": "SECO",
      "bypass": "Ignorar",
      "active": "ativo",
      "bypassed": "ignorado",
      "aria": "Refrão {{state}}. Visualização da modulação em dois segundos, não um medidor ao vivo. Taxa {{rate}} Hz. Atraso esquerdo 12 mais ou menos {{left}} milissegundos; atraso à direita 17 mais ou menos {{right}} milissegundos. Misture {{mix}} por cento.",
      "modulation": "MODULAÇÃO",
      "delay": "ATRASO"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "ativo",
      "bright": "brilhante",
      "bypass": "Ignorar",
      "bypassed": "ignorado",
      "dark": "escuro",
      "neutral": "neutro",
      "remove": "remover"
    },
    "drive": {
      "ariaLabel": "Dirigir",
      "chartAriaLabel": "{{type}} saturação {{state}}, quantidade {{amount}} por cento, mistura {{mix}} por cento. Tom {{tone}}. Curva de transferência e resposta de tom molhado.",
      "hardClipping": "Recorte rígido",
      "saturation": "4× SATURAÇÃO",
      "saturationType": "Tipo de saturação",
      "smoothClipping": "Recorte suave e suave",
      "tapeSaturation": "Saturação estilo fita arredondada",
      "transferMix": "TRANSFERÊNCIA / MISTURA",
      "wetTone": "TOM MOLHADO"
    },
    "dynamics": {
      "autoCompTitle": "Auto-comp: aprenda o nível de entrada e configure o compressor",
      "autoGainFootnote": "GANHO AUTO · GR ANTES DE AUTO · ~3 s HISTÓRICO",
      "compressorAriaLabel": "Compressor",
      "input": "DENTRO",
      "keyedFootnote": "CHAVEADO · SEM GANHO AUTOMÁTICO · GR DA CHAVE",
      "levelGain": "NÍVEL / ± GANHO",
      "ottAriaLabel": "Dinâmica multibanda OTT",
      "ottFootnote": "120 Hz / 2,5 kHz · GANHO MOLHADO ANTES DE AUTO · ±24 dB VIEW",
      "output": "FORA",
      "sidechainOffline": "SOMENTE SQ-4 - SEM CHAVE AQUI",
      "sidechain": "CADEIA LATERAL",
      "sidechainSource": "Fonte de cadeia lateral do compressor",
      "softKnee": "JOELHO MACIO",
      "threeBand": "3 BANDA"
    },
    "envelope": {
      "pages": "{{title}} páginas"
    },
    "filter": {
      "controls": "Controles de filtro",
      "power": "{{filter}} poder",
      "title": "FILTROS"
    },
    "keyboard": {
      "legato": "legato",
      "legatoTitle": "LEGATO: uma mudança de nota mono mantém os envelopes funcionando; off os reativa",
      "monoMode": "modo mono",
      "octaveDown": "oitava abaixo",
      "octaveUp": "oitava acima"
    },
    "lab": {
      "ariaLabel": "Efeitos de laboratório",
      "chartAriaLabel": "Imagem do parâmetro {{name}}, não um medidor ao vivo",
      "tagline": {
        "crush": "DECIMADOR DE BIT + TAXA, RELÓGIO JITTERADO",
        "reso": "QUATRO PENTES ANEL EM UM ACORDE",
        "shift": "MUDANÇA DE FREQUÊNCIA, ESPIRALIZAÇÃO DE 1/16 ECOS",
        "spray": "NUVEM DE GRÃOS COLOCADOS, DISPERSOS + INVERSOS",
        "glitch": "REPETIÇÃO DE BEAT SINCRONIZADA COM TEMPO COM TAPE DRIFT"
      }
    },
    "lfo": {
      "show": "mostrar LFO {{number}}",
      "slot": "Slot LFO {{slot}}"
    },
    "matrix": {
      "addRoute": "ADICIONAR ROTA",
      "empty": "Ainda não há rotas de modulação.",
      "macros": "Macros",
      "polarityTitle": "UNI empurra para um lado, BI balança para os dois lados",
      "removeRoute": "Remover rota {{route}}",
      "routeAmount": "Valor da rota {{route}}",
      "routeAuxSource": "Rota {{route}} fonte auxiliar",
      "routeDestination": "Rota {{route}} destino",
      "routePolarity": "Polaridade da rota {{route}}",
      "routeSource": "Fonte da rota {{route}}",
      "routes": "Rotas de modulação",
      "sources": "Fontes de modulação",
      "title": "MATRIZ DE MODOS"
    },
    "osc": {
      "editWavetable": "editar wavetable",
      "importDrawWavetable": "importar / desenhar wavetable"
    },
    "echo": {
      "beatDivision": "Divisão de batida de eco",
      "chartAriaDelayLabel": "{{effect}} {{state}}. Hora {{time}}. Retorno à esquerda {{left}}, retorno à direita {{right}}.",
      "chartAriaTapeLabel": "{{effect}} {{state}}. Hora {{time}}. Retorno à esquerda {{left}}, retorno à direita {{right}}. Desvio de fita {{drift}}.",
      "delay": "Atraso",
      "driftTitle": "Modulação real de atraso de uau e vibração",
      "drift": "DERIVA",
      "history": "~3s HISTÓRIA",
      "levelDrift": "NÍVEL / DERIVA",
      "liveReturn": "RETORNO AO VIVO",
      "pingPongReturn": "RETORNO DO PINGUE-PONG",
      "returnAndDrift": "Retorno e desvio de eco de fita estéreo",
      "routing": "Roteamento de eco",
      "pingPong": "PINGUE-PONG",
      "stereo": "ESTÉREO",
      "stereoTapeEcho": "Eco de fita estéreo",
      "sync": "SINCRONIZAR",
      "syncedTimeTitle": "O tempo segue a divisão de batida selecionada",
      "tapeEcho": "Eco de fita",
      "time": "TEMPO",
      "visualizerAriaLabel": "Visualizador {{name}}"
    },
    "wavetable": {
      "frames": "Molduras",
      "deleteFrame": "Excluir quadro",
      "addFrame": "Adicionar moldura"
    },
    "limiter": {
      "ariaLabel": "Limitador",
      "caption": "Teto {{ceiling}} dB",
      "displayAria": "Limitador: pico de entrada {{input}} dB, pico de saída {{output}} dB, redução de ganho {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "ÁUDIO",
      "browse": "NAVEGAR",
      "off": "DESLIGADO",
      "output": "SAÍDA",
      "save": "SALVAR",
      "scope": "ESCOPO",
      "unsavedChanges": "alterações não salvas"
    },
    "knob": {
      "control": "Controle {{label}}"
    },
    "stepper": {
      "next": "Próximo",
      "previous": "Anterior"
    },
    "slider": {
      "wavetablePosition": "Posição da tabela ondulada"
    },
    "filter": {
      "power": "Poder de filtro",
      "title": "FILTRO"
    },
    "modulation": {
      "destination": "Mod destino {{route}}",
      "envDecay": "MOD ENV DEZ {{value}}",
      "routeHint": "ROTEIE UMA FONTE PARA QUALQUER PAD PARAM",
      "source": "Fonte do mod {{route}}",
      "title": "Modo"
    },
    "pads": {
      "hint": "CLIQUE PARA OUVIR · CLIQUE DUPLO NO NOME PARA RENOMEAR",
      "rename": "Renomear bloco {{number}}",
      "selectedOutput": "Saída do pad selecionado",
      "title": "ALMOFADAS"
    },
    "patch": {
      "label": "REMENDO",
      "name": "Nome do patch",
      "next": "Próximo patch",
      "padPatch": "REMENDO DE ALMOFADA",
      "previous": "Patch anterior",
      "selection": "Seleção de patches"
    },
    "kit": {
      "label": "KIT",
      "name": "Nome do kit",
      "next": "Próximo conjunto",
      "previous": "Kit anterior",
      "selection": "Seleção de kits"
    },
    "fx": {
      "delay": "ATRASO",
      "group": "GRUPO FX",
      "groupChannelStrip": "Faixa de canal do grupo de bateria DR-1",
      "groupChannelStripTitle": "FAIXA DE CANAL DE GRUPO DE TAMBOR",
      "pad": "PAD FX",
      "padInsert": "INSERÇÃO PAD FX",
      "pingPong": "PINGUE-PONG",
      "postMix": "PÓS MIX",
      "power": "{{label}} poder",
      "scope": "Escopo FX",
      "selectedPadEffects": "Efeitos de pad selecionados DR-1",
      "useGroupToLearn": "USE GROUP FX PARA APRENDER"
    },
    "bass": {
      "voiceMode": "MONO · ÚLTIMA NOTA\nOS SLIDES PASSAM PELOS ENVS"
    },
    "keys": {
      "key": "Chave {{number}}",
      "playingHint": "LEGATO = SLIDE · SHIFT = ACENTO",
      "startHint": "JOGUE UMA CHAVE PARA INICIAR O DISPOSITIVO",
      "title": "CHAVES"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "Adicionar faixa",
      "track": "Rastrear",
      "newTrackFolder": "Nova pasta de faixas",
      "types": {
        "video": "Vídeo",
        "audio": "Áudio",
        "overlay": "Sobreposição",
        "subtitle": "Legenda",
        "midi": "MIDI",
        "chord": "Faixa de acordes"
      }
    },
    "rangeMenu": {
      "cut": "Cortar seção",
      "copy": "Copiar seção",
      "paste": "Colar seção no cursor de reprodução",
      "delete": "Excluir seção",
      "insertSilence": "Inserir silêncio",
      "duplicate": "Duplicar seção",
      "clear": "Limpar intervalo",
      "overlay": "Intervalo selecionado em todas as faixas",
      "splitAtEdges": "Dividir clipes nas bordas do intervalo",
      "setLocators": "Definir pontos de entrada e saída para o intervalo"
    },
    "clipMenu": {
      "insertSilence": "Inserir silêncio antes da seleção",
      "deleteSection": "Excluir seção em todas as faixas",
      "duplicateSection": "Duplicar seção em todas as faixas",
      "splitAtPlayhead": "Dividir no playhead",
      "editNotes": "Editar notas",
      "editVideo": "Editar vídeo…",
      "duplicate": "Duplicar",
      "splitKeepNotes": "Dividir e continuar notas que cruzam",
      "repeat": "Repetir…",
      "repeatTitle": "Repetir clipe",
      "repeatConfirm": "Repetir",
      "renameConfirm": "Renomear",
      "copies": "Cópias",
      "rename": "Renomear…",
      "renameTitle": "Renomear clipe",
      "name": "Nome",
      "color": "Cor…",
      "colorTitle": "Cor do clipe",
      "noColor": "Sem cor",
      "removeTransition": "Remover transição",
      "crossFadeIn": "Fade cruzado",
      "removeFades": "Remover fades",
      "fadeInOut": "Aparecer e desaparecer gradualmente",
      "detectBeats": "Detectar batidas",
      "regenerateClip": "Regenerar como novo clipe",
      "unlock": "Desbloquear",
      "lock": "Bloquear",
      "enable": "Habilitar",
      "disable": "Desativar",
      "replaceClip": "Substitua o clipe…",
      "sendToWorkflow": "Enviar para fluxo de trabalho…",
      "sendClipsToWorkflow_one": "Enviar clipe {{count}} para o fluxo de trabalho…",
      "sendClipsToWorkflow_other": "Envie clipes {{count}} para o fluxo de trabalho…",
      "openNodeEditor": "Abrir no editor de nós",
      "unlink": "Desvincular",
      "delete": "Excluir",
      "sendClipsToWorkflow_many": "Envie clipes {{count}} para o fluxo de trabalho…"
    },
    "fadeShapes": {
      "fadeIn": "Forma desbotada",
      "fadeOut": "Forma desbotada",
      "labels": {
        "linear": "linear",
        "sCurve": "Curva S",
        "plus3dB": "+3dB",
        "minus3dB": "-3dB"
      },
      "hints": {
        "linear": "Uma rampa reta em nível.",
        "sCurve": "Aliviado em ambas as extremidades, direto no meio.",
        "plus3dB": "Mais alto no meio – mantém o nível durante um fade cruzado.",
        "minus3dB": "Mais silencioso no meio – a parte suave do fade dura mais."
      }
    },
    "script": {
      "add": "Adicionar script",
      "remove": "Remover script"
    },
    "controls": {
      "timelineView": "Visualização da linha do tempo",
      "timelineZoom": "Zoom na linha do tempo",
      "zoomOut": "Diminuir linha do tempo",
      "horizontalZoom": "Zoom horizontal",
      "zoomIn": "Ampliar linha do tempo",
      "zoomToFit": "Zoom para ajustar",
      "trackHeight": "Altura da pista",
      "decreaseTrackHeight": "Diminuir a altura da pista",
      "verticalZoom": "Zoom vertical",
      "increaseTrackHeight": "Aumentar a altura da pista"
    },
    "folder": {
      "expand": "Expanda a pasta {{name}}",
      "collapse": "Recolher pasta {{name}}",
      "name": "Nome da pasta: {{name}}",
      "renameHint": "Clique duas vezes para renomear a pasta",
      "trackCount_one": "{{count}} faixa",
      "trackCount_other": "{{count}} faixas",
      "options": "Opções de pasta para {{name}}",
      "rename": "Renomear pasta",
      "ungroup": "Desagrupar faixas",
      "trackCount_many": "{{count}} faixas"
    },
    "vst": {
      "desktopOnly": "Os instrumentos VST são reproduzidos no aplicativo de desktop NodeTool. No navegador esta faixa é silenciosa.",
      "checking": "Procurando pelo host VST",
      "hostMissing": "O host VST não está instalado.",
      "plugin": "Instrumento VST",
      "choose": "Escolha um plug-in",
      "missingPlugin": "{{name}} (não instalado aqui)",
      "scanning": "Verificando pastas de plug-ins",
      "none": "Nenhum instrumento VST3 foi encontrado nas pastas de plug-ins padrão.",
      "openWindow": "Abrir janela do plug-in",
      "closeWindow": "Fechar janela do plug-in",
      "rescan": "Digitalizar novamente",
      "hint": "As alterações de som feitas na janela do plug-in são salvas na linha do tempo. Os clipes são renderizados por meio do plug-in quando são reproduzidos."
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "Quadro-chave em {{time}}",
      "dragToMove": "Arraste para mover este quadro-chave"
    },
    "playhead": {
      "label": "Indicador de reprodução"
    },
    "scrollbar": {
      "horizontal": "Rolar a linha do tempo horizontalmente"
    },
    "ruler": {
      "marker": "Marcador",
      "markerSeekHint": "{{label}} — clique para buscar",
      "markerAt": "{{label}} em {{time}}",
      "deleteMarker": "Excluir marcador {{label}}",
      "barsHint": "Régua de barras – clique ou arraste para definir o playhead",
      "timeHint": "Régua de tempo — clique ou arraste para definir o indicador de reprodução",
      "rangeStart": "Início do intervalo",
      "rangeEnd": "Fim do intervalo"
    },
    "clip": {
      "fallbackName": "Clipe {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(desativado)",
      "fadeIn": "Desvanecimento em {{seconds}} segundos",
      "fadeOut": "Fade out {{seconds}} segundos",
      "transitionLength": "Duração da transição",
      "openEntranceAnimation": "Controles de animação de entrada aberta",
      "openExitAnimation": "Abra os controles de animação de saída",
      "openLoopAnimation": "Loop aberto e controles de animação de ênfase",
      "loopHandle": "Arraste para repetir o clipe em loop",
      "trimStart": "Início do clipe de corte",
      "trimEnd": "Aparar o final do clipe",
      "locked": "Clipe bloqueado"
    },
    "trackLane": {
      "locked": "Esta faixa está bloqueada.",
      "singleAsset": "Solte um ativo de cada vez em uma pista.",
      "unsupportedMedia": "Não é possível importar \"{{name}}\": tipo de mídia não suportado.",
      "audio": "um áudio",
      "videoOrOverlay": "um vídeo ou sobreposição",
      "incompatibleMedia": "Não é possível colocar o ativo {{mediaType}} nesta trilha {{trackType}} — use a trilha {{expected}}.",
      "textClipName": "Texto",
      "textClipContent": "Texto",
      "label": "Faixa: {{name}}"
    },
    "tracks": {
      "region": "Região de trilhas",
      "undo": "Desfazer ({{shortcut}})",
      "undoLabel": "Desfazer",
      "redo": "Refazer ({{shortcut}})",
      "redoLabel": "Refazer",
      "generate": "Gerar",
      "keyboardShortcuts": "Atalhos de teclado (?)",
      "resizeHeaders": "Redimensionar cabeçalhos de trilha",
      "title": "Faixas",
      "count": "{{count}} faixas"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "Transformar",
      "reset": "Redefinir",
      "rotate180": "Girar 180°",
      "rotate90CW": "Girar 90° no sentido horário",
      "rotate90CCW": "Girar 90° no sentido anti-horário",
      "flipHorizontal": "Virar horizontalmente",
      "flipVertical": "Virar verticalmente"
    },
    "reframeFocus": {
      "focusPoint": "Reenquadrar o ponto de foco"
    },
    "tracking": {
      "selectSubject": "Selecione o assunto do rastreamento",
      "trackedSubject": "Assunto rastreado",
      "instructions": "Arraste um assunto. Enter cria uma caixa. As teclas de seta movem-no. As teclas Alt e seta redimensionam-no. Shift usa etapas maiores. Excluir limpa. Escape interrompe a seleção."
    },
    "transformGizmo": {
      "handlesLabel": "Alças de transformação: as teclas de seta movem o clipe (Shift para 10 px), o período é redefinido"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "Sintetizador de baixo BL-1"
    },
    "wt1": {
      "ariaLabel": "Sintetizador wavetable WT-1",
      "notPlaying": "Esta faixa não reproduz WT-1."
    },
    "wt1Body": {
      "pagesLabel": "Páginas WT-1",
      "tabs": {
        "edit": "EDITAR",
        "fx": "CADEIA FX",
        "lab": "LABORATÓRIO"
      },
      "panels": {
        "oscA": "OSC-A",
        "oscB": "OSCB",
        "ampEnv": "AMBIENTE DE AMP",
        "modEnv": "MOD ENV"
      }
    },
    "fxDevice": {
      "ariaLabel": "Dispositivo {{name}}"
    },
    "fxControls": {
      "power": "{{label}} poder",
      "previous": "Anterior",
      "next": "Próximo"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "Faixa de acordes {{track}}: clique em um local vazio para adicionar um acorde",
        "chordAriaLabel": "Acorde {{chord}}",
        "empty": "CLIQUE PARA ADICIONAR UM ACORDE · OU CARREGAR UMA PROGRESSÃO",
        "progression": "PROGRESSÃO",
        "snap": "Snap de acorde",
        "bar": "BAR",
        "beat": "BATIDA",
        "target": "OS ACORDES NAS BARRAS VISÍVEIS"
      },
      "scaleStrip": {
        "title": "ESCALA",
        "modeLabel": "Modo de escala",
        "modes": {
          "off": "DESLIGADO",
          "key": "CHAVE",
          "chords": "Acordes"
        },
        "keyField": "CHAVE",
        "keyAriaLabel": "Chave de escala",
        "homeField": "CASA",
        "scaleField": "ESCALA",
        "typeAriaLabel": "Tipo de escala",
        "autoOption": "AUTOMÁTICO",
        "keyHint": "NOTAS ESCRITAS SNAP NA REPRODUÇÃO",
        "chordsHint": "CADA ACORDE DEFINE A ESCALA · LACUNAS USE HOME"
      },
      "chordRows": {
        "showNumerals": "Mostrar como algarismos romanos",
        "preview": "Pré-visualizar",
        "tabHint": "Tab: próximo acorde, Shift+Tab: anterior",
        "signature": "Compasso",
        "chord": "Acorde",
        "menu": "Ações de acordes",
        "applyProgression": "Aplicar progressão...",
        "detect": "Detectar acordes da seleção",
        "transpose": "Transpor acordes...",
        "clear": "Limpar acordes",
        "empty": "Ainda não há acordes. Peça uma progressão ao assistente ou escolha uma.",
        "selectClip": "Selecione primeiro um clipe MIDI ou de áudio.",
        "noTimeline": "Nenhuma linha do tempo está aberta.",
        "pickerMode": "Tipo de acorde",
        "triads": "Tríades",
        "sevenths": "Acordes de sétima",
        "symbol": "Símbolo do acorde",
        "semitones": "Semitons",
        "transposeApply": "Transpor",
        "target": "A FAIXA DE ACORDES"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "ENV",
      "note": "FILTRO ANÚNCIO · AMP ADSR",
      "filter": "FILTRO",
      "accent": "ACENTO",
      "amp": "AMP"
    },
    "filter": {
      "title": "FILTRO",
      "responseLabel": "LFO + ENV → CORTE"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "SUB",
      "shape": "FORMA",
      "octave": "OUTUBRO"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "AMBIENTE DE AMP",
        "note": "AHD · ONE-SHOT"
      },
      "devicePages": "Páginas DR-1",
      "tabs": {
        "edit": "EDITAR",
        "padFx": "PAD FX",
        "groupFx": "GRUPO FX"
      },
      "noise": {
        "title": "RUÍDO/ANEL"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "ALMOFADA"
      },
      "pitchEnv": {
        "title": "AMBIENTE DO PASSO"
      },
      "position": "PDV",
      "sample": {
        "title": "AMOSTRA"
      },
      "fx": {
        "allPads": "TODOS OS 16 ALMOFADAS"
      },
      "kitBrowser": {
        "title": "Kits DR-1",
        "glyphLegend": "chute · caixa · chapéu · toms",
        "audioOff": "Inicie o áudio da linha do tempo para ouvir os kits.",
        "timelinePlaying": "A linha do tempo reproduz o kit.",
        "auditionPlaying": "Um groove de um compasso é reproduzido na seleção.",
        "playPads": "Toque os pads para ouvir os kits.",
        "kick": "CHUTE",
        "snare": "LAÇO",
        "hat": "CHAPÉU",
        "toms": "TOM",
        "kickDecay": "Decadência de chute",
        "snareDecay": "Decadência da caixa",
        "hatDecay": "Decadência do chapéu",
        "tempo": "Tempo"
      },
      "padPatchBrowser": {
        "title": "Patches de pad DR-1",
        "glyphLegend": "tom · amplificador · filtro · fonte",
        "audioOff": "Inicie o áudio da linha do tempo para ouvir os patches.",
        "timelinePlaying": "A linha do tempo reproduz o pad.",
        "auditionPlaying": "Três batidas do pad selecionado são reproduzidas na seleção.",
        "playPad": "Toque o pad para ouvir os patches.",
        "pitch": "PASSO",
        "amp": "AMP",
        "filter": "FILTRO",
        "source": "FONTE",
        "pitchEnv": "Ambiente de argumento de venda",
        "ampDecay": "Decadência do amplificador",
        "oscSample": "Osc/amostra",
        "noiseRing": "Ruído / toque",
        "off": "desligado"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "Arraste a mídia da Biblioteca para cá ou adicione uma faixa para começar."
    },
    "preview": {
      "failureSummary": "Falha na visualização da linha do tempo",
      "retry": "Tentar visualizar novamente",
      "automaticRecoveryFailed": "A recuperação automática falhou. Sua linha do tempo permanece inalterada.",
      "restarting": "Reiniciando a visualização…",
      "videoFailure": "A visualização do vídeo parou de decodificar. Verifique se o vídeo de origem está disponível e reproduzível.",
      "mediaFailure": "Não foi possível carregar a mídia de visualização. Verifique sua conexão e o ativo de origem.",
      "rendererFailure": "O renderizador de visualização parou de funcionar. Tente visualizar novamente ou recarregue esta guia.",
      "stale": "obsoleto",
      "bakeUnplayable": "assar impossível de jogar – 3D ao vivo",
      "generating": "gerando…",
      "renderingUnavailable": "Renderização de visualização indisponível",
      "noMediaAt": "Nenhuma mídia em {{seconds}}s"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "EDITAR",
        "fxChain": "CADEIA FX"
      },
      "pages": "{{device}} páginas",
      "controls": {
        "noise": "Ruído"
      },
      "wavetableEditor": {
        "title": "TABELA DE ONDAS → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ CORTE · BAR-BLOQUEADO",
        "accentSlide": "ACENTO · SLIDE",
        "accentHint": "VELOCIDADE ≥ ACC VEL = ACENTO · OVERLAP = SLIDE"
      },
      "effects": {
        "drive": "Dirigir",
        "chorus": "Refrão"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "Predefinições WT-1"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "Adicionar texto",
      "addMidiClip": "Adicionar clipe MIDI",
      "addGeneratedClipHere": "Adicione o clipe gerado aqui…",
      "closeGap": "Fechar lacuna",
      "addBlockoutSet": "Adicionar cenário de blockout",
      "addBlockoutSetFailed": "Não foi possível adicionar o cenário de blockout: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "Transforme com fluxo de trabalho…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "Misturador",
      "clips": "Clipes desta faixa"
    },
    "params": {
      "volume": "Volume",
      "pan": "Panela",
      "opacity": "Opacidade",
      "scale": "Escala",
      "positionX": "Posição X",
      "positionY": "Posição Y",
      "rotation": "Rotação",
      "brightness": "Brilho",
      "contrast": "Contraste",
      "saturation": "Saturação",
      "hue": "Matiz",
      "blur": "Desfoque"
    },
    "showLanes": "Mostrar faixas de automação",
    "hideLanes": "Ocultar faixas de automação",
    "addLane": "Automatizar um parâmetro",
    "turnOff": "Desligue a pista",
    "turnOn": "Ativar faixa",
    "removeLane": "Remover pista",
    "missingTarget": "Dispositivo removido",
    "laneLabel": "Faixa de automação: {{name}}",
    "deletePoint": "Excluir ponto",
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
      "extendUp": "Estender seleção para cima",
      "extendDown": "Estender seleção para baixo"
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
      "moreOptions": "Opções de visualização",
      "stepFrameHint": "←/→ quadro a quadro",
      "volume": "Volume"
    },
    "toolbar": {
      "moreTools": "Mais ferramentas",
      "view": "Visualizar",
      "barsRuler": "Régua de compassos",
      "trackHeight": "Altura da faixa"
    },
    "trackHeader": {
      "moreActions": "Ações da faixa",
      "targetTrack": "Faixa de destino",
      "syncLock": "Bloqueio de sincronização",
      "effectsChain": "Cadeia de efeitos",
      "automation": "Automação"
    }
  }
};
