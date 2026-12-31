export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "modelo 3d",
      errors: {
        captureNotReady:
          "La ventana gráfica 3D aún no está lista para capturarse.",
        loadUnsupported:
          "No se pudo cargar el modelo 3D. Sólo se admiten archivos .glb y .gltf.",
        readModel: "El modelo no se pudo leer.",
        chooseModelFile:
          "Elija un archivo {{formats}} para agregarlo a la escena.",
        notModelFile: "{{name}} no es un modelo {{formats}}.",
        exportModel: "El modelo no se pudo exportar.",
        exportContext: "El modelo 3D no se pudo exportar desde el editor 3D.",
        loadContext: "El modelo 3D no se pudo cargar en el editor 3D.",
        saveContext: "El modelo 3D no se pudo guardar desde el editor 3D.",
        importFailed: "Error de importación: {{error}}",
        exportFailed: "Error al exportar: {{error}}",
        saveFailed: "Error al guardar: {{error}}",
        openTitle: "Este modelo no se pudo abrir."
      },
      actions: {
        show: "Mostrar",
        hide: "Ocultar",
        rename: "Cambiar nombre",
        showAll: "Mostrar todo",
        add: "Añadir",
        addTooltip: "Agregar un objeto en el centro de la vista.",
        importModel: "Importar modelo…",
        importModelFile: "Importar archivo de modelo",
        duplicate: "Duplicar",
        delete: "Eliminar",
        shortcuts: "Atajos de teclado",
        hideAiRender: "Ocultar renderizado AI",
        renderAi: "Renderiza esta vista con IA",
        hideAssistant: "Ocultar asistente",
        showAssistant: "asistente de espectáculo",
        export: "Exportar",
        exportTooltip:
          "Descargue la escena u objeto seleccionado como un archivo",
        exportSelectionAs: "Selección como {{format}}",
        exportSceneAs: "Escena como {{format}}",
        saveChanges: "Guardar cambios",
        noUnsavedChanges: "No hay cambios sin guardar",
        save: "Guardar",
        close: "Cerrar editor",
        duplicateSelected: "Duplicar el objeto seleccionado",
        deleteSelected: "Eliminar el objeto seleccionado",
        keepEditing: "Sigue editando",
        reload: "recargar",
        undo: "Deshacer",
        undoNamed: "Deshacer {{label}}",
        redo: "Rehacer",
        redoNamed: "Rehacer {{label}}",
        renderBlender: "Renderizar con Blender",
        hideBlenderRender: "Ocultar renderizado de Blender",
        render: "Renderizar"
      },
      tools: {
        move: "Mover",
        rotate: "rotar",
        scale: "Escala"
      },
      space: {
        world: "mundo",
        local: "locales",
        worldTooltip:
          "Espacio mundial: el artilugio sigue los ejes de la escena.",
        localTooltip: "Espacio local: el artilugio sigue al objeto.",
        ariaLabel: "Transformar espacio: {{space}}"
      },
      snap: {
        on: "en",
        off: "apagado",
        toggle: "Alternar ajuste",
        tooltip:
          "Ajuste {{state}}: {{translate}} unidades, {{rotate}}°, {{scale}} escala. Mantenga presionada la tecla Ctrl para invertir."
      },
      primitives: {
        box: "Caja",
        sphere: "esfera",
        plane: "avión",
        cylinder: "Cilindro",
        cone: "cono",
        torus: "toro",
        directionalLight: "luz direccional",
        pointLight: "Punto de luz",
        spotLight: "foco de luz",
        empty: "Objeto vacío",
        figure: "Figura",
        camera: "Cámara"
      },
      loading: {
        saving: "Guardando…",
        importing: "Importando modelo…",
        exporting: "Exportando…",
        loading: "Cargando modelo…"
      },
      unsavedChanges: "Cambios no guardados",
      scene: {
        title: "Escena",
        objectCount_one: "{{formattedCount}} objeto",
        objectCount_other: "{{formattedCount}} objetos",
        objectCount_many: "{{formattedCount}} objetos"
      },
      dropModel: "Suelta un modelo para agregarlo a la escena.",
      externalChange:
        "Este modelo cambió fuera del editor. Vuelva a cargar para ver el cambio y perder las ediciones no guardadas, o guárdelas para reemplazarlas.",
      inspector: "inspectora",
      resizeAiPanel: "Cambiar el tamaño del panel de renderizado AI",
      aiDescription:
        "Convierta la vista actual en una imagen terminada con un modelo de edición de imágenes",
      resizeAssistant: "Cambiar tamaño del asistente 3D",
      assistant: "Asistente",
      closeConfirm: {
        title: "¿Descartar los cambios no guardados?",
        content:
          "Al cerrar el editor ahora se descartarán los cambios realizados desde la última vez que se guardó.",
        discard: "Descartar y cerrar"
      },
      hints: {
        animationPreview:
          "Vista previa de la animación · el artilugio está oculto · detenerse para volver a la pose del resto y editar",
        snapping:
          "Ajustando a {{amount}} · suelte Ctrl para moverse libremente",
        holdCtrlToSnap: "Mantenga presionada la tecla Ctrl para ajustar",
        selected:
          "{{tool}} ({{space}}) · arrastre el artilugio, mantenga presionado Ctrl para ajustar · F para enmarcar · Ctrl+D para duplicar · Supr para eliminar",
        navigation:
          "Haga clic para seleccionar · arrastre a la órbita · arrastre con el botón derecho para desplazarse · desplácese para hacer zoom · presione ? para atajos"
      },
      history: {
        add: "Agregar {{name}}",
        delete: "Eliminar {{name}}",
        duplicate: "Duplicado {{name}}",
        import: "Importar {{name}}",
        parent: "Padre {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel:
        "Cambiar el tamaño del panel de renderizado de Blender",
      blenderDescription: "Renderiza la escena con Blender a máxima calidad",
      exportDialog: {
        title: "Exportar modelo 3D",
        what: "Qué exportar",
        scene: "Escena completa",
        selection: "Solo la selección",
        format: "Formato",
        open: "Exportar…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Cambiar nombre {{name}}",
      hideObject: "Ocultar objeto",
      showObject: "Mostrar objeto",
      filterPlaceholder: "Filtrar objetos",
      filterLabel: "Filtrar objetos de escena",
      treeLabel: "Objetos de escena",
      emptyTitle: "La escena está vacía.",
      emptyDescription: "Utilice Agregar para crear un objeto.",
      noMatches: 'Ningún objeto coincide con "{{query}}"',
      actions: {
        rename: "Cambiar nombre",
        duplicate: "Duplicar",
        focus: "Centrarse en la ventana gráfica",
        show: "Mostrar",
        hide: "Ocultar",
        moveToRoot: "Mover a la raíz de la escena",
        delete: "Eliminar"
      }
    },
    aiRender: {
      maxReferences: "Utilice hasta {{count}} referencias de estilo.",
      errors: {
        upload: "No se pudo cargar la imagen.",
        notImage: "{{name}} no es una imagen.",
        capture: "No se pudo capturar la ventana gráfica.",
        render: "El renderizado falló.",
        context: "Falló la representación AI de la vista del editor 3D"
      },
      dropReference: "Suelta una imagen como referencia de estilo.",
      emptyTitle: "Aún no hay renders",
      emptyDescription:
        "Encuadre la toma en la ventana gráfica y luego renderícela con un modelo de imagen.",
      renderAlt: "Representación AI: {{caption}}",
      viewCaption: "{{pass}} ver",
      referenceCount_one: "{{formattedCount}} referencia de estilo",
      referenceCount_other: "{{formattedCount}} referencias de estilo",
      promptPlaceholder:
        "Describe la imagen terminada, p.e. un dormitorio iluminado por la luna con una iluminación suave en el borde",
      promptLabel: "Procesamiento de renderizado",
      model: "modelo",
      selectModel: "Seleccione un modelo de imagen",
      sendModel: "enviar el modelo",
      passView: "{{pass}} ver",
      passes: {
        shaded: {
          label: "sombreado",
          hint: "El viewport tal como lo ves, con sus colores y luces."
        },
        depth: {
          label: "Profundidad",
          hint: "Solo distancia de la cámara, por lo que el modelo inventa cada superficie."
        },
        normal: {
          label: "Normales",
          hint: "Solo dirección de la superficie, por lo que el modelo mantiene formas e inventa materiales."
        }
      },
      references: "Referencias de estilo",
      uploadReference: "Sube una imagen de referencia de estilo",
      referenceHint:
        "Suelta una imagen aquí o usa un renderizado a continuación para ver las tomas.",
      referenceAlt: "Referencia de estilo {{name}}",
      removeReference: "Eliminar referencia",
      removeReferenceNamed: "Eliminar referencia de estilo {{name}}",
      render: "Renderizar esta vista",
      rendering: "Representando esta vista...",
      useRenderReference: "Utilice este render como referencia de estilo.",
      modelRequired: "Elija un modelo de imagen que pueda editar imágenes.",
      earlierRenders: "Representaciones anteriores",
      showRender: "Mostrar renderizado: {{caption}}",
      failed: "Fallido",
      shot: {
        title: "Disparo",
        frame: "marco",
        aspectViewport: "Ventana gráfica completa",
        lens: "Lente",
        lensFree: "Gratis",
        lensFreeHint: "Lente libre, la propia visión del editor",
        lensMm: "{{mm}} mm",
        views: {
          front: "Frente",
          right: "Lado",
          top: "Arriba"
        },
        frameAll: "enmarcar todo",
        save: "guardar tiro",
        savedName: "Disparo {{index}}",
        restore: "Ir a {{name}}"
      },
      referenceCount_many: "{{formattedCount}} referencias de estilo"
    },
    blenderRender: {
      emptyTitle: "Aún no hay renderizados en Blender",
      emptyDescription:
        "Configure la toma y los ajustes de renderizado, luego renderice la escena con Blender.",
      rendering: "Blender está renderizando la escena...",
      cancel: "Cancelar renderizado",
      renderAlt: "Renderizado de Blender: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} muestras",
      sections: {
        render: "renderizar",
        output: "Salida",
        camera: "cámara",
        lighting: "Iluminación",
        advanced: "Avanzado"
      },
      fields: {
        engine: "motor",
        samples: "Muestras",
        denoise: "eliminar ruido",
        width: "Ancho",
        height: "Altura",
        resolutionPercentage: "Escala %",
        transparent: "fondo transparente",
        backgroundColor: "Antecedentes",
        azimuth: "Azimut",
        elevation: "Elevación",
        fov: "Campo de visión",
        zoom: "Ampliar",
        lighting: "Preestablecido",
        lightIntensity: "intensidad",
        timeout: "Tiempos de espera"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Ciclos"
      },
      engineHints: {
        eevee: "Calidad rápida y en tiempo real",
        cycles: "Camino trazado, más lento y más realista"
      },
      cameras: {
        view: "Esta vista",
        scene: "cámara de escena",
        orbit: "órbita"
      },
      cameraHints: {
        view: "Renderice desde la cámara de la ventana gráfica como la ve ahora",
        scene: "Renderizar desde la primera cámara de la escena.",
        orbit:
          "Encuadre toda la escena desde el ángulo establecido a continuación."
      },
      lighting: {
        studio: "estudio",
        soft: "suave",
        flat: "Piso"
      },
      lightingHint:
        "Blender usa el ajuste preestablecido sólo cuando la escena no tiene luces propias.",
      matchView: "Aspecto de vista de coincidencia",
      formatHint:
        "Los renderizados se guardan como imágenes PNG en sus activos.",
      render: "Renderizar con Blender",
      requirement:
        "Necesita Blender 5.2 o posterior en la máquina que ejecuta NodeTool.",
      earlierRenders: "Representaciones anteriores",
      showRender: "Mostrar renderizado: {{caption}}",
      failed: "Fallido",
      errors: {
        export: "La escena no se pudo exportar.",
        render: "El renderizado de Blender falló.",
        context: "Falló el renderizado de Blender de la escena del editor 3D"
      }
    },
    properties: {
      change: "Cambiar {{label}}",
      reset: "Restablecer {{label}}",
      toggle: "Alternar {{label}}",
      emptyTitle: "Nada seleccionado",
      emptyDescription:
        "Haga clic en un objeto en la ventana gráfica o en la lista de escenas para inspeccionarlo.",
      editGeometry: "Editar geometría",
      name: "Nombre",
      rename: "Cambiar nombre",
      transform: "transformar",
      position: "Posición",
      rotation: "Rotación",
      scale: "Escala",
      light: "Luz",
      color: "Color",
      intensity: "intensidad",
      range: "Rango",
      decay: "decadencia",
      angle: "ángulo",
      penumbra: "penumbra",
      figure: "Figura",
      figureBody: "Cuerpo",
      figureBodies: {
        male: "Hombre",
        female: "Mujer",
        child: "Niño"
      },
      figurePose: "Pose",
      figurePoses: {
        stand: "De pie",
        sit: "Sentado",
        walk: "Caminando",
        run: "Corriendo",
        lie: "Tumbado"
      },
      figureHeight: "Altura",
      figureLabel: "Etiqueta",
      figureEntity: "ID de entidad del reparto",
      camera: "Cámara",
      cameraFov: "Campo de visión",
      cameraAspect: "Relación de aspecto",
      cameraNear: "Cerca",
      cameraFar: "Lejos",
      geometry: "Geometria",
      material: "Materiales",
      slot: "Ranura",
      materialSlot: "Ranura de material",
      rendering: "Representación",
      visible: "Visible",
      castShadow: "sombra proyectada",
      receiveShadow: "recibir sombra",
      frustumCull: "sacrificio de frutos",
      renderOrder: "Orden de renderizado",
      opacity: "Opacidad",
      alphaTest: "prueba alfa",
      side: "Lado",
      sideOptions: {
        front: "Frente",
        back: "Atrás",
        double: "doble"
      },
      materialNumbers: {
        metalness: "metalidad",
        roughness: "Rugosidad",
        emissiveIntensity: "Emisión",
        ior: "IOR",
        reflectivity: "Reflectividad",
        specularIntensity: "especular",
        clearcoat: "capa transparente",
        clearcoatRoughness: "Rugosidad de la capa transparente",
        sheen: "Brillo",
        sheenRoughness: "Brillo rugosidad",
        transmission: "Transmisión",
        thickness: "Espesor",
        iridescence: "iridiscencia",
        iridescenceIOR: "IOR iridiscente",
        dispersion: "dispersión"
      },
      materialColors: {
        color: "color base",
        emissive: "Emisivo",
        sheenColor: "color brillo",
        specularColor: "especular",
        attenuationColor: "Color de atenuación"
      },
      materialFlags: {
        transparent: "Transparente",
        wireframe: "estructura alámbrica",
        flatShading: "sombreado plano",
        vertexColors: "Colores de vértice",
        depthTest: "Prueba de profundidad",
        depthWrite: "Escritura profunda"
      },
      geometryParams: {
        width: "Ancho",
        height: "Altura",
        depth: "Profundidad",
        widthSegments: "Segmentos de ancho",
        heightSegments: "Segmentos de altura",
        depthSegments: "Segmentos de profundidad",
        radius: "Radio",
        phiStart: "inicio de phi",
        phiLength: "longitud phi",
        thetaStart: "comienzo theta",
        thetaLength: "longitud theta",
        radiusTop: "Radio superior",
        radiusBottom: "Radio inferior",
        radialSegments: "Segmentos radiales",
        tubularSegments: "segmentos tubulares",
        tube: "tubo",
        arc: "Arco"
      }
    }
  },
  common: {
    cancel: "Cancelar"
  },
  transformWithWorkflow: {
    open: "Transforme con el flujo de trabajo...",
    sceneName: "escena 3D"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "El activo no está cargado.",
      saved: "Guardado {{name}}.",
      model: "modelo 3D",
      asset: "activo 3D"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Vista previa de animación",
      pause: "Pausar animación",
      play: "Reproducir animación",
      stop: "Detente y vuelve a la postura de descanso.",
      clip: "Clip",
      clipNumber_one: "Clip {{count}}",
      clipNumber_other: "Clip {{count}}",
      defaultName: "Animación",
      time: "tiempo de animación",
      duration: "{{current}} / {{duration}} s",
      clipNumber_many: "Clip {{count}}"
    },
    contextMenu: {
      duplicate: "Duplicar",
      frameSelection: "Selección de marco",
      hide: "Ocultar",
      delete: "Eliminar"
    },
    lightGizmo: {
      select: "Seleccione {{name}}"
    },
    shortcuts: {
      title: "Atajos del editor 3D",
      groups: {
        General: "generales",
        Transform: "transformar",
        Selection: "Selección",
        View: "Ver"
      },
      actions: {
        undo: "Deshacer",
        redo: "Rehacer",
        save: "Guardar",
        showShortcuts: "Atajos de teclado",
        translate: "Mover herramienta",
        rotate: "Girar herramienta",
        scale: "herramienta de escala",
        toggleSpace: "Alternar espacio local/mundial",
        toggleSnap:
          "Alternar ajuste (mantenga presionada la tecla Ctrl para invertir)",
        duplicate: "Duplicar",
        delete: "Eliminar",
        deselect: "Deseleccionar",
        hide: "Ocultar/mostrar seleccionado",
        unhideAll: "Mostrar todo",
        focusSelection: "Selección de marco",
        frameAll: "enmarcar todo",
        viewFront: "Vista frontal",
        viewBack: "Vista trasera",
        viewRight: "Vista derecha",
        viewLeft: "Vista izquierda",
        viewTop: "Vista superior",
        viewBottom: "Vista inferior",
        toggleGrid: "Alternar cuadrícula",
        toggleWireframe: "Alternar superposición de estructura alámbrica"
      },
      orbitPanZoom: "Órbita/panorámica/zoom",
      orbitPanZoomHint: "Arrastre izquierda/derecha, rueda",
      scrubValue: "Limpiar un valor",
      scrubValueHint: "Arrastra la etiqueta X / Y / Z"
    },
    statusBar: {
      noSelection: "Sin selección",
      sceneStatistics: "Estadísticas de escena",
      stats:
        "Objetos {{objects}} · Mallas {{meshes}} · Luces {{lights}} · Verts {{vertices}} · Tris {{triangles}}"
    },
    viewport: {
      front: "Frente",
      back: "Atrás",
      right: "Derecha",
      left: "Izquierda",
      top: "Arriba",
      bottom: "Abajo",
      view: "Cámara",
      cameraViews: "Vistas de cámara",
      frameAll: "enmarcar todo",
      frameAllObjects: "Enmarcar todos los objetos",
      frameSelection: "Selección de marco",
      grid: "Cuadrícula",
      wireframeOverlay: "Superposición de estructura alámbrica",
      lightIcons: "Iconos de luz"
    }
  }
};
