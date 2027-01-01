# Timeline

Cut short videos in Pi Roam. Arrange pictures, titles and audio, then preview the result with your team or mention it to an agent. Pi stores the timeline and its media in the workspace.

## Make a cut

Create a **Timeline** in a workspace where you have the editor role. Participants can edit. Viewers can play the cut or export it.

- Choose **Import media** or drop a file on a track. The file lands at the playhead or the next free space. Use MP4, WebM, MP3, M4A, Ogg or WAV that your browser can play. JPEG, PNG and WebP stills become PNG previews up to 1920 × 1080. Keep the originals. Each file can be up to 8 MiB and the timeline holds up to 64 MiB of media.
- Choose **Add text** for a title. Select a clip and choose **Edit clip** to set exact times or move it to another track of the same type.
- Drag a clip to move it. Drag its edges to trim. To cut it in two, seek inside it on the ruler and choose **Split**. Leave at least 0.1 seconds on each side.
- **Undo** and **Redo** apply while your change is the latest one. A new edit clears redo. A collaborator’s changes stay protected.
- **Export** downloads a NodeTool sequence as JSON or visible titles as SRT or WebVTT subtitles. JSON carries Pi media IDs. Relink the original files when using the sequence outside Pi.

## Work with an agent

Mention the timeline in a conversation. The worker offers `make`, `read` and `edit`. Read the tracks first. Use the latest revision as `expectedRevision` for the whole edit. A conflict rejects every change in that batch. Read again before retrying.

## Install

Extract the archive into a folder you can keep. With the intended Pi running, run these commands from the parent folder.

```sh
pi-roam plugin check "$PWD/nodetool-timeline"
pi-roam plugin install "$PWD/nodetool-timeline" --yes
```

For a local build, run `npm run build:packages` from the NodeTool root with the repository’s Node version. Stage a new folder with `npm --prefix plugins/pi-roam-timeline run setup -- --stage "$HOME/nodetool-timeline"` and use that path above. Keep the staged folder intact.

To develop the plugin, switch to the Node version required by [package.json](package.json), change to `plugins/pi-roam-timeline` and run `npm run setup`, `npm run check`, `npm test` and `npm run test:page`. For browser tests, run `PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/path/to/chromium npm test`.
