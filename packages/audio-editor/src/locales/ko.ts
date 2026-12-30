export default {
  "audio": {
    "couldNotOpen": "오디오 편집기를 열 수 없습니다.",
    "decodeFailed": "오디오를 디코딩할 수 없습니다.",
    "done": "완료",
    "noUrl": "이 오디오 에셋에는 로드할 URL이 없습니다.",
    "fetchFailed": "오디오를 가져오지 못했습니다(HTTP {{status}}).",
    "dragHint": "드래그하여 선택하고 클릭하여 검색하세요.",
    "selection": "선택 {{start}} – {{end}} · {{duration}}",
    "effectFailed": "오디오 편집기 효과 실패",
    "webAudioUnavailable": "웹 오디오 API를 사용할 수 없습니다."
  },
  "toolbar": {
    "audioEdits": "오디오 편집",
    "history": "기록",
    "selectionEdits": "선택 편집",
    "levelEdits": "레벨 편집",
    "undo": "실행 취소",
    "redo": "다시 실행",
    "trim": "선택 항목으로 다듬기",
    "delete": "선택 삭제",
    "silence": "무음 선택",
    "fadeIn": "페이드 인 선택",
    "fadeOut": "페이드 아웃 선택",
    "normalize": "{{scope}} 정규화",
    "amplify": "{{scope}} 증폭",
    "quieten": "조용히 {{scope}}",
    "reverse": "역방향 {{scope}}",
    "normalizeLabel": "정규화",
    "amplifyLabel": "증폭하다",
    "quietenLabel": "조용하게 하다",
    "reverseLabel": "역방향",
    "effects": "효과",
    "done": "완료",
    "save": "저장",
    "saving": "저장 중…",
    "saveUnavailable": "오디오가 로드되면 사용 가능",
    "transform": "워크플로로 혁신…"
  },
  "transport": {
    "playbackPosition": "재생 위치",
    "transport": "운송",
    "stop": "중지",
    "pause": "일시중지",
    "play": "플레이",
    "loop": "루프",
    "loopOn": "루프 온",
    "loopOff": "루프 끄기",
    "zoom": "줌",
    "zoomOut": "축소",
    "waveformZoom": "파형 줌",
    "zoomIn": "확대",
    "fit": "창에 맞추기"
  },
  "effectDialog": {
    "selectionScope": "선택 항목에 적용됩니다.",
    "clipScope": "전체 클립에 적용됩니다.",
    "failureSummary": "오디오 편집기 효과 \"{{effect}}\"이(가) 실패했습니다.",
    "stopPreview": "미리보기 중지",
    "preview": "미리보기",
    "reset": "재설정",
    "cancel": "취소",
    "applying": "신청 중…",
    "apply": "적용",
    "previewLimit_one": "미리보기는 처음 {{count}}초까지 재생됩니다.",
    "previewLimit_other": "미리보기는 처음 {{count}}초까지 재생됩니다."
  },
  "effects": {
    "params": {
      "mix": "믹스",
      "low": "낮음(80Hz)",
      "lowMid": "중저(250Hz)",
      "mid": "중간(1kHz)",
      "highMid": "중고음(4kHz)",
      "high": "높음(12kHz)",
      "frequency": "빈도",
      "thresholdDb": "임계값",
      "ratio": "비율",
      "kneeDb": "무릎",
      "attackMs": "어택",
      "releaseMs": "릴리스",
      "makeupDb": "메이크업 게인",
      "inputDb": "입력 게인",
      "ceilingDb": "천장",
      "reductionDb": "감소",
      "holdMs": "홀드",
      "decay": "디케이",
      "preDelayMs": "사전 지연",
      "tone": "톤",
      "delayMs": "지연",
      "feedback": "피드백",
      "rateHz": "요금",
      "depthMs": "깊이",
      "driveDb": "드라이브",
      "outputDb": "출력",
      "bits": "비트 심도",
      "downsample": "다운샘플링",
      "depth": "깊이",
      "rate": "속도"
    },
    "equalizer": {
      "label": "이퀄라이저",
      "description": "5개의 주파수 대역을 증폭하거나 차단합니다."
    },
    "low-cut": {
      "label": "로우컷",
      "description": "주파수 이하의 럼블과 웅웅거림을 제거합니다(고역 통과 필터)."
    },
    "high-cut": {
      "label": "하이컷",
      "description": "특정 주파수 이상의 히스 및 거슬리는 소리를 제거합니다(저역 통과 필터)."
    },
    "compressor": {
      "label": "컴프레서",
      "description": "시끄럽고 조용한 부분도 마찬가지입니다."
    },
    "limiter": {
      "label": "리미터",
      "description": "클리핑 없이 피크가 천장 위로 올라가는 것을 방지합니다."
    },
    "noise-gate": {
      "label": "노이즈 게이트",
      "description": "소리 사이의 간격에서 배경 소음을 줄이세요."
    },
    "reverb": {
      "label": "리버브",
      "description": "방에 사운드를 배치합니다. 선택 항목을 지나 꼬리가 울립니다."
    },
    "echo": {
      "label": "에코",
      "description": "페이딩 사본으로 사운드를 반복하십시오. 선택 항목을 지나 에코가 울립니다."
    },
    "chorus": {
      "label": "코러스",
      "description": "천천히 움직이는 복사본으로 사운드를 두껍게 만듭니다."
    },
    "distortion": {
      "label": "왜곡",
      "description": "거친 느낌과 따뜻함을 위해 신호를 포화시키고 클리핑합니다."
    },
    "bitcrusher": {
      "label": "비트크러셔",
      "description": "더 적은 비트와 더 낮은 샘플링 속도의 Lo-Fi 디지털 그릿입니다."
    },
    "tremolo": {
      "label": "트레몰로",
      "description": "볼륨을 높이거나 낮춥니다."
    },
    "change-speed": {
      "label": "속도 변경",
      "description": "속도를 높이거나 낮추세요. 피치는 테이프처럼 빠르게 움직입니다."
    },
    "invert": {
      "label": "반전",
      "description": "파형의 극성을 뒤집습니다."
    },
    "remove-dc-offset": {
      "label": "DC 오프셋 제거",
      "description": "0 위 또는 아래에 있는 파형을 중앙에 배치합니다."
    },
    "groups": {
      "Tone": "톤",
      "Dynamics": "역학",
      "Space": "공간",
      "Character": "캐릭터",
      "Time": "시간"
    }
  }
};
