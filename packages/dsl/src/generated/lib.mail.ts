// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// Gmail Search — lib.mail.GmailSearch
export type GmailSearchInputs = {
  /** Sender's email address to search for */
  from_address?: Connectable<string>;
  /** Recipient's email address to search for */
  to_address?: Connectable<string>;
  /** Text to search for in email subject */
  subject?: Connectable<string>;
  /** Text to search for in email body */
  body?: Connectable<string>;
  /** Date filter to search for */
  date_filter?: Connectable<"SINCE_ONE_HOUR" | "SINCE_ONE_DAY" | "SINCE_ONE_WEEK" | "SINCE_ONE_MONTH" | "SINCE_ONE_YEAR">;
  /** Custom keywords or labels to search for */
  keywords?: Connectable<string>;
  /** Email folder to search in */
  folder?: Connectable<"INBOX" | "[Gmail]/Sent Mail" | "[Gmail]/Drafts" | "[Gmail]/Spam" | "[Gmail]/Trash">;
  /** General text to search for anywhere in the email */
  text?: Connectable<string>;
  /** Maximum number of emails to return, newest first */
  max_results?: Connectable<number>;
};

export interface GmailSearchOutputs {
  email: Record<string, any>;
  message_id: string;
  subject: string;
  sender: string;
  date: string;
  body: string;
  emails: any[];
  message_ids: any[];
}

/**
 * Searches a Gmail mailbox over IMAP by sender, recipient, subject, body, keyword and date, and yields the matching emails newest first. Each field is a plain filter. Gmail search operators such as from: or is:unread are not supported.
 * email, gmail, search
 *
 * Use cases:
 * - Search for emails based on specific criteria
 * - Retrieve emails from a specific sender
 * - Filter emails by subject, sender, or date
 */
export function gmailSearch(inputs: GmailSearchInputs, options?: NodeOptions): NodeWithOutputs<GmailSearchOutputs> {
  return createNode("lib.mail.GmailSearch", inputs, { id: options?.id, outputNames: ["email", "message_id", "subject", "sender", "date", "body", "emails", "message_ids"], outputTypes: {"email":"dict","message_id":"str","subject":"str","sender":"str","date":"str","body":"str","emails":"list","message_ids":"list"}, streaming: true, inputMode: "buffered", outputCorrelation: {"email":{"kind":"iteration","source":"__execution__","group":"items"},"message_id":{"kind":"iteration","source":"__execution__","group":"items"},"subject":{"kind":"iteration","source":"__execution__","group":"items"},"sender":{"kind":"iteration","source":"__execution__","group":"items"},"date":{"kind":"iteration","source":"__execution__","group":"items"},"body":{"kind":"iteration","source":"__execution__","group":"items"},"emails":{"kind":"single","source":"__execution__"},"message_ids":{"kind":"single","source":"__execution__"}} });
}

// Add Label — lib.mail.AddLabel
export type AddLabelInputs = {
  /** Message ID to label */
  message_id?: Connectable<string>;
  /** Label to add to the message */
  label?: Connectable<string>;
};

export interface AddLabelOutputs {
  output: boolean;
}

/**
 * Adds a label to a Gmail message.
 * email, gmail, label
 */
export function addLabel(inputs: AddLabelInputs, options?: NodeOptions): NodeWithOutputs<AddLabelOutputs, "output"> {
  return createNode("lib.mail.AddLabel", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"bool"}, defaultOutput: "output" });
}

// Move To Archive — lib.mail.MoveToArchive
export type MoveToArchiveInputs = {
  /** Message ID to archive */
  message_id?: Connectable<string>;
};

export interface MoveToArchiveOutputs {
  output: boolean;
}

/**
 * Moves specified emails to Gmail archive.
 * email, gmail, archive
 */
export function moveToArchive(inputs: MoveToArchiveInputs, options?: NodeOptions): NodeWithOutputs<MoveToArchiveOutputs, "output"> {
  return createNode("lib.mail.MoveToArchive", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"bool"}, defaultOutput: "output" });
}

// Send Email — lib.mail.SendEmail
export type SendEmailInputs = {
  /** Recipient email addresses, separated by commas */
  to?: Connectable<string>;
  /** Cc email addresses, separated by commas */
  cc?: Connectable<string>;
  /** Bcc email addresses, separated by commas */
  bcc?: Connectable<string>;
  /** Subject line. It must be a single line. */
  subject?: Connectable<string>;
  /** Plain text body */
  text?: Connectable<string>;
  /** Optional HTML body. Mail clients that show HTML use it, the others use the text body. */
  html?: Connectable<string>;
};

export interface SendEmailOutputs {
  message_id: string;
  accepted: string[];
  rejected: string[];
}

/**
 * Sends an email from a Gmail account over SMTP with a Google app password. Recipients are plain addresses separated by commas. Attachments are not supported.
 * email, gmail, send, smtp, mail
 */
export function sendEmail(inputs: SendEmailInputs, options?: NodeOptions): NodeWithOutputs<SendEmailOutputs> {
  return createNode("lib.mail.SendEmail", inputs, { id: options?.id, outputNames: ["message_id", "accepted", "rejected"], outputTypes: {"message_id":"str","accepted":"list[str]","rejected":"list[str]"} });
}

// Email Trigger — lib.mail.EmailTrigger
export type EmailTriggerInputs = {
  /** Email folder to watch */
  folder?: Connectable<"INBOX" | "[Gmail]/Sent Mail" | "[Gmail]/Drafts" | "[Gmail]/Spam" | "[Gmail]/Trash">;
  /** Only start a run for mail from this sender */
  from_address?: Connectable<string>;
  /** Only start a run for mail whose subject contains this text */
  subject?: Connectable<string>;
  /** Seconds between checks of the folder, at least 30 */
  interval_seconds?: Connectable<number>;
  /** Most new messages that start a run in one check. The rest wait for the next check. */
  max_messages?: Connectable<number>;
};

export interface EmailTriggerOutputs {
  email: Record<string, any>;
  message_id: string;
  subject: string;
  sender: string;
  date: string;
  body: string;
  source: string;
  event_type: string;
}

/**
 * Starts a workflow in the background when new mail arrives in a Gmail folder. The server checks the folder over IMAP on a schedule and starts one run for each new message. Mail that is already there when the trigger is turned on does not start a run.
 * trigger, email, gmail, imap, mail, inbox, new mail
 */
export function emailTrigger(inputs: EmailTriggerInputs, options?: NodeOptions): NodeWithOutputs<EmailTriggerOutputs> {
  return createNode("lib.mail.EmailTrigger", inputs, { id: options?.id, outputNames: ["email", "message_id", "subject", "sender", "date", "body", "source", "event_type"], outputTypes: {"email":"dict","message_id":"str","subject":"str","sender":"str","date":"str","body":"str","source":"str","event_type":"str"}, streaming: true });
}
