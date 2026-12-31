export default {
  "i18n-cont-model-editor-11": {
    modelEditor: {
      title: "3D نموذج",
      errors: {
        captureNotReady: "إطار العرض 3D ليس جاهزًا للالتقاط بعد.",
        loadUnsupported: "فشل تحميل الموديل 3D. يتم دعم ملفات .glb و.gltf فقط.",
        readModel: "لا يمكن قراءة النموذج.",
        chooseModelFile: "اختر ملف {{formats}} لإضافته إلى المشهد.",
        notModelFile: "{{name}} ليس نموذجًا {{formats}}.",
        exportModel: "لا يمكن تصدير النموذج.",
        exportContext: "لا يمكن تصدير النموذج 3D من المحرر 3D.",
        loadContext: "تعذر تحميل النموذج 3D في المحرر 3D.",
        saveContext: "لا يمكن حفظ النموذج 3D من المحرر 3D.",
        importFailed: "فشل الاستيراد: {{error}}",
        exportFailed: "فشل التصدير: {{error}}",
        saveFailed: "فشل الحفظ: {{error}}",
        openTitle: "لا يمكن فتح هذا النموذج"
      },
      actions: {
        show: "عرض",
        hide: "إخفاء",
        rename: "إعادة تسمية",
        showAll: "إظهار الكل",
        add: "أضف",
        addTooltip: "أضف كائنًا في وسط العرض",
        importModel: "نموذج الاستيراد...",
        importModelFile: "استيراد ملف النموذج",
        duplicate: "إنشاء نسخة",
        delete: "حذف",
        shortcuts: "اختصارات لوحة المفاتيح",
        hideAiRender: "إخفاء عرض AI",
        renderAi: "قم بعرض هذا العرض باستخدام AI",
        hideAssistant: "إخفاء المساعد",
        showAssistant: "إظهار المساعد",
        export: "تصدير",
        exportTooltip: "قم بتنزيل المشهد أو الكائن المحدد كملف",
        exportSelectionAs: "الاختيار كـ {{format}}",
        exportSceneAs: "المشهد كـ {{format}}",
        saveChanges: "حفظ التغييرات",
        noUnsavedChanges: "لا توجد تغييرات غير محفوظة",
        save: "حفظ",
        close: "إغلاق المحرر",
        duplicateSelected: "تكرار الكائن المحدد",
        deleteSelected: "حذف الكائن المحدد",
        keepEditing: "استمر في التحرير",
        reload: "إعادة تحميل",
        undo: "تراجع",
        undoNamed: "تراجع {{label}}",
        redo: "إعادة",
        redoNamed: "إعادة {{label}}",
        renderBlender: "تقديم مع Blender",
        hideBlenderRender: "إخفاء عرض Blender",
        render: "تقديم"
      },
      tools: {
        move: "تحرك",
        rotate: "تدوير",
        scale: "مقياس"
      },
      space: {
        world: "العالم",
        local: "محلي",
        worldTooltip: "الفضاء العالمي: الأداة تتبع محاور المشهد",
        localTooltip: "المساحة المحلية: الأداة تتبع الكائن",
        ariaLabel: "مساحة التحويل: {{space}}"
      },
      snap: {
        on: "على",
        off: "خارج",
        toggle: "تبديل الالتقاط",
        tooltip:
          "الالتقاط {{state}}: {{translate}} وحدة، {{rotate}}°، مقياس {{scale}}. اضغط باستمرار على Ctrl للعكس."
      },
      primitives: {
        box: "صندوق",
        sphere: "المجال",
        plane: "طائرة",
        cylinder: "اسطوانة",
        cone: "مخروط",
        torus: "تورس",
        directionalLight: "ضوء اتجاهي",
        pointLight: "ضوء النقطة",
        spotLight: "بقعة ضوء",
        empty: "كائن فارغ",
        figure: "الشكل",
        camera: "الكاميرا"
      },
      loading: {
        saving: "جارٍ الحفظ…",
        importing: "جارٍ استيراد النموذج...",
        exporting: "جارٍ التصدير…",
        loading: "جارٍ تحميل النموذج…"
      },
      unsavedChanges: "التغييرات غير المحفوظة",
      scene: {
        title: "المشهد",
        objectCount_one: "{{formattedCount}} كائن",
        objectCount_other: "{{formattedCount}} كائن",
        objectCount_zero: "{{formattedCount}} كائنات",
        objectCount_two: "{{formattedCount}} كائنات",
        objectCount_few: "{{formattedCount}} كائنات",
        objectCount_many: "{{formattedCount}} كائن"
      },
      dropModel: "قم بإسقاط نموذج لإضافته إلى المشهد",
      externalChange:
        "تغير هذا النموذج خارج المحرر. أعد التحميل لرؤية التغيير وستفقد تعديلاتك غير المحفوظة، أو احفظه لاستبداله.",
      inspector: "مفتش",
      resizeAiPanel: "تغيير حجم لوحة العرض AI",
      aiDescription:
        "قم بتحويل العرض الحالي إلى صورة نهائية باستخدام نموذج تحرير الصور",
      resizeAssistant: "تغيير حجم 3D مساعد",
      assistant: "مساعد",
      closeConfirm: {
        title: "هل تريد تجاهل التغييرات غير المحفوظة؟",
        content:
          "سيؤدي إغلاق المحرر الآن إلى تجاهل التغييرات التي تم إجراؤها منذ آخر عملية حفظ.",
        discard: "تجاهل وأغلق"
      },
      hints: {
        animationPreview:
          "معاينة الرسوم المتحركة · الأداة مخفية · توقف للعودة إلى الوضع الباقي وتحريره",
        snapping: "الانطباق على {{amount}} · حرر Ctrl للتحرك بحرية",
        holdCtrlToSnap: "اضغط باستمرار على Ctrl للالتقاط",
        selected:
          "{{tool}} ({{space}}) · اسحب الأداة، اضغط باستمرار على Ctrl للالتقاط · F للإطار · Ctrl+D للتكرار · Del للحذف",
        navigation:
          "انقر لتحديد · اسحب إلى المدار · اسحب بزر الماوس الأيمن للتحريك · قم بالتمرير للتكبير/التصغير · اضغط؟ للاختصارات"
      },
      history: {
        add: "اضافة {{name}}",
        delete: "حذف {{name}}",
        duplicate: "مكررة {{name}}",
        import: "استيراد {{name}}",
        parent: "الوالد {{name}}",
        transform: "{{verb}} {{name}}"
      },
      resizeBlenderPanel: "تغيير حجم لوحة العرض Blender",
      blenderDescription: "قم بعرض المشهد بـ Blender بالجودة الكاملة",
      exportDialog: {
        title: "تصدير 3D نموذج",
        what: "ما للتصدير",
        scene: "المشهد كله",
        selection: "الاختيار فقط",
        format: "التنسيق",
        open: "تصدير…"
      }
    },
    outliner: {
      objectLabel: "{{name}} ({{type}})",
      renameObject: "إعادة تسمية {{name}}",
      hideObject: "إخفاء الكائن",
      showObject: "إظهار الكائن",
      filterPlaceholder: "تصفية الكائنات",
      filterLabel: "تصفية كائنات المشهد",
      treeLabel: "كائنات المشهد",
      emptyTitle: "المشهد فارغ",
      emptyDescription: "استخدم إضافة لإنشاء كائن.",
      noMatches: 'لا توجد كائنات تطابق "{{query}}"',
      actions: {
        rename: "إعادة تسمية",
        duplicate: "إنشاء نسخة",
        focus: "التركيز في إطار العرض",
        show: "عرض",
        hide: "إخفاء",
        moveToRoot: "الانتقال إلى جذر المشهد",
        delete: "حذف"
      }
    },
    aiRender: {
      maxReferences: "استخدم ما يصل إلى {{count}} مرجعًا للأسلوب.",
      errors: {
        upload: "لا يمكن تحميل الصورة.",
        notImage: "{{name}} ليست صورة.",
        capture: "لا يمكن التقاط إطار العرض.",
        render: "فشل العرض.",
        context: "فشل عرض AI لعرض المحرر 3D."
      },
      dropReference: "قم بإسقاط صورة كمرجع للنمط",
      emptyTitle: "لا يوجد عروض بعد",
      emptyDescription:
        "قم بتأطير اللقطة في إطار العرض، ثم قم بتجسيدها باستخدام نموذج صورة.",
      renderAlt: "AI تقديم: {{caption}}",
      viewCaption: "{{pass}} مشاهدة",
      referenceCount_one: "{{formattedCount}} مرجع النمط",
      referenceCount_other: "{{formattedCount}} مرجع للأسلوب",
      referenceCount_zero: "{{formattedCount}} مراجع للأسلوب",
      referenceCount_two: "{{formattedCount}} مراجع النمط",
      referenceCount_few: "{{formattedCount}} مراجع للأسلوب",
      referenceCount_many: "{{formattedCount}} مرجعًا للأسلوب",
      promptPlaceholder:
        "وصف الصورة النهائية، e.g. غرفة نوم مضاءة بضوء القمر مع إضاءة حافة ناعمة",
      promptLabel: "رندر prompt",
      model: "نموذج",
      selectModel: "حدد نموذج الصورة",
      sendModel: "أرسل النموذج",
      passView: "{{pass}} مشاهدة",
      passes: {
        shaded: {
          label: "مظللة",
          hint: "إطار العرض كما ترونه بألوانه وأضوائه"
        },
        depth: {
          label: "العمق",
          hint: "المسافة من الكاميرا فقط، لذلك يخترع النموذج كل سطح"
        },
        normal: {
          label: "الأعراف",
          hint: "الاتجاه السطحي فقط، فيحافظ النموذج على الأشكال ويخترع المواد"
        }
      },
      references: "مراجع النمط",
      uploadReference: "قم بتحميل صورة مرجعية للنمط",
      referenceHint:
        "قم بإسقاط صورة هنا، أو استخدم العرض أدناه، لإلقاء نظرة على اللقطات.",
      referenceAlt: "مرجع النمط {{name}}",
      removeReference: "إزالة المرجع",
      removeReferenceNamed: "إزالة مرجع النمط {{name}}",
      render: "تقديم هذا الرأي",
      rendering: "تقديم هذا المنظر…",
      useRenderReference: "استخدم هذا العرض كمرجع للنمط",
      modelRequired: "اختر نموذج صورة يمكنه تحرير الصور.",
      earlierRenders: "العروض السابقة",
      showRender: "عرض العرض: {{caption}}",
      failed: "فشل",
      shot: {
        title: "طلقة",
        frame: "الإطار",
        aspectViewport: "إطار العرض بأكمله",
        lens: "عدسة",
        lensFree: "مجاني",
        lensFreeHint: "عدسة مجانية، وجهة نظر المحرر الخاصة",
        lensMm: "{{mm}} ملم",
        views: {
          front: "الجبهة",
          right: "الجانب",
          top: "أعلى"
        },
        frameAll: "تأطير الكل",
        save: "حفظ النار",
        savedName: "طلقة {{index}}",
        restore: "اذهب الى {{name}}"
      }
    },
    blenderRender: {
      emptyTitle: "لم يتم عرض Blender حتى الآن",
      emptyDescription:
        "قم بإعداد اللقطة وإعدادات العرض، ثم قم بعرض المشهد باستخدام Blender.",
      rendering: "Blender يعرض المشهد…",
      cancel: "إلغاء العرض",
      renderAlt: "Blender تقديم: {{caption}}",
      caption: "{{engine}} · {{width}} × {{height}} · {{samples}} عينات",
      sections: {
        render: "تقديم",
        output: "الإخراج",
        camera: "الكاميرا",
        lighting: "الإضاءة",
        advanced: "متقدم"
      },
      fields: {
        engine: "المحرك",
        samples: "عينات",
        denoise: "دينواز",
        width: "العرض",
        height: "الارتفاع",
        resolutionPercentage: "المقياس %",
        transparent: "خلفية شفافة",
        backgroundColor: "الخلفية",
        azimuth: "السمت",
        elevation: "الارتفاع",
        fov: "مجال الرؤية",
        zoom: "تكبير",
        lighting: "محددة مسبقا",
        lightIntensity: "الشدة",
        timeout: "المهلة (المهلات)"
      },
      engines: {
        eevee: "EEVEE",
        cycles: "دورات"
      },
      engineHints: {
        eevee: "جودة سريعة وفي الوقت الحقيقي",
        cycles: "المسار الذي تم تتبعه، أبطأ وأكثر واقعية"
      },
      cameras: {
        view: "هذا الرأي",
        scene: "كاميرا المشهد",
        orbit: "مدار"
      },
      cameraHints: {
        view: "قم بالتصيير من كاميرا منفذ العرض كما تراها الآن",
        scene: "عرض من الكاميرا الأولى في المشهد",
        orbit: "قم بإطار المشهد بأكمله من الزاوية المبينة أدناه"
      },
      lighting: {
        studio: "استوديو",
        soft: "ناعم",
        flat: "شقة"
      },
      lightingHint:
        "Blender يستخدم الإعداد المسبق فقط عندما لا يكون للمشهد أضواء خاصة به.",
      matchView: "مطابقة جانب العرض",
      formatHint: "يتم حفظ العروض كـ PNG صورة في أصولك.",
      render: "تقديم مع Blender",
      requirement:
        "الاحتياجات Blender 5.2 أو الأحدث على الجهاز الذي يعمل بنظام NodeTool.",
      earlierRenders: "العروض السابقة",
      showRender: "عرض العرض: {{caption}}",
      failed: "فشل",
      errors: {
        export: "لا يمكن تصدير المشهد.",
        render: "فشل العرض Blender.",
        context: "فشل عرض Blender لمشهد المحرر 3D."
      }
    },
    properties: {
      change: "تغيير {{label}}",
      reset: "إعادة تعيين {{label}}",
      toggle: "تبديل {{label}}",
      emptyTitle: "لم يتم تحديد أي شيء",
      emptyDescription: "انقر فوق كائن في إطار العرض أو قائمة المشهد لفحصه.",
      editGeometry: "تحرير الهندسة",
      name: "الاسم",
      rename: "إعادة تسمية",
      transform: "تحويل",
      position: "الموقع",
      rotation: "دوران",
      scale: "مقياس",
      light: "ضوء",
      color: "اللون",
      intensity: "الشدة",
      range: "النطاق",
      decay: "الاضمحلال",
      angle: "زاوية",
      penumbra: "الظل الجزئي",
      figure: "الشكل",
      figureBody: "الجسم",
      figureBodies: {
        male: "ذكر",
        female: "أنثى",
        child: "طفل"
      },
      figurePose: "تشكل",
      figurePoses: {
        stand: "قف",
        sit: "اجلس",
        walk: "المشي",
        run: "تنفيذ",
        lie: "كذب"
      },
      figureHeight: "الارتفاع",
      figureLabel: "التسمية",
      figureEntity: "كيان الزهر ID",
      camera: "الكاميرا",
      cameraFov: "مجال الرؤية",
      cameraAspect: "نسبة الارتفاع",
      cameraNear: "قريب",
      cameraFar: "بعيدا",
      geometry: "الهندسة",
      material: "مادة",
      slot: "فتحة",
      materialSlot: "فتحة المواد",
      rendering: "التقديم",
      visible: "مرئية",
      castShadow: "يلقي الظل",
      receiveShadow: "تلقي الظل",
      frustumCull: "إعدام فروستوم",
      renderOrder: "تقديم الطلب",
      opacity: "العتامة",
      alphaTest: "اختبار ألفا",
      side: "الجانب",
      sideOptions: {
        front: "الجبهة",
        back: "ارجع",
        double: "مزدوج"
      },
      materialNumbers: {
        metalness: "معدنة",
        roughness: "خشونة",
        emissiveIntensity: "الانبعاثات",
        ior: "IOR",
        reflectivity: "الانعكاسية",
        specularIntensity: "براق",
        clearcoat: "كليركوت",
        clearcoatRoughness: "خشونة المعطف الشفاف",
        sheen: "شين",
        sheenRoughness: "خشونة اللمعان",
        transmission: "انتقال",
        thickness: "سمك",
        iridescence: "التقزح اللوني",
        iridescenceIOR: "التقزح اللوني IOR",
        dispersion: "التشتت"
      },
      materialColors: {
        color: "اللون الأساسي",
        emissive: "انبعاثية",
        sheenColor: "لون لمعان",
        specularColor: "براق",
        attenuationColor: "لون التوهين"
      },
      materialFlags: {
        transparent: "شفاف",
        wireframe: "الإطار السلكي",
        flatShading: "تظليل مسطح",
        vertexColors: "ألوان فيرتكس",
        depthTest: "اختبار العمق",
        depthWrite: "عمق الكتابة"
      },
      geometryParams: {
        width: "العرض",
        height: "الارتفاع",
        depth: "العمق",
        widthSegments: "شرائح العرض",
        heightSegments: "قطاعات الارتفاع",
        depthSegments: "قطاعات العمق",
        radius: "نصف القطر",
        phiStart: "بداية فاي",
        phiLength: "طول فاي",
        thetaStart: "بداية ثيتا",
        thetaLength: "طول ثيتا",
        radiusTop: "نصف القطر العلوي",
        radiusBottom: "نصف القطر السفلي",
        radialSegments: "قطاعات شعاعية",
        tubularSegments: "قطاعات أنبوبي",
        tube: "أنبوب",
        arc: "قوس"
      }
    }
  },
  common: {
    cancel: "إلغاء"
  },
  transformWithWorkflow: {
    open: "تحويل مع workflow…",
    sceneName: "3D مشهد"
  },
  "i18n-next51": {
    model3d: {
      assetNotLoaded: "لم يتم تحميل الأصول.",
      saved: "محفوظ {{name}}.",
      model: "3D نموذج",
      asset: "3D أصول"
    }
  },
  "i18n-next38": {
    animation: {
      preview: "معاينة الرسوم المتحركة",
      pause: "وقفة الرسوم المتحركة",
      play: "تشغيل الرسوم المتحركة",
      stop: "توقف ثم عد إلى وضعية الراحة",
      clip: "مقطع",
      clipNumber_one: "مقطع {{count}}",
      clipNumber_other: "مقطع {{count}}",
      clipNumber_zero: "مقطع {{count}}",
      clipNumber_two: "مقطع {{count}}",
      clipNumber_few: "مقطع {{count}}",
      clipNumber_many: "مقطع {{count}}",
      defaultName: "الرسوم المتحركة",
      time: "وقت الرسوم المتحركة",
      duration: "{{current}} / {{duration}} ق"
    },
    contextMenu: {
      duplicate: "إنشاء نسخة",
      frameSelection: "اختيار الإطار",
      hide: "إخفاء",
      delete: "حذف"
    },
    lightGizmo: {
      select: "اختر {{name}}"
    },
    shortcuts: {
      title: "3D اختصارات المحرر",
      groups: {
        General: "عام",
        Transform: "تحويل",
        Selection: "التحديد",
        View: "عرض"
      },
      actions: {
        undo: "تراجع",
        redo: "إعادة",
        save: "حفظ",
        showShortcuts: "اختصارات لوحة المفاتيح",
        translate: "أداة التحرك",
        rotate: "أداة التدوير",
        scale: "أداة القياس",
        toggleSpace: "تبديل المساحة المحلية / العالمية",
        toggleSnap: "تبديل الالتقاط (اضغط باستمرار على Ctrl للعكس)",
        duplicate: "إنشاء نسخة",
        delete: "حذف",
        deselect: "قم بإلغاء التحديد",
        hide: "إخفاء/إظهار المحدد",
        unhideAll: "إظهار الكل",
        focusSelection: "اختيار الإطار",
        frameAll: "تأطير الكل",
        viewFront: "منظر أمامي",
        viewBack: "عرض خلفي",
        viewRight: "الرأي الصحيح",
        viewLeft: "عرض اليسار",
        viewTop: "منظر علوي",
        viewBottom: "منظر سفلي",
        toggleGrid: "تبديل الشبكة",
        toggleWireframe: "تبديل تراكب الإطار السلكي"
      },
      orbitPanZoom: "المدار / عموم / التكبير",
      orbitPanZoomHint: "السحب يسار / يمين، عجلة",
      scrubValue: "فرك قيمة",
      scrubValueHint: "اسحب علامة X / Y / Z"
    },
    statusBar: {
      noSelection: "لا يوجد اختيار",
      sceneStatistics: "إحصائيات المشهد",
      stats:
        "الكائنات {{objects}} · الشبكات {{meshes}} · الأضواء {{lights}} · فيرتس {{vertices}} · تريس {{triangles}}"
    },
    viewport: {
      front: "الجبهة",
      back: "ارجع",
      right: "صحيح",
      left: "اليسار",
      top: "أعلى",
      bottom: "أسفل",
      view: "الكاميرا",
      cameraViews: "مشاهدات الكاميرا",
      frameAll: "تأطير الكل",
      frameAllObjects: "تأطير كافة الكائنات",
      frameSelection: "اختيار الإطار",
      grid: "الشبكة",
      wireframeOverlay: "تراكب الإطار السلكي",
      lightIcons: "أيقونات ضوئية"
    }
  }
};
