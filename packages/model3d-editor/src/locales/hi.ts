export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D मॉडल",
      errors: {
        captureNotReady: "3D viewport अभी तक कब्जा करने के लिए तैयार नहीं है।",
        loadUnsupported:
          "3D मॉडल को लोड करने में विफल रहा। केवल .glb और .gltf फ़ाइलों का समर्थन किया जाता है।",
        readModel: "मॉडल पढ़ा नहीं जा सकता।",
        chooseModelFile: "एक चुनें {{formats}} दृश्य में जोड़ने के लिए फ़ाइल।",
        notModelFile: "{{name}} नहीं {{formats}} मॉडल।",
        exportModel: "मॉडल निर्यात नहीं किया जा सकता है।",
        exportContext: "3D मॉडल को 3D संपादक से निर्यात नहीं किया जा सकता है।",
        loadContext: "3D मॉडल 3D संपादक में लोड नहीं किया जा सकता है।",
        saveContext: "3D मॉडल को 3D संपादक से बचाया नहीं जा सकता है।",
        importFailed: "आयात विफल: {{error}}",
        exportFailed: "निर्यात विफल: {{error}}",
        saveFailed: "असफल: {{error}}",
        openTitle: "इस मॉडल को खोला नहीं जा सकता"
      },
      actions: {
        show: "प्रदर्शन",
        hide: "छुपाना",
        rename: "नाम बदलें",
        showAll: "सब दिखाओ",
        add: "जोड़ें",
        addTooltip: "दृश्य के केंद्र में एक वस्तु जोड़ें",
        importModel: "आयात मॉडल...",
        importModelFile: "आयात मॉडल फ़ाइल",
        duplicate: "डुप्लिकेट",
        delete: "हटाएँ",
        shortcuts: "कीबोर्ड शॉर्टकट",
        hideAiRender: "एआई रेंडर",
        renderAi: "इस दृश्य को AI के साथ प्रस्तुत करें",
        hideAssistant: "सहायक",
        showAssistant: "सहायक",
        export: "निर्यात",
        exportTooltip:
          "एक फ़ाइल के रूप में दृश्य या चयनित वस्तु को डाउनलोड करें",
        exportSelectionAs: "चयन {{format}}",
        exportSceneAs: "दृश्य {{format}}",
        saveChanges: "परिवर्तन सहेजें",
        noUnsavedChanges: "कोई भी बदलाव नहीं",
        save: "सहेजें",
        close: "संपादक बंद करें",
        duplicateSelected: "चयनित ऑब्जेक्ट को डुप्लिकेट करें",
        deleteSelected: "चयनित ऑब्जेक्ट को हटा दें",
        keepEditing: "संपादन रखें",
        reload: "रीलोड",
        undo: "Undo",
        undoNamed: "Undo {{label}}",
        redo: "रेडो",
        redoNamed: "रेडो {{label}}",
        renderBlender: "ब्लेंडर के साथ रेंडर",
        hideBlenderRender: "Hide Blender render",
        render: "रेंडर करें"
      },
      tools: {
        move: "ले जाना",
        rotate: "रोटे",
        scale: "स्केल"
      },
      space: {
        world: "विश्व",
        local: "स्थानीय",
        worldTooltip: "विश्व अंतरिक्ष: गिज़मो दृश्य अक्ष का अनुसरण करता है",
        localTooltip: "स्थानीय अंतरिक्ष: gizmo वस्तु का अनुसरण करता है",
        ariaLabel: "स्थान बदलना: {{space}}"
      },
      snap: {
        on: "पर",
        off: "बंद",
        toggle: "Toggle snapping",
        tooltip:
          "स्नैप करना {{state}}: {{translate}} इकाइयों, {{rotate}}°, {{scale}} स्केल. Ctrl को पलटने के लिए पकड़ो."
      },
      primitives: {
        box: "बॉक्स",
        sphere: "क्षेत्र",
        plane: "प्लेन",
        cylinder: "सिलेंडर",
        cone: "कोन",
        torus: "टोरस",
        directionalLight: "दिशात्मक प्रकाश",
        pointLight: "प्वाइंट लाइट",
        spotLight: "स्पॉट लाइट",
        empty: "खाली वस्तु",
        figure: "आकृति",
        camera: "कैमरा"
      },
      loading: {
        saving: "बचत",
        importing: "आयात मॉडल...",
        exporting: "निर्यात करना",
        loading: "लोड हो रहा है मॉडल..."
      },
      unsavedChanges: "असंतुष्ट परिवर्तन",
      scene: {
        title: "दृश्य",
        objectCount_one: "{{formattedCount}} वस्तु",
        objectCount_other: "{{formattedCount}} वस्तु"
      },
      dropModel: "इसे दृश्य में जोड़ने के लिए एक मॉडल ड्रॉप करें",
      externalChange:
        "यह मॉडल संपादक के बाहर बदल गया। बदलाव देखने के लिए पुनः लोड करें और अपने अख़बार संपादन को खो दें, या इसे बदलने के लिए बचायें।",
      inspector: "इंस्पेक्टर",
      resizeAiPanel: "एआई रेंडर पैनल का आकार बदलें",
      aiDescription:
        "एक छवि संपादन मॉडल के साथ एक तैयार छवि में वर्तमान दृश्य को चालू करें",
      resizeAssistant: "3D सहायक का आकार बदलें",
      assistant: "सहायक",
      closeConfirm: {
        title: "असुरक्षित परिवर्तन?",
        content:
          "संपादक को बंद करने के बाद से आखिरी सेव के बाद से बदलाव को खारिज कर दिया जाएगा।",
        discard: "बंद करें"
      },
      hints: {
        animationPreview:
          "Animation preview · gizmo छिपा हुआ है · बाकी के पोज़ पर लौटने के लिए बंद करो और संपादित करें",
        snapping:
          "करने के लिए स्नैप करना {{amount}} · Ctrl को स्वतंत्र रूप से स्थानांतरित करने के लिए जारी करें",
        holdCtrlToSnap: "Ctrl को स्नैप करने के लिए पकड़ो",
        selected:
          "{{tool}} (a){{space}}A squel squel squel squel squel squel squel sl sl sl sl sl sl sl sl sl sl sl sl sl s",
        navigation:
          "चयन करने के लिए क्लिक करें · ऑर्बिट को खींचें · पैन के लिए दाएं-ड्रैग · ज़ूम करने के लिए स्क्रॉल · शॉर्टकट के लिए प्रेस?"
      },
      history: {
        add: "जोड़ें {{name}}",
        delete: "हटाएँ {{name}}",
        duplicate: "डुप्लिकेट {{name}}",
        import: "आयात {{name}}",
        parent: "माता {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "आकार ब्लेंडर प्रतिपादन पैनल",
      blenderDescription:
        "पूर्ण गुणवत्ता पर ब्लेंडर के साथ दृश्य प्रस्तुत करें",
      exportDialog: {
        title: "3D मॉडल निर्यात करें",
        what: "क्या निर्यात करें",
        scene: "पूरा दृश्य",
        selection: "केवल चयन",
        format: "फ़ॉर्मेट",
        open: "निर्यात करें…"
      }
    },
    outliner: {
      objectLabel: "{{name}} (a){{type}}(a)",
      renameObject: "नाम बदलें {{name}}",
      hideObject: "वस्तु छुपाना",
      showObject: "वस्तु दिखाना",
      filterPlaceholder: "फ़िल्टर वस्तुएं",
      filterLabel: "फ़िल्टर दृश्य वस्तुएं",
      treeLabel: "दृश्य वस्तुएं",
      emptyTitle: "दृश्य खाली है",
      emptyDescription: "एक वस्तु बनाने के लिए ऐड का प्रयोग करें।",
      noMatches: 'कोई वस्तु नहीं "{{query}}”',
      actions: {
        rename: "नाम बदलें",
        duplicate: "डुप्लिकेट",
        focus: "ध्यान दें",
        show: "प्रदर्शन",
        hide: "छुपाना",
        moveToRoot: "रूट दृश्य",
        delete: "हटाएँ"
      }
    },
    aiRender: {
      maxReferences: "उपयोग करने के लिए {{count}} शैली संदर्भ।",
      errors: {
        upload: "छवि अपलोड नहीं की जा सकती है।",
        notImage: "{{name}} एक छवि नहीं है।",
        capture: "यह देखने का मौका नहीं मिला।",
        render: "प्रस्तुतकर्ता विफल रहा।",
        context: "3D संपादक दृश्य का AI प्रतिपादन विफल रहा"
      },
      dropReference: "एक शैली संदर्भ के रूप में एक छवि ड्रॉप",
      emptyTitle: "अभी तक कोई रेंडर नहीं",
      emptyDescription:
        "शॉट को व्यूपोर्ट में फ्रेम करें, फिर इसे एक छवि मॉडल के साथ प्रस्तुत करें।",
      renderAlt: "एआई रेंडर: {{caption}}",
      viewCaption: "{{pass}} दृष्टिकोण",
      referenceCount_one: "{{formattedCount}} शैली संदर्भ",
      referenceCount_other: "{{formattedCount}} शैली संदर्भ",
      promptPlaceholder:
        "तैयार छवि का वर्णन करें, उदाहरण के लिए मुलायम रिम लाइटिंग के साथ एक चाँदनी बेडरूम",
      promptLabel: "रेंडर प्रॉम्प्ट",
      model: "मॉडल",
      selectModel: "एक छवि मॉडल का चयन करें",
      sendModel: "मॉडल भेजें",
      passView: "{{pass}} दृष्टिकोण",
      passes: {
        shaded: {
          label: "छायांकित",
          hint: "जैसा कि आप इसे देखते हैं, उसके रंगों और रोशनी के साथ"
        },
        depth: {
          label: "गहराई",
          hint: "केवल कैमरे से दूरी, इसलिए मॉडल हर सतह को आविष्कार करता है"
        },
        normal: {
          label: "सामान्य",
          hint: "सतह की दिशा केवल इसलिए मॉडल आकार रखता है और सामग्री को आविष्कार करता है"
        }
      },
      references: "शैली संदर्भ",
      uploadReference: "एक शैली संदर्भ छवि अपलोड करें",
      referenceHint:
        "यहां एक छवि ड्रॉप करें, या नीचे एक रेंडर का उपयोग करें, ताकि शॉट के पार एक नज़र रख सकें।",
      referenceAlt: "शैली संदर्भ {{name}}",
      removeReference: "संदर्भ निकालें",
      removeReferenceNamed: "शैली संदर्भ निकालें {{name}}",
      render: "इस दृश्य को प्रस्तुत करें",
      rendering: "इस दृश्य को प्रस्तुत करना ...",
      useRenderReference:
        "इस प्रतिपादन को एक शैली संदर्भ के रूप में उपयोग करें",
      modelRequired: "एक छवि मॉडल चुनें जो छवियों को संपादित कर सकता है।",
      earlierRenders: "इससे पहले रेंडर",
      showRender: "प्रस्तुत करना: {{caption}}",
      failed: "विफल",
      shot: {
        title: "शॉट",
        frame: "फ़्रेम",
        aspectViewport: "पूरे viewport",
        lens: "लेंस",
        lensFree: "फ्री",
        lensFreeHint: "फ्री लेंस, संपादक का अपना दृष्टिकोण",
        lensMm: "{{mm}} मिमी",
        views: {
          front: "सामने",
          right: "साइड",
          top: "शीर्ष"
        },
        frameAll: "सभी फ्रेम",
        save: "शॉट सहेजें",
        savedName: "शॉट {{index}}",
        restore: "जाने {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "अभी तक कोई ब्लेंडर प्रस्तुत नहीं करता है",
      emptyDescription:
        "शॉट और रेंडर सेटिंग्स को सेट करें, फिर ब्लेंडर के साथ दृश्य प्रस्तुत करें।",
      rendering: "ब्लेंडर दृश्य प्रस्तुत कर रहा है ...",
      cancel: "रद्द करना",
      renderAlt: "ब्लेंडर रेंडर: {{caption}}",
      caption:
        "{{engine}} · · · · · · · · · · · · · · · · · · · · · · · · {{width}} × {{height}} · · · · · · · · · · · · · · · · · · · · · · · · {{samples}} नमूने",
      sections: {
        render: "रेंडर",
        output: "उत्पादन",
        camera: "कैमरा",
        lighting: "प्रकाश",
        advanced: "उन्नत"
      },
      fields: {
        engine: "इंजन",
        samples: "नमूने",
        denoise: "डेनोइस",
        width: "चौड़ाई",
        height: "ऊंचाई",
        resolutionPercentage: "स्केल %",
        transparent: "पारदर्शी पृष्ठभूमि",
        backgroundColor: "पृष्ठभूमि",
        azimuth: "अज़ीमथ",
        elevation: "उत्थापन",
        fov: "देखने का क्षेत्र",
        zoom: "ज़ूम",
        lighting: "पूर्व निर्धारित",
        lightIntensity: "तीव्रता",
        timeout: "टाइमआउट (s)"
      },
      engines: {
        eevee: "EVI",
        cycles: "चक्र"
      },
      engineHints: {
        eevee: "फास्ट, रियल टाइम गुणवत्ता",
        cycles: "पथ का पता लगाया, धीमी और अधिक यथार्थवादी"
      },
      cameras: {
        view: "यह दृश्य",
        scene: "दृश्य कैमरा",
        orbit: "कक्षा"
      },
      cameraHints: {
        view: "जैसा कि आप इसे देख रहे हैं, दृश्यपोर्ट कैमरे से रेंडर",
        scene: "दृश्य में पहले कैमरे से रेंडर",
        orbit: "नीचे सेट कोण से पूरे दृश्य को फ्रेम करें"
      },
      lighting: {
        studio: "स्टूडियो",
        soft: "शीतल",
        flat: "फ्लैट"
      },
      lightingHint:
        "ब्लेंडर केवल तभी प्रीसेट का उपयोग करता है जब दृश्य की रोशनी नहीं होती है।",
      matchView: "मैच दृश्य पहलू",
      formatHint:
        "रेंडर्स को आपकी संपत्ति में पीएनजी छवियों के रूप में बचाया जाता है।",
      render: "ब्लेंडर के साथ रेंडर",
      requirement: "मशीन पर ब्लेंडर 5.2 या नए की जरूरत है जो नोडटूल चलाता है।",
      earlierRenders: "इससे पहले रेंडर",
      showRender: "प्रस्तुत करना: {{caption}}",
      failed: "विफल",
      errors: {
        export: "दृश्य निर्यात नहीं किया जा सकता है।",
        render: "ब्लेंडर रेंडर विफल हो गया।",
        context: "3D संपादक दृश्य का ब्लेंडर प्रतिपादन विफल रहा"
      }
    },
    properties: {
      change: "परिवर्तन {{label}}",
      reset: "रीसेट करें {{label}}",
      toggle: "Toggle {{label}}",
      emptyTitle: "कुछ भी नहीं चुना",
      emptyDescription:
        "इसके निरीक्षण के लिए व्यूपोर्ट या दृश्य सूची में किसी वस्तु पर क्लिक करें।",
      editGeometry: "ज्यामिति",
      name: "नाम",
      rename: "नाम बदलें",
      transform: "रूपांतरण",
      position: "स्थिति",
      rotation: "घुमाव",
      scale: "स्केल",
      light: "प्रकाश",
      color: "रंग",
      intensity: "तीव्रता",
      range: "रेंज",
      decay: "Decay",
      angle: "कोण",
      penumbra: "पेन्यूम्ब्रा",
      figure: "आकृति",
      figureBody: "शरीर",
      figureBodies: {
        male: "पुरुष",
        female: "महिला",
        child: "बच्चा"
      },
      figurePose: "मुद्रा",
      figurePoses: {
        stand: "खड़ा",
        sit: "बैठा",
        walk: "चलता",
        run: "दौड़ता",
        lie: "लेटा"
      },
      figureHeight: "ऊँचाई",
      figureLabel: "लेबल",
      figureEntity: "कास्ट एंटिटी ID",
      camera: "कैमरा",
      cameraFov: "दृश्य क्षेत्र",
      cameraAspect: "पक्षानुपात",
      cameraNear: "निकट",
      cameraFar: "दूर",
      geometry: "ज्यामिति",
      material: "सामग्री",
      slot: "स्लॉट",
      materialSlot: "सामग्री स्लॉट",
      rendering: "प्रतिपादन",
      visible: "दृश्य",
      castShadow: "कास्ट छाया",
      receiveShadow: "छाया प्राप्त करना",
      frustumCull: "Frustum cull",
      renderOrder: "रेंडर ऑर्डर",
      opacity: "ओपेसी",
      alphaTest: "अल्फा टेस्ट",
      side: "साइड",
      sideOptions: {
        front: "सामने",
        back: "वापस",
        double: "डबल"
      },
      materialNumbers: {
        metalness: "धातु",
        roughness: "रफनेस",
        emissiveIntensity: "उत्सर्जन",
        ior: "IOR",
        reflectivity: "परावर्तन",
        specularIntensity: "वर्णक्रमीय",
        clearcoat: "क्लीयरकोट",
        clearcoatRoughness: "क्लियरकोट खुरदरापन",
        sheen: "शीन",
        sheenRoughness: "शीन खुरदरापन",
        transmission: "ट्रांसमिशन",
        thickness: "मोटाई",
        iridescence: "इरिड्सेंस",
        iridescenceIOR: "Iridescence IOR",
        dispersion: "फैलाव"
      },
      materialColors: {
        color: "बेस रंग",
        emissive: "भावपूर्ण",
        sheenColor: "शीन रंग",
        specularColor: "वर्णक्रमीय",
        attenuationColor: "क्षीणन रंग"
      },
      materialFlags: {
        transparent: "पारदर्शी",
        wireframe: "वायरफ्रेम",
        flatShading: "फ्लैट छायांकन",
        vertexColors: "वर्टेक्स रंग",
        depthTest: "गहराई परीक्षण",
        depthWrite: "गहराई लेखन"
      },
      geometryParams: {
        width: "चौड़ाई",
        height: "ऊंचाई",
        depth: "गहराई",
        widthSegments: "चौड़ाई खंड",
        heightSegments: "ऊंचाई खंड",
        depthSegments: "गहराई खंड",
        radius: "त्रिज्या",
        phiStart: "फी प्रारंभ",
        phiLength: "फी लम्बाई",
        thetaStart: "Theta start",
        thetaLength: "Theta length",
        radiusTop: "शीर्ष त्रिज्या",
        radiusBottom: "नीचे त्रिज्या",
        radialSegments: "रेडियल खंड",
        tubularSegments: "ट्यूबलर सेगमेंट",
        tube: "ट्यूब",
        arc: "आर्क"
      }
    }
  },
  common: {
    cancel: "रद्द करें"
  },
  transformWithWorkflow: {
    open: "वर्कफ़्लो के साथ रूपांतरण ...",
    sceneName: "3D दृश्य"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "संपत्ति लोड नहीं है।",
      saved: "सेव {{name}}A.",
      model: "3D मॉडल",
      asset: "3D परिसंपत्ति"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "एनिमेशन पूर्वावलोकन",
      pause: "Pause एनिमेशन",
      play: "एनीमेशन",
      stop: "रुकें और बाकी के पोज़ पर लौटें",
      clip: "क्लिप",
      clipNumber_one: "क्लिप {{count}}",
      clipNumber_other: "क्लिप {{count}}",
      defaultName: "एनिमेशन",
      time: "समय",
      duration: "{{current}} / {{duration}} S"
    },
    contextMenu: {
      duplicate: "डुप्लिकेट",
      frameSelection: "फ्रेम चयन",
      hide: "छुपाना",
      delete: "हटाएँ"
    },
    lightGizmo: {
      select: "चयन {{name}}"
    },
    shortcuts: {
      title: "3D संपादक शॉर्टकट",
      groups: {
        General: "जनरल",
        Transform: "रूपांतरण",
        Selection: "चयन",
        View: "देखें"
      },
      actions: {
        undo: "Undo",
        redo: "रेडो",
        save: "सहेजें",
        showShortcuts: "कीबोर्ड शॉर्टकट",
        translate: "उपकरण",
        rotate: "रोटेट टूल",
        scale: "स्केल टूल",
        toggleSpace: "Toggle the local/World space",
        toggleSnap: "Toggle snapping (Ctrl को उलटा करने के लिए देखें)",
        duplicate: "डुप्लिकेट",
        delete: "हटाएँ",
        deselect: "Deselect",
        hide: "चयनित / दिखाना",
        unhideAll: "सब दिखाओ",
        focusSelection: "फ्रेम चयन",
        frameAll: "सभी फ्रेम",
        viewFront: "फ्रंट व्यू",
        viewBack: "पिछला दृश्य",
        viewRight: "सही दृश्य",
        viewLeft: "वामपंथी दृष्टिकोण",
        viewTop: "शीर्ष दृश्य",
        viewBottom: "नीचे का दृश्य",
        toggleGrid: "Toggle ग्रिड",
        toggleWireframe: "Toggle wireframe ओवरले"
      },
      orbitPanZoom: "कक्षा / पैन / ज़ूम",
      orbitPanZoomHint: "बाएं / दाएं खींचें, पहिया",
      scrubValue: "स्क्रब एक मूल्य",
      scrubValueHint: "X / Y / Z लेबल खींचें"
    },
    statusBar: {
      noSelection: "कोई चयन नहीं",
      sceneStatistics: "दृश्य आंकड़े",
      stats:
        "वस्तुएं {{objects}}  · मेष {{meshes}}  लाइट्स {{lights}}  · Vert {{vertices}}  · त्रिशंकु {{triangles}}"
    },
    viewport: {
      front: "सामने",
      back: "वापस",
      right: "अधिकार",
      left: "लेफ्ट",
      top: "शीर्ष",
      bottom: "नीचे",
      view: "कैमरा",
      cameraViews: "कैमरा दृष्टिकोण",
      frameAll: "सभी फ्रेम",
      frameAllObjects: "सभी वस्तुओं को फ्रेम करें",
      frameSelection: "फ्रेम चयन",
      grid: "ग्रिड",
      wireframeOverlay: "वायरफ्रेम ओवरले",
      lightIcons: "लाइट आइकन"
    }
  }
};
