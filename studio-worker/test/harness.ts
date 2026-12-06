// Local test harness only (never deployed): wraps the real Worker so tests can sign in with the email code without
// sending any mail. EMAIL is replaced by a fake that keeps the message in memory; GET /__test/mail?to=... reads the
// last code back. A made-up test domain is allowed (its SHA-256 only is added). Nothing here exists in production.
import { allowDomainHashForTests, sha256Hex, store, type AuthEnv } from "../src/auth";

const mail = new Map<string, { code: string; n: number }>();
// Every message, for the folder-share test (invitations): who, subject, the link in it. Test only.
const outbox: { to: string; from: string; subject: string; link: string | null }[] = [];
let sent = 0;
const fakeEmail = {
  async send(message: { to: string; from?: { email?: string } | string; subject?: string; text?: string }) {
    const code = /\b(\d{6})\b/.exec(message.text ?? "")?.[1] ?? "";
    if (code) mail.set(String(message.to).toLowerCase(), { code, n: ++sent });
    else sent++;
    const from = typeof message.from === "string" ? message.from : message.from?.email ?? "";
    outbox.push({ to: String(message.to).toLowerCase(), from, subject: message.subject ?? "", link: /(https?:\/\/\S+\?folder=\S+)/.exec(message.text ?? "")?.[1] ?? null });
    return { messageId: "test" };
  },
};

export function wrapWorker<E>(worker: ExportedHandler<E>): ExportedHandler<E> {
  let allowed: Promise<void> | undefined;
  return {
    async fetch(request, env, ctx) {
      allowed ??= sha256Hex("example.invalid").then(allowDomainHashForTests);
      await allowed;
      const url = new URL(request.url);
      // Page-docs test only: record a Part/Design as an account's agent-library document (what POST documents records).
      if (url.pathname === "/__test/note-doc" && request.method === "POST") {
        const b = await request.json() as { account_id: string; id: string; name: string; kind: string; state?: string };
        await store(env as unknown as AuthEnv).cadDocNote(b.account_id, b.id, { name: b.name, kind: b.kind, revision: 1, state: b.state ?? "present", checked: true });
        return Response.json({ ok: true });
      }
      if (url.pathname === "/__test/outbox") return Response.json({ messages: outbox });
      if (url.pathname === "/__test/mail") {
        const m = mail.get((url.searchParams.get("to") ?? "").toLowerCase());
        return Response.json({ code: m?.code ?? null, n: m?.n ?? 0, total: sent });
      }
      return worker.fetch!(request, { ...(env as object), EMAIL: fakeEmail } as E, ctx);
    },
  };
}
