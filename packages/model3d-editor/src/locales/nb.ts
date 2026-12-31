export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D-modell",
      errors: {
        captureNotReady: "3D-visningsporten er ikke klar til å fange ennå.",
        loadUnsupported:
          "Kunne ikke laste 3D-modellen. Bare .glb- og .gltf-filer støttes.",
        readModel: "Modellen kunne ikke leses.",
        chooseModelFile: "Velg en {{formats}}-fil for å legge til scenen.",
        notModelFile: "{{name}} er ikke en {{formats}} modell.",
        exportModel: "Modellen kunne ikke eksporteres.",
        exportContext: "3D-modellen kunne ikke eksporteres fra 3D-editoren.",
        loadContext: "3D-modellen kunne ikke lastes inn i 3D-editoren.",
        saveContext: "3D-modellen kunne ikke lagres fra 3D-editoren.",
        importFailed: "Import mislyktes: {{error}}",
        exportFailed: "Eksport mislyktes: {{error}}",
        saveFailed: "Lagring mislyktes: {{error}}",
        openTitle: "Denne modellen kunne ikke åpnes"
      },
      actions: {
        show: "Vis",
        hide: "Skjul",
        rename: "Gi nytt navn",
        showAll: "Vis alle",
        add: "Legg til",
        addTooltip: "Legg til et objekt i midten av visningen",
        importModel: "Importer modell...",
        importModelFile: "Importer modellfil",
        duplicate: "Duplikat",
        delete: "Slett",
        shortcuts: "Tastatursnarveier",
        hideAiRender: "Skjul AI-gjengivelse",
        renderAi: "Gjengi denne visningen med AI",
        hideAssistant: "Skjul assistent",
        showAssistant: "Vis assistent",
        export: "Eksporter",
        exportTooltip: "Last ned scenen eller det valgte objektet som en fil",
        exportSelectionAs: "Valg som {{format}}",
        exportSceneAs: "Scene som {{format}}",
        saveChanges: "Lagre endringer",
        noUnsavedChanges: "Ingen ulagrede endringer",
        save: "Lagre",
        close: "Lukk redaktør",
        duplicateSelected: "Dupliser det valgte objektet",
        deleteSelected: "Slett det valgte objektet",
        keepEditing: "Fortsett å redigere",
        reload: "Last inn på nytt",
        undo: "Angre",
        undoNamed: "Angre {{label}}",
        redo: "Gjenta",
        redoNamed: "Gjenta {{label}}",
        renderBlender: "Render med blender",
        hideBlenderRender: "Skjul blendergjengivelse",
        render: "Render"
      },
      tools: {
        move: "Flytt",
        rotate: "Roter",
        scale: "Skala"
      },
      space: {
        world: "Verden",
        local: "Lokalt",
        worldTooltip: "Verdensrommet: dingsen følger sceneaksene",
        localTooltip: "Lokalt rom: dingsen følger objektet",
        ariaLabel: "Transformer plass: {{space}}"
      },
      snap: {
        on: "på",
        off: "av",
        toggle: "Slå på snapping",
        tooltip:
          "Snapping {{state}}: {{translate}} enheter, {{rotate}}°, {{scale}} skala. Hold Ctrl for å invertere."
      },
      primitives: {
        box: "Boks",
        sphere: "Kule",
        plane: "Fly",
        cylinder: "Sylinder",
        cone: "Kjegle",
        torus: "Torus",
        directionalLight: "Retningsbestemt lys",
        pointLight: "Punktlys",
        spotLight: "Punktlys",
        empty: "Tom gjenstand",
        figure: "Figur",
        camera: "Kamera"
      },
      loading: {
        saving: "Lagrer …",
        importing: "Importerer modell …",
        exporting: "Eksporterer …",
        loading: "Laster inn modell …"
      },
      unsavedChanges: "Ulagrede endringer",
      scene: {
        title: "Scene",
        objectCount_one: "{{formattedCount}} objekt",
        objectCount_other: "{{formattedCount}} objekter"
      },
      dropModel: "Slipp en modell for å legge den til scenen",
      externalChange:
        "Denne modellen endret seg utenfor redaktøren. Last inn på nytt for å se endringen og miste ulagrede redigeringer, eller lagre for å erstatte den.",
      inspector: "Inspektør",
      resizeAiPanel: "Endre størrelsen på AI-gjengivelsespanelet",
      aiDescription:
        "Gjør gjeldende visning til et ferdig bilde med en bilderedigeringsmodell",
      resizeAssistant: "Endre størrelse på 3D-assistent",
      assistant: "Assistent",
      closeConfirm: {
        title: "Vil du forkaste ulagrede endringer?",
        content:
          "Hvis du lukker redigeringsprogrammet nå, forkastes endringer som er gjort siden forrige lagring.",
        discard: "Kast og lukk"
      },
      hints: {
        animationPreview:
          "Forhåndsvisning av animasjon · dingsen er skjult · stopp for å gå tilbake til hvileposisjonen og redigere",
        snapping: "Feste til {{amount}} · slipp Ctrl for å bevege seg fritt",
        holdCtrlToSnap: "Hold Ctrl for å feste",
        selected:
          "{{tool}} ({{space}}) · dra dingsen, hold Ctrl for å feste · F for å ramme · Ctrl+D for å duplisere · Del for å slette",
        navigation:
          "Klikk for å velge · dra til bane · høyre-dra for å panorere · bla for å zoome · trykk på ? for snarveier"
      },
      history: {
        add: "Legg til {{name}}",
        delete: "Slett {{name}}",
        duplicate: "Duplikat {{name}}",
        import: "Importer {{name}}",
        parent: "Forelder {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Endre størrelsen på blendergjengivelsespanelet",
      blenderDescription: "Gjengi scenen med Blender i full kvalitet",
      exportDialog: {
        title: "Eksporter 3D-modell",
        what: "Hva som skal eksporteres",
        scene: "Hele scenen",
        selection: "Bare utvalget",
        format: "Format",
        open: "Eksporter…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Gi nytt navn til {{name}}",
      hideObject: "Skjul objekt",
      showObject: "Vis objekt",
      filterPlaceholder: "Filtrer objekter",
      filterLabel: "Filtrer sceneobjekter",
      treeLabel: "Sceneobjekter",
      emptyTitle: "Scenen er tom",
      emptyDescription: "Bruk Legg til for å lage et objekt.",
      noMatches: 'Ingen objekter samsvarer med "{{query}}"',
      actions: {
        rename: "Gi nytt navn",
        duplicate: "Duplikat",
        focus: "Fokus i viewport",
        show: "Vis",
        hide: "Skjul",
        moveToRoot: "Flytt til sceneroten",
        delete: "Slett"
      }
    },
    aiRender: {
      maxReferences: "Bruk opptil {{count}} stilreferanser.",
      errors: {
        upload: "Bildet kunne ikke lastes opp.",
        notImage: "{{name}} er ikke et bilde.",
        capture: "Viewporten kunne ikke fanges opp.",
        render: "Gjengivelsen mislyktes.",
        context: "AI-gjengivelse av 3D-redigeringsvisningen mislyktes"
      },
      dropReference: "Slipp et bilde som en stilreferanse",
      emptyTitle: "Ingen gjengivelser ennå",
      emptyDescription:
        "Ram inn bildet i visningsporten, og gjengi det deretter med en bildemodell.",
      renderAlt: "AI gjengivelse: {{caption}}",
      viewCaption: "{{pass}} visning",
      referenceCount_one: "{{formattedCount}} stilreferanse",
      referenceCount_other: "{{formattedCount}} stilreferanser",
      promptPlaceholder:
        "Beskriv det ferdige bildet, f.eks. et månebelyst soverom med myk kantbelysning",
      promptLabel: "Gjengi spørsmål",
      model: "Modell",
      selectModel: "Velg en bildemodell",
      sendModel: "Send modellen",
      passView: "{{pass}} visning",
      passes: {
        shaded: {
          label: "Skyggelagt",
          hint: "Utsiktsområdet slik du ser det, med dets farger og lys"
        },
        depth: {
          label: "Dybde",
          hint: "Bare avstand fra kameraet, så modellen finner opp alle overflater"
        },
        normal: {
          label: "Normaler",
          hint: "Kun overflateretning, slik at modellen holder former og finner opp materialer"
        }
      },
      references: "Stilreferanser",
      uploadReference: "Last opp et stilreferansebilde",
      referenceHint:
        "Slipp et bilde her, eller bruk en gjengivelse nedenfor, for å holde et øye med bildene.",
      referenceAlt: "Stilreferanse {{name}}",
      removeReference: "Fjern referansen",
      removeReferenceNamed: "Fjern stilreferanse {{name}}",
      render: "Gjengi denne visningen",
      rendering: "Gjengir denne visningen …",
      useRenderReference: "Bruk denne gjengivelsen som en stilreferanse",
      modelRequired: "Velg en bildemodell som kan redigere bilder.",
      earlierRenders: "Tidligere gjengivelser",
      showRender: "Vis gjengivelse: {{caption}}",
      failed: "Mislyktes",
      shot: {
        title: "Skutt",
        frame: "Ramme",
        aspectViewport: "Hele utsiktsporten",
        lens: "Linse",
        lensFree: "Gratis",
        lensFreeHint: "Fri linse, redaktørens eget syn",
        lensMm: "{{mm}} mm",
        views: {
          front: "Foran",
          right: "Side",
          top: "Topp"
        },
        frameAll: "Ramme inn alle",
        save: "Lagre skuddet",
        savedName: "Skudd {{index}}",
        restore: "Gå til {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "Ingen blender-gjengivelser ennå",
      emptyDescription:
        "Sett opp bildet og gjengivelsesinnstillingene, og gjengi deretter scenen med Blender.",
      rendering: "Blender gjengir scenen...",
      cancel: "Avbryt gjengivelsen",
      renderAlt: "Blendergjengivelse: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} prøver",
      sections: {
        render: "Gjengi",
        output: "Utgang",
        camera: "Kamera",
        lighting: "Belysning",
        advanced: "Avansert"
      },
      fields: {
        engine: "Motor",
        samples: "Prøver",
        denoise: "Denoise",
        width: "Bredde",
        height: "Høyde",
        resolutionPercentage: "Skala %",
        transparent: "Gjennomsiktig bakgrunn",
        backgroundColor: "Bakgrunn",
        azimuth: "Azimut",
        elevation: "Høyde",
        fov: "Synsfelt",
        zoom: "Zoom",
        lighting: "Forhåndsinnstilt",
        lightIntensity: "Intensitet",
        timeout: "Tidsavbrudd (er)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Sykluser"
      },
      engineHints: {
        eevee: "Rask, sanntidskvalitet",
        cycles: "Stien spores, langsommere og mer realistisk"
      },
      cameras: {
        view: "Denne utsikten",
        scene: "Scenekamera",
        orbit: "Bane"
      },
      cameraHints: {
        view: "Gjengi fra viewport-kameraet slik du ser det nå",
        scene: "Gjengi fra det første kameraet i scenen",
        orbit: "Sett inn hele scenen fra vinkelen som er angitt nedenfor"
      },
      lighting: {
        studio: "Studio",
        soft: "Myk",
        flat: "Flat"
      },
      lightingHint:
        "Blender bruker forhåndsinnstillingen bare når scenen ikke har egne lys.",
      matchView: "Match visningsaspekt",
      formatHint: "Gjengivelser lagres som PNG-bilder i ressursene dine.",
      render: "Render med blender",
      requirement:
        "Trenger Blender 5.2 eller nyere på maskinen som kjører NodeTool.",
      earlierRenders: "Tidligere gjengivelser",
      showRender: "Vis gjengivelse: {{caption}}",
      failed: "Mislyktes",
      errors: {
        export: "Scenen kunne ikke eksporteres.",
        render: "Blendergjengivelsen mislyktes.",
        context: "Blendergjengivelse av 3D-redigeringsscenen mislyktes"
      }
    },
    properties: {
      change: "Endre {{label}}",
      reset: "Tilbakestill {{label}}",
      toggle: "Slå av/på {{label}}",
      emptyTitle: "Ingenting er valgt",
      emptyDescription:
        "Klikk på et objekt i visningsporten eller scenelisten for å inspisere det.",
      editGeometry: "Rediger geometri",
      name: "Navn",
      rename: "Gi nytt navn",
      transform: "Forvandle",
      position: "Posisjon",
      rotation: "Rotasjon",
      scale: "Skala",
      light: "Lys",
      color: "Farge",
      intensity: "Intensitet",
      range: "Rekkevidde",
      decay: "Forfall",
      angle: "Vinkel",
      penumbra: "Penumbra",
      figure: "Figur",
      figureBody: "Kropp",
      figureBodies: {
        male: "Mann",
        female: "Kvinne",
        child: "Barn"
      },
      figurePose: "Positur",
      figurePoses: {
        stand: "Står",
        sit: "Sitter",
        walk: "Går",
        run: "Løper",
        lie: "Ligger"
      },
      figureHeight: "Høyde",
      figureLabel: "Etikett",
      figureEntity: "ID for rolleenhet",
      camera: "Kamera",
      cameraFov: "Synsfelt",
      cameraAspect: "Sideforhold",
      cameraNear: "Nær",
      cameraFar: "Fjern",
      geometry: "Geometri",
      material: "Materiale",
      slot: "Spor",
      materialSlot: "Materialspor",
      rendering: "Gjengivelse",
      visible: "Synlig",
      castShadow: "Kast skygge",
      receiveShadow: "Motta skygge",
      frustumCull: "Frustum avliving",
      renderOrder: "Gjengi ordre",
      opacity: "Opasitet",
      alphaTest: "Alfa test",
      side: "Side",
      sideOptions: {
        front: "Foran",
        back: "Tilbake",
        double: "Dobbelt"
      },
      materialNumbers: {
        metalness: "Metallitet",
        roughness: "Ruhet",
        emissiveIntensity: "Utslipp",
        ior: "IOR",
        reflectivity: "Refleksjonsevne",
        specularIntensity: "Spekulært",
        clearcoat: "Klarlakk",
        clearcoatRoughness: "Klarlakkruhet",
        sheen: "Sheen",
        sheenRoughness: "Skinn grovhet",
        transmission: "Overføring",
        thickness: "Tykkelse",
        iridescence: "Iriserende",
        iridescenceIOR: "Iriserende IOR",
        dispersion: "Spredning"
      },
      materialColors: {
        color: "Grunnfarge",
        emissive: "Emitterende",
        sheenColor: "Glans farge",
        specularColor: "Spekulært",
        attenuationColor: "Dempningsfarge"
      },
      materialFlags: {
        transparent: "Gjennomsiktig",
        wireframe: "Wireframe",
        flatShading: "Flat skyggelegging",
        vertexColors: "Vertex farger",
        depthTest: "Dybdetest",
        depthWrite: "Dybdeskriving"
      },
      geometryParams: {
        width: "Bredde",
        height: "Høyde",
        depth: "Dybde",
        widthSegments: "Bredde segmenter",
        heightSegments: "Høyde segmenter",
        depthSegments: "Dybde segmenter",
        radius: "Radius",
        phiStart: "Phi start",
        phiLength: "Phi lengde",
        thetaStart: "Theta start",
        thetaLength: "Theta lengde",
        radiusTop: "Topp radius",
        radiusBottom: "Nedre radius",
        radialSegments: "Radiale segmenter",
        tubularSegments: "Rørformede segmenter",
        tube: "Tube",
        arc: "Arc"
      }
    }
  },
  common: {
    cancel: "Avbryt"
  },
  transformWithWorkflow: {
    open: "Transformer med arbeidsflyt...",
    sceneName: "3D scene"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "Eiendelen er ikke lastet inn.",
      saved: "Lagret {{name}}.",
      model: "3D-modell",
      asset: "3D ressurs"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Forhåndsvisning av animasjon",
      pause: "Sett animasjonen på pause",
      play: "Spill animasjon",
      stop: "Stopp og gå tilbake til hvilestillingen",
      clip: "Klipp",
      clipNumber_one: "Klipp {{count}}",
      clipNumber_other: "Klipp {{count}}",
      defaultName: "Animasjon",
      time: "Animasjonstid",
      duration: "{{current}} / {{duration}} s"
    },
    contextMenu: {
      duplicate: "Duplikat",
      frameSelection: "Rammevalg",
      hide: "Skjul",
      delete: "Slett"
    },
    lightGizmo: {
      select: "Velg {{name}}"
    },
    shortcuts: {
      title: "3D-redigeringssnarveier",
      groups: {
        General: "Generelt",
        Transform: "Forvandle",
        Selection: "Utvalg",
        View: "Visning"
      },
      actions: {
        undo: "Angre",
        redo: "Gjenta",
        save: "Lagre",
        showShortcuts: "Tastatursnarveier",
        translate: "Flytt verktøyet",
        rotate: "Roter verktøyet",
        scale: "Skalaverktøy",
        toggleSpace: "Veksle lokalt / verdensrom",
        toggleSnap: "Slå snapping (hold Ctrl for å invertere)",
        duplicate: "Duplikat",
        delete: "Slett",
        deselect: "Fjern markeringen",
        hide: "Skjul / vis valgt",
        unhideAll: "Vis alle",
        focusSelection: "Rammevalg",
        frameAll: "Ramme inn alle",
        viewFront: "Forfra",
        viewBack: "Bakside",
        viewRight: "Høyre utsikt",
        viewLeft: "Venstre visning",
        viewTop: "Topp utsikt",
        viewBottom: "Sett nedenfra",
        toggleGrid: "Bytt rutenett",
        toggleWireframe: "Slå på wireframe-overlegg"
      },
      orbitPanZoom: "Bane / panorere / zoome",
      orbitPanZoomHint: "Venstre / høyre dra, hjul",
      scrubValue: "Skrubb en verdi",
      scrubValueHint: "Dra X/Y/Z-etiketten"
    },
    statusBar: {
      noSelection: "Ingen valg",
      sceneStatistics: "Scenestatistikk",
      stats:
        "Objekter {{objects}} · Masker {{meshes}} · Lys {{lights}} · Verts {{vertices}} · Tris {{triangles}}"
    },
    viewport: {
      front: "Foran",
      back: "Tilbake",
      right: "Høyre",
      left: "venstre",
      top: "Topp",
      bottom: "Nederst",
      view: "Kamera",
      cameraViews: "Kamerautsikt",
      frameAll: "Ramme inn alle",
      frameAllObjects: "Ram inn alle objekter",
      frameSelection: "Rammevalg",
      grid: "Rutenett",
      wireframeOverlay: "Wireframe overlegg",
      lightIcons: "Lyse ikoner"
    }
  }
};
