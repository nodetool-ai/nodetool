# NodeTool Manifesto

Most AI creative apps work like slot machines: pay for a roll, get a flat file. If the lighting on shot four is off or a voice line drags, you regenerate and pray. That works for demos, not production—where the actual job is fixing one detail without breaking the rest.

## Return an editable project

Agents shouldn't hand over dead exports; they should leave behind working files—scripts, storyboards, and multi-track timelines for video; layers for sketches; scenes for 3D; entities and scripts for games. Everything stays live. Tweak one input, and only the outdated parts rerun.

## Put agents and humans in the same workspace

A chat sidebar telling you what to click still leaves the grunt work on your desk. In NodeTool, agents edit timelines, scripts, 3D scenes, and node graphs directly using the exact same actions you trigger by hand. External agents (Claude Code, Codex, Cursor) connect via MCP. Let an agent rough in the first cut, take over to tighten it, and pass it back for round two.

## Turn good results into repeatable pipelines

One lucky clip is easy. Twenty ad variants or ten consistent episodes take a pipeline. Inspect the typed node graph behind any good result, bind it to a clip or layer, and run it headlessly via CLI, API, or mini app. What works today runs next week—no retyping the brief.

## Pay providers directly, or run locally

Your creative tool shouldn't tax your compute bill. Run agents in Studio on your existing ChatGPT, Claude, or Gemini plans, or bring your own API keys at cost. Need privacy or offline speed? Run open-weight models locally on your GPU or Apple Silicon via Ollama, llama.cpp, MLX, or Python. NodeTool Cloud (alpha) offers optional hosted credits for zero-setup browser tests; Studio and self-hosted installs have zero platform fees.

## Expose the mechanics, then step back

Open a project next week and it still makes sense. Inputs, types, models, costs, and stale clips stay visible—with zero silent prompt rewrites. We show how a run works before wrapping it in shortcuts. Once the media renders, the UI gets out of the way so you can judge the work.

## Keep the source open under AGPL-3.0

Tools only outlive their vendors when you can read, modify, and run the code yourself. NodeTool is AGPL-3.0: Studio is free, self-hosting asks no one's permission, and changes to hosted deployments stay open.
