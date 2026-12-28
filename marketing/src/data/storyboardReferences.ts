import type { Locale } from "@/i18n/routes";

/**
 * The reference images a film was rendered from, by storyboard slug. A board
 * listed here gets a references section on its page, and its stills are
 * described as frames of the film instead of keyframes. List only images the
 * video model received. They are 16:9 JPEGs in
 * public/storyboards/<slug>/references/.
 */

/** The languages a storyboard page is served in. */
type ReferenceLocale = "en" | "zh" | "ja" | "ko";

interface ReferenceText {
  readonly title: string;
  /** What the video model takes from the image. */
  readonly use: string;
}

interface ReferenceEntry {
  readonly image: string;
  readonly text: Readonly<Record<ReferenceLocale, ReferenceText>>;
}

export interface StoryboardReference extends ReferenceText {
  readonly image: string;
}

const REFERENCES: Readonly<Record<string, readonly ReferenceEntry[]>> = {
  "clay-monday": [
    {
      image: "/storyboards/clay-monday/references/pip.jpg",
      text: {
        en: { title: "Pip and his mug", use: "Pip’s orange curls, blue pyjamas and yellow mug." },
        zh: { title: "皮普和杯子", use: "皮普的橙色卷发、蓝色睡衣和黄色马克杯。" },
        ja: { title: "ピップとマグカップ", use: "オレンジ色の巻き毛と青いパジャマ、黄色いマグカップ。" },
        ko: { title: "핍과 머그잔", use: "핍의 주황색 곱슬머리와 파란 잠옷, 노란 머그잔." }
      }
    },
    {
      image: "/storyboards/clay-monday/references/bedroom.jpg",
      text: {
        en: { title: "The bedroom", use: "The wooden bed, the bedside table and the morning light through the round window." },
        zh: { title: "卧室", use: "木床、床头柜和透过圆窗的晨光。" },
        ja: { title: "寝室", use: "木のベッドとサイドテーブル、丸窓から差し込む朝の光。" },
        ko: { title: "침실", use: "나무 침대와 협탁, 둥근 창으로 들어오는 아침 햇살." }
      }
    }
  ],
  "bowl-time": [
    {
      image: "/storyboards/bowl-time/references/dog.jpg",
      text: {
        en: { title: "The retriever", use: "His grey muzzle, heavy build and worn red collar with a brass tag." },
        zh: { title: "金毛犬", use: "灰白的口鼻、壮实的身材和挂着黄铜牌的旧红项圈。" },
        ja: { title: "ゴールデンレトリバー", use: "白くなった口元、がっしりした体、真鍮の札が付いた古い赤い首輪。" },
        ko: { title: "골든 리트리버", use: "희끗한 주둥이와 다부진 몸집, 황동 인식표가 달린 낡은 빨간 목줄." }
      }
    },
    {
      image: "/storyboards/bowl-time/references/cat.jpg",
      text: {
        en: { title: "The tabby", use: "Her narrow frame, grey stripes, white paws and nicked left ear." },
        zh: { title: "虎斑猫", use: "纤细的身形、灰色条纹、白爪和左耳的缺口。" },
        ja: { title: "キジトラ猫", use: "細い体、灰色の縞模様、白い足先、左耳の切れ込み。" },
        ko: { title: "줄무늬 고양이", use: "날씬한 몸과 회색 줄무늬, 하얀 발끝과 살짝 찢어진 왼쪽 귀." }
      }
    },
    {
      image: "/storyboards/bowl-time/references/bowl.jpg",
      text: {
        en: { title: "The bowl", use: "The dent in the steel rim and the size of the brown kibble." },
        zh: { title: "食盆", use: "钢盆边缘的凹痕和棕色狗粮的颗粒大小。" },
        ja: { title: "器", use: "ステンレスの器の縁のへこみと、茶色いフードの粒の大きさ。" },
        ko: { title: "밥그릇", use: "스테인리스 그릇 가장자리의 찌그러진 자국과 갈색 사료 알갱이의 크기." }
      }
    },
    {
      image: "/storyboards/bowl-time/references/kitchen.jpg",
      text: {
        en: { title: "The kitchen", use: "The bowl sits on the tiles between two doorways. Each animal takes a different way back." },
        zh: { title: "厨房", use: "食盆放在两扇门之间的地砖上。猫和狗各从一扇门回来。" },
        ja: { title: "キッチン", use: "二つの出入り口の間のタイルに器を置きます。犬と猫は別々の入口から戻ります。" },
        ko: { title: "주방", use: "두 출입구 사이의 타일 위에 밥그릇이 놓입니다. 개와 고양이는 서로 다른 문으로 돌아옵니다." }
      }
    },
    {
      image: "/storyboards/bowl-time/references/hall.jpg",
      text: {
        en: { title: "The hallway", use: "The narrow passage and the bare floorboards where the dog loses his footing." },
        zh: { title: "走廊", use: "狭长的过道和让狗打滑的木地板。" },
        ja: { title: "廊下", use: "細長い通路と、犬が足を滑らせる板張りの床。" },
        ko: { title: "복도", use: "길고 좁은 통로와 개가 미끄러지는 나무 바닥." }
      }
    },
    {
      image: "/storyboards/bowl-time/references/living.jpg",
      text: {
        en: { title: "The living room", use: "The rug where he sleeps, the low table in his path and the bookcase she escapes to." },
        zh: { title: "客厅", use: "狗睡觉的地毯、挡路的矮桌和猫躲上去的书架。" },
        ja: { title: "リビング", use: "犬が眠るラグ、行く手をふさぐローテーブル、猫が逃げ込む本棚。" },
        ko: { title: "거실", use: "개가 잠든 러그와 앞을 가로막는 낮은 탁자, 고양이가 피신하는 책장." }
      }
    }
  ],
  "mars-greenhouse": [
    {
      image: "/storyboards/mars-greenhouse/references/woman.jpg",
      text: {
        en: { title: "The woman", use: "Her face, hair, build and suit. It keeps her the same person in every shot." },
        zh: { title: "人物", use: "她的脸、头发、身形和宇航服。让她在每个镜头里都是同一个人。" },
        ja: { title: "主人公", use: "顔、髪、体つき、宇宙服。どのショットでも同じ人物に見えるようにします。" },
        ko: { title: "주인공", use: "얼굴, 머리, 체형, 우주복. 모든 샷에서 같은 사람으로 보이게 합니다." }
      }
    },
    {
      image: "/storyboards/mars-greenhouse/references/helmet.jpg",
      text: {
        en: { title: "The helmet", use: "The visor, the lamp, and how the helmet locks to the neck ring." },
        zh: { title: "头盔", use: "面罩、头灯，以及头盔如何锁在颈环上。" },
        ja: { title: "ヘルメット", use: "バイザー、ランプ、首のリングに固定する仕組み。" },
        ko: { title: "헬멧", use: "바이저, 램프, 그리고 목 링에 잠기는 방식." }
      }
    },
    {
      image: "/storyboards/mars-greenhouse/references/station.jpg",
      text: {
        en: { title: "The station", use: "The seven domes, their patches, and the light before the storm." },
        zh: { title: "基地", use: "七个穹顶、上面的补丁，以及风暴来临前的光线。" },
        ja: { title: "基地", use: "七つのドーム、その補修跡、嵐の前の光。" },
        ko: { title: "기지", use: "일곱 개의 돔, 덧댄 자국, 폭풍 전의 빛." }
      }
    },
    {
      image: "/storyboards/mars-greenhouse/references/storm.jpg",
      text: {
        en: { title: "The storm", use: "The size, colour and texture of the dust wall." },
        zh: { title: "风暴", use: "沙尘墙的规模、颜色和质感。" },
        ja: { title: "嵐", use: "砂塵の壁の大きさ、色、質感。" },
        ko: { title: "폭풍", use: "먼지 벽의 크기, 색, 질감." }
      }
    },
    {
      image: "/storyboards/mars-greenhouse/references/living-quarters.jpg",
      text: {
        en: { title: "Her room", use: "The room before the storm: bunk, table, shelf, hatch and one warm bulb." },
        zh: { title: "她的房间", use: "风暴前的房间：床铺、桌子、书架、舱门和一盏暖色灯泡。" },
        ja: { title: "彼女の部屋", use: "嵐の前の部屋。寝台、テーブル、棚、ハッチ、温かい電球が一つ。" },
        ko: { title: "그녀의 방", use: "폭풍 전의 방. 침상, 테이블, 선반, 해치, 따뜻한 전구 하나." }
      }
    },
    {
      image: "/storyboards/mars-greenhouse/references/breach.jpg",
      text: {
        en: { title: "The torn room", use: "The same room after the wall rips: the hole, the red lamp and the dust." },
        zh: { title: "撕裂后的房间", use: "墙壁撕裂后的同一个房间：破口、红灯和沙尘。" },
        ja: { title: "裂けた部屋", use: "壁が裂けたあとの同じ部屋。穴、赤いランプ、砂塵。" },
        ko: { title: "찢어진 방", use: "벽이 찢어진 뒤의 같은 방. 구멍, 붉은 램프, 먼지." }
      }
    }
  ]
};

function isReferenceLocale(locale: Locale | null): locale is Locale & ReferenceLocale {
  return locale === "zh" || locale === "ja" || locale === "ko";
}

export function storyboardReferences(
  slug: string,
  locale: Locale | null
): StoryboardReference[] {
  const language = isReferenceLocale(locale) ? locale : "en";
  return (REFERENCES[slug] ?? []).map(({ image, text }) => ({
    image,
    ...text[language]
  }));
}
