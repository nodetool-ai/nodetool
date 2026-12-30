export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "Modelo 3D",
      errors: {
        captureNotReady: "A viewport 3D ainda não está pronta para captura.",
        loadUnsupported:
          "Falha ao carregar o modelo 3D. Somente arquivos .glb e .gltf são suportados.",
        readModel: "O modelo não pôde ser lido.",
        chooseModelFile:
          "Escolha um arquivo {{formats}} para adicionar à cena.",
        notModelFile: "{{name}} não é um modelo {{formats}}.",
        exportModel: "O modelo não pôde ser exportado.",
        exportContext: "O modelo 3D não pôde ser exportado do editor 3D.",
        loadContext: "O modelo 3D não pôde ser carregado no editor 3D.",
        saveContext: "O modelo 3D não pôde ser salvo no editor 3D.",
        importFailed: "Falha na importação: {{error}}",
        exportFailed: "Falha na exportação: {{error}}",
        saveFailed: "Falha ao salvar: {{error}}",
        openTitle: "Este modelo não pôde ser aberto"
      },
      actions: {
        show: "Mostrar",
        hide: "Esconder",
        rename: "Renomear",
        showAll: "Mostrar tudo",
        add: "Adicionar",
        addTooltip: "Adicione um objeto no centro da visualização",
        importModel: "Modelo de importação…",
        importModelFile: "Importar arquivo de modelo",
        duplicate: "Duplicar",
        delete: "Excluir",
        shortcuts: "Atalhos de teclado",
        hideAiRender: "Ocultar renderização de IA",
        renderAi: "Renderize esta visualização com IA",
        hideAssistant: "Ocultar assistente",
        showAssistant: "Mostrar assistente",
        export: "Exportar",
        exportTooltip: "Baixe a cena ou objeto selecionado como um arquivo",
        exportSelectionAs: "Seleção como {{format}}",
        exportSceneAs: "Cena como {{format}}",
        saveChanges: "Salvar alterações",
        noUnsavedChanges: "Nenhuma alteração não salva",
        save: "Salvar",
        close: "Fechar editor",
        duplicateSelected: "Duplicar o objeto selecionado",
        deleteSelected: "Exclua o objeto selecionado",
        keepEditing: "Continue editando",
        reload: "Recarregar",
        undo: "Desfazer",
        undoNamed: "Desfazer {{label}}",
        redo: "Refazer",
        redoNamed: "Refazer {{label}}",
        renderBlender: "Renderizar com Blender",
        hideBlenderRender: "Ocultar renderização do Blender",
        render: "Renderizar"
      },
      tools: {
        move: "Mover",
        rotate: "Girar",
        scale: "Escala"
      },
      space: {
        world: "Mundo",
        local: "locais",
        worldTooltip: "Espaço mundial: o aparelho segue os eixos da cena",
        localTooltip: "Espaço local: o aparelho segue o objeto",
        ariaLabel: "Espaço de transformação: {{space}}"
      },
      snap: {
        on: "ligado",
        off: "desligado",
        toggle: "Alternar ajuste",
        tooltip:
          "Ajustando {{state}}: unidades {{translate}}, escala {{rotate}}°, escala {{scale}}. Segure Ctrl para inverter."
      },
      primitives: {
        box: "Caixa",
        sphere: "Esfera",
        plane: "Avião",
        cylinder: "Cilindro",
        cone: "Cone",
        torus: "Toro",
        directionalLight: "Luz direcional",
        pointLight: "Luz pontual",
        spotLight: "Foco de luz",
        empty: "Objeto vazio",
        figure: "Figura",
        camera: "Câmera"
      },
      loading: {
        saving: "Salvando…",
        importing: "Importando modelo…",
        exporting: "Exportando…",
        loading: "Carregando modelo…"
      },
      unsavedChanges: "Alterações não salvas",
      scene: {
        title: "Cena",
        objectCount_one: "Objeto {{formattedCount}}",
        objectCount_other: "{{formattedCount}} objetos",
        objectCount_many: "{{formattedCount}} objetos"
      },
      dropModel: "Solte um modelo para adicioná-lo à cena",
      externalChange:
        "Este modelo mudou fora do editor. Atualize para ver a alteração e perca as edições não salvas ou salve para substituí-la.",
      inspector: "Inspetor",
      resizeAiPanel: "Redimensionar painel de renderização AI",
      aiDescription:
        "Transforme a visualização atual em uma imagem finalizada com um modelo de edição de imagem",
      resizeAssistant: "Redimensionar assistente 3D",
      assistant: "Assistente",
      closeConfirm: {
        title: "Descartar alterações não salvas?",
        content:
          "Fechar o editor agora descartará as alterações feitas desde o último salvamento.",
        discard: "Descartar e fechar"
      },
      hints: {
        animationPreview:
          "Visualização da animação · o gizmo está oculto · pare para retornar à pose de repouso e edite",
        snapping:
          "Ajustando para {{amount}} · solte Ctrl para mover-se livremente",
        holdCtrlToSnap: "Segure Ctrl para encaixar",
        selected:
          "{{tool}} ({{space}}) · arraste o gizmo, segure Ctrl para encaixar · F para enquadrar · Ctrl+D para duplicar · Del para excluir",
        navigation:
          "Clique para selecionar · arraste para orbitar · arraste com o botão direito para deslocar · role para ampliar · pressione ? para atalhos"
      },
      history: {
        add: "Adicionar {{name}}",
        delete: "Excluir {{name}}",
        duplicate: "Duplicar {{name}}",
        import: "Importar {{name}}",
        parent: "Pai {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Redimensionar painel de renderização do Blender",
      blenderDescription: "Renderize a cena com o Blender em qualidade total",
      exportDialog: {
        title: "Exportar modelo 3D",
        what: "O que exportar",
        scene: "Cena inteira",
        selection: "Somente a seleção",
        format: "Formato",
        open: "Exportar…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Renomear {{name}}",
      hideObject: "Ocultar objeto",
      showObject: "Mostrar objeto",
      filterPlaceholder: "Filtrar objetos",
      filterLabel: "Filtrar objetos de cena",
      treeLabel: "Objetos de cena",
      emptyTitle: "A cena está vazia",
      emptyDescription: "Use Adicionar para criar um objeto.",
      noMatches: "Nenhum objeto corresponde a “{{query}}”",
      actions: {
        rename: "Renomear",
        duplicate: "Duplicar",
        focus: "Foco na janela de visualização",
        show: "Mostrar",
        hide: "Esconder",
        moveToRoot: "Mover para a raiz da cena",
        delete: "Excluir"
      }
    },
    aiRender: {
      maxReferences: "Use até referências de estilo {{count}}.",
      errors: {
        upload: "A imagem não pôde ser carregada.",
        notImage: "{{name}} não é uma imagem.",
        capture: "A janela de visualização não pôde ser capturada.",
        render: "A renderização falhou.",
        context: "Falha na renderização de IA da visualização do editor 3D"
      },
      dropReference: "Solte uma imagem como referência de estilo",
      emptyTitle: "Ainda não há renderizações",
      emptyDescription:
        "Enquadre a foto na viewport e depois renderize-a com um modelo de imagem.",
      renderAlt: "Renderização de IA: {{caption}}",
      viewCaption: "{{pass}} visualização",
      referenceCount_one: "Referência de estilo {{formattedCount}}",
      referenceCount_other: "Referências de estilo {{formattedCount}}",
      promptPlaceholder:
        "Descreva a imagem finalizada, por ex. um quarto iluminado pela lua com iluminação suave",
      promptLabel: "Solicitação de renderização",
      model: "Modelo",
      selectModel: "Selecione um modelo de imagem",
      sendModel: "Envie o modelo",
      passView: "{{pass}} visualização",
      passes: {
        shaded: {
          label: "Sombreado",
          hint: "A janela de visualização como você a vê, com suas cores e luzes"
        },
        depth: {
          label: "Profundidade",
          hint: "Distância apenas da câmera, então o modelo inventa cada superfície"
        },
        normal: {
          label: "Normais",
          hint: "Somente direção da superfície, então o modelo mantém formas e inventa materiais"
        }
      },
      references: "Referências de estilo",
      uploadReference: "Carregar uma imagem de referência de estilo",
      referenceHint:
        "Solte uma imagem aqui ou use uma renderização abaixo para dar uma olhada nas fotos.",
      referenceAlt: "Referência de estilo {{name}}",
      removeReference: "Remover referência",
      removeReferenceNamed: "Remover referência de estilo {{name}}",
      render: "Renderizar esta visualização",
      rendering: "Renderizando esta visualização…",
      useRenderReference: "Use esta renderização como referência de estilo",
      modelRequired: "Escolha um modelo de imagem que possa editar imagens.",
      earlierRenders: "Renderizações anteriores",
      showRender: "Mostrar renderização: {{caption}}",
      failed: "Falha",
      shot: {
        title: "Tiro",
        frame: "Quadro",
        aspectViewport: "Janela de visualização inteira",
        lens: "Lente",
        lensFree: "Grátis",
        lensFreeHint: "Lente gratuita, a visão do próprio editor",
        lensMm: "{{mm}} milímetros",
        views: {
          front: "Frente",
          right: "Lado",
          top: "Superior"
        },
        frameAll: "Enquadrar tudo",
        save: "Salvar foto",
        savedName: "Tiro {{index}}",
        restore: "Vá para {{name}}"
      },
      referenceCount_many: "Referências de estilo {{formattedCount}}"
    },
    blenderRender: {
      emptyTitle: "Nenhuma renderização do Blender ainda",
      emptyDescription:
        "Configure a cena e as configurações de renderização e, em seguida, renderize a cena com o Blender.",
      rendering: "O Blender está renderizando a cena…",
      cancel: "Cancelar renderização",
      renderAlt: "Renderização do Blender: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} amostras",
      sections: {
        render: "Renderizar",
        output: "Saída",
        camera: "Câmera",
        lighting: "Iluminação",
        advanced: "Avançado"
      },
      fields: {
        engine: "Motor",
        samples: "Amostras",
        denoise: "Denoise",
        width: "Largura",
        height: "Altura",
        resolutionPercentage: "Escala %",
        transparent: "Fundo transparente",
        backgroundColor: "Plano de fundo",
        azimuth: "Azimute",
        elevation: "Elevação",
        fov: "Campo de visão",
        zoom: "Zoom",
        lighting: "Predefinido",
        lightIntensity: "Intensidade",
        timeout: "Tempo limite(s)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Ciclos"
      },
      engineHints: {
        eevee: "Qualidade rápida e em tempo real",
        cycles: "Caminho traçado, mais lento e mais realista"
      },
      cameras: {
        view: "Esta visão",
        scene: "Câmera de cena",
        orbit: "Órbita"
      },
      cameraHints: {
        view: "Renderize a partir da câmera da janela de visualização como você a vê agora",
        scene: "Renderização da primeira câmera na cena",
        orbit: "Enquadre toda a cena do ângulo definido abaixo"
      },
      lighting: {
        studio: "Estúdio",
        soft: "Suave",
        flat: "Plano"
      },
      lightingHint:
        "O Blender usa o preset somente quando a cena não possui luzes próprias.",
      matchView: "Aspecto de visualização da correspondência",
      formatHint:
        "As renderizações são salvas como imagens PNG em seus ativos.",
      render: "Renderizar com Blender",
      requirement:
        "Precisa do Blender 5.2 ou mais recente na máquina que executa o NodeTool.",
      earlierRenders: "Renderizações anteriores",
      showRender: "Mostrar renderização: {{caption}}",
      failed: "Falha",
      errors: {
        export: "A cena não pôde ser exportada.",
        render: "A renderização do Blender falhou.",
        context: "A renderização do Blender da cena do editor 3D falhou"
      }
    },
    properties: {
      change: "Alterar {{label}}",
      reset: "Redefinir {{label}}",
      toggle: "Alternar {{label}}",
      emptyTitle: "Nada selecionado",
      emptyDescription:
        "Clique em um objeto na viewport ou na lista de cenas para inspecioná-lo.",
      editGeometry: "Editar geometria",
      name: "Nome",
      rename: "Renomear",
      transform: "Transformar",
      position: "Posição",
      rotation: "Rotação",
      scale: "Escala",
      light: "Luz",
      color: "Cor",
      intensity: "Intensidade",
      range: "Alcance",
      decay: "Decadência",
      angle: "Ângulo",
      penumbra: "Penumbra",
      figure: "Figura",
      figureBody: "Corpo",
      figureBodies: {
        male: "Homem",
        female: "Mulher",
        child: "Criança"
      },
      figurePose: "Pose",
      figurePoses: {
        stand: "Em pé",
        sit: "Sentado",
        walk: "Andando",
        run: "Correndo",
        lie: "Deitado"
      },
      figureHeight: "Altura",
      figureLabel: "Rótulo",
      figureEntity: "ID da entidade do elenco",
      camera: "Câmera",
      cameraFov: "Campo de visão",
      cameraAspect: "Proporção",
      cameraNear: "Perto",
      cameraFar: "Longe",
      geometry: "Geometria",
      material: "Materiais",
      slot: "Slot",
      materialSlot: "Slot de material",
      rendering: "Renderização",
      visible: "Visível",
      castShadow: "Sombra lançada",
      receiveShadow: "Receber sombra",
      frustumCull: "Abate de Frustum",
      renderOrder: "Ordem de renderização",
      opacity: "Opacidade",
      alphaTest: "Teste alfa",
      side: "Lado",
      sideOptions: {
        front: "Frente",
        back: "Voltar",
        double: "Duplo"
      },
      materialNumbers: {
        metalness: "Metalidade",
        roughness: "Rugosidade",
        emissiveIntensity: "Emissão",
        ior: "IOR",
        reflectivity: "Reflexividade",
        specularIntensity: "Especular",
        clearcoat: "Verniz",
        clearcoatRoughness: "Rugosidade do verniz",
        sheen: "brilho",
        sheenRoughness: "Rugosidade de brilho",
        transmission: "Transmissão",
        thickness: "Espessura",
        iridescence: "Iridescência",
        iridescenceIOR: "Iridescência IOR",
        dispersion: "Dispersão"
      },
      materialColors: {
        color: "Cor básica",
        emissive: "Emissivo",
        sheenColor: "Cor brilhante",
        specularColor: "Especular",
        attenuationColor: "Cor de atenuação"
      },
      materialFlags: {
        transparent: "Transparente",
        wireframe: "Estrutura de arame",
        flatShading: "Sombreamento plano",
        vertexColors: "Cores do vértice",
        depthTest: "Teste de profundidade",
        depthWrite: "Gravação em profundidade"
      },
      geometryParams: {
        width: "Largura",
        height: "Altura",
        depth: "Profundidade",
        widthSegments: "Segmentos de largura",
        heightSegments: "Segmentos de altura",
        depthSegments: "Segmentos de profundidade",
        radius: "Raio",
        phiStart: "Phi começo",
        phiLength: "Comprimento Phi",
        thetaStart: "Início teta",
        thetaLength: "Comprimento teta",
        radiusTop: "Raio superior",
        radiusBottom: "Raio inferior",
        radialSegments: "Segmentos radiais",
        tubularSegments: "Segmentos tubulares",
        tube: "Tubo",
        arc: "Arco"
      }
    }
  },
  common: {
    cancel: "Cancelar"
  },
  transformWithWorkflow: {
    open: "Transforme com fluxo de trabalho…",
    sceneName: "Cena 3D"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "O ativo não está carregado.",
      saved: "Salvo {{name}}.",
      model: "Modelo 3D",
      asset: "Ativo 3D"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Visualização da animação",
      pause: "Pausar animação",
      play: "Reproduzir animação",
      stop: "Pare e volte para a postura de descanso",
      clip: "Clipe",
      clipNumber_one: "Clipe {{count}}",
      clipNumber_other: "Clipe {{count}}",
      defaultName: "Animação",
      time: "Tempo de animação",
      duration: "{{current}} / {{duration}} s",
      clipNumber_many: "Clipe {{count}}"
    },
    contextMenu: {
      duplicate: "Duplicar",
      frameSelection: "Seleção de quadro",
      hide: "Esconder",
      delete: "Excluir"
    },
    lightGizmo: {
      select: "Selecione {{name}}"
    },
    shortcuts: {
      title: "Atalhos do editor 3D",
      groups: {
        General: "Geral",
        Transform: "Transformar",
        Selection: "Seleção",
        View: "Ver"
      },
      actions: {
        undo: "Desfazer",
        redo: "Refazer",
        save: "Salvar",
        showShortcuts: "Atalhos de teclado",
        translate: "Ferramenta Mover",
        rotate: "Ferramenta Girar",
        scale: "Ferramenta de escala",
        toggleSpace: "Alternar espaço local/mundial",
        toggleSnap: "Alternar ajuste (segure Ctrl para inverter)",
        duplicate: "Duplicar",
        delete: "Excluir",
        deselect: "Desmarcar",
        hide: "Ocultar/mostrar selecionado",
        unhideAll: "Mostrar tudo",
        focusSelection: "Seleção de quadro",
        frameAll: "Enquadrar tudo",
        viewFront: "Vista frontal",
        viewBack: "Vista traseira",
        viewRight: "Visão direita",
        viewLeft: "Vista esquerda",
        viewTop: "Vista superior",
        viewBottom: "Vista inferior",
        toggleGrid: "Alternar grade",
        toggleWireframe: "Alternar sobreposição de wireframe"
      },
      orbitPanZoom: "Órbita / panorâmica / zoom",
      orbitPanZoomHint: "Arrastar esquerda/direita, roda",
      scrubValue: "Esfregue um valor",
      scrubValueHint: "Arraste o rótulo X / Y / Z"
    },
    statusBar: {
      noSelection: "Nenhuma seleção",
      sceneStatistics: "Estatísticas de cena",
      stats:
        "Objetos {{objects}} · Malhas {{meshes}} · Luzes {{lights}} · Verts {{vertices}} · Tris {{triangles}}"
    },
    viewport: {
      front: "Frente",
      back: "Voltar",
      right: "Certo",
      left: "Esquerda",
      top: "Superior",
      bottom: "Inferior",
      view: "Câmera",
      cameraViews: "Visualizações da câmera",
      frameAll: "Enquadrar tudo",
      frameAllObjects: "Enquadrar todos os objetos",
      frameSelection: "Seleção de quadro",
      grid: "Grade",
      wireframeOverlay: "Sobreposição de wireframe",
      lightIcons: "Ícones claros"
    }
  }
};
