# BLACKSITE

## Reactor Cup

Run `npm run blacksite` from the repository root and open
[the arena](http://127.0.0.1:8894/). Enter a call sign, select **Enter arena**,
then **Start cup**. Bots fill the six seats. The first player hosts the cup.

For friends on a trusted local network, start with `npm run blacksite -- --lan`
and share the LAN address printed in the terminal. Use `--port 8895` if needed.
This serves one room over HTTP without accounts. Stop the server with Ctrl+C.
Joining a live round replaces a bot and starts you at zero points. If the host
leaves, another connected player takes over.

Each round lasts up to 90 seconds. Reach 5, 7 and 9 frags respectively to end
the rounds early. Places earn 10, 7, 5, 3, 2 and 1 points. The highest total
wins the cup, with total frags and then fewer deaths breaking ties.

Move with WASD, jump with Space and reload with R. Click to capture the mouse,
then click or hold to fire. Escape releases the mouse. You can also drag with
the right button to aim and press F to fire. Hold Tab for scores and press M
to mute. Respawns give one second of protection that ends if you fire.

The [tournament server](tournament/server.ts) runs the match at 60 Hz. It
reads cover from [the mission](game.json) and serves its verified models,
fonts and sounds. The tournament needs this server. Examples and the static
export continue to run the single-player mission.

## Extraction mission

Destroy five security drones, then reach the cyan extraction gate behind the
reactors.
Cover stops rifle shots and enemy fire. The rifle holds 18 rounds and reloads
in 72 ticks. Each drone charges for 39 ticks, glowing red, before it fires.

The single-player mission uses the native 3D runtime.

- A moonlit key light with three shadow cascades, a procedural
  sky, height fog, AgX tone mapping, bloom, vignette, and SMAA.
- Particles for muzzle flash, tracers, sparks, rain, splashes, steam, embers,
  and drone explosions. Rifle impacts, explosions, and drone shots are prefabs
  that the player script spawns, so they cost no script calls.
- Decals for floor stencils, hazard stripes, oil, grime, and scorch marks.
- A hover clip in the drone model, played by an animator without a script.
- A UI widget tree for the HUD, with Bebas Neue and Inter fonts.
- Spatial sound for drone charges, shots, and explosions, a streamed music
  loop, and a mixer with buses, reverb, ducking, and an extraction snapshot.

The scripts in `tools/` regenerate the effects, score, decals, rifle model and
drone animation. Each script documents its usage.
[Texture prompts](textures/PROMPTS.md) record the facility imagegen inputs.
Bebas Neue and Inter are under the SIL Open Font License, copied in
[licenses](licenses/).

Install BLACKSITE from NodeTool's Examples page to copy the game, models, and
audio into your project. In the editor player, hold the right mouse button to
aim and press F to fire. The standalone player also supports mouse capture.

Run this command to rebuild the shipped mission bundle.

```bash
node scripts/example-games/build.mjs --slug=blacksite
```

Add `--posters` to capture the catalog image again.

After `npm run build:packages`, run these commands from the repository root.

```bash
npm run nodetool -- game validate packages/game-runtime/samples/blacksite/game.json
npm run nodetool -- game simulate packages/game-runtime/samples/blacksite/game.json --ticks 583 --seed 1 --inputs packages/game-runtime/samples/blacksite/completion.inputs.json --assertions packages/game-runtime/samples/blacksite/completion.assertions.json --verify-replay
npm run nodetool -- game build packages/game-runtime/samples/blacksite/game.json --assets-dir packages/game-runtime/samples/blacksite/assets --out .cache/blacksite-web
python3 -m http.server 8894 --bind 127.0.0.1 --directory .cache/blacksite-web
```

Open <http://localhost:8894/>. The export directory must be empty before building.
Use localhost or HTTPS because the player verifies assets with Web Crypto.
Click the viewport to capture the mouse. If capture is unavailable, hold and
drag to aim and press F to fire. WASD moves, Space jumps, R reloads, and Escape
releases the mouse. Pause and Reset are below the viewport.

The recorded route reloads, destroys every drone, and emits `victory` at tick
560. Completion is a scripted event, asserted by the recording. It does not use
the collection system's `snapshot.won` flag. Replay verifies restoration from
the midpoint. Run the tests for both modes with the following command.

```bash
npm run test --workspace=packages/game-runtime -- blacksite
```
