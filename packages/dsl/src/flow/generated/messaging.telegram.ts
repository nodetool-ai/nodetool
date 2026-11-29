// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";

// Telegram Bot Trigger — messaging.telegram.TelegramBotTrigger
export type TelegramBotTriggerInputs = {
  /** Telegram bot token */
  token?: string;
  /** Optional chat ID to filter messages */
  chat_id?: number;
  /** Include messages authored by bots */
  allow_bot_messages?: boolean;
  /** Include edited messages */
  include_edited_messages?: boolean;
};

export interface TelegramBotTriggerOutputs {
  update_id: number;
  update_type: string;
  message_id: number;
  text: string;
  caption: string;
  entities: Record<string, any>[];
  chat: Record<string, any>;
  from_user: Record<string, any>;
  attachments: Record<string, any>[];
  timestamp: string;
  source: string;
  event_type: string;
}

/**
 * Listen for Telegram messages using long polling and emit them as events.
 * telegram, trigger, bot, messages, chat, events, listen
 */
export function telegramBotTrigger(inputs: TelegramBotTriggerInputs): Promise<TelegramBotTriggerOutputs> {
  return callNode<TelegramBotTriggerOutputs>("messaging.telegram.TelegramBotTrigger", inputs);
}

telegramBotTrigger.stream = function (inputs: TelegramBotTriggerInputs): AsyncIterable<Partial<TelegramBotTriggerOutputs>> {
  return streamNode<Partial<TelegramBotTriggerOutputs>>("messaging.telegram.TelegramBotTrigger", inputs);
};
