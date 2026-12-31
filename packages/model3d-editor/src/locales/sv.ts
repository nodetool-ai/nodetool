export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D-modell",
      errors: {
        captureNotReady: "3D-vyporten är inte redo att fånga ännu.",
        loadUnsupported:
          "Det gick inte att läsa in 3D-modellen. Endast .glb- och .gltf-filer stöds.",
        readModel: "Modellen gick inte att läsa.",
        chooseModelFile: "Välj en {{formats}}-fil att lägga till i scenen.",
        notModelFile: "{{name}} är inte en {{formats}}-modell.",
        exportModel: "Modellen kunde inte exporteras.",
        exportContext: "3D-modellen kunde inte exporteras från 3D-redigeraren.",
        loadContext: "3D-modellen kunde inte laddas i 3D-redigeraren.",
        saveContext: "3D-modellen kunde inte sparas från 3D-redigeraren.",
        importFailed: "Import misslyckades: {{error}}",
        exportFailed: "Export misslyckades: {{error}}",
        saveFailed: "Det gick inte att spara: {{error}}",
        openTitle: "Denna modell kunde inte öppnas"
      },
      actions: {
        show: "Visa",
        hide: "Göm",
        rename: "Byt namn",
        showAll: "Visa alla",
        add: "Lägg till",
        addTooltip: "Lägg till ett objekt i mitten av vyn",
        importModel: "Importera modell...",
        importModelFile: "Importera modellfil",
        duplicate: "Duplicera",
        delete: "Ta bort",
        shortcuts: "Kortkommandon",
        hideAiRender: "Dölj AI-rendering",
        renderAi: "Återge denna vy med AI",
        hideAssistant: "Göm assistent",
        showAssistant: "Visa assistent",
        export: "Exportera",
        exportTooltip: "Ladda ner scenen eller det valda objektet som en fil",
        exportSelectionAs: "Val som {{format}}",
        exportSceneAs: "Scen som {{format}}",
        saveChanges: "Spara ändringar",
        noUnsavedChanges: "Inga osparade ändringar",
        save: "Spara",
        close: "Stäng editor",
        duplicateSelected: "Duplicera det markerade objektet",
        deleteSelected: "Ta bort det markerade objektet",
        keepEditing: "Fortsätt redigera",
        reload: "Ladda om",
        undo: "Ångra",
        undoNamed: "Ångra {{label}}",
        redo: "Gör om",
        redoNamed: "Gör om {{label}}",
        renderBlender: "Rendera med blender",
        hideBlenderRender: "Dölj blenderrendering",
        render: "Rendera"
      },
      tools: {
        move: "Flytta",
        rotate: "Rotera",
        scale: "Skala"
      },
      space: {
        world: "Världen",
        local: "Lokalt",
        worldTooltip: "Världsrymden: prylen följer scenens axlar",
        localTooltip: "Lokalt utrymme: prylen följer objektet",
        ariaLabel: "Transformera utrymme: {{space}}"
      },
      snap: {
        on: "på",
        off: "av",
        toggle: "Växla snappning",
        tooltip:
          "Snäppning {{state}}: {{translate}} enheter, {{rotate}}°, {{scale}} skala. Håll ned Ctrl för att invertera."
      },
      primitives: {
        box: "Box",
        sphere: "Sfär",
        plane: "Plan",
        cylinder: "Cylinder",
        cone: "Kotte",
        torus: "Torus",
        directionalLight: "Riktat ljus",
        pointLight: "Punktljus",
        spotLight: "Punktljus",
        empty: "Tomt föremål",
        figure: "Figur",
        camera: "Kamera"
      },
      loading: {
        saving: "Sparar...",
        importing: "Importerar modell...",
        exporting: "Exporterar...",
        loading: "Laddar modell..."
      },
      unsavedChanges: "Osparade ändringar",
      scene: {
        title: "Scen",
        objectCount_one: "{{formattedCount}} objekt",
        objectCount_other: "{{formattedCount}} objekt"
      },
      dropModel: "Släpp en modell för att lägga till den i scenen",
      externalChange:
        "Denna modell ändrades utanför redaktören. Ladda om för att se ändringen och förlora dina osparade ändringar, eller spara för att ersätta den.",
      inspector: "Inspektör",
      resizeAiPanel: "Ändra storlek på AI-renderingspanelen",
      aiDescription:
        "Förvandla den aktuella vyn till en färdig bild med en bildredigeringsmodell",
      resizeAssistant: "Ändra storlek på 3D-assistent",
      assistant: "Assistent",
      closeConfirm: {
        title: "Vill du ignorera osparade ändringar?",
        content:
          "Om du stänger redigeraren nu förkastas ändringar som gjorts sedan den senaste lagringen.",
        discard: "Kasta och stäng"
      },
      hints: {
        animationPreview:
          "Förhandsvisning av animering · prylen är dold · stoppa för att återgå till vilopositionen och redigera",
        snapping: "Snäpp till {{amount}} · släpp Ctrl för att röra sig fritt",
        holdCtrlToSnap: "Håll ned Ctrl för att knäppa",
        selected:
          "{{tool}} ({{space}}) · dra prylen, håll ned Ctrl för att fästa · F för att rama · Ctrl+D för att duplicera · Del för att radera",
        navigation:
          "Klicka för att välja · dra till omloppsbana · högerdra för att panorera · rulla för att zooma · tryck på ? för genvägar"
      },
      history: {
        add: "Lägg till {{name}}",
        delete: "Ta bort {{name}}",
        duplicate: "Duplicera {{name}}",
        import: "Importera {{name}}",
        parent: "Förälder {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Ändra storlek på Blenderrenderingspanelen",
      blenderDescription: "Återge scenen med Blender i full kvalitet",
      exportDialog: {
        title: "Exportera 3D-modell",
        what: "Vad som ska exporteras",
        scene: "Hela scenen",
        selection: "Endast markering",
        format: "Format",
        open: "Exportera…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Byt namn på {{name}}",
      hideObject: "Dölj objekt",
      showObject: "Visa objekt",
      filterPlaceholder: "Filtrera objekt",
      filterLabel: "Filtrera scenobjekt",
      treeLabel: "Scenobjekt",
      emptyTitle: "Scenen är tom",
      emptyDescription: "Använd Lägg till för att skapa ett objekt.",
      noMatches: 'Inga objekt matchar "{{query}}"',
      actions: {
        rename: "Byt namn",
        duplicate: "Duplicera",
        focus: "Fokus i viewport",
        show: "Visa",
        hide: "Göm",
        moveToRoot: "Flytta till scenroten",
        delete: "Ta bort"
      }
    },
    aiRender: {
      maxReferences: "Använd upp till {{count}} stilreferenser.",
      errors: {
        upload: "Det gick inte att ladda upp bilden.",
        notImage: "{{name}} är inte en bild.",
        capture: "Viewporten kunde inte fångas.",
        render: "Återgivningen misslyckades.",
        context: "AI-rendering av 3D-redigeringsvyn misslyckades"
      },
      dropReference: "Släpp en bild som en stilreferens",
      emptyTitle: "Inga renderingar ännu",
      emptyDescription:
        "Rama in bilden i visningsporten och rendera den sedan med en bildmodell.",
      renderAlt: "AI-rendering: {{caption}}",
      viewCaption: "{{pass}} vy",
      referenceCount_one: "{{formattedCount}} stilreferens",
      referenceCount_other: "{{formattedCount}} stilreferenser",
      promptPlaceholder:
        "Beskriv den färdiga bilden, t.ex. ett månbelyst sovrum med mjuk kantbelysning",
      promptLabel: "Återge uppmaning",
      model: "Modell",
      selectModel: "Välj en bildmodell",
      sendModel: "Skicka modellen",
      passView: "{{pass}} vy",
      passes: {
        shaded: {
          label: "Skuggat",
          hint: "Utsiktsporten som du ser den, med dess färger och ljus"
        },
        depth: {
          label: "Djup",
          hint: "Endast avstånd från kameran, så modellen uppfinner varje yta"
        },
        normal: {
          label: "Normaler",
          hint: "Endast ytriktning, så modellen behåller former och uppfinner material"
        }
      },
      references: "Stilreferenser",
      uploadReference: "Ladda upp en stilreferensbild",
      referenceHint:
        "Släpp en bild här, eller använd en rendering nedan för att hålla koll på bilderna.",
      referenceAlt: "Stilreferens {{name}}",
      removeReference: "Ta bort referens",
      removeReferenceNamed: "Ta bort stilreferens {{name}}",
      render: "Återge denna vy",
      rendering: "Återger denna vy...",
      useRenderReference: "Använd denna rendering som en stilreferens",
      modelRequired: "Välj en bildmodell som kan redigera bilder.",
      earlierRenders: "Tidigare renderingar",
      showRender: "Visa återgivning: {{caption}}",
      failed: "Misslyckades",
      shot: {
        title: "Skott",
        frame: "Ram",
        aspectViewport: "Hela utsiktsplatsen",
        lens: "Lins",
        lensFree: "Gratis",
        lensFreeHint: "Fri lins, redaktörens egen syn",
        lensMm: "{{mm}} mm",
        views: {
          front: "Framsida",
          right: "Sida",
          top: "Överst"
        },
        frameAll: "Rama in alla",
        save: "Spara skott",
        savedName: "Skott {{index}}",
        restore: "Gå till {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "Inga Blender-renderingar än",
      emptyDescription:
        "Ställ in bilden och renderingsinställningarna och rendera sedan scenen med Blender.",
      rendering: "Blender renderar scenen...",
      cancel: "Avbryt renderingen",
      renderAlt: "Blenderrendering: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} prover",
      sections: {
        render: "Rendera",
        output: "Utgång",
        camera: "Kamera",
        lighting: "Belysning",
        advanced: "Avancerat"
      },
      fields: {
        engine: "Motor",
        samples: "Prover",
        denoise: "Denoise",
        width: "Bredd",
        height: "Höjd",
        resolutionPercentage: "Skala %",
        transparent: "Transparent bakgrund",
        backgroundColor: "Bakgrund",
        azimuth: "Azimuth",
        elevation: "Höjd",
        fov: "Synfält",
        zoom: "Zooma",
        lighting: "Förinställd",
        lightIntensity: "Intensitet",
        timeout: "Timeout (s)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cyklar"
      },
      engineHints: {
        eevee: "Snabb kvalitet i realtid",
        cycles: "Vägen spårad, långsammare och mer realistisk"
      },
      cameras: {
        view: "Denna utsikt",
        scene: "Scenkamera",
        orbit: "Bana"
      },
      cameraHints: {
        view: "Återge från viewport-kameran som du ser den nu",
        scene: "Återge från den första kameran i scenen",
        orbit: "Rama in hela scenen från vinkeln nedan"
      },
      lighting: {
        studio: "Studio",
        soft: "Mjuk",
        flat: "Platt"
      },
      lightingHint:
        "Blender använder förinställningen endast när scenen inte har några egna ljus.",
      matchView: "Matcha vy aspekt",
      formatHint: "Renderingar sparas som PNG-bilder i dina tillgångar.",
      render: "Rendera med blender",
      requirement:
        "Behöver Blender 5.2 eller senare på maskinen som kör NodeTool.",
      earlierRenders: "Tidigare renderingar",
      showRender: "Visa återgivning: {{caption}}",
      failed: "Misslyckades",
      errors: {
        export: "Scenen kunde inte exporteras.",
        render: "Blenderrenderingen misslyckades.",
        context: "Blenderrendering av 3D-redigeringsscenen misslyckades"
      }
    },
    properties: {
      change: "Ändra {{label}}",
      reset: "Återställ {{label}}",
      toggle: "Växla {{label}}",
      emptyTitle: "Inget valt",
      emptyDescription:
        "Klicka på ett objekt i visningsporten eller scenlistan för att inspektera det.",
      editGeometry: "Redigera geometri",
      name: "Namn",
      rename: "Byt namn",
      transform: "Förvandla",
      position: "Position",
      rotation: "Rotation",
      scale: "Skala",
      light: "Ljus",
      color: "Färg",
      intensity: "Intensitet",
      range: "Räckvidd",
      decay: "Förfall",
      angle: "Vinkel",
      penumbra: "Penumbra",
      figure: "Figur",
      figureBody: "Kropp",
      figureBodies: {
        male: "Man",
        female: "Kvinna",
        child: "Barn"
      },
      figurePose: "Pose",
      figurePoses: {
        stand: "Står",
        sit: "Sitter",
        walk: "Går",
        run: "Springer",
        lie: "Ligger"
      },
      figureHeight: "Längd",
      figureLabel: "Etikett",
      figureEntity: "Rollentitetens ID",
      camera: "Kamera",
      cameraFov: "Synfält",
      cameraAspect: "Bildförhållande",
      cameraNear: "Nära",
      cameraFar: "Fjärran",
      geometry: "Geometri",
      material: "Material",
      slot: "Slot",
      materialSlot: "Materialspår",
      rendering: "Rendering",
      visible: "Synlig",
      castShadow: "Kasta skugga",
      receiveShadow: "Ta emot skugga",
      frustumCull: "Frustum avlivning",
      renderOrder: "Gör ordning",
      opacity: "Opacitet",
      alphaTest: "Alfa test",
      side: "Sida",
      sideOptions: {
        front: "Framsida",
        back: "Tillbaka",
        double: "Dubbel"
      },
      materialNumbers: {
        metalness: "Metalness",
        roughness: "Strävhet",
        emissiveIntensity: "Emission",
        ior: "IOR",
        reflectivity: "Reflexivitet",
        specularIntensity: "Speglande",
        clearcoat: "Klarlack",
        clearcoatRoughness: "Klarlackens strävhet",
        sheen: "Sheen",
        sheenRoughness: "Glans strävhet",
        transmission: "Överföring",
        thickness: "Tjocklek",
        iridescence: "Iriserande",
        iridescenceIOR: "Iriserande IOR",
        dispersion: "Dispersion"
      },
      materialColors: {
        color: "Basfärg",
        emissive: "Emitterande",
        sheenColor: "Glans färg",
        specularColor: "Speglande",
        attenuationColor: "Dämpningsfärg"
      },
      materialFlags: {
        transparent: "Transparent",
        wireframe: "Trådram",
        flatShading: "Platt skuggning",
        vertexColors: "Vertex färger",
        depthTest: "Djuptest",
        depthWrite: "Djup skriva"
      },
      geometryParams: {
        width: "Bredd",
        height: "Höjd",
        depth: "Djup",
        widthSegments: "Breddsegment",
        heightSegments: "Höjdsegment",
        depthSegments: "Djupsegment",
        radius: "Radie",
        phiStart: "Phi start",
        phiLength: "Phi längd",
        thetaStart: "Theta start",
        thetaLength: "Theta längd",
        radiusTop: "Toppradie",
        radiusBottom: "Nedre radie",
        radialSegments: "Radiella segment",
        tubularSegments: "Rörformade segment",
        tube: "Rör",
        arc: "Arc"
      }
    }
  },
  common: {
    cancel: "Avbryt"
  },
  transformWithWorkflow: {
    open: "Förvandla med arbetsflöde...",
    sceneName: "3D-scen"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "Tillgången har inte laddats.",
      saved: "Sparad {{name}}.",
      model: "3D-modell",
      asset: "3D-tillgång"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Förhandsvisning av animering",
      pause: "Pausa animering",
      play: "Spela animation",
      stop: "Stanna och återgå till viloställningen",
      clip: "Klipp",
      clipNumber_one: "Klipp {{count}}",
      clipNumber_other: "Klipp {{count}}",
      defaultName: "Animation",
      time: "Animationstid",
      duration: "{{current}} / {{duration}} s"
    },
    contextMenu: {
      duplicate: "Duplicera",
      frameSelection: "Val av ram",
      hide: "Göm",
      delete: "Ta bort"
    },
    lightGizmo: {
      select: "Välj {{name}}"
    },
    shortcuts: {
      title: "Genvägar för 3D-redigerare",
      groups: {
        General: "Allmänt",
        Transform: "Förvandla",
        Selection: "Urval",
        View: "Visa"
      },
      actions: {
        undo: "Ångra",
        redo: "Gör om",
        save: "Spara",
        showShortcuts: "Kortkommandon",
        translate: "Flytta verktyg",
        rotate: "Rotera verktyget",
        scale: "Skalverktyg",
        toggleSpace: "Växla lokalt / världsutrymme",
        toggleSnap: "Växla snappning (håll ned Ctrl för att invertera)",
        duplicate: "Duplicera",
        delete: "Ta bort",
        deselect: "Avmarkera",
        hide: "Dölj/visa vald",
        unhideAll: "Visa alla",
        focusSelection: "Val av ram",
        frameAll: "Rama in alla",
        viewFront: "Framifrån",
        viewBack: "Bakifrån",
        viewRight: "Höger vy",
        viewLeft: "Vänster vy",
        viewTop: "Ovanifrån",
        viewBottom: "Vy underifrån",
        toggleGrid: "Växla rutnät",
        toggleWireframe: "Växla wireframe-överlagring"
      },
      orbitPanZoom: "Bana / panorera / zooma",
      orbitPanZoomHint: "Vänster / höger dra, hjul",
      scrubValue: "Skrubba ett värde",
      scrubValueHint: "Dra X/Y/Z-etiketten"
    },
    statusBar: {
      noSelection: "Inget urval",
      sceneStatistics: "Scenstatistik",
      stats:
        "Objekt {{objects}} · Maskor {{meshes}} · Ljus {{lights}} · Verts {{vertices}} · Tris {{triangles}}"
    },
    viewport: {
      front: "Framsida",
      back: "Tillbaka",
      right: "Rätt",
      left: "Vänster",
      top: "Överst",
      bottom: "Nederst",
      view: "Kamera",
      cameraViews: "Kameravyer",
      frameAll: "Rama in alla",
      frameAllObjects: "Rama in alla objekt",
      frameSelection: "Val av ram",
      grid: "Grid",
      wireframeOverlay: "Wireframe-överlägg",
      lightIcons: "Ljus ikoner"
    }
  }
};
