// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";

// Discord Bot Trigger — messaging.discord.DiscordBotTrigger
export type DiscordBotTriggerInputs = {
  /** Discord bot token */
  token?: string;
  /** Optional channel ID to filter messages */
  channel_id?: string;
  /** Include messages authored by bots */
  allow_bot_messages?: boolean;
};

export interface DiscordBotTriggerOutputs {
  message_id: number;
  content: string;
  author: Record<string, any>;
  channel: Record<string, any>;
  guild: Record<string, any>;
  attachments: Record<string, any>[];
  timestamp: string;
  source: string;
  event_type: string;
}

/**
 * Listen for Discord messages from a bot account and emit them as events.
 * discord, trigger, bot, messages, chat, events, listen
 */
export function discordBotTrigger(inputs: DiscordBotTriggerInputs): Promise<DiscordBotTriggerOutputs> {
  return callNode<DiscordBotTriggerOutputs>("messaging.discord.DiscordBotTrigger", inputs);
}

discordBotTrigger.stream = function (inputs: DiscordBotTriggerInputs): AsyncIterable<Partial<DiscordBotTriggerOutputs>> {
  return streamNode<Partial<DiscordBotTriggerOutputs>>("messaging.discord.DiscordBotTrigger", inputs);
};
