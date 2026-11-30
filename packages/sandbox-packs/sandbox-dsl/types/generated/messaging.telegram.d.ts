// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
export type TelegramBotTriggerInputs = {
    /** Telegram bot token */
    token?: Connectable<string>;
    /** Optional chat ID to filter messages */
    chat_id?: Connectable<number>;
    /** Include messages authored by bots */
    allow_bot_messages?: Connectable<boolean>;
    /** Include edited messages */
    include_edited_messages?: Connectable<boolean>;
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
export declare function telegramBotTrigger(inputs: TelegramBotTriggerInputs, options?: NodeOptions): NodeWithOutputs<TelegramBotTriggerOutputs>;
