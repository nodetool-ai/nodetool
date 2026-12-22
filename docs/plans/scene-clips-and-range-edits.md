# Scene clips and range edits

A single still rendered into a clip gives weak video. The storyboard therefore
plans in shots and renders in **scene clips**: 2 to 5 neighboring shots of one
scene in one video. A bad moment is repaired by a **range edit**: the range goes
to a video editing model and comes back into the same clip.

## Shared contract

- **C1, edit list.** `Shot.clip_edits` on the shot that owns the clip. Types and
  pure functions are in
  [`clip-edits.ts`](../../packages/protocol/src/clip-edits.ts). An edit belongs
  to a base clip asset. A new render starts without the old edits.
- **C2, clip view.** The bracket decides where a clip sits and which shots it
  covers. The editor owns everything inside the clip. The bracket opens it with
  `{ boardId, ownerShotId, atSeconds }`. Windows come from `clipShotWindows`.
- **C3, one save path.** A scene render and a composed repair both land on the
  owner shot through `setShotClip`, which keeps every earlier version. A
  composed version sets `composed_from`. It has the same length as its base, so
  `covered_by` windows do not change.

## Track A: bracket

1. Group neighboring shots of one scene automatically, up to the shot limit and
   the longest clip of the chosen model. Saved scene clips win over automatic
   groups. A shot left alone renders alone, from references.
2. A bracket under the row shows each group, its length and its status. Drag an
   end to change it. Split and join are also menu and keyboard actions.
3. The text in the gap between two shots edits the left shot's `end_state`.
4. The main batch action renders scene clips and shows their count and total
   cost. "Render this shot alone" stays in the shot menu.
5. The rendered clip plays across its bracket and marks the current shot.
6. The canvas storyboard row shows the same brackets from the same component.
7. The agent can render scene clips with a headless tool.

## Track B: range edit

1. Pause the clip, draw or write on the frame. The range starts as the window of
   the current shot. Handles change it.
2. Writing the instruction uses the marked frame. The video model never gets the
   marks.
3. An image edit of the paused frame shows the fix first. The creator approves
   it or tries again. `send_frame` controls whether it goes to the video model.
4. The clean range, the instruction and the approved frame go to a model that
   supports `video_to_video`. The frame is sent only to a model that also
   supports `video_to_video_reference`.
5. The result is fitted to the exact range length. The original sound stays.
6. Before and after can be compared around the range. Keep, try again, discard.
7. Keep composes the clip from the base and all kept edits (`clipEditSegments`).
8. The agent can list, add and run range edits with a headless tool.

## Not in this slice

- "Make a scene" from loose canvas pictures.
- First and last frame input.
- The default reference source. Test renders decide it, so it stays a setting.
