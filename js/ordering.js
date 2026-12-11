/* Whether each brand's menu is taking online orders now, and whether the Shop is, from public.ordering_status in
   Supabase. Checked again every minute, so the page follows by itself when something opens or closes.
   A brand's menu is open within its opening hours (set in the admin) while it's switched on (on the kitchen screen or
   in the admin). While it's closed:
     - the menu's add buttons are hidden: everything else, prices included, stays
       (html[data-closed~="brand"] … [data-brand="brand"] in the styles below; a brand page's body carries data-brand)
     - a banner above the menu (in the page's [data-closed-banner], so only there) says it's closed, with the brand's
       own line ("Oh crust!", "Oh schnitz!"), and when it opens again. Switched off from the kitchen during opening
       hours, it says instead that it's busy and to check back shortly (busy() below).
   The Shop (frozen pizza and schnitz, the sauces) has one switch of its own for both brands, apart from the menus.
   While it's on, html carries data-shop-open: each page's styles then show its shop list in place of the "opening
   soon" banner. Off, or before the answer comes, the page stays as it's written: opening soon.
   [data-hours="brand"] shows the brand's weekly hours, once they're set.
   window.Ordering.closedMessage(lines) is what the checkout says for an order holding those lines ({ brand, kind }):
   null when each menu ordered from is open, and the Shop is if anything in the order is from it. The order-create
   function checks again, so a page left open can't order from something closed.
   Without Supabase, or if it can't be reached, nothing changes. */
(function () {
  var conf = window.SITE_SUPABASE || {};
  if (!conf.url || !conf.key || /YOUR-/.test(conf.url + conf.key)) return;
  var page = document.body.getAttribute("data-brand"); // "tommy", "merles", or "both" on the combined Shop
  var NAMES = { tommy: "Tommy Sugo", merles: "Merle's" };
  // The banner's first line while a brand is closed: on its own page, and on the combined Shop.
  var CLOSED_LINE = { tommy: "Oh crust! We're closed right now.", merles: "Oh schnitz! We're closed right now." };
  var CLOSED_LINE_BOTH = { tommy: "Oh crust! Tommy Sugo is closed right now.", merles: "Oh schnitz! Merle's is closed right now." };
  var DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  var EVERY_MS = 60000;
  var rows = null;

  var style = document.createElement("style");
  style.textContent = ["tommy", "merles"].map(function (b) {
    var c = 'html[data-closed~="' + b + '"] ';
    // The menu's add buttons (and the steppers in them), and the ways to add from the menu. The Shop's products
    // (.product) follow the Shop's switch instead. The cart's own steppers stay, so the order can still be changed.
    return c + '[data-brand="' + b + '"] .order-opts,' + c + '[data-brand="' + b + '"] [data-product]:not(.product) .stepper,' +
      c + '[data-brand="' + b + '"] [data-order-note],' +
      c + '.add-tile[data-add-brand="' + b + '"]:not([data-add-kind="shop"]){display:none!important}';
  }).join("") +
    // The banner, in each brand's colours and poster lettering: the brand line big, the details under it.
    ".ordering-closed{margin:0;padding:14px 16px;background:#111;color:#fff;font:600 15px/1.4 var(--sans,system-ui),sans-serif;text-align:center}" +
    ".ordering-closed p{margin:0}" +
    ".ordering-closed .oc-head{font-family:var(--poster,Impact),sans-serif;font-size:clamp(20px,3vw,28px);line-height:1.15;letter-spacing:.02em;text-transform:uppercase}" +
    ".ordering-closed .oc-head + p{margin-top:4px}" +
    'body[data-brand="tommy"] .ordering-closed{background:#f2f2f2;color:#000;border-block:4px solid #ec1c24}' +
    'body[data-brand="tommy"] .ordering-closed .oc-head{color:#ec1c24}' +
    'body[data-brand="merles"] .ordering-closed{background:#fff;color:#000;border-block:3px solid #000}' +
    ".ordering-closed{padding-block:20px}";
  document.head.appendChild(style);

  // "today at 11:00", "tomorrow at 11:00", "on Friday at 11:00", in South African time (as the backend's whenOpens).
  function whenOpens(iso) {
    var SAST = 7200000, DAY = 86400000;
    var at = Date.parse(iso), local = new Date(at + SAST);
    var time = ("0" + local.getUTCHours()).slice(-2) + ":" + ("0" + local.getUTCMinutes()).slice(-2);
    var ahead = Math.floor((at + SAST) / DAY) - Math.floor((Date.now() + SAST) / DAY);
    if (ahead <= 0) return "today at " + time;
    if (ahead === 1) return "tomorrow at " + time;
    var day = DAYS[(local.getUTCDay() + 6) % 7];
    var name = day.charAt(0).toUpperCase() + day.slice(1);
    return "on " + name + (ahead < 7 ? "" : " " + local.getUTCDate() + " " + local.toLocaleDateString("en-ZA", { month: "long", timeZone: "UTC" })) + " at " + time;
  }

  // Closed during its opening hours because the kitchen switched it off for a while (till a set time, as the kitchen
  // screen does: till the next opening), not off for good (infinity, as before launch).
  function busy(r) {
    if (!r.switched_off || !r.off_until || r.off_until === "infinity" || !r.hours) return false;
    var now = new Date(Date.now() + 7200000); // South African time
    var day = r.hours[DAYS[(now.getUTCDay() + 6) % 7]];
    var hm = ("0" + now.getUTCHours()).slice(-2) + ":" + ("0" + now.getUTCMinutes()).slice(-2);
    return Array.isArray(day) && day[0] <= hm && hm < day[1];
  }
  var BUSY = "Online ordering is closed for now as we are dealing with high volumes.";

  // Mon–Fri 11:00–21:00 · Sat 10:00–15:00
  function describe(hours) {
    var groups = [];
    DAYS.forEach(function (d, i) {
      var t = hours[d] ? hours[d][0] + "–" + hours[d][1] : null;
      var last = groups[groups.length - 1];
      if (last && last.t === t && last.end === i - 1) last.end = i; else groups.push({ t: t, start: i, end: i });
    });
    var short = function (i) { return DAYS[i].charAt(0).toUpperCase() + DAYS[i].slice(1, 3); };
    return groups.filter(function (g) { return g.t; }).map(function (g) {
      return (g.start === g.end ? short(g.start) : short(g.start) + (g.end === g.start + 1 ? ", " : "–") + short(g.end)) + " " + g.t;
    }).join(" · ");
  }

  function closed(brands) {
    return brands.map(function (b) { return (rows || []).filter(function (r) { return r.brand === b; })[0]; })
      .filter(function (r) { return r && !r.open; });
  }

  // The Shop's switch is the same on every row. Off until the answer says otherwise.
  function shopOpen() {
    return !!(rows && rows.length) && rows.every(function (r) { return r.shop_open === true; });
  }

  function closedMessage(lines) {
    var fromShop = function (l) { return l.kind === "shop"; };
    var said = closed(lines.filter(function (l) { return !fromShop(l); }).map(function (l) { return l.brand; })
      .filter(function (b, i, all) { return all.indexOf(b) === i; })).map(function (r) {
      if (busy(r)) return (NAMES[r.brand] || r.brand) + " isn't taking online orders for now as we are dealing with high volumes. Check back again shortly.";
      return (NAMES[r.brand] || r.brand) + " isn't taking online orders right now." + (r.opens_at ? " We open again " + whenOpens(r.opens_at) + "." : "");
    });
    // Only once the answer is in: without it, as for the menus, the checkout is left to say.
    if (rows && lines.some(fromShop) && !shopOpen()) said.push("The Shop isn't taking orders yet.");
    return said.length ? said.join(" ") : null;
  }

  function draw() {
    var shut = closed(["tommy", "merles"]).map(function (r) { return r.brand; });
    if (shut.length) document.documentElement.setAttribute("data-closed", shut.join(" "));
    else document.documentElement.removeAttribute("data-closed");
    document.documentElement.toggleAttribute("data-shop-open", shopOpen());

    var mine = page === "both" ? ["tommy", "merles"] : [page];
    var lines = closed(mine).map(function (r) {
      return {
        head: (page === "both" ? CLOSED_LINE_BOTH : CLOSED_LINE)[r.brand] || (NAMES[r.brand] + " is closed right now."),
        text: busy(r)
          ? BUSY + (page === "both" ? " Check back again shortly." : " You can still look through the menu and check back again shortly.")
          : "Online ordering is closed." + (r.opens_at ? " We open again " + whenOpens(r.opens_at) + "." : "") +
            (page === "both" ? "" : " You can still look through the menu.")
      };
    });
    var banner = document.querySelector(".ordering-closed");
    var slot = document.querySelector("[data-closed-banner]"); // above the menu; a page without one shows no banner
    if (lines.length && slot) {
      if (!banner) {
        banner = document.createElement("div");
        banner.className = "ordering-closed";
        banner.setAttribute("role", "status");
        slot.appendChild(banner);
      }
      banner.textContent = "";
      lines.forEach(function (l) {
        var head = document.createElement("p");
        head.className = "oc-head";
        head.textContent = l.head;
        var p = document.createElement("p");
        p.textContent = l.text;
        banner.appendChild(head);
        banner.appendChild(p);
      });
    } else if (banner) {
      banner.remove();
    }

    document.querySelectorAll("[data-hours]").forEach(function (el) {
      var r = (rows || []).filter(function (x) { return x.brand === el.getAttribute("data-hours"); })[0];
      if (r && r.hours) el.textContent = describe(r.hours);
    });
    document.dispatchEvent(new CustomEvent("ordering:change"));
  }

  function load() {
    fetch(conf.url.replace(/\/$/, "") + "/rest/v1/rpc/ordering_status", {
      method: "POST",
      headers: { apikey: conf.key, Authorization: "Bearer " + conf.key, "Content-Type": "application/json" },
      body: "{}"
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      if (!Array.isArray(data)) return;
      rows = data;
      draw();
    }).catch(function () { /* Tried again in a minute. */ });
  }

  window.Ordering = { closedMessage: closedMessage, refresh: load };
  load();
  setInterval(load, EVERY_MS);
  // A phone that slept through the minute catches up as soon as the page is looked at again.
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
})();
