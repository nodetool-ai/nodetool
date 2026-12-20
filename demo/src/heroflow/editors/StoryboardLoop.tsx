/**
 * Storyboard: the last two Midnight Laundry stills land, the reader approves
 * five of the six (leaving Shot 3 — where she grabs the latch — unapproved),
 * and only the approved shots are animated.
 */
import React from "react";
import { AbsoluteFill, Loop, OffthreadVideo, Sequence } from "remotion";

import { FPS, expoOut, span } from "../clock";
import { type EntityKind } from "../data";
import { C, MONO, R, heroAsset } from "../theme";
import {
  Develop,
  DotChip,
  Icon,
  MagicFill,
  MetaChip,
  Panel,
  PanelHeader,
  ProgressBar,
  StatusPill,
  type AgentStatus,
  type ShotState
} from "../ui";
import { EditorStage, Pointer, useBoxes, useStageRef, useT } from "./common";

type EntityId = "woman" | "laundromat" | "washer" | "style";

const ENTITIES: Record<EntityId, { name: string; kind: EntityKind }> = {
  woman: { name: "Woman", kind: "character" },
  laundromat: { name: "2 a.m. Laundromat", kind: "location" },
  washer: { name: "Chrome Washer", kind: "prop" },
  style: { name: "35mm Mint Flash", kind: "style" }
};

interface LaundryLoopShot {
  id: string;
  still: string;
  label: string;
  title: string;
  timecode: string;
  /** Source frame range inside `laundry/film.mp4` at 30fps. */
  clipStartFrame: number;
  clipFrames: number;
  entities: EntityId[];
}

const SHOTS: LaundryLoopShot[] = [
  {
    id: "01-wave",
    still: "laundry/01-wave.jpg",
    label: "Hook",
    title: "Ocean in the drum",
    timecode: "0:00",
    clipStartFrame: 0,
    clipFrames: 50,
    entities: ["washer", "style"]
  },
  {
    id: "02-dry",
    still: "laundry/02-dry.jpg",
    label: "Setup",
    title: "She leans in",
    timecode: "0:02",
    clipStartFrame: 50,
    clipFrames: 104,
    entities: ["woman", "laundromat", "washer"]
  },
  {
    id: "03-hand",
    still: "laundry/03-hand.jpg",
    label: "Break",
    title: "She opens the door",
    timecode: "0:05",
    clipStartFrame: 154,
    clipFrames: 95,
    entities: ["woman", "washer", "laundromat"]
  },
  {
    id: "04-spill",
    still: "laundry/04-spill.jpg",
    label: "Spill",
    title: "Water spills out",
    timecode: "0:08",
    clipStartFrame: 249,
    clipFrames: 30,
    entities: ["woman", "laundromat", "style"]
  },
  {
    id: "05-flood",
    still: "laundry/05-flood.jpg",
    label: "Flood",
    title: "The basket floats",
    timecode: "0:10",
    clipStartFrame: 279,
    clipFrames: 96,
    entities: ["woman", "laundromat", "style"]
  },
  {
    id: "06-whirlpool",
    still: "laundry/06-whirlpool.jpg",
    label: "Loop",
    title: "The whirlpool",
    timecode: "0:13",
    clipStartFrame: 375,
    clipFrames: 75,
    entities: ["laundromat", "style"]
  }
];

/** Still renders finishing as the loop opens: shot index -> [start, end] sec. */
const STILLS: Record<number, readonly [number, number]> = {
  4: [-0.6, 0.85],
  5: [-0.3, 1.2]
};

/** Five of six shots approved; Shot 3 (index 2) is skipped as an unapproved still. */
const APPROVE: Record<number, number> = {
  0: 1.55,
  1: 1.85,
  3: 2.2,
  4: 2.55,
  5: 2.9
};

const APPROVED_TOTAL = Object.keys(APPROVE).length;
const ANIMATE_AT = 3.3;
const CLIP_RENDER = 1.1;
const clipStart = (i: number): number => ANIMATE_AT + 0.08 + i * 0.1;

const shotState = (t: number, i: number): [ShotState, number, number] => {
  const still = STILLS[i];
  let reveal = 1;
  if (still) {
    const [a, b] = still;
    if (t < b) {
      return ["still-rendering", span(t, a, b), 0];
    }
    reveal = expoOut(span(t, b, b + 0.35));
  }
  if (APPROVE[i] === undefined || t < clipStart(i)) {
    return ["still", 0, reveal];
  }
  if (t < clipStart(i) + CLIP_RENDER) {
    return [
      "clip-rendering",
      span(t, clipStart(i), clipStart(i) + CLIP_RENDER),
      1
    ];
  }
  return ["clip", 1, 1];
};

const LaundryShotCard: React.FC<{
  shot: LaundryLoopShot;
  index: number;
  state: ShotState;
  progress: number;
  reveal: number;
  approved: boolean;
  video: React.ReactNode;
}> = ({ shot, index, state, progress, reveal, approved, video }) => {
  const hasStill = state !== "queued" && state !== "still-rendering";
  const isClip = state === "clip";
  const busy = state === "still-rendering" || state === "clip-rendering";
  return (
    <div
      style={{
        width: 528,
        borderRadius: R.md,
        overflow: "hidden",
        background: C.bg,
        border: `1px solid ${approved ? C.lineStrong : C.line}`,
        display: "flex",
        flexDirection: "column"
      }}
    >
      <div
        style={{
          position: "relative",
          width: "100%",
          aspectRatio: "16 / 9",
          overflow: "hidden",
          background: "#07080B"
        }}
      >
        {!hasStill || reveal < 1 ? (
          <MagicFill
            phase={state === "still-rendering" ? progress : undefined}
            color={C.image}
          />
        ) : null}
        {hasStill ? <Develop src={shot.still} reveal={reveal} /> : null}
        {video}
        {state === "clip-rendering" ? (
          <MagicFill phase={progress} color={C.video} />
        ) : null}
        <AbsoluteFill
          style={{
            background:
              "linear-gradient(to top, rgba(8,9,10,0.88), transparent 48%)"
          }}
        />
        <div style={{ position: "absolute", top: 12, left: 12 }}>
          <StatusPill state={state} />
        </div>
        <div
          style={{
            position: "absolute",
            top: 12,
            right: 12,
            fontFamily: MONO,
            fontSize: 15,
            color: C.text,
            padding: "4px 10px",
            borderRadius: R.pill,
            background: "rgba(8,9,10,0.72)"
          }}
        >
          {shot.timecode}
        </div>
        <div style={{ position: "absolute", left: 16, bottom: 18, right: 64 }}>
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              letterSpacing: 1.4,
              textTransform: "uppercase",
              color: C.textual
            }}
          >
            {`SHOT ${index + 1} · ${shot.label}`}
          </div>
          <div
            style={{
              fontSize: 23,
              fontWeight: 600,
              letterSpacing: -0.3,
              marginTop: 3,
              color: C.text
            }}
          >
            {shot.title}
          </div>
        </div>
        <div
          data-hf={`approve-${index}`}
          style={{
            position: "absolute",
            right: 14,
            bottom: 18,
            width: 40,
            height: 40,
            borderRadius: 20,
            display: "grid",
            placeItems: "center",
            background: approved ? C.success : "rgba(8,9,10,0.76)",
            border: `1px solid ${approved ? C.success : C.lineStrong}`,
            boxShadow: approved ? `0 0 18px ${C.success}66` : undefined
          }}
        >
          <Icon
            name="check"
            size={22}
            stroke={2.6}
            color={approved ? "#08130B" : C.dim}
          />
        </div>
        {busy ? (
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}>
            <ProgressBar
              value={progress}
              color={state === "clip-rendering" ? C.video : C.image}
              height={5}
            />
          </div>
        ) : null}
        {isClip ? (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: 5,
              background: "rgba(255,255,255,0.1)"
            }}
          >
            <div
              style={{
                width: `${34 + index * 9}%`,
                height: "100%",
                background: C.video
              }}
            />
          </div>
        ) : null}
      </div>
      <div
        style={{
          display: "flex",
          gap: 7,
          padding: "11px 12px",
          overflow: "hidden"
        }}
      >
        {shot.entities.map((eid) => {
          const e = ENTITIES[eid];
          return <DotChip key={eid} kind={e.kind} label={e.name} />;
        })}
      </div>
    </div>
  );
};

export const StoryboardLoop: React.FC = () => {
  const t = useT();
  const stageRef = useStageRef();
  const boxes = useBoxes(stageRef);
  const shots = SHOTS.map((_, i) => shotState(t, i));
  const approved = SHOTS.map(
    (_, i) => APPROVE[i] !== undefined && t >= APPROVE[i]
  );
  const stills = shots.filter(
    ([s]) => s !== "queued" && s !== "still-rendering"
  ).length;
  const clips = shots.filter(([s]) => s === "clip").length;
  const agent: AgentStatus | null =
    t < ANIMATE_AT
      ? null
      : clips < APPROVED_TOTAL
        ? { text: `Animating approved shots · ${clips} of ${APPROVED_TOTAL}` }
        : { text: `${APPROVED_TOTAL} clips ready`, done: true };
  const pressed = span(t, ANIMATE_AT - 0.05, ANIMATE_AT + 0.25);

  return (
    <EditorStage
      scale={1.09}
      agent={agent}
      stageRef={stageRef}
      overlay={
        <Pointer
          t={t}
          boxes={boxes}
          visible={[0.9, 4.35]}
          path={[
            { t: 0.9, at: [1520, 1000] },
            { t: 1.55, at: "approve-0", click: true },
            { t: 1.85, at: "approve-1", click: true },
            { t: 2.2, at: "approve-3", click: true },
            { t: 2.55, at: "approve-4", click: true },
            { t: 2.9, at: "approve-5", click: true },
            { t: ANIMATE_AT, at: "animate", click: true },
            { t: 4.35, at: [1740, 420] }
          ]}
        />
      }
    >
      <AbsoluteFill
        style={{
          alignItems: "center",
          justifyContent: "center"
        }}
      >
        <Panel hf="board-panel" style={{ width: 1680 }}>
          <PanelHeader
            icon="grid"
            title="Midnight Laundry — Storyboard"
            accent={C.fuchsia}
            meta={
              <div style={{ display: "flex", gap: 10 }}>
                <MetaChip
                  icon="image"
                  label={`Nano Banana 3 · ${stills}/${SHOTS.length}`}
                  color={C.image}
                />
                <MetaChip
                  icon="film"
                  label={`Seedance 2.6 · ${clips}/${SHOTS.length}`}
                  color={C.video}
                />
                <MetaChip label="16:9 · 15 s" />
                <div
                  data-hf="animate"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "7px 14px",
                    borderRadius: R.pill,
                    fontSize: 15,
                    fontWeight: 600,
                    color: C.text,
                    background:
                      pressed > 0 && pressed < 1
                        ? `${C.video}66`
                        : `${C.video}33`,
                    border: `1px solid ${C.video}88`
                  }}
                >
                  <Icon name="film" size={17} color={C.text} />
                  Animate approved
                </div>
              </div>
            }
          />
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(3, 528px)",
              gap: 20,
              padding: 24,
              justifyContent: "center"
            }}
          >
            {SHOTS.map((shot, i) => (
              <LaundryShotCard
                key={shot.id}
                shot={shot}
                index={i}
                state={shots[i][0]}
                progress={shots[i][1]}
                reveal={shots[i][2]}
                approved={approved[i]}
                video={
                  shots[i][0] === "clip" ? (
                    <Sequence
                      from={Math.round((clipStart(i) + CLIP_RENDER) * FPS)}
                    >
                      <Loop durationInFrames={shot.clipFrames}>
                        <OffthreadVideo
                          src={heroAsset("laundry/film.mp4")}
                          startFrom={shot.clipStartFrame}
                          endAt={shot.clipStartFrame + shot.clipFrames}
                          muted
                          style={{
                            width: "100%",
                            height: "100%",
                            objectFit: "cover"
                          }}
                        />
                      </Loop>
                    </Sequence>
                  ) : null
                }
              />
            ))}
          </div>
        </Panel>
      </AbsoluteFill>
    </EditorStage>
  );
};
