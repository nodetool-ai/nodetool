export default {
  "audio": {
    "couldNotOpen": "无法打开音频编辑器",
    "decodeFailed": "无法解码音频。",
    "done": "完成",
    "noUrl": "此音频素材没有可加载的网址。",
    "fetchFailed": "获取音频失败（HTTP {{status}}）",
    "dragHint": "拖动以选择，单击以定位",
    "selection": "选区 {{start}} – {{end}} · {{duration}}",
    "effectFailed": "音频编辑器效果处理失败",
    "webAudioUnavailable": "Web Audio API 不可用"
  },
  "toolbar": {
    "audioEdits": "音频编辑",
    "history": "历史记录",
    "selectionEdits": "选区编辑",
    "levelEdits": "音量编辑",
    "undo": "撤销",
    "redo": "重做",
    "trim": "裁剪到选区",
    "delete": "删除选区",
    "silence": "静音选区",
    "fadeIn": "选区淡入",
    "fadeOut": "选区淡出",
    "normalize": "标准化{{scope}}",
    "amplify": "增强{{scope}}",
    "quieten": "降低{{scope}}音量",
    "reverse": "反转{{scope}}",
    "normalizeLabel": "标准化",
    "amplifyLabel": "增强音量",
    "quietenLabel": "降低音量",
    "reverseLabel": "反转",
    "effects": "效果",
    "done": "完成",
    "save": "保存",
    "saving": "正在保存…",
    "saveUnavailable": "音频加载后即可使用",
    "transform": "用工作流转换…"
  },
  "transport": {
    "playbackPosition": "播放位置",
    "transport": "播放控制",
    "stop": "停止",
    "pause": "暂停",
    "play": "播放",
    "loop": "循环",
    "loopOn": "循环已开启",
    "loopOff": "循环已关闭",
    "zoom": "缩放",
    "zoomOut": "缩小",
    "waveformZoom": "波形缩放",
    "zoomIn": "放大",
    "fit": "适合窗口"
  },
  "effectDialog": {
    "selectionScope": "应用于选区。",
    "clipScope": "应用于整个片段。",
    "failureSummary": "音频编辑器效果“{{effect}}”处理失败",
    "stopPreview": "停止预览",
    "preview": "预览",
    "reset": "重置",
    "cancel": "取消",
    "applying": "正在应用…",
    "apply": "应用",
    "previewLimit_one": "预览最多播放前 {{count}} 秒。",
    "previewLimit_other": "预览最多播放前 {{count}} 秒。"
  },
  "effects": {
    "params": {
      "mix": "混合",
      "low": "低频 (80 Hz)",
      "lowMid": "低中频 (250 Hz)",
      "mid": "中频 (1 kHz)",
      "highMid": "高中频 (4 kHz)",
      "high": "高频 (12 kHz)",
      "frequency": "频率",
      "thresholdDb": "阈值",
      "ratio": "比率",
      "kneeDb": "拐点",
      "attackMs": "起音",
      "releaseMs": "释放",
      "makeupDb": "补偿增益",
      "inputDb": "输入增益",
      "ceilingDb": "上限",
      "reductionDb": "衰减",
      "holdMs": "保持",
      "decay": "衰减时间",
      "preDelayMs": "预延迟",
      "tone": "音色",
      "delayMs": "延迟",
      "feedback": "反馈",
      "rateHz": "速率",
      "depthMs": "深度",
      "driveDb": "驱动",
      "outputDb": "输出",
      "bits": "位深",
      "downsample": "降采样",
      "depth": "深度",
      "rate": "速度"
    },
    "equalizer": {
      "label": "均衡器",
      "description": "增强或削减五个频段。"
    },
    "low-cut": {
      "label": "低切",
      "description": "滤除低于指定频率的隆隆声和嗡声（高通滤波器）。"
    },
    "high-cut": {
      "label": "高切",
      "description": "滤除高于指定频率的嘶声和刺耳声（低通滤波器）。"
    },
    "compressor": {
      "label": "压缩器",
      "description": "平衡较响和较轻的部分。"
    },
    "limiter": {
      "label": "限制器",
      "description": "限制峰值不超过上限，避免削波。"
    },
    "noise-gate": {
      "label": "噪声门",
      "description": "降低声音间隙中的背景噪声。"
    },
    "reverb": {
      "label": "混响",
      "description": "营造房间声场。混响尾音会延续到选区之外。"
    },
    "echo": {
      "label": "回声",
      "description": "重复播放逐渐衰减的声音。回声会延续到选区之外。"
    },
    "chorus": {
      "label": "合唱",
      "description": "通过缓慢移动的声音副本让声音更饱满。"
    },
    "distortion": {
      "label": "失真",
      "description": "使信号饱和并削波，增加粗粝感和温暖感。"
    },
    "bitcrusher": {
      "label": "位破碎",
      "description": "通过降低位深和采样率产生低保真数字质感。"
    },
    "tremolo": {
      "label": "颤音",
      "description": "让音量周期性地增减。"
    },
    "change-speed": {
      "label": "变速",
      "description": "加快或减慢速度。音高会随速度变化，如磁带效果。"
    },
    "invert": {
      "label": "反相",
      "description": "翻转波形的极性。"
    },
    "remove-dc-offset": {
      "label": "移除直流偏移",
      "description": "将偏离零位的波形居中。"
    },
    "groups": {
      "Tone": "音色",
      "Dynamics": "动态",
      "Space": "空间",
      "Character": "特性",
      "Time": "时间"
    }
  }
};
