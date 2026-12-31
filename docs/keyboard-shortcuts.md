---
layout: page
title: "Keyboard Shortcuts"
permalink: /keyboard-shortcuts
description: "Every keyboard shortcut in the node editor, chat, assets, timeline, sketch editor, 3D model editor, and game editor, with Mac and Windows/Linux keys."
---

Shortcuts by editor. In the app, `?` opens the shortcut sheet in the node editor, timeline, piano roll, and 3D model editor. `Ctrl + /` (Windows/Linux) or `⌘ + /` (Mac) opens Help at the node editor's shortcuts.

## Reading the tables

- `Ctrl/⌘` means `Ctrl` on Windows and Linux and `⌘` on Mac. `Alt/⌥` means `Alt` on Windows and Linux and `Option` on Mac.
- Single-letter shortcuts such as `F` or `B` work when focus is on the canvas and not in a text field.
- Shortcuts marked "desktop app" are registered only in the Electron app. The browser leaves `Ctrl + T` and `Ctrl + W` to the browser.
- The node editor list comes from `web/src/config/shortcuts.ts`. The timeline, sketch, 3D model, and game editors keep their own keys.

## Node editor

### Workflow

| Windows/Linux | Mac | Action |
|---------------|-----|--------|
| `Ctrl + Enter` | `⌘ + Enter` | Run the workflow |
| `Esc` | `Esc` | Stop the running workflow |
| `Ctrl + S` | `⌘ + S` | Save the workflow |
| `Ctrl + T` | `⌘ + T` | New workflow tab (desktop app) |
| `Ctrl + W` | `⌘ + W` | Close the workflow tab (desktop app) |
| `Ctrl + 1` to `9` | `⌘ + 1` to `9` | Switch to workflow tab 1 to 9 |
| `Ctrl + PageUp` / `PageDown` | `⌘ + PageUp` / `PageDown` | Previous or next tab |
| `Ctrl + Shift + [` / `]` | `⌘ + Shift + [` / `]` | Previous or next tab (alternate) |
| `Ctrl + Alt + ←` / `→` | `⌘ + ⌥ + ←` / `→` | Previous or next tab (alternate) |

### Editing nodes

| Windows/Linux | Mac | Action |
|---------------|-----|--------|
| `Ctrl + C` / `X` / `V` | `⌘ + C` / `X` / `V` | Copy, cut, paste nodes |
| `Ctrl + Z` | `⌘ + Z` | Undo |
| `Ctrl + Shift + Z` or `Ctrl + Y` | `⌘ + Shift + Z` or `⌘ + Y` | Redo |
| `Ctrl + A` | `⌘ + A` | Select all nodes |
| `Ctrl + D` | `⌘ + D` | Duplicate selected nodes |
| `Ctrl + Shift + D` | `⌘ + Shift + D` | Duplicate selected nodes vertically |
| `Ctrl + G` | `⌘ + G` | Group selected nodes |
| `Delete` or `Backspace` | `Backspace` | Delete selected nodes |
| `B` | `B` | Disable or enable selected nodes (a disabled node is excluded from runs) |
| `C` | `C` | Collapse or expand selected nodes |
| `Ctrl + I` | `⌘ + I` | Show or hide the node info panel |
| `Ctrl + right-click` | `⌘ + right-click` | Reset a property to its default |
| `← → ↑ ↓` | `← → ↑ ↓` | Nudge selected nodes |
| `Shift + C` | `Shift + C` | Select all connected nodes |
| `Shift + I` | `Shift + I` | Select nodes connected into the selection |
| `Shift + O` | `Shift + O` | Select nodes that receive the selection's output |

### Adding nodes

| Key | Node added at the cursor |
|-----|--------------------------|
| `Space` | Opens the node menu (double-clicking the canvas does the same) |
| `Shift + P` | Prompt |
| `Shift + G` | Text to Image |
| `Shift + V` | Text to Video |
| `Shift + L` | Agent |

### Layout

| Key | Action |
|-----|--------|
| `A` | Align selected nodes |
| `Shift + A` | Align and distribute spacing |
| `Shift + ←` / `→` / `↑` / `↓` | Align to the left, right, top, or bottom edge |
| `Shift + H` | Align centers |
| `Shift + E` | Align middles (vertical center) |
| `Shift + D` | Distribute horizontally |
| `V` | Stack selected nodes in one column |
| `G` | Arrange selected nodes in a grid |

### View and navigation

| Windows/Linux | Mac | Action |
|---------------|-----|--------|
| `F` | `F` | Fit all or selected nodes into view |
| `Ctrl + F` | `⌘ + F` | Find in workflow |
| `Ctrl + 0` | `⌘ + 0` | Reset zoom to 50% |
| `Ctrl + =` / `Ctrl + -` | `⌘ + =` / `⌘ + -` | Zoom in or out by 20% |
| `Ctrl + Alt + 5` / `1` / `2` | `⌘ + ⌥ + 5` / `1` / `2` | Zoom to 50%, 100%, or 200% |
| `Ctrl + Alt + N` / `P` | `⌘ + ⌥ + N` / `P` | Move keyboard focus to the next or previous node |
| `Alt + ← → ↑ ↓` | `⌥ + ← → ↑ ↓` | Move focus to the nearest node in that direction |
| `Enter` | `Enter` | Select the focused node |
| `Ctrl + Alt + B` | `⌘ + ⌥ + B` | Go back to the previously focused node |
| `Esc` | `Esc` | Exit keyboard navigation |

### Panels and app

| Windows/Linux | Mac | Action |
|---------------|-----|--------|
| `I` | `I` | Show or hide the Inspector |
| `W` | `W` | Show or hide Workflow Settings |
| `L` | `L` | Toggle the Logs panel (not while editing a timeline) |
| `Ctrl + Shift + T` | `⌘ + Shift + T` | Toggle the Trace panel |
| `Ctrl + K` | `⌘ + K` | Open the command menu (works on every view) |
| `Ctrl + ,` | `⌘ + ,` | Open Settings in a workspace tab |
| `Ctrl + /` or `?` | `⌘ + /` or `?` | Open the keyboard shortcuts panel |

## Chat

| Windows/Linux | Mac | Action |
|---------------|-----|--------|
| `Enter` | `Enter` | Send the message |
| `Shift + Enter` | `Shift + Enter` | Insert a new line |
| `Esc` | `Esc` | Stop a reply in progress, when the message box has focus |
| `Ctrl + Shift + O` | `⌘ + Shift + O` | Start a new conversation in the focused chat |
| `Ctrl + Shift + L` | `⌘ + Shift + L` | Put the cursor in the focused chat's message box |

## Assets

| Windows/Linux | Mac | Action |
|---------------|-----|--------|
| `F2` | `F2` | Rename the selected assets |
| `Shift + click` | `Shift + click` | Extend the selection from the last selected asset |
| `Ctrl + click` | `⌘ + click` | Add or remove an asset from the selection |
| `←` / `→` | `←` / `→` | Previous or next asset in the asset viewer |
| `Ctrl + ←` / `→` | `Control + ←` / `→` | Jump five assets back or forward in the viewer |
| `Ctrl + Backspace` or `Ctrl + Delete` | `⌘ + Backspace` or `⌘ + Delete` | Clear the asset search field |
| `Ctrl + A` | `⌘ + A` | Select every visible asset (Assets page) |
| `Delete` or `Backspace` | `Delete` or `Backspace` | Delete the selected assets, after a confirmation (Assets page) |
| `Esc` | `Esc` | Clear the selection (Assets page) |

## Timeline editor

The timeline has two key layouts: Premiere Pro, the default, and Final Cut Pro. Open the shortcut sheet with `?` and pick a layout. The choice is stored in the `timelineKeyboardPreset` setting. The tables below show the Premiere Pro layout first. On Mac, `Ctrl` in these tables means `⌘`.

| Group | Key | Action |
|-------|-----|--------|
| Tools | `V` | Select tool |
| Tools | `A` | Track select tool: every clip from the click on, `Shift` for one track |
| Tools | `Shift + A` | Track select backward tool: every clip up to the click |
| Tools | `B` / `N` | Ripple edit tool / rolling edit tool |
| Tools | `R` | Rate stretch tool: drag an edge to change the clip's speed |
| Tools | `C` | Cut (blade) tool |
| Tools | `Y` | Slip tool: drag a clip to change which part of its source plays |
| Tools | `U` | Slide tool: drag a clip along its track while its neighbours trim to follow |
| Tools | `H` | Hand tool: drag to scroll the timeline |
| Tools | `Z` | Zoom tool: click to zoom in, `Alt + click` to zoom out |
| Tools | `S` | Toggle snapping |
| Tools | `Esc` | Clear selection and return to Select |
| Editing | `Ctrl + Alt + K` | Split selected clips at the playhead |
| Editing | `Ctrl + Shift + K` | Cut all tracks at the playhead |
| Editing | `Delete` or `Backspace` | Delete selected clips, or close a gap selected by clicking it |
| Editing | `Shift + Delete` | Ripple delete (closes the gap) |
| Editing | `Alt + D` | Duplicate |
| Editing | `Alt + Shift + D` | Duplicate with a 1 second gap |
| Editing | `Ctrl + D` | Cross-fade into selected clips |
| Editing | `Alt + T` | Fade selected clips in and out |
| Editing | `Ctrl + Shift + D` | Cross-fade the audio at the selected clips' edits |
| Editing | `Ctrl + R` | Speed and duration of the selected clips |
| Editing | `G` | Audio gain of the selected clips |
| Editing | `Ctrl + A` / `Ctrl + Shift + A` | Select all clips / deselect all |
| Editing | `D` | Select the clips at the playhead |
| Editing | `Shift + E` | Enable or disable selected clips |
| Editing | `Ctrl + L` | Link or unlink selected clips |
| Editing | `Ctrl + G` / `Ctrl + Shift + G` | Group / ungroup |
| Editing | `Q` / `W` | Ripple trim the previous / next edit to the playhead |
| Editing | `;` / `'` | Lift / extract the in to out range |
| Editing | `E` | Extend the selected edit point to the playhead |
| Editing | `Ctrl + Alt + ←` / `→` | Trim the edit point one frame |
| Editing | `Ctrl + Alt + Shift + ←` / `→` | Trim the edit point five frames |
| Clipboard | `Ctrl + C` / `X` / `V` | Copy, cut, paste at the playhead |
| Clipboard | `Ctrl + Shift + V` | Paste insert: paste and push later clips right |
| Clipboard | `Ctrl + Alt + V` | Paste attributes of the copied clip onto the selection |
| Move | `Alt + ←` / `→` or `Ctrl + ←` / `→` | Nudge selected clips one frame (one grid step on the Bars ruler) |
| Move | `Alt + Shift + ←` / `→` | Nudge selected clips one second (one bar on the Bars ruler) |
| Playback | `Space` | Play or pause |
| Playback | `Ctrl + Shift + Space` | Play from in to out |
| Playback | `Ctrl + Shift + L` | Loop playback between in and out |
| Playback | `←` / `→` | Step the playhead one frame |
| Playback | `J` / `K` / `L` | Shuttle back, stop, shuttle forward (press again for faster) |
| Playback | `I` / `O` | Mark in, mark out |
| Playback | `X` | Mark the selection, or the clip under the playhead |
| Playback | `Shift + I` / `Shift + O` | Go to in, go to out |
| Playback | `Shift + ←` / `→` | Step the playhead five frames |
| Playback | `Ctrl + Shift + X` or `Alt + X` | Clear in and out |
| Playback | `↑` / `↓` or `Page Up` / `Page Down` | Previous or next cut |
| Playback | `Home` / `End` | Go to the sequence start or end |
| Playback | `M` | Add a marker at the playhead |
| Playback | `Shift + M` / `Ctrl + Shift + M` | Next or previous marker |
| Playback | `F` | Match frame: open the clip's media in the source monitor at this frame |
| Playback | `Shift + F` | Reveal the clip's media in Assets |
| Keyframes | `Alt + K` | Keyframe the selected clip at the playhead |
| Keyframes | `Alt + Shift + K` / `Ctrl + Alt + Shift + K` | Next or previous keyframe |
| Keyframes | `Alt + C` | Key the free 3D camera at the playhead |
| Source | `Ctrl + Shift + E` | Append the source range to the end |
| Source | `,` | Insert the source range at the playhead |
| Source | `.` | Overwrite with the source range at the playhead |
| View | `=` / `-` | Zoom in or out |
| View | `\` | Zoom to fit content |
| View | `Ctrl + =` / `Ctrl + -` | Make tracks taller or shorter |
| View | `Alt + M` | Switch between the video and DAW layouts (Expert mode) |
| View | `?` | Open the shortcut sheet |
| Workspaces | `` ` `` / ``Ctrl + ` `` | Maximize the focused panel group, or show the Program monitor full screen |
| Workspaces | `Alt + Shift + 1` to `4` | Switch to the first to fourth workspace |
| Workspaces | `Alt + Shift + 0` | Reset to the saved workspace |
| History | `Ctrl + Z` | Undo |
| History | `Ctrl + Shift + Z` or `Ctrl + Y` | Redo |
| Mouse | `Ctrl + drag edge` | Roll the cut with its neighbour |
| Mouse | `Alt + drag` | Disable snapping while moving or trimming |
| Mouse | `Ctrl + drag clip` | Insert on drop and push later clips right |
| Mouse | `Alt + drag clip` | Duplicate: leave a copy where the clip was |

The Premiere Pro layout also has these actions, which the Final Cut Pro layout does not bind.

| Key | Action |
|-----|--------|
| `Shift + ↑` / `↓` | Previous or next cut on any track |
| `Shift + Home` / `End` | Go to the start or last frame of the selection |
| `Ctrl + ↑` / `↓` | Select the previous or next clip |
| `Alt + ;` / `Shift + ;` | Go to the previous or next gap |
| `Shift + J` / `Shift + L` | Shuttle backwards or forwards slowly |
| `Shift + K` | Play around the playhead |
| `Shift + Space` | Play from in to out with preroll and postroll |
| `Ctrl + Space` | Play from the playhead to out |
| `Shift + Q` / `Shift + W` | Extend the previous or next edit to the playhead |
| `Alt + ,` / `Alt + .` | Slide selected clips one frame |
| `/` | Mark the selection |
| `Alt + I` / `Alt + O` | Clear in or out |
| `Ctrl + Alt + M` | Clear all markers |
| `Alt + Shift + M` | Add a one-second range marker |
| `Ctrl + M` | Add a marker from in to out |
| `Shift + =` / `Shift + -` | Expand or minimize all tracks |
| `Alt + =` / `Alt + -` | Make audio tracks taller or shorter |
| `[` / `]` | Lower or raise clip volume by 1 dB |
| `Shift + [` / `]` | Lower or raise clip volume by 6 dB |
| `Shift + 2`, `3`, `4`, `5` | Go to Source, Timeline, Program, or Effect Controls |
| `Shift + 8`, `9`, `0` | Go to Storyboard, Inspector, or Script |
| `Ctrl + Shift + .` / `,` | Go to the next or previous panel |

The Final Cut Pro layout changes these keys:

| Action | Final Cut Pro |
|--------|---------------|
| Select tool | `A` |
| Track select tool | `Shift + A` |
| Track select backward tool | `Alt + Shift + A` |
| Ripple edit / rolling edit tool | `T` / `Shift + T` |
| Rate stretch tool | `R` |
| Cut tool | `B` |
| Slip tool | `Y` |
| Select the clips at the playhead | `C` |
| Enable or disable clips | `V` |
| Ripple trim previous / next edit to playhead | `Alt + [` / `Alt + ]` |
| Step five frames | `Shift + ←` / `→` |
| Split at playhead | `Ctrl + B` |
| Cut all tracks | `Ctrl + Shift + B` |
| Delete | `Shift + Delete` |
| Ripple delete | `Delete` |
| Duplicate | `Ctrl + D` |
| Duplicate with a 1 second gap | `Ctrl + Shift + D` |
| Nudge one frame | `,` / `.` |
| Toggle snapping | `N` |
| Zoom to fit | `Shift + Z` |
| Cross-fade into selection | `Ctrl + T` |
| Insert / overwrite source range | `W` / `D` |
| Append source range | `E` |
| Link or unlink clips | `Ctrl + Alt + L` |
| Cross-fade the audio | `Ctrl + Alt + T` |
| Paste insert / paste attributes | `Ctrl + Alt + V` / `Ctrl + Shift + V` |
| Taller / shorter tracks | `Ctrl + Alt + ↑` / `↓` |
| Loop playback | `Ctrl + L` |
| Play from in to out | `/` |
| Zoom in or out | `Ctrl + =` / `Ctrl + -` |
| Nudge one second | `Shift + ,` / `.` |
| Extend the edit point to the playhead | `Shift + X` |
| Trim the edit point one frame | `Alt + ,` / `.` |
| Trim the edit point five frames | `Alt + Shift + ,` / `.` |
| Next or previous marker | `Ctrl + '` / `Ctrl + ;` |
| Clear in and out | `Alt + X` |

In both layouts, bare `←` / `→` step the playhead one frame. Shuttle, mark in and out, add marker, cut navigation, keyframe, copy, cut and paste, undo, Slide, Hand, Zoom, Speed/Duration, audio gain, and match frame keys are the same in both layouts.

Some keys apply only to the element that has focus:

| Focus | Key | Action |
|-------|-----|--------|
| Preview | `Shift + ←` / `→` | Previous or next clip boundary |
| Preview | `Home` / `End` | Go to the start or end |
| Preview | `Esc` | Exit the expanded preview |
| Transform handles | `← → ↑ ↓` | Move the clip one pixel, or ten with `Shift` |
| Transform handles | `.` | Reset the transform |

The piano roll has its own keys. Press `?` while it has focus to list them. See the [Video Editor](video-editor.md#keyboard-shortcuts) guide for the editor itself.

## Sketch editor

The sketch editor reads `Ctrl` as `⌘` on Mac. Holding `Ctrl/⌘` switches temporarily to the Move tool, except while the Crop, Segment, or Transform tool is active. See the [Sketch Editor](sketch-editor.md#keyboard-shortcuts) guide for what each tool does.

| Group | Key | Action |
|-------|-----|--------|
| Tools | `V` `B` `P` `E` `G` `I` | Move, Brush, Pencil, Eraser, Fill, Color Picker |
| Tools | `Q` `S` `J` `T` `F` `C` | Blur, Clone Stamp, Adjustments, Gradient, Transform, Crop |
| Tools | `M` `W` | Rectangle Select, Magic Wand Select |
| Tools | `U` `L` `R` `O` `A` | Shape, Line, Rectangle, Ellipse, Arrow |
| Edit | `Ctrl + Z` | Undo |
| Edit | `Ctrl + Shift + Z` or `Ctrl + Y` | Redo |
| Edit | `Ctrl + C` / `X` / `V` | Copy, cut, paste |
| Edit | `Ctrl + Shift + V` | Paste masked |
| Edit | `Ctrl + T` | Free transform |
| Edit | `Ctrl + Shift + T` | Repeat last transform |
| Edit | `Ctrl + Shift + Alt + T` | Repeat last transform on a copy |
| Edit | `Delete` or `Backspace` | Clear the layer |
| Edit | `Ctrl + Backspace` | Fill with the background color |
| Edit | `Alt + Backspace` | Fill with the foreground color |
| Edit | `Ctrl + I` | Invert colors |
| Edit | `← → ↑ ↓` | Nudge 1 px, or 10 px with `Shift` |
| Edit | `Esc` | Cancel or deselect |
| Selection | `Ctrl + A` | Select all |
| Selection | `Ctrl + D` | Deselect |
| Selection | `Ctrl + Shift + D` | Reselect |
| Selection | `Ctrl + Shift + I` | Invert selection |
| Canvas | `Ctrl + 0` | Fit to screen |
| Canvas | `Ctrl + 1` | Zoom to 100% |
| Canvas | `+` or `=` / `-` | Zoom in or out |
| Canvas | `Tab` | Toggle panels |
| Canvas | `Ctrl + R` | Show or hide rulers |
| Canvas | `Ctrl + ;` | Show or hide guides |
| Canvas | `Ctrl + Shift + ;` | Toggle snapping |
| Color | `X` | Swap foreground and background colors |
| Color | `D` | Reset colors |
| Paint | `[` / `]` | Decrease or increase brush size |
| Paint | `{` / `}` | Decrease or increase hardness |
| Paint | `0` to `9` | Set the tool opacity preset |
| Layers | `Ctrl + J` | Layer via copy |
| Layers | `Ctrl + Shift + J` | Layer via cut |
| Layers | `Ctrl + ]` / `[` | Move the layer up or down |
| Layers panel | `↑` / `↓` | Previous or next blend mode (when focus is in the Layers panel) |
| Transform tool | `Enter` / `Esc` | Commit or cancel the transform |
| Transform tool | `.` | Reset the transform box |
| Transform tool | `Ctrl + Z` / `Ctrl + Shift + Z` | Undo or redo a transform step |
| Crop tool | `Enter` / `Esc` | Commit or cancel the crop |

Sketches saved from a standalone sketch page also respond to `Ctrl + S` or `⌘ + S`.

## 3D model editor

These keys work only while the 3D model editor is the visible tab.

| Windows/Linux | Mac | Action |
|---------------|-----|--------|
| `Ctrl + Z` | `⌘ + Z` | Undo |
| `Ctrl + Shift + Z` or `Ctrl + Y` | `⌘ + Shift + Z` | Redo |
| `Ctrl + S` | `⌘ + S` | Save the scene to the asset |
| `G` or `W` | `G` or `W` | Move tool |
| `R` or `E` | `R` or `E` | Rotate tool |
| `S` | `S` | Scale tool |
| `X` | `X` | Toggle local and world space |
| `J` | `J` | Toggle snapping |
| `Ctrl + D` or `Shift + D` | `⌘ + D` or `Shift + D` | Duplicate |
| `Delete` or `Backspace` | `Delete` or `Backspace` | Delete the selected object and its children |
| `Esc` | `Esc` | Clear the selection |
| `H` / `Alt + H` | `H` / `⌥ + H` | Hide or show the selection, show everything |
| `F` | `F` | Frame the selection |
| `Home` or `Shift + A` | `Home` or `Shift + A` | Frame the whole scene |
| `1`, `3`, `7` | `1`, `3`, `7` | Front, right, top view |
| `Ctrl + 1`, `3`, `7` | `Control + 1`, `3`, `7` | Back, left, bottom view |
| `Shift + G` / `Shift + W` | `Shift + G` / `Shift + W` | Toggle the grid or the wireframe overlay |
| `?` | `?` | Open the shortcut list |

See the [3D Editor](3d-editor.md) guide.

## Game editor

The 2D viewport and the scene hierarchy handle keys while they have focus. The editor does not handle these keys while a game is playing. These are the default bindings. `Ctrl/⌘ + Shift + K` opens the game command palette, where **Edit keyboard shortcuts** changes them.

| Key | Action |
|-----|--------|
| `Ctrl/⌘ + Z` / `Ctrl/⌘ + Shift + Z` | Undo or redo |
| `Ctrl/⌘ + C` / `V` | Copy or paste the selected entities |
| `Ctrl/⌘ + D` | Duplicate the selected entity |
| `Delete` or `Backspace` | Remove the selected entities and their children |
| `← → ↑ ↓` | Nudge the selection by 0.25 units |
| `Shift + ← → ↑ ↓` | Nudge the selection by 2.5 units |
| `F` | Center the 2D camera on the selection |
| `Home` | Reset the camera |
| `G` | Toggle snap to grid (2D viewport) |
| `Space` (held) | Pan with the mouse in the 2D viewport |
| `Alt + ← → ↑ ↓` | Move the selected entity within the scene hierarchy |

The 3D viewport has its own tool keys:

| Key | Action |
|-----|--------|
| `W` | Move tool |
| `E` | Rotate tool |
| `R` | Scale tool |
| `F` | Frame the selection |
| `X` | Switch the gizmo between local and world space |
| `G` | Toggle snapping |
| `.` | Next pivot mode: selection centre, active entity, individual origins |
| `Ctrl/⌘ + A` / `Esc` | Select every entity in the scene, or clear the selection |
| `End` | Align the selection to the ground |
| `Numpad 1` / `3` / `7` | Front, right or top view. Add `Ctrl/⌘` for back, left or bottom |
| `Numpad 5` | Switch between perspective and orthographic views |
| `W` `A` `S` `D`, `R` / `F` | Fly the camera, with `R` and `F` rising and descending (when Fly camera is on) |

While a game is playing, `W`, `A`, `S`, `D`, the arrow keys, and `Space` go to the game. Which keys do what depends on the game's input actions. See the [Game Editor](game-editor.md) guide.

## Desktop app menu

The desktop app menu bar adds accelerators that send the same actions to the editor. `Ctrl/⌘ + S`, `+ T`, `+ W`, `+ D`, `+ Shift + D`, and `+ G` match the editor keys. Two differ from the web editor: **Fit View** is `Ctrl/⌘ + 0` and **Align with Spacing** is `Ctrl/⌘ + Shift + A`. See [Electron Views](electron-views.md) for the full menu.
