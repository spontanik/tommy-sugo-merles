// Forwards email sent to any mmmunch.com address (privacy@, replies to orders@) to our own inbox.
// Resend receives the mail and calls this with an email.received webhook. Public by necessity (deploy with
// verify_jwt off), so the webhook is only a hint: the email itself is fetched from Resend with our key, and only
// mail Resend received in the last day is forwarded, once (Resend's idempotency key stops repeats for 24 hours).
// Secrets: RESEND_INBOUND_KEY (a full-access Resend key: sending-only keys can't read received mail) and
// FORWARD_TO (where the mail goes).
const API = "https://api.resend.com";
const FROM = "mmmunch mail <privacy@mmmunch.com>";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

const done = (outcome: string, status = 200) => {
  console.log(JSON.stringify({ outcome }));
  return new Response(outcome, { status });
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Use POST.", { status: 405 });
  const key = Deno.env.get("RESEND_INBOUND_KEY");
  const forwardTo = Deno.env.get("FORWARD_TO");
  if (!key || !forwardTo) return done("not set up", 500);

  const event = await req.json().catch(() => null);
  const emailId = event?.type === "email.received" ? event.data?.email_id : null;
  if (typeof emailId !== "string" || !/^[0-9a-f-]{36}$/i.test(emailId)) return done("ignored");

  const auth = { Authorization: `Bearer ${key}` };
  const got = await fetch(`${API}/emails/receiving/${emailId}`, { headers: auth });
  if (got.status >= 500) return done("resend unavailable", 502); // Resend retries the webhook
  if (!got.ok) return done(`no such email (${got.status})`);
  const email = await got.json();
  // Resend may write times like "2026-12-09 07:50:01.123+00", which Date.parse doesn't read.
  const received = Date.parse(String(email.created_at).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  if (!(Date.now() - received < MAX_AGE_MS)) return done(`too old (${email.created_at})`);

  // The original message goes along as an .eml attachment, so its own attachments and formatting survive.
  let attachments;
  if (email.raw?.download_url) {
    const raw = await fetch(email.raw.download_url);
    if (raw.ok) {
      attachments = [{
        filename: "original-message.eml",
        content: toBase64(new Uint8Array(await raw.arrayBuffer())),
        content_type: "message/rfc822",
      }];
    }
  }

  const to = (email.to ?? []).join(", ");
  const subject = email.subject || "(no subject)";
  const intro = `Sent to ${to} by ${email.from}. Replying to this email answers them from your own address.`;
  const sent = await fetch(`${API}/emails`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json", "Idempotency-Key": `forward-${emailId}` },
    body: JSON.stringify({
      from: FROM,
      to: forwardTo.split(",").map((s) => s.trim()).filter(Boolean),
      reply_to: email.reply_to?.length ? email.reply_to : [email.from],
      subject: `[${to}] ${subject}`,
      text: `${intro}\n\n${email.text ?? "(This email has no plain-text version: open the attached original.)"}`,
      html: `<p style="font-family:Arial,sans-serif;color:#555">${escapeHtml(intro)}</p><hr>` +
        (email.html ?? `<pre style="white-space:pre-wrap">${escapeHtml(email.text ?? "")}</pre>`),
      attachments,
    }),
  });
  if (!sent.ok) {
    const body = await sent.json().catch(() => ({}));
    return done(`forward failed (${sent.status}): ${body.message ?? ""}`, sent.status >= 500 ? 502 : 200);
  }
  return done("forwarded");
});
