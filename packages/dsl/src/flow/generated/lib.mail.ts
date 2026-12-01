// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";

// Gmail Search — lib.mail.GmailSearch
export type GmailSearchInputs = {
  /** Sender's email address to search for */
  from_address?: string;
  /** Recipient's email address to search for */
  to_address?: string;
  /** Text to search for in email subject */
  subject?: string;
  /** Text to search for in email body */
  body?: string;
  /** Date filter to search for */
  date_filter?: "SINCE_ONE_HOUR" | "SINCE_ONE_DAY" | "SINCE_ONE_WEEK" | "SINCE_ONE_MONTH" | "SINCE_ONE_YEAR";
  /** Custom keywords or labels to search for */
  keywords?: string;
  /** Email folder to search in */
  folder?: "INBOX" | "[Gmail]/Sent Mail" | "[Gmail]/Drafts" | "[Gmail]/Spam" | "[Gmail]/Trash";
  /** General text to search for anywhere in the email */
  text?: string;
  /** Maximum number of emails to return, newest first */
  max_results?: number;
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
export function gmailSearch(inputs: GmailSearchInputs): Promise<GmailSearchOutputs> {
  return callNode<GmailSearchOutputs>("lib.mail.GmailSearch", inputs);
}

gmailSearch.stream = function (inputs: GmailSearchInputs): AsyncIterable<Partial<GmailSearchOutputs>> {
  return streamNode<Partial<GmailSearchOutputs>>("lib.mail.GmailSearch", inputs);
};

// Add Label — lib.mail.AddLabel
export type AddLabelInputs = {
  /** Message ID to label */
  message_id?: string;
  /** Label to add to the message */
  label?: string;
};

export interface AddLabelOutputs {
  output: boolean;
}

/**
 * Adds a label to a Gmail message.
 * email, gmail, label
 */
export function addLabel(inputs: AddLabelInputs): Promise<AddLabelOutputs> {
  return callNode<AddLabelOutputs>("lib.mail.AddLabel", inputs);
}

// Move To Archive — lib.mail.MoveToArchive
export type MoveToArchiveInputs = {
  /** Message ID to archive */
  message_id?: string;
};

export interface MoveToArchiveOutputs {
  output: boolean;
}

/**
 * Moves specified emails to Gmail archive.
 * email, gmail, archive
 */
export function moveToArchive(inputs: MoveToArchiveInputs): Promise<MoveToArchiveOutputs> {
  return callNode<MoveToArchiveOutputs>("lib.mail.MoveToArchive", inputs);
}

// Send Email — lib.mail.SendEmail
export type SendEmailInputs = {
  /** Recipient email addresses, separated by commas */
  to?: string;
  /** Cc email addresses, separated by commas */
  cc?: string;
  /** Bcc email addresses, separated by commas */
  bcc?: string;
  /** Subject line. It must be a single line. */
  subject?: string;
  /** Plain text body */
  text?: string;
  /** Optional HTML body. Mail clients that show HTML use it, the others use the text body. */
  html?: string;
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
export function sendEmail(inputs: SendEmailInputs): Promise<SendEmailOutputs> {
  return callNode<SendEmailOutputs>("lib.mail.SendEmail", inputs);
}

// Email Trigger — lib.mail.EmailTrigger
export type EmailTriggerInputs = {
  /** Email folder to watch */
  folder?: "INBOX" | "[Gmail]/Sent Mail" | "[Gmail]/Drafts" | "[Gmail]/Spam" | "[Gmail]/Trash";
  /** Only start a run for mail from this sender */
  from_address?: string;
  /** Only start a run for mail whose subject contains this text */
  subject?: string;
  /** Seconds between checks of the folder, at least 30 */
  interval_seconds?: number;
  /** Most new messages that start a run in one check. The rest wait for the next check. */
  max_messages?: number;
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
export function emailTrigger(inputs: EmailTriggerInputs): Promise<EmailTriggerOutputs> {
  return callNode<EmailTriggerOutputs>("lib.mail.EmailTrigger", inputs);
}

emailTrigger.stream = function (inputs: EmailTriggerInputs): AsyncIterable<Partial<EmailTriggerOutputs>> {
  return streamNode<Partial<EmailTriggerOutputs>>("lib.mail.EmailTrigger", inputs);
};
