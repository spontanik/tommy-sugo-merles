// The customer's order confirmation email: what it says and how it looks, for each brand. Pure, so it can be tested
// and previewed on its own. Email programs only keep inline styles and tables, and many don't show SVG, so the logos
// are PNGs served from the website.

export type OrderEmail = {
  // The brands in the order, as in orders.brands: ["merles"], ["tommy"], or both.
  brands: string[];
  // "Merle's", "Tommy Sugo" or "Tommy Sugo & Merle's".
  shop: string;
  number: number;
  name: string;
  code: string;
  place: string;
  map: string | null;
  link: string;
  lines: { name: string; qty: number; unit_price: number }[];
  total: number | string;
};

const IMAGES = "https://www.mmmunch.com/images/email/";
const LOGOS: Record<string, { src: string; alt: string; width: number; height: number }> = {
  merles: { src: IMAGES + "merles-logo.png", alt: "Merle's: Schnitz Around the Corner", width: 150, height: 146 },
  tommy: { src: IMAGES + "tommy-seal.png", alt: "Tommy Sugo Pizza: The Secret's in the Sauce", width: 130, height: 130 },
};

// Each brand talks the way its page on the website does. hello: the headline. line: what's happening now.
// bye: the last word. party: the headline of the tile about booking us for an event.
type Voice = { hello: (name: string) => string; line: string; bye: string; party: string };
const VOICES: Record<string, Voice> = {
  merles: {
    hello: (name) => `Holy schnitz, ${name}. We've got your order.`,
    line: "We're getting your schnitz together. Bring your collection code and your appetite.",
    bye: "Schnitz happens. Be hungry.",
    party: "Your party. Our schnitz.",
  },
  tommy: {
    hello: (name) => `Pizza my heart, ${name}. We've got your order.`,
    line: "Tommy's on it, sauce and all. Bring your collection code and your appetite.",
    bye: "The secret's in the sauce.",
    party: "Your event, fed.",
  },
  both: {
    hello: (name) => `Holy schnitz, ${name}. And pizza. We've got your order.`,
    line: "Two kitchens, one collection. Bring your collection code and your appetite.",
    bye: "Schnitz happens. So does pizza.",
    party: "Your party. Our schnitz. And pizza.",
  },
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const rand = (value: number | string) => "R" + Number(value).toFixed(2).replace(/\.00$/, "");

// The brands we have a logo and a voice for, in the order's own order. An order with neither reads as Tommy Sugo's,
// whose account every order is paid through.
const known = (brands: string[]) => {
  const ours = brands.filter((b, i) => Object.hasOwn(LOGOS, b) && brands.indexOf(b) === i);
  return ours.length ? ours : ["tommy"];
};

// Both brands are sold from the one site, so every email says where it came from.
const SITE = "https://www.mmmunch.com";
const SITE_LINE = "a collaboration of goodness";
// Either brand, or both, can be booked for an event, whichever one the order was from.
const EVENTS = SITE + "/events.html";
const EVENTS_LINE = "Office lunches, birthdays and big days. Book Tommy Sugo, Merle's or both for your event.";

const HEAD = "font-family:Impact,'Arial Narrow',Arial,sans-serif;font-weight:700;text-transform:uppercase";
const LABEL = "font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#555";

// Mail programs, and the services that pass mail on, drop some colours written as CSS, which leaves a white button
// with white words on it. So every filled area is a table cell coloured with the old bgcolor attribute as well.
const fill = (colour: string) => `bgcolor="${colour}" style="background-color:${colour}`;

// A button: a filled cell holding the link, or an outlined one.
function button(href: string, label: string, solid = true, pad = "14px 28px") {
  const [bg, ink] = solid ? ["#000000", "#ffffff"] : ["#ffffff", "#000000"];
  return `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto"><tr><td align="center" ${fill(bg)};border:2px solid #000000">` +
    `<a href="${escapeHtml(href)}" style="display:inline-block;padding:${pad};color:${ink};text-decoration:none;font-weight:700">${label}</a></td></tr></table>`;
}

export function orderEmail(o: OrderEmail): { subject: string; text: string; html: string } {
  const brands = known(o.brands);
  const voice = VOICES[brands.length > 1 ? "both" : brands[0]];
  const name = o.name.trim();
  const subject = `${o.shop} order #${o.number}: your collection code is ${o.code}`;

  const text = [
    voice.hello(name),
    voice.line,
    "",
    `Your collection code: ${o.code}`,
    "You'll need to give us this code when you collect your order.",
    "",
    `Where to collect: ${o.place}`,
    ...(o.map ? [`Directions: ${o.map}`] : []),
    "",
    `Follow your order: ${o.link}`,
    "",
    ...o.lines.map((l) => `${l.qty} × ${l.name} (${rand(l.qty * l.unit_price)})`),
    `Total paid: ${rand(o.total)}`,
    "",
    `${voice.party} ${EVENTS_LINE} ${EVENTS}`,
    "",
    voice.bye,
    `From mmmunch.com, ${SITE_LINE}: ${SITE}`,
  ].join("\n");

  const logos = brands.map((b) => LOGOS[b]).map((l) =>
    `<td style="padding:0 12px;vertical-align:middle"><img src="${l.src}" alt="${escapeHtml(l.alt)}" width="${l.width}" height="${l.height}" style="display:block;border:0;width:${l.width}px;height:auto"></td>`).join("");
  const rows = o.lines.map((l) =>
    `<tr><td style="padding:8px 12px 8px 0;border-bottom:1px solid #ddd;vertical-align:top">${l.qty} × ${escapeHtml(l.name)}</td>` +
    `<td align="right" style="padding:8px 0;border-bottom:1px solid #ddd;vertical-align:top;white-space:nowrap">${rand(l.qty * l.unit_price)}</td></tr>`).join("");

  // The address is our own link to the pin. Left as plain words, Gmail turns it into a blue link of its own.
  const place = o.map
    ? `<a href="${escapeHtml(o.map)}" style="color:#000000;text-decoration:none">${escapeHtml(o.place)}</a>`
    : escapeHtml(o.place);

  const html = `<div style="background-color:#f2f2f2;padding:24px 12px">
<div style="display:none;max-height:0;overflow:hidden">Your collection code is ${o.code}. Collect from ${escapeHtml(o.place)}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="max-width:560px;margin:0 auto;background-color:#ffffff;border:2px solid #000;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#000">
<tr><td align="center" style="padding:28px 24px 8px"><table role="presentation" cellpadding="0" cellspacing="0"><tr>${logos}</tr></table></td></tr>
<tr><td align="center" style="padding:16px 24px 8px"><h1 style="${HEAD};font-size:30px;line-height:1.1;letter-spacing:.5px;margin:0">${escapeHtml(voice.hello(name))}</h1></td></tr>
<tr><td align="center" style="padding:0 24px 24px"><p style="margin:0">${escapeHtml(voice.line)}</p></td></tr>
<tr><td style="padding:0 24px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid #000"><tr><td align="center" style="padding:20px 16px">
<p style="${LABEL};margin:0 0 6px">Your collection code</p>
<p style="${HEAD};font-size:56px;line-height:1;letter-spacing:10px;margin:0 0 10px;padding-left:10px">${escapeHtml(o.code)}</p>
<p style="margin:0;font-size:14px">You'll need to give us this code when you collect your order.</p>
</td></tr></table></td></tr>
<tr><td style="padding:0 24px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px solid #000"><tr><td align="center" ${fill("#f2f2f2")};padding:20px 16px">
<p style="${LABEL};margin:0 0 6px">\u{1F4CD} Where to collect</p>
<p style="font-size:20px;line-height:1.3;font-weight:700;margin:0">${place}</p>
${o.map ? `<div style="height:16px;line-height:16px;font-size:16px">&nbsp;</div>${button(o.map, "\u{1F4CD} Get directions on the map")}` : ""}
</td></tr></table></td></tr>
<tr><td align="center" style="padding:0 24px 28px">${button(o.link, "Follow your order", false, "12px 26px")}</td></tr>
<tr><td style="padding:0 24px 24px">
<p style="${LABEL};margin:0 0 4px">Your order</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:2px solid #000">${rows}
<tr><td style="padding:10px 12px 0 0;font-weight:700">Total paid</td><td align="right" style="padding:10px 0 0;font-weight:700;white-space:nowrap">${rand(o.total)}</td></tr></table>
</td></tr>
<tr><td style="padding:0 24px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:2px dashed #000"><tr><td align="center" style="padding:20px 16px">
<p style="${LABEL};margin:0 0 6px">Got an event coming up?</p>
<p style="${HEAD};font-size:24px;line-height:1.15;letter-spacing:.5px;margin:0 0 8px">${escapeHtml(voice.party)}</p>
<p style="margin:0 0 16px">${escapeHtml(EVENTS_LINE)}</p>
${button(EVENTS, "Book us for your event", true, "12px 24px")}
</td></tr></table></td></tr>
<tr><td align="center" ${fill("#000000")};color:#fff;padding:20px 24px">
<p style="${HEAD};font-size:22px;line-height:1.15;letter-spacing:1px;margin:0 0 6px;color:#fff">${escapeHtml(voice.bye)}</p>
<p style="margin:0;font-size:13px;color:#ccc">${escapeHtml(o.shop)} order #${o.number}</p>
</td></tr>
<tr><td align="center" style="padding:16px 24px;border-top:2px solid #000">
<p style="margin:0;font-size:14px">Brought to you by <a href="${SITE}" style="color:#000;font-weight:700">mmmunch.com</a>, ${SITE_LINE}.</p>
</td></tr>
</table>
</div>`;

  return { subject, text, html };
}
