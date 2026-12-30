export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "Modello 3D",
      errors: {
        captureNotReady: "La vista 3D non è ancora pronta per l'acquisizione.",
        loadUnsupported:
          "Impossibile caricare il modello 3D. Sono supportati solo i file .glb e .gltf.",
        readModel: "Non è stato possibile leggere il modello.",
        chooseModelFile: "Scegli un file {{formats}} da aggiungere alla scena.",
        notModelFile: "{{name}} non è un modello {{formats}}.",
        exportModel: "Non è stato possibile esportare il modello.",
        exportContext:
          "Non è stato possibile esportare il modello 3D dall'editor 3D.",
        loadContext:
          "Non è stato possibile caricare il modello 3D nell'editor 3D.",
        saveContext:
          "Non è stato possibile salvare il modello 3D dall'editor 3D.",
        importFailed: "Importazione non riuscita: {{error}}",
        exportFailed: "Esportazione non riuscita: {{error}}",
        saveFailed: "Salvataggio non riuscito: {{error}}",
        openTitle: "Impossibile aprire questo modello"
      },
      actions: {
        show: "Mostra",
        hide: "Nasconditi",
        rename: "Rinominare",
        showAll: "Mostra tutto",
        add: "Aggiungi",
        addTooltip: "Aggiungi un oggetto al centro della vista",
        importModel: "Importa modello…",
        importModelFile: "Importa il file del modello",
        duplicate: "Duplicato",
        delete: "Elimina",
        shortcuts: "Scorciatoie da tastiera",
        hideAiRender: "Nascondi il rendering AI",
        renderAi: "Renderizza questa vista con l'intelligenza artificiale",
        hideAssistant: "Nascondi assistente",
        showAssistant: "Mostra assistente",
        export: "Esportazione",
        exportTooltip: "Scarica la scena o l'oggetto selezionato come file",
        exportSelectionAs: "Selezione come {{format}}",
        exportSceneAs: "Scena come {{format}}",
        saveChanges: "Salva modifiche",
        noUnsavedChanges: "Nessuna modifica non salvata",
        save: "Salva",
        close: "Chiudi editore",
        duplicateSelected: "Duplica l'oggetto selezionato",
        deleteSelected: "Elimina l'oggetto selezionato",
        keepEditing: "Continua a modificare",
        reload: "Ricarica",
        undo: "Annulla",
        undoNamed: "Annulla {{label}}",
        redo: "Rifare",
        redoNamed: "Ripristina {{label}}",
        renderBlender: "Rendering con Blender",
        hideBlenderRender: "Nascondi il rendering di Blender",
        render: "Renderizza"
      },
      tools: {
        move: "Muoviti",
        rotate: "Ruota",
        scale: "Scala"
      },
      space: {
        world: "Mondo",
        local: "Locale",
        worldTooltip: "Spazio mondiale: il gizmo segue gli assi della scena",
        localTooltip: "Spazio locale: il gizmo segue l'oggetto",
        ariaLabel: "Trasforma lo spazio: {{space}}"
      },
      snap: {
        on: "su",
        off: "spento",
        toggle: "Attiva/disattiva lo snap",
        tooltip:
          "Snap {{state}}: unità {{translate}}, {{rotate}}°, scala {{scale}}. Tieni premuto Ctrl per invertire."
      },
      primitives: {
        box: "Scatola",
        sphere: "Sfera",
        plane: "Aereo",
        cylinder: "Cilindro",
        cone: "Cono",
        torus: "Toro",
        directionalLight: "Luce direzionale",
        pointLight: "Punto luce",
        spotLight: "Luce spot",
        empty: "Oggetto vuoto",
        figure: "Figura",
        camera: "Camera"
      },
      loading: {
        saving: "Salvataggio…",
        importing: "Importazione del modello…",
        exporting: "Esportazione…",
        loading: "Caricamento modello…"
      },
      unsavedChanges: "Modifiche non salvate",
      scene: {
        title: "Scena",
        objectCount_one: "Oggetto {{formattedCount}}",
        objectCount_other: "{{formattedCount}} oggetti",
        objectCount_many: "{{formattedCount}} oggetti"
      },
      dropModel: "Rilascia un modello per aggiungerlo alla scena",
      externalChange:
        "Questo modello è cambiato al di fuori dell'editor. Ricarica per vedere la modifica e perdere le modifiche non salvate oppure salva per sostituirla.",
      inspector: "Ispettore",
      resizeAiPanel: "Ridimensiona il pannello di rendering AI",
      aiDescription:
        "Trasforma la vista corrente in un'immagine finita con un modello di modifica delle immagini",
      resizeAssistant: "Assistente ridimensionamento 3D",
      assistant: "Assistente",
      closeConfirm: {
        title: "Eliminare le modifiche non salvate?",
        content:
          "Chiudendo l'editor ora verranno annullate le modifiche apportate dall'ultimo salvataggio.",
        discard: "Scartare e chiudere"
      },
      hints: {
        animationPreview:
          "Anteprima dell'animazione · il gizmo è nascosto · fermati per tornare alla posa del resto e modificare",
        snapping:
          "Agganciarsi a {{amount}} · rilasciare Ctrl per spostarsi liberamente",
        holdCtrlToSnap: "Tieni premuto Ctrl per scattare",
        selected:
          "{{tool}} ({{space}}) · trascina il gizmo, tieni premuto Ctrl per scattare · F per inquadrare · Ctrl+D per duplicare · Canc per eliminare",
        navigation:
          "Fare clic per selezionare · trascinare in orbita · trascinare con il tasto destro per eseguire la panoramica · scorrere per ingrandire · premere ? per le scorciatoie"
      },
      history: {
        add: "Aggiungi {{name}}",
        delete: "Elimina {{name}}",
        duplicate: "Duplicato {{name}}",
        import: "Importa {{name}}",
        parent: "Genitore {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Ridimensiona il pannello di rendering di Blender",
      blenderDescription:
        "Renderizza la scena con Blender alla massima qualità",
      exportDialog: {
        title: "Esporta modello 3D",
        what: "Cosa esportare",
        scene: "Intera scena",
        selection: "Solo selezione",
        format: "Formato",
        open: "Esporta…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Rinomina {{name}}",
      hideObject: "Nascondi oggetto",
      showObject: "Mostra oggetto",
      filterPlaceholder: "Filtra oggetti",
      filterLabel: "Filtra gli oggetti della scena",
      treeLabel: "Oggetti di scena",
      emptyTitle: "La scena è vuota",
      emptyDescription: "Utilizzare Aggiungi per creare un oggetto.",
      noMatches: 'Nessun oggetto corrisponde a "{{query}}"',
      actions: {
        rename: "Rinominare",
        duplicate: "Duplicato",
        focus: "Mettere a fuoco nel viewport",
        show: "Mostra",
        hide: "Nasconditi",
        moveToRoot: "Passa alla radice della scena",
        delete: "Elimina"
      }
    },
    aiRender: {
      maxReferences: "Utilizza fino a riferimenti di stile {{count}}.",
      errors: {
        upload: "Impossibile caricare l'immagine.",
        notImage: "{{name}} non è un'immagine.",
        capture: "Impossibile acquisire la finestra.",
        render: "Il rendering non è riuscito.",
        context: "Il rendering AI della vista dell'editor 3D non è riuscito"
      },
      dropReference: "Rilascia un'immagine come riferimento di stile",
      emptyTitle: "Nessun rendering ancora",
      emptyDescription:
        "Inquadra lo scatto nel viewport, quindi esegui il rendering con un modello di immagine.",
      renderAlt: "Rendering AI: {{caption}}",
      viewCaption: "{{pass}} vista",
      referenceCount_one: "Riferimento allo stile {{formattedCount}}",
      referenceCount_other: "{{formattedCount}} riferimenti allo stile",
      promptPlaceholder:
        "Descrivi l'immagine finita, ad es. una camera da letto illuminata dalla luna con luci soffuse",
      promptLabel: "Richiesta di rendering",
      model: "Modello",
      selectModel: "Seleziona un modello di immagine",
      sendModel: "Invia il modello",
      passView: "{{pass}} vista",
      passes: {
        shaded: {
          label: "Ombreggiato",
          hint: "Il viewport come lo vedi, con i suoi colori e le sue luci"
        },
        depth: {
          label: "Profondità",
          hint: "Solo la distanza dalla telecamera, così la modella inventa ogni superficie"
        },
        normal: {
          label: "Normali",
          hint: "Solo direzione della superficie, così il modello mantiene le forme e inventa i materiali"
        }
      },
      references: "Riferimenti di stile",
      uploadReference: "Carica un'immagine di riferimento dello stile",
      referenceHint:
        "Trascina un'immagine qui o utilizza un rendering qui sotto per dare un'occhiata agli scatti.",
      referenceAlt: "Riferimento allo stile {{name}}",
      removeReference: "Rimuovi riferimento",
      removeReferenceNamed: "Rimuovi riferimento allo stile {{name}}",
      render: "Rendi questa vista",
      rendering: "Rendering di questa vista...",
      useRenderReference: "Usa questo rendering come riferimento di stile",
      modelRequired:
        "Scegli un modello di immagine in grado di modificare le immagini.",
      earlierRenders: "Rendering precedenti",
      showRender: "Mostra rendering: {{caption}}",
      failed: "Fallito",
      shot: {
        title: "Sparato",
        frame: "Cornice",
        aspectViewport: "Intera vista",
        lens: "Lente",
        lensFree: "Gratuito",
        lensFreeHint: "Lente gratuita, il punto di vista dell'editore",
        lensMm: "{{mm}} mm",
        views: {
          front: "Fronte",
          right: "Lato",
          top: "In alto"
        },
        frameAll: "Inquadra tutto",
        save: "Salva il tiro",
        savedName: "Tiro {{index}}",
        restore: "Vai a {{name}}"
      },
      referenceCount_many: "{{formattedCount}} riferimenti allo stile"
    },
    blenderRender: {
      emptyTitle: "Nessun rendering di Blender ancora",
      emptyDescription:
        "Configura la ripresa e le impostazioni di rendering, quindi esegui il rendering della scena con Blender.",
      rendering: "Blender sta renderizzando la scena...",
      cancel: "Annulla il rendering",
      renderAlt: "Rendering di Blender: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} campioni",
      sections: {
        render: "Render",
        output: "Uscita",
        camera: "Fotocamera",
        lighting: "Illuminazione",
        advanced: "Avanzato"
      },
      fields: {
        engine: "Motore",
        samples: "Campioni",
        denoise: "Eliminazione del rumore",
        width: "Larghezza",
        height: "Altezza",
        resolutionPercentage: "Scala%",
        transparent: "Sfondo trasparente",
        backgroundColor: "Sfondo",
        azimuth: "Azimut",
        elevation: "Elevazione",
        fov: "Campo visivo",
        zoom: "Zoom",
        lighting: "Preimpostato",
        lightIntensity: "Intensità",
        timeout: "Timeout (i)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cicli"
      },
      engineHints: {
        eevee: "Qualità veloce e in tempo reale",
        cycles: "Percorso tracciato, più lento e più realistico"
      },
      cameras: {
        view: "Questa visione",
        scene: "Macchina fotografica di scena",
        orbit: "Orbita"
      },
      cameraHints: {
        view: "Esegui il rendering dalla telecamera del viewport come la vedi adesso",
        scene: "Rendering dalla prima telecamera nella scena",
        orbit: "Inquadra l'intera scena dall'angolazione impostata di seguito"
      },
      lighting: {
        studio: "Studio",
        soft: "Morbido",
        flat: "Piatto"
      },
      lightingHint:
        "Blender usa il preset solo quando la scena non ha luci proprie.",
      matchView: "Abbina l'aspetto della vista",
      formatHint:
        "I rendering vengono salvati come immagini PNG nelle tue risorse.",
      render: "Rendering con Blender",
      requirement:
        "Richiede Blender 5.2 o versione successiva sulla macchina che esegue NodeTool.",
      earlierRenders: "Rendering precedenti",
      showRender: "Mostra rendering: {{caption}}",
      failed: "Fallito",
      errors: {
        export: "Non è stato possibile esportare la scena.",
        render: "Il rendering di Blender non è riuscito.",
        context:
          "Il rendering di Blender della scena dell'editor 3D non è riuscito"
      }
    },
    properties: {
      change: "Modifica {{label}}",
      reset: "Reimposta {{label}}",
      toggle: "Attiva/disattiva {{label}}",
      emptyTitle: "Niente selezionato",
      emptyDescription:
        "Fare clic su un oggetto nella vista o nell'elenco delle scene per ispezionarlo.",
      editGeometry: "Modifica la geometria",
      name: "Nome",
      rename: "Rinominare",
      transform: "Trasformare",
      position: "Posizione",
      rotation: "Rotazione",
      scale: "Scala",
      light: "Luce",
      color: "Colore",
      intensity: "Intensità",
      range: "Gamma",
      decay: "Decadimento",
      angle: "Angolo",
      penumbra: "Penombra",
      figure: "Figura",
      figureBody: "Corpo",
      figureBodies: {
        male: "Uomo",
        female: "Donna",
        child: "Bambino"
      },
      figurePose: "Posa",
      figurePoses: {
        stand: "In piedi",
        sit: "Seduto",
        walk: "Cammina",
        run: "Corre",
        lie: "Sdraiato"
      },
      figureHeight: "Altezza",
      figureLabel: "Etichetta",
      figureEntity: "ID entità del cast",
      camera: "Camera",
      cameraFov: "Campo visivo",
      cameraAspect: "Proporzioni",
      cameraNear: "Vicino",
      cameraFar: "Lontano",
      geometry: "Geometria",
      material: "Materiale",
      slot: "Scanalatura",
      materialSlot: "Fessura del materiale",
      rendering: "Rendering",
      visible: "Visibile",
      castShadow: "Proietta l'ombra",
      receiveShadow: "Ricevi l'ombra",
      frustumCull: "Abbattimento del tronco",
      renderOrder: "Rendere l'ordine",
      opacity: "Opacità",
      alphaTest: "Prova alfa",
      side: "Lato",
      sideOptions: {
        front: "Fronte",
        back: "Indietro",
        double: "Doppio"
      },
      materialNumbers: {
        metalness: "Metallicità",
        roughness: "Rugosità",
        emissiveIntensity: "Emissione",
        ior: "IOR",
        reflectivity: "Riflettività",
        specularIntensity: "Speculare",
        clearcoat: "Trasparente",
        clearcoatRoughness: "Rugosità del trasparente",
        sheen: "Lucentezza",
        sheenRoughness: "Rugosità della lucentezza",
        transmission: "Trasmissione",
        thickness: "Spessore",
        iridescence: "Iridescenza",
        iridescenceIOR: "Iridescenza IOR",
        dispersion: "Dispersione"
      },
      materialColors: {
        color: "Colore di base",
        emissive: "Emissivo",
        sheenColor: "Colore brillante",
        specularColor: "Speculare",
        attenuationColor: "Colore di attenuazione"
      },
      materialFlags: {
        transparent: "Trasparente",
        wireframe: "Wireframe",
        flatShading: "Ombreggiatura piatta",
        vertexColors: "Colori dei vertici",
        depthTest: "Prova di profondità",
        depthWrite: "Scrittura approfondita"
      },
      geometryParams: {
        width: "Larghezza",
        height: "Altezza",
        depth: "Profondità",
        widthSegments: "Segmenti di larghezza",
        heightSegments: "Segmenti di altezza",
        depthSegments: "Segmenti di profondità",
        radius: "Raggio",
        phiStart: "Phi inizia",
        phiLength: "Lunghezza Phi",
        thetaStart: "Inizio theta",
        thetaLength: "Lunghezza theta",
        radiusTop: "Raggio superiore",
        radiusBottom: "Raggio inferiore",
        radialSegments: "Segmenti radiali",
        tubularSegments: "Segmenti tubolari",
        tube: "Tubo",
        arc: "Arco"
      }
    }
  },
  common: {
    cancel: "Annulla"
  },
  transformWithWorkflow: {
    open: "Trasforma con il flusso di lavoro…",
    sceneName: "Scena 3D"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "La risorsa non è stata caricata.",
      saved: "Salvato {{name}}.",
      model: "Modello 3D",
      asset: "Risorsa 3D"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Anteprima dell'animazione",
      pause: "Metti in pausa l'animazione",
      play: "Riproduci l'animazione",
      stop: "Fermati e torna alla posa di riposo",
      clip: "Clip",
      clipNumber_one: "Clip {{count}}",
      clipNumber_other: "Clip {{count}}",
      defaultName: "Animazione",
      time: "Tempo di animazione",
      duration: "{{current}} / {{duration}} s",
      clipNumber_many: "Clip {{count}}"
    },
    contextMenu: {
      duplicate: "Duplicato",
      frameSelection: "Selezione del fotogramma",
      hide: "Nasconditi",
      delete: "Elimina"
    },
    lightGizmo: {
      select: "Seleziona {{name}}"
    },
    shortcuts: {
      title: "Scorciatoie dell'editor 3D",
      groups: {
        General: "Generale",
        Transform: "Trasformare",
        Selection: "Selezione",
        View: "Visualizza"
      },
      actions: {
        undo: "Annulla",
        redo: "Rifare",
        save: "Salva",
        showShortcuts: "Scorciatoie da tastiera",
        translate: "Strumento Sposta",
        rotate: "Strumento Ruota",
        scale: "Strumento Scala",
        toggleSpace: "Attiva/disattiva lo spazio locale/mondiale",
        toggleSnap:
          "Attiva/disattiva l'aggancio (tieni premuto Ctrl per invertire)",
        duplicate: "Duplicato",
        delete: "Elimina",
        deselect: "Deseleziona",
        hide: "Nascondi/mostra selezionato",
        unhideAll: "Mostra tutto",
        focusSelection: "Selezione del fotogramma",
        frameAll: "Inquadra tutto",
        viewFront: "Vista frontale",
        viewBack: "Vista posteriore",
        viewRight: "Visione giusta",
        viewLeft: "Vista da sinistra",
        viewTop: "Vista dall'alto",
        viewBottom: "Vista dal basso",
        toggleGrid: "Attiva/disattiva la griglia",
        toggleWireframe: "Attiva/disattiva la sovrapposizione wireframe"
      },
      orbitPanZoom: "Orbita/panoramica/zoom",
      orbitPanZoomHint: "Trascinamento sinistra/destra, ruota",
      scrubValue: "Scrub un valore",
      scrubValueHint: "Trascina l'etichetta X/Y/Z"
    },
    statusBar: {
      noSelection: "Nessuna selezione",
      sceneStatistics: "Statistiche della scena",
      stats:
        "Oggetti {{objects}} · Mesh {{meshes}} · Luci {{lights}} · Vertici {{vertices}} · Tris {{triangles}}"
    },
    viewport: {
      front: "Fronte",
      back: "Indietro",
      right: "Giusto",
      left: "A sinistra",
      top: "In alto",
      bottom: "In basso",
      view: "Fotocamera",
      cameraViews: "Viste della fotocamera",
      frameAll: "Inquadra tutto",
      frameAllObjects: "Inquadra tutti gli oggetti",
      frameSelection: "Selezione del fotogramma",
      grid: "Griglia",
      wireframeOverlay: "Sovrapposizione wireframe",
      lightIcons: "Icone luminose"
    }
  }
};
