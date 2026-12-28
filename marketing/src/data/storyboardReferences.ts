import type { Locale } from "@/i18n/routes";

/**
 * The reference images a film was rendered from, by storyboard slug. A board
 * listed here gets a references section on its page, and its stills are
 * described as frames of the film instead of keyframes. List only images the
 * video model received. They are 1600x900 JPEGs in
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
