export default {
  "audio": {
    "couldNotOpen": "لا يمكن فتح محرر الصوت",
    "decodeFailed": "لا يمكن فك تشفير الصوت.",
    "done": "تم",
    "noUrl": "لا يحتوي هذا الأصل الصوتي على URL للتحميل.",
    "fetchFailed": "فشل جلب الصوت (HTTP {{status}})",
    "dragHint": "اسحب للتحديد، انقر للبحث",
    "selection": "التحديد {{start}} – {{end}} · {{duration}}",
    "effectFailed": "فشل تأثير محرر الصوت",
    "webAudioUnavailable": "صوت الويب API غير متوفر"
  },
  "toolbar": {
    "audioEdits": "تعديلات الصوت",
    "history": "التاريخ",
    "selectionEdits": "تعديلات التحديد",
    "levelEdits": "تعديلات المستوى",
    "undo": "تراجع",
    "redo": "إعادة",
    "trim": "تقليم للاختيار",
    "delete": "حذف التحديد",
    "silence": "اختيار الصمت",
    "fadeIn": "تتلاشى في الاختيار",
    "fadeOut": "إخفاء التحديد",
    "normalize": "تطبيع {{scope}}",
    "amplify": "تضخيم {{scope}}",
    "quieten": "تهدئة {{scope}}",
    "reverse": "عكس {{scope}}",
    "normalizeLabel": "تطبيع",
    "amplifyLabel": "تضخيم",
    "quietenLabel": "تهدئة",
    "reverseLabel": "عكس",
    "effects": "التأثيرات",
    "done": "تم",
    "save": "حفظ",
    "saving": "جارٍ الحفظ…",
    "saveUnavailable": "متاح بمجرد تحميل الصوت",
    "transform": "تحويل مع workflow…"
  },
  "transport": {
    "playbackPosition": "موقف التشغيل",
    "transport": "النقل",
    "stop": "إيقاف العملية",
    "pause": "إيقاف التشغيل مؤقتًا",
    "play": "التشغيل",
    "loop": "كرر التشغيل",
    "loopOn": "حلقة على",
    "loopOff": "حلقة قبالة",
    "zoom": "تكبير",
    "zoomOut": "تصغير",
    "waveformZoom": "تكبير الموجي",
    "zoomIn": "تكبير",
    "fit": "يصلح للنافذة"
  },
  "effectDialog": {
    "selectionScope": "ينطبق على الاختيار.",
    "clipScope": "ينطبق على المقطع كاملا",
    "failureSummary": "فشل تأثير محرر الصوت \"{{effect}}\".",
    "stopPreview": "إيقاف المعاينة",
    "preview": "معاينة",
    "reset": "إعادة التعيين إلى الإعدادات الافتراضية",
    "cancel": "إلغاء",
    "applying": "جارٍ التقديم…",
    "apply": "تطبيق",
    "previewLimit_one": "يتم تشغيل المعاينة حتى أول {{count}} ثانية.",
    "previewLimit_other": "يتم تشغيل المعاينة حتى أول {{count}} ثانية.",
    "previewLimit_zero": "يتم تشغيل المعاينة حتى أول {{count}} ثانية.",
    "previewLimit_two": "يتم تشغيل المعاينة حتى أول {{count}} ثانية.",
    "previewLimit_few": "يتم تشغيل المعاينة حتى أول {{count}} ثوانٍ.",
    "previewLimit_many": "يتم تشغيل المعاينة حتى أول {{count}} ثانية."
  },
  "effects": {
    "params": {
      "mix": "مزيج",
      "low": "منخفض (80 Hz)",
      "lowMid": "منتصف منخفض (250 Hz)",
      "mid": "منتصف (1 kHz)",
      "highMid": "منتصف مرتفع (4 kHz)",
      "high": "عالية (12 kHz)",
      "frequency": "التردد",
      "thresholdDb": "العتبة",
      "ratio": "نسبة",
      "kneeDb": "الركبة",
      "attackMs": "هجوم",
      "releaseMs": "الافراج",
      "makeupDb": "مكسب مكياج",
      "inputDb": "كسب المدخلات",
      "ceilingDb": "السقف",
      "reductionDb": "تخفيض",
      "holdMs": "عقد",
      "decay": "الاضمحلال",
      "preDelayMs": "تأخير مسبق",
      "tone": "نغمة",
      "delayMs": "تأخير",
      "feedback": "ردود الفعل",
      "rateHz": "معدل",
      "depthMs": "العمق",
      "driveDb": "قيادة",
      "outputDb": "الإخراج",
      "bits": "عمق بت",
      "downsample": "الاختزال",
      "depth": "العمق",
      "rate": "السرعة"
    },
    "equalizer": {
      "label": "المعادل",
      "description": "تعزيز أو قطع خمسة نطاقات التردد."
    },
    "low-cut": {
      "label": "قطع منخفض",
      "description": "إزالة الدمدمة والهمهمة تحت التردد (مرشح التمرير العالي)."
    },
    "high-cut": {
      "label": "قطع عالية",
      "description": "إزالة الهسهسة والخشونة فوق التردد (مرشح الترددات المنخفضة)."
    },
    "compressor": {
      "label": "ضاغط",
      "description": "حتى الأجزاء الصاخبة والهادئة."
    },
    "limiter": {
      "label": "المحدد",
      "description": "منع القمم من الارتفاع فوق السقف دون قص."
    },
    "noise-gate": {
      "label": "بوابة الضوضاء",
      "description": "قم بخفض الضوضاء الخلفية في الفجوات بين الأصوات."
    },
    "reverb": {
      "label": "تردد",
      "description": "ضع الصوت في الغرفة. يرن الذيل بعد التحديد."
    },
    "echo": {
      "label": "صدى",
      "description": "كرر الصوت بنسخ باهتة. ترن الأصداء بعد الاختيار."
    },
    "chorus": {
      "label": "جوقة",
      "description": "قم بتكثيف الصوت بنسخة متحركة ببطء من نفسه."
    },
    "distortion": {
      "label": "تشويه",
      "description": "قم بتشبع الإشارة وقصها للحصول على الحبيبات والدفء."
    },
    "bitcrusher": {
      "label": "كسارة البت",
      "description": "حبيبات Lo-fi الرقمية من عدد بتات أقل ومعدل عينة أقل."
    },
    "tremolo": {
      "label": "اهتزاز",
      "description": "نبض مستوى الصوت لأعلى ولأسفل."
    },
    "change-speed": {
      "label": "تغيير السرعة",
      "description": "تسريع أو إبطاء. يتحرك الملعب بسرعة، مثل الشريط."
    },
    "invert": {
      "label": "عكس",
      "description": "اقلب قطبية الشكل الموجي."
    },
    "remove-dc-offset": {
      "label": "إزالة DC إزاحة",
      "description": "قم بتوسيط شكل موجة يقع أعلى أو تحت الصفر."
    },
    "groups": {
      "Tone": "نغمة",
      "Dynamics": "ديناميات",
      "Space": "الفضاء",
      "Character": "الشخصية",
      "Time": "الوقت"
    }
  }
};
