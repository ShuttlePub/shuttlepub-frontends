// The mails of the stack, read from mailpit. Take the mailbox of an address before the send, then ask it for the next code.
import { test } from "@playwright/test";

const MAILPIT = "http://127.0.0.1:18025";
const SUBJECTS = { login: "ログインコード", reauth: "本人確認のコード", registration: "新規登録の確認コード" } as const;

export type Purpose = keyof typeof SUBJECTS;
type Summary = { readonly ID: string; readonly Subject: string; readonly Created: string };

async function search(email: string): Promise<Summary[]> {
  const response = await fetch(`${MAILPIT}/api/v1/search?limit=200&query=${encodeURIComponent(`to:"${email}"`)}`);
  if (response.status !== 200) throw new Error(`mailpit search: ${response.status}`);
  return ((await response.json()) as { messages: Summary[] }).messages;
}

/** The addresses a mail has been received for, by test (support/permit-reset.ts asks). */
const delivered = new Set<string>();
const deliveredKey = (email: string): string => `${test.info().testId}/${test.info().retry}/${email}`;

export function receivedInThisTest(email: string): boolean {
  return delivered.has(deliveredKey(email));
}

export async function mailCount(email: string): Promise<number> {
  return (await search(email)).length;
}

/** Every mail to the address, whatever it is about (a notice carries no code). */
export async function mailsTo(email: string): Promise<{ subject: string; text: string }[]> {
  return Promise.all(
    (await search(email)).map(async (mail) => {
      const response = await fetch(`${MAILPIT}/api/v1/message/${mail.ID}`);
      return { subject: mail.Subject, text: ((await response.json()) as { Text: string }).Text };
    }),
  );
}

export async function mailbox(email: string): Promise<{ next: (purpose: Purpose) => Promise<string> }> {
  const known = new Set((await search(email)).map((mail) => mail.ID));
  return {
    /** The code of the next mail of this purpose (waits up to 30 seconds): exactly one six digit number. */
    async next(purpose) {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const fresh = (await search(email)).filter((mail) => !known.has(mail.ID) && mail.Subject === SUBJECTS[purpose]);
        const newest = fresh.sort((a, b) => b.Created.localeCompare(a.Created))[0];
        if (newest !== undefined) {
          for (const mail of fresh) known.add(mail.ID);
          const response = await fetch(`${MAILPIT}/api/v1/message/${newest.ID}`);
          const codes = ((await response.json()) as { Text: string }).Text.match(/\b\d{6}\b/g) ?? [];
          if (codes.length !== 1) throw new Error(`the mail holds ${codes.length} six digit numbers`);
          delivered.add(deliveredKey(email));
          return codes[0] as string;
        }
        if (Date.now() > deadline) throw new Error(`no ${purpose} mail arrived`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    },
  };
}
