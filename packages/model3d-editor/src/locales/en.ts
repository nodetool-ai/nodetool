export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D Model",
      errors: {
        captureNotReady: "The 3D viewport is not ready to capture yet.",
        loadUnsupported:
          "Failed to load the 3D model. Only .glb and .gltf files are supported.",
        readModel: "The model could not be read.",
        chooseModelFile: "Choose a {{formats}} file to add to the scene.",
        notModelFile: "{{name}} is not a {{formats}} model.",
        exportModel: "The model could not be exported.",
        exportContext: "The 3D model could not be exported from the 3D editor.",
        loadContext: "The 3D model could not be loaded in the 3D editor.",
        saveContext: "The 3D model could not be saved from the 3D editor.",
        importFailed: "Import failed: {{error}}",
        exportFailed: "Export failed: {{error}}",
        saveFailed: "Save failed: {{error}}",
        openTitle: "This model could not be opened"
      },
      actions: {
        show: "Show",
        hide: "Hide",
        rename: "Rename",
        showAll: "Show all",
        add: "Add",
        addTooltip: "Add an object at the center of the view",
        importModel: "Import model…",
        importModelFile: "Import model file",
        duplicate: "Duplicate",
        delete: "Delete",
        shortcuts: "Keyboard shortcuts",
        hideAiRender: "Hide AI render",
        renderAi: "Render this view with AI",
        hideAssistant: "Hide assistant",
        showAssistant: "Show assistant",
        export: "Export",
        exportTooltip: "Download the scene or selected object as a file",
        exportSelectionAs: "Selection as {{format}}",
        exportSceneAs: "Scene as {{format}}",
        saveChanges: "Save changes",
        noUnsavedChanges: "No unsaved changes",
        save: "Save",
        close: "Close editor",
        duplicateSelected: "Duplicate the selected object",
        deleteSelected: "Delete the selected object",
        keepEditing: "Keep editing",
        reload: "Reload",
        undo: "Undo",
        undoNamed: "Undo {{label}}",
        redo: "Redo",
        redoNamed: "Redo {{label}}",
        renderBlender: "Render with Blender",
        hideBlenderRender: "Hide Blender render",
        render: "Render"
      },
      tools: {
        move: "Move",
        rotate: "Rotate",
        scale: "Scale"
      },
      space: {
        world: "World",
        local: "Local",
        worldTooltip: "World space: the gizmo follows the scene axes",
        localTooltip: "Local space: the gizmo follows the object",
        ariaLabel: "Transform space: {{space}}"
      },
      snap: {
        on: "on",
        off: "off",
        toggle: "Toggle snapping",
        tooltip:
          "Snapping {{state}}: {{translate}} units, {{rotate}}°, {{scale}} scale. Hold Ctrl to invert."
      },
      primitives: {
        box: "Box",
        sphere: "Sphere",
        plane: "Plane",
        cylinder: "Cylinder",
        cone: "Cone",
        torus: "Torus",
        directionalLight: "Directional light",
        pointLight: "Point light",
        spotLight: "Spot light",
        empty: "Empty object",
        figure: "Figure",
        camera: "Camera"
      },
      loading: {
        saving: "Saving…",
        importing: "Importing model…",
        exporting: "Exporting…",
        loading: "Loading model…"
      },
      unsavedChanges: "Unsaved changes",
      scene: {
        title: "Scene",
        objectCount_one: "{{formattedCount}} object",
        objectCount_other: "{{formattedCount}} objects"
      },
      dropModel: "Drop a model to add it to the scene",
      externalChange:
        "This model changed outside the editor. Reload to see the change and lose your unsaved edits, or save to replace it.",
      inspector: "Inspector",
      resizeAiPanel: "Resize AI render panel",
      aiDescription:
        "Turn the current view into a finished image with an image-editing model",
      resizeAssistant: "Resize 3D assistant",
      assistant: "Assistant",
      closeConfirm: {
        title: "Discard unsaved changes?",
        content:
          "Closing the editor now will discard changes made since the last save.",
        discard: "Discard and close"
      },
      hints: {
        animationPreview:
          "Animation preview · the gizmo is hidden · stop to return to the rest pose and edit",
        snapping: "Snapping to {{amount}} · release Ctrl to move freely",
        holdCtrlToSnap: "Hold Ctrl to snap",
        selected:
          "{{tool}} ({{space}}) · drag the gizmo, hold Ctrl to snap · F to frame · Ctrl+D to duplicate · Del to delete",
        navigation:
          "Click to select · drag to orbit · right-drag to pan · scroll to zoom · press ? for shortcuts"
      },
      history: {
        add: "Add {{name}}",
        delete: "Delete {{name}}",
        duplicate: "Duplicate {{name}}",
        import: "Import {{name}}",
        parent: "Parent {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "Resize Blender render panel",
      blenderDescription: "Render the scene with Blender at full quality",
      exportDialog: {
        title: "Export 3D model",
        what: "What to export",
        scene: "Whole scene",
        selection: "Selection only",
        format: "Format",
        open: "Export…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "Rename {{name}}",
      hideObject: "Hide object",
      showObject: "Show object",
      filterPlaceholder: "Filter objects",
      filterLabel: "Filter scene objects",
      treeLabel: "Scene objects",
      emptyTitle: "Scene is empty",
      emptyDescription: "Use Add to create an object.",
      noMatches: "No objects match “{{query}}”",
      actions: {
        rename: "Rename",
        duplicate: "Duplicate",
        focus: "Focus in viewport",
        show: "Show",
        hide: "Hide",
        moveToRoot: "Move to scene root",
        delete: "Delete"
      }
    },
    aiRender: {
      maxReferences: "Use up to {{count}} style references.",
      errors: {
        upload: "The image could not be uploaded.",
        notImage: "{{name}} is not an image.",
        capture: "The viewport could not be captured.",
        render: "The render failed.",
        context: "AI rendering of the 3D editor view failed"
      },
      dropReference: "Drop an image as a style reference",
      emptyTitle: "No renders yet",
      emptyDescription:
        "Frame the shot in the viewport, then render it with an image model.",
      renderAlt: "AI render: {{caption}}",
      viewCaption: "{{pass}} view",
      referenceCount_one: "{{formattedCount}} style reference",
      referenceCount_other: "{{formattedCount}} style references",
      promptPlaceholder:
        "Describe the finished image, e.g. a moonlit bedroom with soft rim lighting",
      promptLabel: "Render prompt",
      model: "Model",
      selectModel: "Select an image model",
      sendModel: "Send the model",
      passView: "{{pass}} view",
      passes: {
        shaded: {
          label: "Shaded",
          hint: "The viewport as you see it, with its colors and lights"
        },
        depth: {
          label: "Depth",
          hint: "Distance from the camera only, so the model invents every surface"
        },
        normal: {
          label: "Normals",
          hint: "Surface direction only, so the model keeps shapes and invents materials"
        }
      },
      references: "Style references",
      uploadReference: "Upload a style reference image",
      referenceHint:
        "Drop an image here, or use a render below, to keep a look across shots.",
      referenceAlt: "Style reference {{name}}",
      removeReference: "Remove reference",
      removeReferenceNamed: "Remove style reference {{name}}",
      render: "Render this view",
      rendering: "Rendering this view…",
      useRenderReference: "Use this render as a style reference",
      modelRequired: "Choose an image model that can edit images.",
      earlierRenders: "Earlier renders",
      showRender: "Show render: {{caption}}",
      failed: "Failed",
      shot: {
        title: "Shot",
        frame: "Frame",
        aspectViewport: "Whole viewport",
        lens: "Lens",
        lensFree: "Free",
        lensFreeHint: "Free lens, the editor's own view",
        lensMm: "{{mm}} mm",
        views: {
          front: "Front",
          right: "Side",
          top: "Top"
        },
        frameAll: "Frame all",
        save: "Save shot",
        savedName: "Shot {{index}}",
        restore: "Go to {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "No Blender renders yet",
      emptyDescription:
        "Set up the shot and the render settings, then render the scene with Blender.",
      rendering: "Blender is rendering the scene…",
      cancel: "Cancel render",
      renderAlt: "Blender render: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} samples",
      sections: {
        render: "Render",
        output: "Output",
        camera: "Camera",
        lighting: "Lighting",
        advanced: "Advanced"
      },
      fields: {
        engine: "Engine",
        samples: "Samples",
        denoise: "Denoise",
        width: "Width",
        height: "Height",
        resolutionPercentage: "Scale %",
        transparent: "Transparent background",
        backgroundColor: "Background",
        azimuth: "Azimuth",
        elevation: "Elevation",
        fov: "Field of view",
        zoom: "Zoom",
        lighting: "Preset",
        lightIntensity: "Intensity",
        timeout: "Timeout (s)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "Cycles"
      },
      engineHints: {
        eevee: "Fast, real-time quality",
        cycles: "Path traced, slower and more realistic"
      },
      cameras: {
        view: "This view",
        scene: "Scene camera",
        orbit: "Orbit"
      },
      cameraHints: {
        view: "Render from the viewport camera as you see it now",
        scene: "Render from the first camera in the scene",
        orbit: "Frame the whole scene from the angle set below"
      },
      lighting: {
        studio: "Studio",
        soft: "Soft",
        flat: "Flat"
      },
      lightingHint:
        "Blender uses the preset only when the scene has no lights of its own.",
      matchView: "Match view aspect",
      formatHint: "Renders are saved as PNG images in your assets.",
      render: "Render with Blender",
      requirement:
        "Needs Blender 5.2 or newer on the machine that runs NodeTool.",
      earlierRenders: "Earlier renders",
      showRender: "Show render: {{caption}}",
      failed: "Failed",
      errors: {
        export: "The scene could not be exported.",
        render: "The Blender render failed.",
        context: "Blender rendering of the 3D editor scene failed"
      }
    },
    properties: {
      change: "Change {{label}}",
      reset: "Reset {{label}}",
      toggle: "Toggle {{label}}",
      emptyTitle: "Nothing selected",
      emptyDescription:
        "Click an object in the viewport or scene list to inspect it.",
      editGeometry: "Edit geometry",
      name: "Name",
      rename: "Rename",
      transform: "Transform",
      position: "Position",
      rotation: "Rotation",
      scale: "Scale",
      light: "Light",
      color: "Color",
      intensity: "Intensity",
      range: "Range",
      decay: "Decay",
      angle: "Angle",
      penumbra: "Penumbra",
      figure: "Figure",
      figureBody: "Body",
      figureBodies: {
        male: "Male",
        female: "Female",
        child: "Child"
      },
      figurePose: "Pose",
      figurePoses: {
        stand: "Stand",
        sit: "Sit",
        walk: "Walk",
        run: "Run",
        lie: "Lie"
      },
      figureHeight: "Height",
      figureLabel: "Label",
      figureEntity: "Cast entity ID",
      camera: "Camera",
      cameraFov: "Field of view",
      cameraAspect: "Aspect ratio",
      cameraNear: "Near",
      cameraFar: "Far",
      geometry: "Geometry",
      material: "Material",
      slot: "Slot",
      materialSlot: "Material slot",
      rendering: "Rendering",
      visible: "Visible",
      castShadow: "Cast shadow",
      receiveShadow: "Receive shadow",
      frustumCull: "Frustum cull",
      renderOrder: "Render order",
      opacity: "Opacity",
      alphaTest: "Alpha test",
      side: "Side",
      sideOptions: {
        front: "Front",
        back: "Back",
        double: "Double"
      },
      materialNumbers: {
        metalness: "Metalness",
        roughness: "Roughness",
        emissiveIntensity: "Emission",
        ior: "IOR",
        reflectivity: "Reflectivity",
        specularIntensity: "Specular",
        clearcoat: "Clearcoat",
        clearcoatRoughness: "Clearcoat roughness",
        sheen: "Sheen",
        sheenRoughness: "Sheen roughness",
        transmission: "Transmission",
        thickness: "Thickness",
        iridescence: "Iridescence",
        iridescenceIOR: "Iridescence IOR",
        dispersion: "Dispersion"
      },
      materialColors: {
        color: "Base color",
        emissive: "Emissive",
        sheenColor: "Sheen color",
        specularColor: "Specular",
        attenuationColor: "Attenuation color"
      },
      materialFlags: {
        transparent: "Transparent",
        wireframe: "Wireframe",
        flatShading: "Flat shading",
        vertexColors: "Vertex colors",
        depthTest: "Depth test",
        depthWrite: "Depth write"
      },
      geometryParams: {
        width: "Width",
        height: "Height",
        depth: "Depth",
        widthSegments: "Width segments",
        heightSegments: "Height segments",
        depthSegments: "Depth segments",
        radius: "Radius",
        phiStart: "Phi start",
        phiLength: "Phi length",
        thetaStart: "Theta start",
        thetaLength: "Theta length",
        radiusTop: "Top radius",
        radiusBottom: "Bottom radius",
        radialSegments: "Radial segments",
        tubularSegments: "Tubular segments",
        tube: "Tube",
        arc: "Arc"
      }
    }
  },
  common: {
    cancel: "Cancel"
  },
  transformWithWorkflow: {
    open: "Transform with workflow…",
    sceneName: "3D scene"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "Asset is not loaded.",
      saved: "Saved {{name}}.",
      model: "3D model",
      asset: "3D asset"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "Animation preview",
      pause: "Pause animation",
      play: "Play animation",
      stop: "Stop and return to the rest pose",
      clip: "Clip",
      clipNumber_one: "Clip {{count}}",
      clipNumber_other: "Clip {{count}}",
      defaultName: "Animation",
      time: "Animation time",
      duration: "{{current}} / {{duration}} s"
    },
    contextMenu: {
      duplicate: "Duplicate",
      frameSelection: "Frame selection",
      hide: "Hide",
      delete: "Delete"
    },
    lightGizmo: {
      select: "Select {{name}}"
    },
    shortcuts: {
      title: "3D editor shortcuts",
      groups: {
        General: "General",
        Transform: "Transform",
        Selection: "Selection",
        View: "View"
      },
      actions: {
        undo: "Undo",
        redo: "Redo",
        save: "Save",
        showShortcuts: "Keyboard shortcuts",
        translate: "Move tool",
        rotate: "Rotate tool",
        scale: "Scale tool",
        toggleSpace: "Toggle local / world space",
        toggleSnap: "Toggle snapping (hold Ctrl to invert)",
        duplicate: "Duplicate",
        delete: "Delete",
        deselect: "Deselect",
        hide: "Hide / show selected",
        unhideAll: "Show all",
        focusSelection: "Frame selection",
        frameAll: "Frame all",
        viewFront: "Front view",
        viewBack: "Back view",
        viewRight: "Right view",
        viewLeft: "Left view",
        viewTop: "Top view",
        viewBottom: "Bottom view",
        toggleGrid: "Toggle grid",
        toggleWireframe: "Toggle wireframe overlay"
      },
      orbitPanZoom: "Orbit / pan / zoom",
      orbitPanZoomHint: "Left / right drag, wheel",
      scrubValue: "Scrub a value",
      scrubValueHint: "Drag the X / Y / Z label"
    },
    statusBar: {
      noSelection: "No selection",
      sceneStatistics: "Scene statistics",
      stats:
        "Objects {{objects}}  ·  Meshes {{meshes}}  ·  Lights {{lights}}  ·  Verts {{vertices}}  ·  Tris {{triangles}}"
    },
    viewport: {
      front: "Front",
      back: "Back",
      right: "Right",
      left: "Left",
      top: "Top",
      bottom: "Bottom",
      view: "Camera",
      cameraViews: "Camera views",
      frameAll: "Frame all",
      frameAllObjects: "Frame all objects",
      frameSelection: "Frame selection",
      grid: "Grid",
      wireframeOverlay: "Wireframe overlay",
      lightIcons: "Light icons"
    }
  }
};
