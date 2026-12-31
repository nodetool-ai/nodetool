export default {
  "audio": {
    "couldNotOpen": "オーディオエディタを開けませんでした",
    "decodeFailed": "音声をデコードできませんでした。",
    "done": "完了",
    "noUrl": "このオーディオ アセットにはロードする URL がありません。",
    "fetchFailed": "音声の取得に失敗しました (HTTP {{status}})",
    "dragHint": "ドラッグして選択し、クリックして検索します",
    "selection": "選択 {{start}} – {{end}} · {{duration}}",
    "effectFailed": "オーディオエディターのエフェクトが失敗しました",
    "webAudioUnavailable": "WebオーディオAPIは利用できません"
  },
  "toolbar": {
    "audioEdits": "音声編集",
    "history": "履歴",
    "selectionEdits": "選択範囲の編集",
    "levelEdits": "レベル編集",
    "undo": "元に戻す",
    "redo": "やり直し",
    "trim": "選択範囲に合わせてトリム",
    "delete": "選択範囲を削除",
    "silence": "沈黙の選択",
    "fadeIn": "フェードイン選択範囲",
    "fadeOut": "フェードアウト選択範囲",
    "normalize": "{{scope}} を正規化する",
    "amplify": "{{scope}} を増幅する",
    "quieten": "{{scope}} を静める",
    "reverse": "リバース {{scope}}",
    "normalizeLabel": "正規化",
    "amplifyLabel": "増幅する",
    "quietenLabel": "静かにする",
    "reverseLabel": "リバース",
    "effects": "効果",
    "done": "完了",
    "save": "保存",
    "saving": "保存中…",
    "saveUnavailable": "音声がロードされると使用可能になります",
    "transform": "ワークフローで変革…"
  },
  "transport": {
    "playbackPosition": "再生位置",
    "transport": "輸送",
    "stop": "停止",
    "pause": "一時停止",
    "play": "再生",
    "loop": "ループ",
    "loopOn": "ループオン",
    "loopOff": "ループオフ",
    "zoom": "ズーム",
    "zoomOut": "ズームアウト",
    "waveformZoom": "波形ズーム",
    "zoomIn": "ズームイン",
    "fit": "窓にフィット"
  },
  "effectDialog": {
    "selectionScope": "選択内容に適用されます。",
    "clipScope": "クリップ全体に適用されます。",
    "failureSummary": "オーディオ エディター エフェクト「{{effect}}」が失敗しました",
    "stopPreview": "プレビューを停止する",
    "preview": "プレビュー",
    "reset": "リセット",
    "cancel": "キャンセル",
    "applying": "申請中…",
    "apply": "適用",
    "previewLimit_one": "プレビューは最初の {{count}} 秒まで再生されます。",
    "previewLimit_other": "プレビューは最初の {{count}} 秒まで再生されます。"
  },
  "effects": {
    "params": {
      "mix": "ミックス",
      "low": "低音(80Hz)",
      "lowMid": "ローミッド (250 Hz)",
      "mid": "中音(1kHz)",
      "highMid": "ハイミッド（4kHz）",
      "high": "高(12kHz)",
      "frequency": "周波数",
      "thresholdDb": "しきい値",
      "ratio": "比率",
      "kneeDb": "膝",
      "attackMs": "アタック",
      "releaseMs": "リリース",
      "makeupDb": "メイクアップゲイン",
      "inputDb": "入力ゲイン",
      "ceilingDb": "天井",
      "reductionDb": "削減",
      "holdMs": "ホールド",
      "decay": "ディケイ",
      "preDelayMs": "プリディレイ",
      "tone": "トーン",
      "delayMs": "遅延",
      "feedback": "フィードバック",
      "rateHz": "料金",
      "depthMs": "奥行き",
      "driveDb": "ドライブ",
      "outputDb": "出力",
      "bits": "ビット深度",
      "downsample": "ダウンサンプル",
      "depth": "奥行き",
      "rate": "速度"
    },
    "equalizer": {
      "label": "イコライザー",
      "description": "5 つの周波数帯域をブーストまたはカットします。"
    },
    "low-cut": {
      "label": "ローカット",
      "description": "周波数以下のランブルとハムを除去します (ハイパスフィルター)。"
    },
    "high-cut": {
      "label": "ハイカット",
      "description": "特定の周波数以上のヒスノイズやハーシュネスを除去します (ローパスフィルター)。"
    },
    "compressor": {
      "label": "コンプレッサー",
      "description": "騒々しい部分も静かな部分も均等に鳴らします。"
    },
    "limiter": {
      "label": "リミッター",
      "description": "クリッピングせずにピークが天井を超えるのを防ぎます。"
    },
    "noise-gate": {
      "label": "ノイズゲート",
      "description": "音と音の間の背景ノイズを低減します。"
    },
    "reverb": {
      "label": "リバーブ",
      "description": "音を部屋に置きます。選択範囲を超えて尾音が鳴ります。"
    },
    "echo": {
      "label": "エコー",
      "description": "フェードコピーでサウンドを繰り返します。選択範囲を超えてエコーが鳴り響きます。"
    },
    "chorus": {
      "label": "コーラス",
      "description": "ゆっくりと動く自身のコピーでサウンドに厚みを与えます。"
    },
    "distortion": {
      "label": "ディストーション",
      "description": "信号を飽和させてクリップし、ざらつきと暖かさを表現します。"
    },
    "bitcrusher": {
      "label": "ビットクラッシャー",
      "description": "少ないビット数と低いサンプルレートによるローファイデジタルグリット。"
    },
    "tremolo": {
      "label": "トレモロ",
      "description": "ボリュームをパルス的に上下させます。"
    },
    "change-speed": {
      "label": "速度を変更する",
      "description": "速度を上げたり、速度を落としたりします。ピッチはテープのようにスピードを持って移動します。"
    },
    "invert": {
      "label": "反転",
      "description": "波形の極性を反転します。"
    },
    "remove-dc-offset": {
      "label": "DCオフセットを除去",
      "description": "ゼロより上または下の波形を中心に配置します。"
    },
    "groups": {
      "Tone": "トーン",
      "Dynamics": "ダイナミクス",
      "Space": "宇宙",
      "Character": "キャラクター",
      "Time": "時間"
    }
  }
};
