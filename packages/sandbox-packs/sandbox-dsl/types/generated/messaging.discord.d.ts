// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
export type DiscordBotTriggerInputs = {
    /** Discord bot token */
    token?: Connectable<string>;
    /** Optional channel ID to filter messages */
    channel_id?: Connectable<string>;
    /** Include messages authored by bots */
    allow_bot_messages?: Connectable<boolean>;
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
export declare function discordBotTrigger(inputs: DiscordBotTriggerInputs, options?: NodeOptions): NodeWithOutputs<DiscordBotTriggerOutputs>;
