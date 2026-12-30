export default {
  "common": {
    "save": "保存",
    "cancel": "キャンセル"
  },
  "batch2_25": {
    "common": {
      "apply": "適用"
    },
    "audioGain": {
      "title": "オーディオゲイン",
      "change": "変更",
      "setGainTo": "ゲインを次のように設定します",
      "adjustGainBy": "ゲインを調整する",
      "gain": "ゲイン",
      "rangeError": "{{min}} ～ {{max}} dB の値を入力します。",
      "noAudio": "選択したクリップにはサウンドがありません。",
      "appliesToOne": "選択したクリップに適用されます。",
      "appliesToMany_one": "サウンド付きの {{count}} クリップに適用されます。",
      "appliesToMany_other": "サウンド付きの {{count}} クリップに適用されます。"
    },
    "pasteAttributes": {
      "title": "属性の貼り付け",
      "confirm": "ペースト",
      "from": "「{{name}}」より",
      "empty": "コピーされたクリップには、これらのクリップが取り込めるものは何もありません。",
      "groups": {
        "motion": "モーション (位置、スケール、回転、クロップ、コーナー)",
        "opacity": "不透明度とブレンドモード",
        "effects": "ビデオエフェクト",
        "animations": "アニメーションとキーフレーム",
        "speed": "速度",
        "volume": "ボリューム",
        "audioEffects": "オーディオエフェクト"
      }
    },
    "speedDuration": {
      "title": "クリップの速度/持続時間",
      "speed": "速度",
      "duration": "長さ",
      "rangeError": "{{min}}–{{max}}%",
      "ripple": "リップル編集、後続クリップの移動",
      "multipleClips_one": "すべての {{count}} クリップはこの速度を採用します。デュレーションはクリップ自体の長さに従います。",
      "multipleClips_other": "すべての {{count}} クリップはこの速度を採用します。デュレーションは各クリップ自体の長さに従います。"
    }
  },
  "batch2_26": {
    "daw": {
      "dock": {
        "noClipOpen": "クリップが開いていません",
        "noClipOpenDescription": "MIDI クリップをダブルクリックして、ここでノートを編集します。",
        "editSelectedClip": "選択したクリップを編集します",
        "mixer": "ミキサー",
        "devices": "デバイス",
        "pianoRoll": "ピアノロール",
        "harmony": "ハーモニー",
        "ariaLabel": "DAWドック",
        "dock": "ドック"
      },
      "mixer": {
        "title": "ミキサー",
        "channels": "チャンネル",
        "emptyTitle": "オーディオまたはMIDIトラックはありません",
        "emptyDescription": "ここにオーディオまたは MIDI トラックを追加してミックスします。",
        "levelEdit": "{{channel}} レベル {{level}}、編集",
        "levelDb": "{{channel}} レベル (dB)",
        "channelAriaLabel": "{{channel}} チャンネル",
        "openInstrument": "{{instrument}} を開く",
        "openTrackInstrument": "{{channel}} 機器、{{instrument}} を開きます",
        "stereoOut": "ステレオアウト",
        "pan": "{{channel}} パン",
        "unmuteChannel": "{{channel}} のミュートを解除",
        "muteChannel": "{{channel}} をミュートします",
        "unsolo": "アンソロ",
        "solo": "ソロ",
        "unsoloChannel": "ソロを解除 {{channel}}",
        "soloChannel": "ソロ {{channel}}"
      },
      "transport": {
        "masterLevel": "マスターレベル",
        "toolbar": "輸送",
        "returnToStart": "最初に戻る",
        "pause": "一時停止",
        "play": "再生",
        "stopAndReturn": "停止して開始に戻る",
        "stop": "停止",
        "loopOn": "ループオン: インからアウトまでの範囲を再生します。",
        "loopOff": "画面上の選択範囲またはバーをループします",
        "loop": "ループ",
        "metronomeOn": "メトロノームオン",
        "metronomeOff": "メトロノームオフ",
        "metronome": "メトロノーム",
        "position": "ポジション",
        "barsBeatsTicks": "小節、ビート、ティック",
        "timecode": "タイムコード",
        "tempoBpm": "BPM のテンポ",
        "timeSignature": "拍子記号",
        "unmute": "ミュートを解除する",
        "mute": "ミュート",
        "volume": "ボリューム",
        "master": "マスター"
      },
      "effects": {
        "noEditor": "このエフェクトにはまだエディタがありません。",
        "add": "エフェクトを追加する"
      },
      "devices": {
        "loading": "{{label}} をロード中",
        "channel": "チャンネル",
        "audio": "オーディオ",
        "noChannelSelected": "チャンネルが選択されていません",
        "noChannelSelectedDescription": "オーディオまたは MIDI トラック、またはマスターを選択して、そのデバイスを表示します。",
        "deviceChain": "デバイスチェーン"
      }
    }
  },
  "batch2_27": {
    "panels": {
      "daw": "DAW",
      "program": "プログラム",
      "source": "ソース",
      "timeline": "タイムライン",
      "script": "スクリプト",
      "inspector": "インスペクター",
      "shot": "ショット",
      "instruments": "楽器",
      "assistant": "アシスタント",
      "history": "履歴",
      "code": "コード",
      "storyboard": "絵コンテ",
      "effectControls": "エフェクトコントロール",
      "motion": "モーション",
      "color": "カラー",
      "ai": "AI"
    },
    "unavailable": {
      "tracks": "DAWモードには独自のトラックビューがあります。オフにすると (Alt+M)、タイムライン パネルが開きます。",
      "source": "[Assets] でアセットを選択して、[Source] で開きます。",
      "shot": "ショット クリップを選択して、そのショット パネルを開きます。",
      "instruments": "インストゥルメントを使用するには、MIDI トラックを追加します。",
      "code": "このタイムラインにはコードがありません。",
      "transcript": "このタイムラインにはスクリプトはありません。",
      "generic": "{{panel}} パネルにはまだ表示するものがありません。"
    }
  },
  "i18n-cont-inspector-02": {
    "keyframes": {
      "properties": {
        "opacity": "不透明度",
        "position": "ポジション",
        "scale": "スケール",
        "rotation": "回転",
        "orbit": "軌道",
        "fieldOfView": "視野",
        "zoom": "ズーム",
        "cameraPosition": "位置",
        "cameraTarget": "ターゲット",
        "cameraLens": "レンズ",
        "cameraRoll": "ロール"
      },
      "inputs": {
        "opacity": "不透明度",
        "positionX": "位置X",
        "positionY": "位置Y",
        "scaleX": "スケールX",
        "scaleY": "スケールY",
        "rotationDegrees": "度単位の回転",
        "cameraAzimuth": "カメラの方位角",
        "cameraElevation": "カメラの仰角",
        "cameraFieldOfView": "カメラの視野",
        "cameraZoom": "カメラのズーム",
        "cameraPositionX": "カメラ位置 X",
        "cameraPositionY": "カメラ位置 Y",
        "cameraPositionZ": "カメラ位置 Z",
        "cameraTargetX": "カメラターゲット X",
        "cameraTargetY": "カメラターゲット Y",
        "cameraTargetZ": "カメラターゲット Z",
        "cameraLens": "カメラのレンズ(ミリメートル)",
        "cameraRoll": "カメラのロール(度)"
      },
      "easing": {
        "linear": "リニア",
        "easeIn": "イーズイン",
        "easeOut": "イーズアウト",
        "easeInOut": "出入りが簡単",
        "hold": "ホールド"
      },
      "laneLabel": "{{property}} キーフレーム",
      "keyframeAt": "{{time}} の {{property}} キーフレーム",
      "keyframeTooltip": "ドラッグして時間を変更します。イージングまたは削除するには、右クリックします。",
      "keyframeMenuLabel": "{{property}} キーフレーム オプション",
      "deleteKeyframe": "キーフレームの削除",
      "movePlayheadToAnimate": "再生ヘッドをクリップ上に移動してアニメーション化します",
      "stopAnimatingTooltip": "{{property}} のアニメーションを停止します",
      "animateTooltip": "{{property}} をアニメーション化する",
      "stopAnimatingLabel": "{{property}} のアニメーションを停止します",
      "animateLabel": "{{property}} をアニメーション化する",
      "previousKeyframe": "前のキーフレーム",
      "deleteAtPlayhead": "再生ヘッドのキーフレームを削除",
      "addAtPlayhead": "再生ヘッドにキーフレームを追加",
      "deletePropertyKeyframe": "{{property}} キーフレームを削除",
      "addPropertyKeyframe": "{{property}} キーフレームを追加",
      "nextKeyframe": "次のキーフレーム"
    }
  },
  "i18n-cont-music-09": {
    "effects": {
      "labels": {
        "gain": "ゲイン",
        "eq3": "3バンドEQ",
        "filter": "フィルター",
        "compressor": "コンプレッサー",
        "colorCorrection": "色",
        "videoBlur": "ぼかし",
        "sharpen": "研ぐ",
        "vignette": "ビネット",
        "chromaKey": "クロマキー",
        "eq": "EQ",
        "ott": "オット",
        "comp": "コンプレッサー",
        "drive": "ドライブ",
        "lab": "研究室",
        "chorus": "コーラス",
        "echo": "テープエコー",
        "reverb": "リバーブ",
        "limiter": "リミッター"
      },
      "parameters": {
        "gainDb": "ゲイン",
        "frequency": "周波数",
        "q": "Q",
        "attackMs": "アタック",
        "releaseMs": "リリース",
        "kneeDb": "膝",
        "brightness": "明るさ",
        "contrast": "コントラスト",
        "saturation": "彩度",
        "hue": "色相",
        "temperature": "温度",
        "tint": "色合い",
        "shadows": "影",
        "highlights": "ハイライト",
        "radius": "半径",
        "amount": "強さ",
        "threshold": "しきい値",
        "intensity": "強度",
        "softness": "柔らかさ",
        "tolerance": "許容範囲",
        "spill": "流出",
        "thresholdDb": "しきい値"
      },
      "mode": "モード",
      "filter": {
        "lowPass": "ローパス",
        "highPass": "ハイパス",
        "bandPass": "バンドパス"
      },
      "eq": {
        "band": "{{band}} バンド",
        "bands": {
          "low": "低い",
          "mid": "ミッド",
          "high": "高"
        },
        "lowShelf": "低い棚",
        "midPeak": "ミッドピーク",
        "highShelf": "高い棚",
        "curveHelp": "ハンドルをドラッグして周波数とゲインを設定します。中央のハンドルをスクロールして Q を変更します。",
        "curveHint": "バンドをドラッグし、Q の中央までスクロールします"
      },
      "frequencyShort": "周波数",
      "q": "Q",
      "compressor": {
        "ratio": "比率",
        "curveHelp": "T をドラッグしてしきい値を設定し、R をドラッグして比率を設定します。 T をスクロールして膝の幅を変更します。",
        "curveHint": "ドラッグ T = しきい値 · R = 比率 · スクロール T = 膝"
      },
      "chromaKeyColor": "キーカラー",
      "reorderHelp": "ドラッグして順序を変更するか、Alt + 矢印キーを使用します",
      "reorder": "{{label}} エフェクトを並べ替えます",
      "removeHelp": "エフェクトの削除",
      "remove": "{{label}} 効果を削除",
      "fxChain": "FXチェーン",
      "dspChain": "DSP チェーン",
      "add": "追加",
      "emptyPrefix": "効果はありません。クリック",
      "emptySuffix": "1 つを挿入します。"
    }
  },
  "i18n-next3": {
    "timeline": {
      "projectSettings": {
        "title": "プロジェクト設定",
        "apply": "適用",
        "canvasSize": "キャンバスサイズ",
        "canvasPreset": "キャンバスプリセット",
        "width": "幅",
        "height": "高さ",
        "frameRate": "フレームレート",
        "frameRatePreset": "フレームレートのプリセット",
        "tempo": "テンポ",
        "beatsPerBar": "小節あたりの拍数",
        "beatUnit": "ビートユニット",
        "beatOneAt": "1 で勝つ",
        "zeroOrMore": "0以上",
        "custom": "カスタム…",
        "resolutions": {
          "1920x1080": "1080p — 1920 × 1080 (16:9)",
          "1280x720": "720p — 1280 × 720 (16:9)",
          "3840x2160": "4K UHD — 3840 × 2160 (16:9)",
          "1080x1920": "縦 — 1080 × 1920 (9:16)",
          "1080x1080": "正方形 — 1080 × 1080 (1:1)",
          "1080x1350": "ポートレート — 1080 × 1350 (4:5)"
        },
        "parts_one": "{{count}} パートは同じノートを維持し、新しい速度で再生します。クリップはビート 1 の周囲に伸びます。画像とオーディオ クリップはそのまま残ります。",
        "parts_other": "{{count}} パートは同じノートを維持し、新しい速度で再生します。クリップは 1 拍目あたりに伸びます。画像とオーディオ クリップはそのまま残ります。",
        "clips_one": "クリップ",
        "clips_other": "クリップ",
        "midiNote_one": "{{count}} パートは同じノートを維持し、新しい速度で再生します。クリップはビート 1 の周囲に伸びます。画像とオーディオ クリップはそのまま残ります。",
        "midiNote_other": "{{count}} パートは同じノートを維持し、新しい速度で再生します。クリップはビート 1 の周りに伸びます。画像とオーディオ クリップはそのまま残ります。",
        "canvasHelp": "プレビューとエクスポートされたビデオに適用されます。既存のクリップは独自のソース解像度を維持し、キャンバスに合わせてスケーリングされます。"
      },
      "adaptFormat": {
        "trackUnavailable": "「選択したオブジェクトを追跡」を使用するには、まず被写体を追跡します。",
        "smartUnavailable": "スマート リフレームには、すべてのビジュアル クリップに対して現在の主題トラックまたは作成されたフレーミングが必要です。それらの信号が存在するまで Center を使用してください。",
        "title": "フォーマットを調整する",
        "createPlural_one": "適応を作成する",
        "createPlural_other": "アダプテーションを作成する",
        "createSingular": "適応を作成する",
        "original": "オリジナル",
        "targetFormats": "対象フォーマット",
        "strategy": "戦略",
        "center": "センター",
        "smartReframe": "スマートリフレーム",
        "followObject": "選択したオブジェクトをフォローする",
        "reframeSubject": "主題を再構成する",
        "safeMargin": "安全マージン",
        "note": "新しいシーケンスはソース メディアを共有します。元の編集内容はサイズ変更または変更されません。"
      },
      "history": {
        "saveTypes": {
          "manual": "マニュアル",
          "autosave": "自動",
          "restore": "復元"
        },
        "restoreVersionLabel": "バージョン {{version}} を復元します",
        "deleteVersionLabel": "バージョン {{version}} を削除",
        "restore": "復元",
        "delete": "削除",
        "saveAction": "バージョンを保存する",
        "restoreAction": "そのバージョンを復元する",
        "deleteAction": "そのバージョンを削除する",
        "saving": "保存中…",
        "saveVersion": "保存バージョン",
        "title": "履歴",
        "loading": "バージョンをロードしています",
        "loadError": "バージョンをロードできませんでした",
        "loadErrorSummary": "タイムラインのバージョンのロードに失敗しました",
        "emptyTitle": "まだバージョンがありません",
        "emptyDescription": "バージョンを保存して、後で戻ることができるシーケンスのスナップショットを作成します。",
        "saveDialogTitle": "バージョンを保存する",
        "nameLabel": "名前 (オプション)",
        "snapshotHelp": "シーケンスを現在の状態でスナップショットします。",
        "restoreQuestion": "復元しますか？",
        "restoreVersionQuestion": "v{{version}} を復元しますか?",
        "restoreDescription": "これにより、現在のトラック、クリップ、マーカーがそのスナップショットに置き換えられます。",
        "restoreHelp": "現在の状態のスナップショットが最初に保存されるため、このリストから復元を元に戻すことができます。",
        "deleteQuestion": "削除しますか？",
        "deleteVersionQuestion": "v{{version}} を削除しますか?",
        "deleteWarning": "この操作は元に戻すことができません。"
      },
      "tools": {
        "select": "選択",
        "cut": "カット",
        "ripple": {
          "label": "リップル編集",
          "description": "エッジをドラッグします。後のクリップが続くため、ギャップは生じません"
        },
        "rippleDescription": "トリムと削除でギャップを埋める",
        "dropMode": "ドロップモード",
        "overwrite": "上書き",
        "overwriteDescription": "一滴はそれが覆うものを置き換えます",
        "insert": "挿入",
        "insertDescription": "ドロップすると、後のクリップが右に押し出されます (または、任意のモードで Ctrl キーを押しながらドラッグ)",
        "overlap": "オーバーラップ",
        "overlapDescription": "ドロップが重なってクロスフェードする",
        "snap": "スナップ",
        "snapDescription": "Alt を押したままドラッグするとバイパスされます",
        "bars": "バー",
        "barsDescription": "定規は秒ではなく小節と拍を数えます",
        "gridDivision": "グリッド分割",
        "linked": "リンク済み",
        "linkedDescription": "ビデオとそのオーディオが一緒に動きます",
        "follow": "フォローする",
        "followDescription": "トラックがスクロールして、再生中に再生ヘッドが表示されたままになります。",
        "trackSelect": {
          "label": "トラック選択",
          "description": "そこからすべてのクリップをクリックして選択します。シフト：そのトラックのみ"
        },
        "trackSelectBackward": {
          "label": "トラック選択を逆方向にトラックする",
          "description": "クリックして、それまでのすべてのクリップを選択します。シフト：そのトラックのみ"
        },
        "roll": {
          "label": "ローリング編集",
          "description": "カットをドラッグします。それを横切るクリップは、これが得るものを放棄します"
        },
        "rateStretch": {
          "label": "レートストレッチ",
          "description": "エッジをドラッグします。新しい長さを満たすためにクリップの速度が変わります"
        },
        "slip": {
          "label": "スリップ",
          "description": "クリップをドラッグして、ソースのどの部分を再生するかを変更します"
        },
        "slide": {
          "label": "スライド",
          "description": "クリップをトラックに沿ってドラッグします。両側のクリップが続くようにトリムします"
        },
        "hand": {
          "label": "手",
          "description": "ドラッグしてタイムラインをスクロールします"
        },
        "zoom": {
          "label": "ズーム",
          "description": "クリックするとその時点で拡大表示されます。 Alt キーを押しながらクリックするとズームアウトします"
        }
      }
    }
  },
  "i18n-next6": {
    "common": {
      "back": "戻る",
      "cancel": "キャンセル",
      "delete": "削除",
      "save": "保存",
      "search": "検索"
    },
    "preview": {
      "autoQuality": "自動 ({{quality}})",
      "exitFullscreen": "全画面表示を終了する",
      "framesPerSecond_one": "{{count}} fps",
      "framesPerSecond_other": "{{count}} fps",
      "full": "フル",
      "fullscreen": "フルスクリーン",
      "half": "半分",
      "goToStart": "開始へ移動",
      "goToEnd": "最後に進む",
      "loop": "ループ",
      "loopOnDescription": "ループオン: 再生はインからアウトまでの範囲を繰り返します。",
      "loopPlayback": "ループ再生",
      "mute": "ミュート",
      "nextClipBoundary": "次のクリップの境界",
      "pause": "一時停止",
      "play": "再生",
      "previewArea": "プレビューエリア",
      "previewQuality": "プレビュー品質",
      "previousClipBoundary": "前のクリップの境界",
      "quarter": "四半期",
      "scrubTimeline": "スクラブタイムライン",
      "showMatte": "マットを表示",
      "showSubjectMatte": "フレームの代わりに選択したクリップの主題マットを表示します",
      "stepBackOneFrame": "1 フレーム戻ります",
      "stepForwardOneFrame": "1 フレーム進みます",
      "stop": "停止",
      "stopAndReturnToStart": "停止して開始に戻る",
      "transport": "輸送",
      "unmute": "ミュートを解除する",
      "volume": "ボリューム"
    },
    "trackHeader": {
      "clickToRename": "クリックして名前を変更します",
      "deleteTrack": "トラックの削除",
      "deleteTrackQuestion": "トラックを削除しますか?",
      "dragToReorder": "ドラッグしてトラックを並べ替えます",
      "duplicateTrack": "トラックの複製",
      "editInstrument": "楽器の編集",
      "effectsChainEmpty": "エフェクトチェーン (空)",
      "effectsChain_one": "エフェクト チェーン ({{count}} エフェクト)",
      "effectsChain_other": "エフェクト チェーン ({{count}} エフェクト)",
      "hideEffectsChain": "エフェクトチェーンを非表示にする",
      "hideTrack": "トラックを隠す",
      "insertTrackAbove": "{{type}} トラックを上に挿入",
      "insertTrackBelow": "{{type}} トラックを下に挿入します",
      "instrumentFor": "{{name}} のインストゥルメント",
      "presetFor": "{{name}} のプリセット",
      "lockTrack": "トラックをロックする",
      "moveToFolder": "{{name}} に移動",
      "mute": "ミュート",
      "newFolderWithTrack": "このトラックを含む新しいフォルダー",
      "notTargetedDescription": "対象外: 再生ヘッドで編集し、このトラックをスキップして貼り付けます。クリックしてターゲットを設定します。",
      "removeFromFolder": "フォルダから削除",
      "rename": "名前の変更",
      "reorderTrack": "{{name}} を並べ替えます",
      "resizeTrackHeight": "トラックの高さのサイズを変更する",
      "showEffectsChain": "エフェクトチェーンを表示",
      "showTrack": "トラックを表示",
      "solo": "ソロ",
      "syncLockOffDescription": "同期ロックがオフ: 他のトラックの波紋がこのトラックを所定の位置に残します。クリックしてオンにします。",
      "syncLockOnDescription": "同期ロック オン: 他のトラックの波紋がこのトラックを動かします。クリックしてオフにします。",
      "targetTrack": "ターゲット {{type}} トラック {{index}}",
      "targetedDescription": "ターゲット: 再生ヘッドでの編集、ソースの編集、貼り付けはこのトラックを使用します。クリックしてターゲットを解除します。",
      "trackAndClipsDeleted": "トラック「{{name}}」とそのすべてのクリップが削除されます。",
      "trackName": "トラック名: {{name}}",
      "trackTypeIndex": "{{type}} トラック {{index}}",
      "turnSyncLockOff": "同期ロックをオフにする",
      "turnSyncLockOn": "同期ロックをオンにする",
      "typeIndex": "{{type}} {{index}}",
      "unlockToDelete": "トラック「{{name}}」とそのクリップのロックを解除して削除します",
      "unlockTrack": "トラックのロックを解除する",
      "unmute": "ミュートを解除する",
      "unsolo": "アンソロ"
    }
  },
  "i18n-next15": {
    "wavetable": {
      "decoding": "デコード中…",
      "decodeFailed": "デコードに失敗しました: {{error}}",
      "audioMetadata": "{{duration}} s · {{sampleRate}} Hz · {{samples}} サンプル",
      "maxFrames_one": "最大 {{count}} フレーム",
      "maxFrames_other": "最大 {{count}} フレーム",
      "close": "閉じる",
      "drawTab": "描く",
      "importAudio": "オーディオをインポートする",
      "name": "名前",
      "readOnlyHint": "読み取り専用 (ファクトリー)。編集するには複製します。",
      "drawHint": "ドラッグして選択したフレームを描画します。 POS は、プレイ中のフレームを通じてモーフィングします。",
      "seed": "種子",
      "sine": "正弦波",
      "saw": "のこぎり",
      "square": "正方形",
      "triangle": "トライアングル",
      "pen": "ペン",
      "smooth": "スムーズ",
      "snap": "スナップ",
      "clear": "クリア",
      "updateTable": "テーブルを更新する",
      "createTable": "テーブルの作成",
      "file": "ファイル",
      "singleCycle": "単一サイクル",
      "autoDetect": "自動検出",
      "fixedLength": "固定長",
      "cycle": "サイクル",
      "samplesPerFrame": "サンプル/フレーム",
      "loadAudioToBegin": "オーディオ ファイルをロードして開始します",
      "audioModeHelp": "単一サイクル: クリップ全体 = 1 フレーム。自動検出: サイクルごとにピッチ、スライスを推定します。固定長: N サンプルごとにスライスします。最大 {{count}} フレーム。",
      "loadFrames": "フレームをロード →",
      "previousPreset": "前のプリセット",
      "presetName": "プリセット名",
      "preset": "プリセット",
      "custom": "カスタム",
      "factory": "工場",
      "user": "ユーザー",
      "unsavedChanges": "未保存の変更",
      "nextPreset": "次のプリセット",
      "browse": "閲覧する",
      "save": "保存",
      "scope": "範囲",
      "spectrum": "スペクトル",
      "midi": "MIDI",
      "voices_one": "声",
      "voices_other": "声",
      "eqLabel": "4バンドパラメトリックイコライザー",
      "fourBand": "4バンド",
      "bypass": "バイパス",
      "autoEqTitle": "Auto-EQ: スペクトルをリファレンスに一致させます",
      "selectEqBand": "EQバンドの選択",
      "selectEqBandNumber": "EQ バンド {{count}} を選択してください",
      "eqResponseLabel": "EQレスポンス。ノードをドラッグして周波数とゲインを設定します。",
      "eqCorrectionTitle": "リファレンスと正確に一致する修正",
      "bypassedSuffix": "、バイパスされる",
      "eqBandDetails": "EQ バンド {{count}}、{{frequency}}、{{gain}}、Q {{q}}{{state}}",
      "eqBandInstructions": "バンド {{count}}: 周波数/ゲインをドラッグ · Q をスクロール · Shift で微調整 · ダブルクリックでリセット",
      "enableEqBand": "EQ バンド {{count}} を有効にする",
      "bandNumber": "バンド {{count}}",
      "lowShelf": "低い棚",
      "bell": "ベル",
      "highShelf": "高い棚",
      "resetSelectedBand": "選択したバンドをリセット",
      "reset": "リセット"
    },
    "progressionBrowser": {
      "label": "コード進行ブラウザ",
      "title": "コード進行",
      "inKey": "{{key}} で",
      "keyLabel": "キー",
      "searchLabel": "コード進行を検索する",
      "searchPlaceholder": "ムード、数字、コードを検索",
      "random": "ランダム",
      "done": "完了",
      "familyLabel": "進行ファミリー",
      "all": "すべて",
      "listLabel": "コード進行",
      "barCount_one": "{{count}} バー",
      "barCount_other": "{{count}} バー",
      "chordCount_one": "{{count}} コード",
      "chordCount_other": "{{count}} コード",
      "noMatches": "進行状況の一致はありません。",
      "footer": "クリックしてロードします · ↑ ↓ リストを順に移動します · {{target}} をロードして置き換えます · Enter / Esc を押します"
    }
  },
  "i18n-next20": {
    "chordEditor": {
      "selected": "選択済み",
      "root": "ルート",
      "type": "タイプ",
      "previousInversion": "前回の反転",
      "inversion_one": "INV {{count}}",
      "inversion_other": "INV {{count}}",
      "nextInversion": "次の反転",
      "delete": "削除"
    },
    "bassPatchBrowser": {
      "title": "BL-1パッチ",
      "glyphLegend": "ウェーブ・フィルター・env・lfo",
      "timelineAuditionHint": "タイムラインでパッチが再生されます。",
      "shortAuditionHint": "選択すると短いベースラインが再生されます。",
      "keysAuditionHint": "キーを弾いてパッチを聞いてください。",
      "wave": "波",
      "filter": "フィルター",
      "env": "環境",
      "lfo": "LFO",
      "reso": "レソ",
      "sustain": "サステイン",
      "lfoDepth": "LFOの深さ",
      "off": "オフ",
      "envelope": "A/D/R"
    },
    "kitMixPanel": {
      "label": "キットオートミックス",
      "title": "キットミックス",
      "listening": "{{percent}}%を聞いています",
      "error": "エラー {{before}} → {{after}} dB",
      "needsTwoPads": "2つのサウンディングパッドが必要です",
      "playThenLearn": "キットをプレイしてから学びましょう",
      "reference": "キットミックスのリファレンス",
      "amountTitle": "適合レベルの移動量をどれだけ使用するか",
      "amount": "キット混合量",
      "stop": "停止",
      "relearn": "学び直す",
      "learn": "学ぶ",
      "apply": "適用する",
      "undo": "元に戻す",
      "spectrumLabel": "リファレンスに対するキットのスペクトル",
      "padMovesLabel": "パッドレベルの移動",
      "kitEnergy": "キットエネルギーの{{percent}}%",
      "hold": "ホールド"
    }
  },
  "i18n-next24": {
    "presetBrowser": {
      "mode": {
        "kept": "維持",
        "audition": "オーディション",
        "variant": "バリアント",
        "bKept": "B・キープ"
      },
      "dialogLabel": "プリセットブラウザ",
      "search": "検索",
      "searchPresets": "プリセットの検索",
      "role": "役割",
      "character": "キャラクター",
      "collection": "コレクション",
      "favorites": "お気に入り",
      "user": "ユーザー",
      "itemCount": "{{visible}}/{{total}}",
      "noMatches": "これらのフィルターに一致するものはありません。さらに見るにはチップをクリアしてください。",
      "removeFavorite": "{{name}} をお気に入りから削除",
      "addFavorite": "{{name}} をお気に入りに追加",
      "untagged": "タグなし",
      "keep": "キープする",
      "revert": "元に戻す",
      "vary": "変化する",
      "phrase": "フレーズ",
      "close": "閉じる",
      "trackDeviceStarting": "トラックデバイスが起動中です。",
      "auditionPhraseOnSelect": "選択すると短いフレーズが再生されます。",
      "playKeysToHear": "キーを弾いてプリセットを聞いてください。",
      "wave": "波",
      "filter": "フィルター",
      "off": "オフ",
      "resonance": "レソ",
      "sustain": "サステイン",
      "lfoDepth": "LFOの深さ"
    },
    "wavetable": {
      "library": "図書館",
      "tableCount_one": "{{count}} テーブル",
      "tableCount_other": "{{count}} テーブル",
      "new": "新しい",
      "searchTables": "検索テーブル",
      "factory": "工場",
      "user": "ユーザー",
      "duplicate": "重複",
      "rename": "名前を変更する",
      "delete": "削除する"
    },
    "reverb": {
      "return": "{{source}} 戻る",
      "liveTail": "ライブテール",
      "stereoLevel": "ステレオレベル",
      "history": "3秒の歴史",
      "stereoCorrelationStatus": "ステレオ相関 {{status}}",
      "unavailableInSilence": "沈黙の中で利用できない",
      "visualDescription": "{{source}} {{state}}。左は {{left}} を返し、右は {{right}} を返します。ステレオ相関 {{correlation}}。",
      "active": "アクティブな",
      "off": "オフ",
      "bypassed": "バイパスされた",
      "visualStereoReverb": "ビジュアルステレオリバーブ{{context}}",
      "contextSuffix": "、{{context}}",
      "title": "リバーブ",
      "padSend": "パッドセンド",
      "sendOff": "お見送り",
      "stereo": "ステレオ",
      "bypass": "バイパス",
      "stereoReverbTail": "ステレオリバーブテール",
      "leftReturn": "Lリターン",
      "rightReturn": "Rリターン",
      "stereoCorrelation": "ステレオ相関",
      "correlationTooltip": "ウェット L/R 相関: +1 はモノラル、0 は無相関、-1 は反対の極性",
      "correlation": "相関関係",
      "sharedBusNote": "共有バスリターン · コントロールはこのパッドに適用されます"
    }
  },
  "timeline": {
    "timecode": {
      "currentTime": "現在時刻",
      "editAria": "{{label}}。クリックして時間またはオフセットを入力します",
      "editTitle": "クリックしてタイムコードを入力するか、+/- フレームを移動します"
    }
  },
  "i18n-next44-fablesynth-controls": {
    "controlMenu": {
      "actions": "制御アクション",
      "setModulationSource": "モジュレーションソースを設定する",
      "routePolarity": "ルート極性",
      "bipolar": "双極性",
      "remove": "{{route}} を削除します"
    },
    "deviceTabs": {
      "pages": "{{device}} ページ",
      "edit": "編集",
      "fx": "FXチェーン",
      "lab": "ラボ",
      "padFx": "パッドFX",
      "groupFx": "グループFX"
    },
    "knob": {
      "control": "{{label}} コントロール"
    },
    "modSourceChip": {
      "dragToControl": "{{source}} をコントロール上にドラッグします"
    },
    "powerButton": {
      "power": "パワー"
    },
    "stepper": {
      "previous": "前へ",
      "next": "次へ"
    },
    "vSlider": {
      "wavetablePosition": "ウェーブテーブルの位置",
      "position": "POS"
    },
    "dynamics": {
      "low": "低い",
      "mid": "ミッド",
      "high": "高",
      "active": "アクティブな",
      "bypassed": "バイパスされた",
      "ottAria": "OTT {{state}}。低、中、高ウェットゲイン: {{gains}} dB。",
      "compressorAria": "コンプレッサー {{state}}。入力 {{input}}、出力 {{output}} dBFS。ゲインリダクション {{reduction}} dB。",
      "audioActivity": "{{kind}} オーディオ アクティビティ",
      "input": "イン",
      "output": "アウト",
      "auto": "オート",
      "autoCompensation": "測定された自動レベル補正",
      "gainReduction": "自動補正前のゲインリダクション"
    },
    "autoComp": {
      "listening": "{{percent}}%を聞いています",
      "fitStatus": "{{threshold}} dB · {{ratio}}:1 · {{attack}}/{{release}} ms · ≈{{gainReduction}} dB GR{{bpm}}{{estimate}}{{tooQuiet}}",
      "estimate": "EST",
      "tooQuiet": "このスタイルにしては静かすぎる",
      "playThenLearn": "遊んでから学びましょう",
      "style": "オートコンプスタイル",
      "depthHelp": "スタイルのゲインリダクションをスケールします",
      "depth": "オートコンプの深さ",
      "histogram": "入力レベルのヒストグラム、しきい値 {{threshold}} dB",
      "stop": "停止",
      "relearn": "学び直す",
      "learn": "学ぶ",
      "apply": "適用する",
      "undo": "元に戻す",
      "styles": {
        "glue": "接着剤",
        "glueHint": "緩やかなバスの結合、トランジェントパス",
        "punch": "パンチ",
        "punchHint": "遅い攻撃でヒットを貫通させ、素早い回復を実現",
        "level": "レベル",
        "levelHint": "大きな音と静かな音の間を飛び越える部分を平準化する",
        "peaks": "ピーク",
        "peaksHint": "最も大きなヒット音のみをキャッチ",
        "squash": "スカッシュ",
        "squashHint": "濃密で明白なポンピング"
      }
    },
    "autoEq": {
      "noSignalTap": "無信号タップ",
      "listening": "{{percent}}%を聞いています",
      "moves": "{{change}} dB の移動数",
      "playThenLearn": "遊んでから学びましょう",
      "reference": "オートEQリファレンス",
      "amountHelp": "測定された差をどの程度補正するか",
      "amount": "オートEQ量",
      "stop": "停止",
      "relearn": "学び直す",
      "learn": "学ぶ",
      "apply": "適用する",
      "undo": "元に戻す",
      "references": {
        "mix": "ミックス・モダン",
        "mixHint": "バランスクラブ/電子マスターチルト",
        "warm": "ミックス・ウォーム",
        "warmHint": "より暗いトップ、より充実したローエンド",
        "bright": "ミックス・ブライト",
        "brightHint": "前方の存在感と空気感",
        "dub": "ミックス・ダブ",
        "dubHint": "深いサブ、ソフトでダークなトップ",
        "pink": "フラット・ピンク",
        "pinkHint": "オクターブあたりのエネルギーが等しい",
        "drums": "パート・ドラム",
        "drumsHint": "キックウェイト、タイトなミッド、オープントップ",
        "bass": "パート・ベース",
        "bassHint": "しっかりしたローエンド、少しトップ",
        "lead": "パート・リード",
        "leadHint": "中間焦点、低音をクリア",
        "pad": "パート・パッド",
        "padHint": "柔らかくてワイド、低域が薄くなる"
      }
    },
    "chorus": {
      "title": "コーラス",
      "stereo": "ステレオ",
      "dry": "ドライ",
      "bypass": "バイパス",
      "active": "アクティブな",
      "bypassed": "バイパスされた",
      "aria": "コーラス{{state}}。ライブメーターではなく、2秒にわたる変調プレビュー。 {{rate}} Hz をレートします。左遅延は 12 プラスマイナス {{left}} ミリ秒です。右の遅延は 17 プラスマイナス {{right}} ミリ秒です。 {{mix}} パーセントを混ぜます。",
      "modulation": "変調",
      "delay": "遅延"
    }
  },
  "i18n-next45-fablesynth-effects": {
    "common": {
      "active": "アクティブな",
      "bright": "明るい",
      "bypass": "バイパス",
      "bypassed": "バイパスされた",
      "dark": "暗い",
      "neutral": "中立的な",
      "remove": "削除する"
    },
    "drive": {
      "ariaLabel": "ドライブ",
      "chartAriaLabel": "{{type}} 彩度 {{state}}、量 {{amount}} パーセント、混合 {{mix}} パーセント。トーン{{tone}}。トランスファーカーブとウェットトーンのレスポンス。",
      "hardClipping": "ハードクリッピング",
      "saturation": "4×飽和",
      "saturationType": "飽和タイプ",
      "smoothClipping": "スムーズなソフトクリッピング",
      "tapeSaturation": "丸みを帯びたテープ風の彩度",
      "transferMix": "トランスファー/ミックス",
      "wetTone": "ウェットトーン"
    },
    "dynamics": {
      "autoCompTitle": "オートコンプ: 入力レベルを学習し、コンプレッサーを設定します。",
      "autoGainFootnote": "オートゲイン · オート前の GR · ~3 秒の履歴",
      "compressorAriaLabel": "コンプレッサー",
      "input": "イン",
      "keyedFootnote": "キーあり · オートゲインなし · キーからの GR",
      "levelGain": "レベル/±ゲイン",
      "ottAriaLabel": "OTT マルチバンドダイナミクス",
      "ottFootnote": "120 Hz / 2.5 kHz · オート前のウェットゲイン · ±24 dB ビュー",
      "output": "アウト",
      "sidechainOffline": "SQ-4 のみ — ここにはキーはありません",
      "sidechain": "サイドチェーン",
      "sidechainSource": "コンプレッサーのサイドチェーンソース",
      "softKnee": "ソフトニー",
      "threeBand": "3バンド"
    },
    "envelope": {
      "pages": "{{title}} ページ"
    },
    "filter": {
      "controls": "フィルターコントロール",
      "power": "{{filter}} 電力",
      "title": "フィルター"
    },
    "keyboard": {
      "legato": "レガート",
      "legatoTitle": "LEGATO: モノラルノートの変更によりエンベロープが動作し続けます。オフにすると再トリガーされます",
      "monoMode": "モノラルモード",
      "octaveDown": "オクターブダウン",
      "octaveUp": "オクターブアップ"
    },
    "lab": {
      "ariaLabel": "ラボ効果",
      "chartAriaLabel": "{{name}} パラメータ画像、ライブメーターではありません",
      "tagline": {
        "crush": "ビット + レート デシメータ、ジッタクロック",
        "reso": "4つの櫛が和音で鳴る",
        "shift": "周波数シフト、スパイラル 1/16 エコー",
        "spray": "ピッチ状の粒子雲、散乱 + 反転",
        "glitch": "テープドリフトによるテンポ同期ビートリピート"
      }
    },
    "lfo": {
      "show": "LFO {{number}} を表示",
      "slot": "LFO スロット {{slot}}"
    },
    "matrix": {
      "addRoute": "ルートの追加",
      "empty": "モジュレーションルートはまだありません。",
      "macros": "マクロ",
      "polarityTitle": "UNIは一方向に推進し、BIは両方向に揺れる",
      "removeRoute": "ルート {{route}} を削除します",
      "routeAmount": "ルート {{route}} 金額",
      "routeAuxSource": "{{route}} 補助ソースのルート",
      "routeDestination": "{{route}} 宛先をルートします",
      "routePolarity": "ルート {{route}} 極性",
      "routeSource": "{{route}} ソースをルートします",
      "routes": "変調ルート",
      "sources": "モジュレーションソース",
      "title": "MODマトリックス"
    },
    "osc": {
      "editWavetable": "ウェーブテーブルを編集する",
      "importDrawWavetable": "ウェーブテーブルのインポート/描画"
    },
    "echo": {
      "beatDivision": "エコービート部門",
      "chartAriaDelayLabel": "{{effect}} {{state}}。時刻は{{time}}です。左は {{left}} を返し、右は {{right}} を返します。",
      "chartAriaTapeLabel": "{{effect}} {{state}}。時刻は{{time}}です。左は {{left}} を返し、右は {{right}} を返します。テープドリフト {{drift}}。",
      "delay": "遅延",
      "driftTitle": "ワウフラッターによる実際のディレイヘッドモジュレーション",
      "drift": "ドリフト",
      "history": "~3 秒の歴史",
      "levelDrift": "レベル/ドリフト",
      "liveReturn": "ライブリターン",
      "pingPongReturn": "ピンポンリターン",
      "returnAndDrift": "ステレオテープのエコーリターンとドリフト",
      "routing": "エコールーティング",
      "pingPong": "ピンポン",
      "stereo": "ステレオ",
      "stereoTapeEcho": "ステレオテープエコー",
      "sync": "同期",
      "syncedTimeTitle": "時間は選択した拍分割に従います",
      "tapeEcho": "テープエコー",
      "time": "時間",
      "visualizerAriaLabel": "{{name}} ビジュアライザ"
    },
    "wavetable": {
      "frames": "フレーム",
      "deleteFrame": "フレームの削除",
      "addFrame": "フレームを追加する"
    },
    "limiter": {
      "ariaLabel": "リミッター",
      "caption": "天井{{ceiling}} dB",
      "displayAria": "リミッター: 入力ピーク {{input}} dB、出力ピーク {{output}} dB、ゲインリダクション {{reduction}} dB"
    }
  },
  "i18n-next48": {
    "common": {
      "audio": "オーディオ",
      "browse": "閲覧する",
      "off": "オフ",
      "output": "出力",
      "save": "保存",
      "scope": "範囲",
      "unsavedChanges": "未保存の変更"
    },
    "knob": {
      "control": "{{label}} コントロール"
    },
    "stepper": {
      "next": "次へ",
      "previous": "前へ"
    },
    "slider": {
      "wavetablePosition": "ウェーブテーブルの位置"
    },
    "filter": {
      "power": "フィルターパワー",
      "title": "フィルター"
    },
    "modulation": {
      "destination": "{{route}} の宛先を変更します",
      "envDecay": "MOD ENV DEC {{value}}",
      "routeHint": "ソースを任意のパッドパラメータにルーティング",
      "source": "Mod {{route}} ソース",
      "title": "MOD"
    },
    "pads": {
      "hint": "クリックして聞く · 名前をダブルクリックして名前を変更する",
      "rename": "パッド {{number}} の名前を変更します",
      "selectedOutput": "選択されたパッド出力",
      "title": "パッド"
    },
    "patch": {
      "label": "パッチ",
      "name": "パッチ名",
      "next": "次のパッチ",
      "padPatch": "パッドパッチ",
      "previous": "以前のパッチ",
      "selection": "パッチの選択"
    },
    "kit": {
      "label": "キット",
      "name": "キット名",
      "next": "次のキット",
      "previous": "以前のキット",
      "selection": "キットの選択"
    },
    "fx": {
      "delay": "遅延",
      "group": "グループFX",
      "groupChannelStrip": "DR-1 ドラムグループチャンネルストリップ",
      "groupChannelStripTitle": "ドラムグループチャンネルストリップ",
      "pad": "パッドFX",
      "padInsert": "パッドFXインサート",
      "pingPong": "ピンポン",
      "postMix": "ポストミックス",
      "power": "{{label}} 電力",
      "scope": "FXスコープ",
      "selectedPadEffects": "DR-1 のパッドエフェクトを選択",
      "useGroupToLearn": "グループFXを使って学ぶ"
    },
    "bass": {
      "voiceMode": "モノ・ラストノート\nENVS に乗るスライド"
    },
    "keys": {
      "key": "キー {{number}}",
      "playingHint": "レガート＝スライド・シフト＝アクセント",
      "startHint": "キーを押してデバイスを起動します",
      "title": "キー"
    }
  },
  "i18n-next59": {
    "tracks": {
      "addTrack": "トラックを追加",
      "track": "トラック",
      "newTrackFolder": "新しいトラックフォルダー",
      "types": {
        "video": "ビデオ",
        "audio": "オーディオ",
        "overlay": "オーバーレイ",
        "subtitle": "サブタイトル",
        "midi": "MIDI",
        "chord": "コードトラック"
      }
    },
    "rangeMenu": {
      "cut": "セクションを切り取り",
      "copy": "セクションをコピー",
      "paste": "再生ヘッドにセクションを貼り付け",
      "delete": "セクションを削除",
      "insertSilence": "無音を挿入",
      "duplicate": "セクションを複製",
      "clear": "範囲をクリア",
      "overlay": "全トラックの選択範囲",
      "splitAtEdges": "範囲の端でクリップを分割",
      "setLocators": "イン点とアウト点を範囲に設定"
    },
    "clipMenu": {
      "insertSilence": "選択範囲の前に無音を挿入",
      "deleteSection": "全トラックのセクションを削除",
      "duplicateSection": "全トラックのセクションを複製",
      "splitAtPlayhead": "再生ヘッドで分割",
      "editNotes": "メモを編集する",
      "editVideo": "ビデオを編集…",
      "duplicate": "重複",
      "splitKeepNotes": "分割（またぐノートを継続）",
      "repeat": "繰り返し…",
      "repeatTitle": "クリップを繰り返す",
      "repeatConfirm": "繰り返す",
      "renameConfirm": "名前を変更",
      "copies": "コピー数",
      "rename": "名前を変更…",
      "renameTitle": "クリップの名前を変更",
      "name": "名前",
      "color": "色…",
      "colorTitle": "クリップの色",
      "noColor": "色なし",
      "removeTransition": "トランジションを削除する",
      "crossFadeIn": "クロスフェードイン",
      "removeFades": "フェードを削除する",
      "fadeInOut": "フェードインとフェードアウト",
      "detectBeats": "ビートを検出する",
      "regenerateClip": "新しいクリップとして再生成",
      "unlock": "ロックを解除する",
      "lock": "ロック",
      "enable": "有効にする",
      "disable": "無効にする",
      "replaceClip": "クリップを交換してください…",
      "sendToWorkflow": "ワークフローに送信…",
      "sendClipsToWorkflow_one": "{{count}} クリップをワークフローに送信します…",
      "sendClipsToWorkflow_other": "{{count}} クリップをワークフローに送信します…",
      "openNodeEditor": "ノードエディタで開く",
      "unlink": "リンクを解除する",
      "delete": "削除"
    },
    "fadeShapes": {
      "fadeIn": "フェードイン形状",
      "fadeOut": "フェードアウト形状",
      "labels": {
        "linear": "リニア",
        "sCurve": "S字カーブ",
        "plus3dB": "+3dB",
        "minus3dB": "-3dB"
      },
      "hints": {
        "linear": "レベル内の直線のランプ。",
        "sCurve": "両端は緩和され、真ん中までは真っ直ぐです。",
        "plus3dB": "中間部の音量が大きくなり、フェードが交差するまでレベルを維持します。",
        "minus3dB": "中間部まで静かになります - フェードの柔らかい部分が長く続きます。"
      }
    },
    "script": {
      "add": "スクリプトの追加",
      "remove": "スクリプトを削除する"
    },
    "controls": {
      "timelineView": "タイムラインビュー",
      "timelineZoom": "タイムラインのズーム",
      "zoomOut": "タイムラインをズームアウトする",
      "horizontalZoom": "水平ズーム",
      "zoomIn": "タイムラインを拡大する",
      "zoomToFit": "ズームして合わせる",
      "trackHeight": "トラックの高さ",
      "decreaseTrackHeight": "トラックの高さを下げる",
      "verticalZoom": "垂直ズーム",
      "increaseTrackHeight": "トラックの高さを高くする"
    },
    "folder": {
      "expand": "フォルダー {{name}} を展開します",
      "collapse": "フォルダーを折りたたむ {{name}}",
      "name": "フォルダー名: {{name}}",
      "renameHint": "ダブルクリックしてフォルダーの名前を変更します",
      "trackCount_one": "{{count}} トラック",
      "trackCount_other": "{{count}} トラック",
      "options": "{{name}} のフォルダー オプション",
      "rename": "フォルダーの名前を変更する",
      "ungroup": "トラックのグループ化を解除する"
    },
    "vst": {
      "desktopOnly": "VST インストゥルメントは NodeTool デスクトップ アプリで再生されます。ブラウザでは、このトラックはサイレントです。",
      "checking": "VST ホストを探しています",
      "hostMissing": "VST ホストがインストールされていません。",
      "plugin": "VST インストゥルメント",
      "choose": "プラグインを選択してください",
      "missingPlugin": "{{name}} (ここにはインストールされていません)",
      "scanning": "プラグインフォルダーのスキャン",
      "none": "標準プラグインフォルダーに VST3 インストゥルメントが見つかりませんでした。",
      "openWindow": "プラグインウィンドウを開く",
      "closeWindow": "プラグインウィンドウを閉じる",
      "rescan": "再スキャン",
      "hint": "プラグインウィンドウで行ったサウンドの変更はタイムラインとともに保存されます。クリップは再生時にプラグインを通じてレンダリングされます。"
    }
  },
  "i18n-next73": {
    "keyframe": {
      "at": "{{time}} のキーフレーム",
      "dragToMove": "このキーフレームをドラッグして移動します"
    },
    "playhead": {
      "label": "再生ヘッド"
    },
    "scrollbar": {
      "horizontal": "タイムラインを水平にスクロールする"
    },
    "ruler": {
      "marker": "マーカー",
      "markerSeekHint": "{{label}} — クリックしてシーク",
      "markerAt": "{{label}} で {{time}}",
      "deleteMarker": "マーカー {{label}} を削除します",
      "barsHint": "バールーラー — クリックまたはドラッグして再生ヘッドを設定します",
      "timeHint": "タイム ルーラー — クリックまたはドラッグして再生ヘッドを設定します",
      "rangeStart": "範囲の開始",
      "rangeEnd": "範囲の終了"
    },
    "clip": {
      "fallbackName": "クリップ {{id}}",
      "label": "{{name}}{{disabled}}",
      "disabled": "(無効)",
      "fadeIn": "{{seconds}} 秒でフェードアウト",
      "fadeOut": "{{seconds}} 秒フェードアウトします",
      "transitionLength": "遷移の長さ",
      "openEntranceAnimation": "入口アニメーション コントロールを開く",
      "openExitAnimation": "終了アニメーション コントロールを開く",
      "openLoopAnimation": "オープンループと強調アニメーションコントロール",
      "loopHandle": "ドラッグしてクリップをループ",
      "trimStart": "クリップの開始部分をトリムする",
      "trimEnd": "クリップの端をトリムする",
      "locked": "クリップがロックされました"
    },
    "trackLane": {
      "locked": "このトラックはロックされています。",
      "singleAsset": "一度に 1 つのアセットをトラックにドロップします。",
      "unsupportedMedia": "「{{name}}」をインポートできません: サポートされていないメディア タイプです。",
      "audio": "オーディオ",
      "videoOrOverlay": "ビデオまたはオーバーレイ",
      "incompatibleMedia": "{{mediaType}} アセットをこの {{trackType}} トラックにドロップできません。{{expected}} トラックを使用してください。",
      "textClipName": "テキスト",
      "textClipContent": "テキスト",
      "label": "トラック: {{name}}"
    },
    "tracks": {
      "region": "トラック領域",
      "undo": "元に戻す ({{shortcut}})",
      "undoLabel": "元に戻す",
      "redo": "やり直し ({{shortcut}})",
      "redoLabel": "やり直し",
      "generate": "生成する",
      "keyboardShortcuts": "キーボードショートカット(?)",
      "resizeHeaders": "トラックヘッダーのサイズを変更する",
      "title": "トラック",
      "count": "{{count}} トラック"
    }
  },
  "i18n-next79": {
    "clipTransform": {
      "transform": "トランスフォーム",
      "reset": "リセット",
      "rotate180": "180°回転",
      "rotate90CW": "90°時計回りに回転",
      "rotate90CCW": "90°反時計回りに回転",
      "flipHorizontal": "水平方向に反転",
      "flipVertical": "垂直方向に反転"
    },
    "reframeFocus": {
      "focusPoint": "フォーカスポイントを再フレームする"
    },
    "tracking": {
      "selectSubject": "追跡対象の選択",
      "trackedSubject": "追跡対象",
      "instructions": "被写体の周囲をドラッグします。 Enter を押すとボックスが作成されます。矢印キーで移動します。 Alt キーと矢印キーを押すとサイズが変更されます。 Shift ではより大きなステップが使用されます。削除するとクリアされます。エスケープすると選択が停止します。"
    },
    "transformGizmo": {
      "handlesLabel": "変換ハンドル: 矢印キーでクリップを移動 (10 ピクセルのシフト)、ピリオドをリセット"
    }
  },
  "i18n-next77": {
    "bl1": {
      "ariaLabel": "BL-1ベースシンセ"
    },
    "wt1": {
      "ariaLabel": "WT-1 ウェーブテーブル シンセ",
      "notPlaying": "このトラックは WT-1 では再生されません。"
    },
    "wt1Body": {
      "pagesLabel": "WT-1のページ",
      "tabs": {
        "edit": "編集",
        "fx": "FXチェーン",
        "lab": "ラボ"
      },
      "panels": {
        "oscA": "OSC A",
        "oscB": "OSC B",
        "ampEnv": "アンプ環境",
        "modEnv": "MOD環境"
      }
    },
    "fxDevice": {
      "ariaLabel": "{{name}} デバイス"
    },
    "fxControls": {
      "power": "{{label}} 電力",
      "previous": "前へ",
      "next": "次へ"
    },
    "harmony": {
      "chordLane": {
        "ariaLabel": "コードトラック {{track}}: 空の場所をクリックしてコードを追加します",
        "chordAriaLabel": "{{chord}} コード",
        "empty": "クリックしてコードを追加するか、進行をロードしてください",
        "progression": "進歩",
        "snap": "コードスナップ",
        "bar": "バー",
        "beat": "ビート",
        "target": "目に見えるバーのコード"
      },
      "scaleStrip": {
        "title": "スケール",
        "modeLabel": "スケールモード",
        "modes": {
          "off": "オフ",
          "key": "キー",
          "chords": "コード"
        },
        "keyField": "キー",
        "keyAriaLabel": "スケールキー",
        "homeField": "ホーム",
        "scaleField": "スケール",
        "typeAriaLabel": "スケールの種類",
        "autoOption": "オート",
        "keyHint": "書き込んだメモが再生時にスナップする",
        "chordsHint": "各コードはスケールを設定します・ギャップはホームを使用します"
      },
      "chordRows": {
        "showNumerals": "ローマ数字で表示",
        "preview": "プレビュー",
        "tabHint": "Tab: 次のコード、Shift+Tab: 前のコード",
        "signature": "拍子記号",
        "chord": "コード",
        "menu": "コード操作",
        "applyProgression": "コード進行を適用...",
        "detect": "選択範囲からコードを検出",
        "transpose": "コードを移調...",
        "clear": "コードを消去",
        "empty": "コードはまだありません。アシスタントにコード進行を依頼するか、選んでください。",
        "selectClip": "先に MIDI またはオーディオのクリップを選択してください。",
        "noTimeline": "開いているタイムラインがありません。",
        "pickerMode": "コードの種類",
        "triads": "三和音",
        "sevenths": "セブンスコード",
        "symbol": "コード記号",
        "semitones": "半音",
        "transposeApply": "移調",
        "target": "コードトラック"
      }
    }
  },
  "i18n-next98": {
    "envelope": {
      "title": "環境",
      "note": "フィルターAD・AMP ADSR",
      "filter": "フィルター",
      "accent": "アクセント",
      "amp": "アンプ"
    },
    "filter": {
      "title": "フィルター",
      "responseLabel": "LFO + ENV → カット"
    },
    "oscillator": {
      "title": "OSC"
    },
    "sub": {
      "title": "サブ",
      "shape": "形状",
      "octave": "10月"
    }
  },
  "i18n-next107": {
    "drum": {
      "ampEnv": {
        "title": "アンプ環境",
        "note": "AHD・ワンショット"
      },
      "devicePages": "DR-1ページ",
      "tabs": {
        "edit": "編集",
        "padFx": "パッドFX",
        "groupFx": "グループFX"
      },
      "noise": {
        "title": "ノイズ/リング"
      },
      "oscillator": {
        "title": "OSC"
      },
      "pad": {
        "title": "パッド"
      },
      "pitchEnv": {
        "title": "ピッチ環境"
      },
      "position": "POS",
      "sample": {
        "title": "サンプル"
      },
      "fx": {
        "allPads": "16 個のパッドすべて"
      },
      "kitBrowser": {
        "title": "DR-1キット",
        "glyphLegend": "キック・スネア・ハット・タム",
        "audioOff": "タイムラインオーディオを開始してキットを聞きます。",
        "timelinePlaying": "タイムラインでキットが再生されます。",
        "auditionPlaying": "1 小節のグルーブが選択時に再生されます。",
        "playPads": "パッドを弾いてキットを聴きます。",
        "kick": "キック",
        "snare": "スネア",
        "hat": "帽子",
        "toms": "トムス",
        "kickDecay": "キックディケイ",
        "snareDecay": "スネアディケイ",
        "hatDecay": "帽子の崩壊",
        "tempo": "テンポ"
      },
      "padPatchBrowser": {
        "title": "DR-1パッドパッチ",
        "glyphLegend": "ピッチ・アンプ・フィルター・ソース",
        "audioOff": "タイムラインオーディオを開始してパッチを聞いてください。",
        "timelinePlaying": "タイムラインがパッドを再生します。",
        "auditionPlaying": "選択したパッドの 3 つのヒットが選択時に再生されます。",
        "playPad": "パッドを弾いてパッチを聴きます。",
        "pitch": "ピッチ",
        "amp": "アンプ",
        "filter": "フィルター",
        "source": "出典",
        "pitchEnv": "ピッチ環境",
        "ampDecay": "アンプディケイ",
        "oscSample": "オシレーター/サンプル",
        "noiseRing": "ノイズ・リング",
        "off": "オフ"
      }
    }
  },
  "i18n-next112-timeline": {
    "tracks": {
      "emptyHint": "ライブラリからメディアをここにドラッグするか、開始するトラックを追加します。"
    },
    "preview": {
      "failureSummary": "タイムラインのプレビューに失敗しました",
      "retry": "プレビューを再試行する",
      "automaticRecoveryFailed": "自動回復に失敗しました。あなたのタイムラインは変わりません。",
      "restarting": "プレビューを再開しています…",
      "videoFailure": "ビデオ プレビューのデコードが停止しました。ソースビデオが利用可能で再生可能であることを確認してください。",
      "mediaFailure": "プレビュー メディアをロードできませんでした。接続とソースアセットを確認してください。",
      "rendererFailure": "プレビュー レンダラーが動作を停止しました。プレビューを再試行するか、このタブを再読み込みします。",
      "stale": "古い",
      "bakeUnplayable": "アンプレイアブルのベイク — ライブ 3D",
      "generating": "生成中…",
      "renderingUnavailable": "プレビューレンダリングが利用できない",
      "noMediaAt": "{{seconds}}s にはメディアがありません"
    }
  },
  "i18n-next116": {
    "fableSynth": {
      "tabs": {
        "edit": "編集",
        "fxChain": "FXチェーン"
      },
      "pages": "{{device}} ページ",
      "controls": {
        "noise": "騒音"
      },
      "wavetableEditor": {
        "title": "ウェーブテーブル → {{oscillator}}"
      },
      "bass": {
        "lfo": "LFO",
        "lfoNote": "→ カットオフ・バーロック",
        "accentSlide": "アクセント・スライド",
        "accentHint": "ベロシティ ≥ ACC VEL = アクセント・オーバーラップ = スライド"
      },
      "effects": {
        "drive": "ドライブ",
        "chorus": "コーラス"
      },
      "actions": {
        "ok": "OK"
      },
      "presetBrowser": {
        "title": "WT-1のプリセット"
      }
    }
  },
  "i18n-next119": {
    "trackLane": {
      "addText": "テキストを追加する",
      "addMidiClip": "MIDIクリップを追加する",
      "addGeneratedClipHere": "生成されたクリップをここに追加します…",
      "closeGap": "隙間を埋める",
      "addBlockoutSet": "ブロックアウトセットを追加",
      "addBlockoutSetFailed": "ブロックアウトセットを追加できませんでした: {{error}}"
    }
  },
  "transformWithWorkflow": {
    "open": "ワークフローで変革…"
  },
  "timelineAutomation": {
    "groups": {
      "mixer": "ミキサー",
      "clips": "このトラックのクリップ"
    },
    "params": {
      "volume": "ボリューム",
      "pan": "パン",
      "opacity": "不透明度",
      "scale": "スケール",
      "positionX": "位置X",
      "positionY": "位置Y",
      "rotation": "回転",
      "brightness": "明るさ",
      "contrast": "コントラスト",
      "saturation": "彩度",
      "hue": "色相",
      "blur": "ぼかし"
    },
    "showLanes": "オートメーションレーンを表示",
    "hideLanes": "オートメーションレーンを非表示にする",
    "addLane": "パラメータを自動化する",
    "turnOff": "車線をオフにする",
    "turnOn": "車線をオンにする",
    "removeLane": "レーンを削除する",
    "missingTarget": "削除されたデバイス",
    "laneLabel": "オートメーションレーン: {{name}}",
    "deletePoint": "ポイントの削除",
    "showAutomation": "Show automation",
    "mode": "Automation mode",
    "parameter": "Automation parameter",
    "modes": {
      "off": "Off",
      "read": "Read",
      "touch": "Touch",
      "latch": "Latch",
      "write": "Write"
    }
  },
  "stepSequencer": {
    "cmd": {
      "cut": "Cut",
      "copy": "Copy",
      "paste": "Paste",
      "pasteSteps": "Paste Steps",
      "repeatStep": "Repeat Step",
      "clearStep": "Clear Step",
      "toggleStep": "Toggle Step",
      "copyRow": "Copy Row",
      "pasteRow": "Paste Row",
      "pasteNewRow": "Paste to New Row",
      "pasteRowSettings": "Paste Row Settings",
      "duplicateRow": "Duplicate Row with Next Assignment",
      "deleteRow": "Delete Row",
      "deleteUnusedRows": "Delete Unused Rows",
      "clearRow": "Clear Row",
      "clearModeRow": "Clear Current Mode for Row",
      "renameRow": "Rename Row",
      "soloRow": "Solo Row",
      "muteRow": "Mute Row",
      "clearPattern": "Clear Pattern",
      "clearModeAll": "Clear Current Mode for All Rows",
      "clearModeNoteRows": "Clear Current Edit Mode for Note Rows",
      "clearModeAutomationRows": "Clear Current Edit Mode for Automation Rows",
      "transposeUp": "Transpose +1 Semitone",
      "transposeDown": "Transpose -1 Semitone",
      "transposeOctaveUp": "Transpose +1 Octave",
      "transposeOctaveDown": "Transpose -1 Octave",
      "rotatePatternLeft": "Rotate Pattern Left",
      "rotatePatternRight": "Rotate Pattern Right",
      "rotateRowLeft": "Rotate Row Left",
      "rotateRowRight": "Rotate Row Right",
      "rotateModeLeft": "Rotate Current Mode Values Left",
      "rotateModeRight": "Rotate Current Mode Values Right",
      "randomizeRows": "Randomize Selected Rows",
      "randomizeAll": "Randomize All Rows",
      "randomizeSteps": "Randomize Selected Steps",
      "patternRateUp": "Increase Pattern Step Rate",
      "patternRateDown": "Decrease Pattern Step Rate",
      "rowRateUp": "Increase Row Step Rate",
      "rowRateDown": "Decrease Row Step Rate",
      "loopStartUp": "Move Loop Start Right",
      "loopStartDown": "Move Loop Start Left",
      "loopEndUp": "Move Loop End Right",
      "loopEndDown": "Move Loop End Left",
      "mono": "Mono Mode",
      "savePattern": "Save Pattern",
      "saveTemplate": "Save Template",
      "storeDefaultTemplate": "Store as Default Pattern Template",
      "revertDefaultTemplate": "Revert to Default Pattern Template",
      "liveRecord": "Live Pattern Recording",
      "learnAdd": "Learn (Add)",
      "nextMode": "Next Edit Mode",
      "previousMode": "Previous Edit Mode",
      "showSubrows": "Show Subrows",
      "hideSubrows": "Hide Subrows",
      "showAllSubrows": "Show Subrows for All Rows",
      "hideAllSubrows": "Hide Subrows for All Rows",
      "browser": "Show Pattern Browser",
      "inspector": "Show Local Inspector",
      "nextPage": "Next Page",
      "moveLeft": "Select Previous Step",
      "moveRight": "Select Next Step",
      "moveUp": "Select Step Above",
      "moveDown": "Select Step Below",
      "extendLeft": "Extend Selection Left",
      "extendRight": "Extend Selection Right",
      "mode": {
        "onOff": "On/Off",
        "velocity": "Velocity / Value",
        "gate": "Gate",
        "tie": "Tie",
        "note": "Note",
        "octave": "Octave",
        "repeat": "Repeat",
        "chance": "Chance",
        "offset": "Offset",
        "stepRate": "Step Rate",
        "skip": "Skip",
        "loop": "Loop"
      },
      "patternPlayback": {
        "forward": "Pattern Playback: Forward",
        "backward": "Pattern Playback: Backward",
        "pingPong": "Pattern Playback: Ping-Pong",
        "pendulum": "Pattern Playback: Pendulum",
        "wander": "Pattern Playback: Wander",
        "shuffle": "Pattern Playback: Shuffle",
        "random": "Pattern Playback: Random"
      },
      "rowPlayback": {
        "forward": "Row Playback: Forward",
        "backward": "Row Playback: Backward",
        "pingPong": "Row Playback: Ping-Pong",
        "pendulum": "Row Playback: Pendulum",
        "wander": "Row Playback: Wander",
        "shuffle": "Row Playback: Shuffle",
        "random": "Row Playback: Random"
      },
      "extendUp": "選択範囲を上に拡張",
      "extendDown": "選択範囲を下に拡張"
    },
    "browser": {
      "patterns": "Patterns",
      "templates": "Templates",
      "factory": "Factory",
      "user": "User",
      "empty": "Nothing here yet.",
      "search": "Search patterns",
      "actions": "Pattern actions",
      "untitled": "Untitled Pattern",
      "useProjectKey": "Use Project Key",
      "newFolder": "New Folder",
      "renameFolder": "Rename Folder",
      "deleteFolder": "Delete Folder",
      "folderName": "Folder name",
      "folderActions": "Folder actions"
    }
  },
  "timelineRedesign": {
    "preview": {
      "moreOptions": "プレビューオプション",
      "stepFrameHint": "←/→ コマ送り",
      "volume": "音量"
    },
    "toolbar": {
      "moreTools": "その他のツール",
      "view": "表示",
      "barsRuler": "小節ルーラー",
      "trackHeight": "トラックの高さ"
    },
    "trackHeader": {
      "moreActions": "トラック操作",
      "targetTrack": "ターゲットトラック",
      "syncLock": "同期ロック",
      "effectsChain": "エフェクトチェーン",
      "automation": "オートメーション"
    }
  }
};
