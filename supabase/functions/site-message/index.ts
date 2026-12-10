// The website's forms (the events enquiry and the "vote for your town / suburb" forms) email what was sent to us.
// Public (deploy with verify_jwt off): anyone can send a form. The address it goes to is fixed here, so it can't be used
// to email anyone else, and the visitor's address is only the Reply-To. Sent through Tommy Sugo's order-email setup
// (Resend, mmmunch admin → Tommy Sugo → Settings → Order Emails).
import { adminClient } from "../_shared/yoco.ts";
import { CORS, reply, sendEmail, STAFF_INBOX } from "../_shared/orders.ts";
import { callerAddress, hashed, withinLimits } from "../_shared/rate-limit.ts";

// Forms sent in an hour: by one address, and by everyone together. They share the order emails' sending allowance, so
// a flood here mustn't be able to use it up.
const FORM_LIMITS = { address: 5, all: 40 };

const EMAIL = /^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/;

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// One line of text, at most `max` characters: nothing from the form can add headers or run on forever.
const clean = (value: unknown, max = 200) => (typeof value === "string" ? value : "").replace(/\s+/g, " ").trim().slice(0, max);

const FORMS: Record<string, { subject: (f: Record<string, string>) => string; fields: [string, string][] }> = {
  enquiry: {
    subject: (f) => `Event enquiry from ${f.name}${f.date ? `, ${f.date}` : ""}`,
    fields: [["name", "Name"], ["email", "Email"], ["phone", "Cell"], ["date", "Date"], ["where", "Where"],
      ["guests", "Guests"], ["kind", "Occasion"], ["time", "Serve at"], ["want", "After"], ["note", "More"]],
  },
  vote: {
    subject: (f) => `Vote for ${f.place}${f.page ? ` (${f.page})` : ""}`,
    fields: [["place", "Town or suburb"], ["email", "Email"], ["page", "Form"]],
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ ok: false, error: "Use POST." }, 405);
  const body = await req.json().catch(() => null);
  const form = FORMS[body?.form];
  if (!form) return reply({ ok: false, error: "Unknown form." }, 400);
  // A hidden field people never see: a bot that fills it in gets a thank-you and nothing is sent.
  if (clean(body.website)) return reply({ ok: true });

  const f: Record<string, string> = {};
  for (const [key] of form.fields) f[key] = clean(body[key], key === "note" ? 4000 : 200);
  if (body.form === "enquiry" && !f.name) return reply({ ok: false, error: "Add your name." }, 400);
  if (body.form === "vote" && !f.place) return reply({ ok: false, error: "Add your town or suburb." }, 400);
  if (!EMAIL.test(f.email)) return reply({ ok: false, error: "Add an email address so we can reply." }, 400);

  const db = adminClient();
  const allowed = await withinLimits(db, "form", 60, [
    { who: await hashed("address:" + callerAddress(req.headers)), max: FORM_LIMITS.address },
    { who: "all", max: FORM_LIMITS.all },
  ]);
  if (!allowed) return reply({ ok: false, error: "We couldn't send that just now. Please try again later, or email tommy@mmmunch.com." }, 429);

  const rows = form.fields.filter(([key]) => f[key]);
  try {
    await sendEmail(db, "tommy", {
      to: STAFF_INBOX,
      reply_to: f.email,
      subject: form.subject(f),
      text: rows.map(([key, label]) => `${label}: ${f[key]}`).join("\n"),
      html: `<table style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;border-collapse:collapse">${
        rows.map(([key, label]) =>
          `<tr><td style="padding:4px 16px 4px 0;vertical-align:top;color:#555">${label}</td><td style="padding:4px 0;white-space:pre-wrap">${escapeHtml(f[key])}</td></tr>`
        ).join("")
      }</table>`,
    });
  } catch (e) {
    console.warn(JSON.stringify({ form: body.form, error: (e as Error).message }));
    return reply({ ok: false, error: "We couldn't send that just now. Please try again, or email tommy@mmmunch.com." }, 502);
  }
  return reply({ ok: true });
});
