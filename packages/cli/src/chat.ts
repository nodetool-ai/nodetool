#!/usr/bin/env node
import { formatCliError } from "./lean/errors.js";
import { runChatCli } from "./lean/program.js";
import { blockPipedStdio } from "./lean/stdio.js";
blockPipedStdio();
void runChatCli().catch((error) => {
  process.stderr.write(`${formatCliError(error)}\n`);
  process.exitCode = 1;
});
