import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import { env } from "./config";
import type { InMail, Mailer } from "./types";

/** Added to everything this system sends, so it can never mistake its own mail for an instruction. */
export const OWN_MAIL_HEADER = "X-Anchorline-Pilot";

async function inbox<T>(work: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true, logger: false,
    auth: { user: env("GMAIL_ADDRESS"), pass: env("GMAIL_APP_PASSWORD") },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });
  c.on("error", (e: Error) => console.error("IMAP connection:", e.message));
  await c.connect();
  try {
    const lock = await c.getMailboxLock("INBOX");
    try {
      return await work(c);
    } finally {
      lock.release();
    }
  } finally {
    await c.logout().catch(() => c.close());
  }
}

/** Header lines in order, with folded lines joined. */
export function headerValues(raw: string, name: string): string[] {
  const head = raw.split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, " ");
  const prefix = `${name.toLowerCase()}:`;
  return head.split(/\r?\n/).filter((l) => l.toLowerCase().startsWith(prefix)).map((l) => l.slice(prefix.length).trim());
}

export async function parseMail(uid: number, source: Buffer): Promise<InMail> {
  const raw = source.toString("latin1");
  const m = await simpleParser(source);
  const auto = headerValues(raw, "Auto-Submitted")[0];
  // More than one From header is a known trick; treating it as no valid sender is the safe answer.
  const from = headerValues(raw, "From").length === 1 ? (m.from?.value ?? []).map((a) => (a.address ?? "").toLowerCase()) : [];
  return {
    uid,
    messageId: m.messageId ?? `uid-${uid}-${m.date?.getTime() ?? 0}`,
    from,
    subject: m.subject ?? "(no subject)",
    date: m.date ?? new Date(),
    text: m.text ?? "",
    authResults: headerValues(raw, "Authentication-Results")[0] ?? null,
    automated: headerValues(raw, OWN_MAIL_HEADER).length > 0 || (!!auto && auto.toLowerCase() !== "no"),
  };
}

export const gmail: Mailer = {
  async fetchUnread(controlSender) {
    return inbox(async (c) => {
      const since = new Date(Date.now() - 3 * 24 * 3600_000);
      const fromControl = (await c.search({ seen: false, since, from: controlSender }, { uid: true })) || [];
      const all = (await c.search({ seen: false, since }, { uid: true })) || [];
      // Karthik's emails always come first, however full the inbox is.
      const uids = [...new Set([...fromControl.slice(-20), ...all.slice(-25)])];
      const out: InMail[] = [];
      if (!uids.length) return out;
      for await (const msg of c.fetch(uids, { uid: true, source: { maxLength: 300_000 } }, { uid: true })) {
        if (msg.source) out.push(await parseMail(msg.uid, msg.source));
      }
      return out.sort((a, b) => a.date.getTime() - b.date.getTime());
    });
  },

  async markRead(uids) {
    if (!uids.length) return;
    await inbox((c) => c.messageFlagsAdd(uids, ["\\Seen"], { uid: true }));
  },

  async send({ to, subject, text, html, inReplyTo }) {
    const user = env("GMAIL_ADDRESS");
    const t = nodemailer.createTransport({
      host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass: env("GMAIL_APP_PASSWORD") },
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    });
    await t.sendMail({
      from: { name: "Anchorline pilot", address: user }, to, subject, text, html,
      inReplyTo, references: inReplyTo, headers: { [OWN_MAIL_HEADER]: "1" },
    });
  },
};
