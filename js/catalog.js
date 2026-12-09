/* Loads the live menu and shop items from Supabase and draws them into the page.
   The page's own HTML is the fallback: if Supabase isn't configured or can't be reached, nothing changes.
   Hooks in the page:
     [data-menu-items="section-key"]  (optional data-part="1" / "2" to split a section over two columns)
     [data-shop-items="section-key"]  the .products grid for that shop section
     [data-extras="section-key other-key"]  a list of the extras on those sections' items, from their Yoco modifiers
     [data-price-of="Item name"]      a price elsewhere on the page (e.g. featured cards) kept in sync with the menu
     [data-section-title="key"]       a section's heading, swapped for the title set in the admin
     [data-section="key other-key"]   hidden with the section, or once all the sections listed are hidden
     [data-section-block="key"]       a section's heading and items together: the unit that moves when sections are reordered
     [data-section-flow]              where blocks are laid out in the admin's order. If it has .col children, the blocks
                                      are spread over those columns, balanced by length. Otherwise they swap places.
     <template data-section-template="menu|shop" data-prices="…">  inside a flow: the block drawn for a section added
                                      in the admin that has no place of its own on the page yet
     [data-section-group]             a run of flows that stays together (Tommy Sugo's pizza), placed by its first section
   Section titles, price columns and order come from the brands and sections tables, falling back to catalog-config.js
   and the page as written. A section with no items on show is hidden. */
(function () {
  var conf = window.SITE_SUPABASE || {};
  var brand = document.body.getAttribute("data-brand");
  if (!brand || !conf.url || !conf.key || /YOUR-/.test(conf.url + conf.key)) return;

  var cfg = window.CATALOG_CONFIG.brands[brand];
  var sections = { menu: cfg.menu, shop: cfg.shop };
  var gone = {}; // section keys that are hidden or deleted, or have nothing on show
  // The menu as cards, as on Uber Eats (see cardStyles). ?menu=list shows the printed-menu layout it replaced.
  var cards = !/[?&]menu=list\b/.test(location.search);
  var order = null; // each kind's live section keys, in the admin's order. Null if the sections table can't be read.

  var style = document.createElement("style");
  style.textContent =
    "[data-section][hidden],[data-section-block][hidden]{display:none!important}" +
    // A menu item with a photo, as on a food ordering app: a small square photo on the left, and the words beside it.
    // The photo's border is the one the brand's buttons and shop products have.
    ".with-photo{display:grid;grid-template-columns:112px minmax(0,1fr);column-gap:16px;align-items:center}" +
    ".item-thumb{display:block;box-sizing:border-box;width:112px;height:112px;object-fit:cover;border:" + (brand === "tommy" ? "2px solid var(--rule)" : "3px solid var(--ink)") + "}" +
    ".with-photo .row{font-size:20px}" +
    "@media (max-width:400px){.with-photo{grid-template-columns:96px minmax(0,1fr);column-gap:12px}.item-thumb{width:96px;height:96px}}" +
    "@media (max-width:380px){.with-photo{grid-template-columns:80px minmax(0,1fr)}.item-thumb{width:80px;height:80px}}" +
    // The price and the + sit together at the far right, centred on the item's line however many lines of words it has.
    // Where there isn't much room, as on a phone, the price goes above the + and the stepper stands upright.
    ".add-right.add-right{display:flex;flex-direction:row;align-items:center;gap:12px;container-type:inline-size}" +
    ".add-words{flex:1 1 0;min-width:0;display:flex;flex-direction:column;gap:4px}" +
    ".add-words > .row.row{display:block}" +
    ".row.add-side{flex:none;align-items:center;gap:12px;font-size:20px;white-space:nowrap}" +
    ".add-side > .order-opts{margin:0}" +
    // How many are in the order goes under the +, out of the way, so the + stays centred.
    ".add-side .order-opt{position:relative}" +
    ".add-side .order-count{position:absolute;top:100%;right:0;margin-top:2px;font-size:13px;line-height:1.2}" +
    "@container (max-width:330px){.add-words .row,.row.add-side{font-size:18px}}" +
    "@container (max-width:280px){.row.add-side{flex-direction:column;gap:4px;min-width:54px}" +
      ".add-side .stepper{flex-direction:column-reverse}.add-side .stepper output{line-height:1.3}" +
      ".add-side .order-count{right:50%;transform:translateX(50%)}}" +
    "@media (max-width:340px){.with-photo{grid-template-columns:56px minmax(0,1fr);column-gap:10px}.item-thumb{width:56px;height:56px}" +
      ".add-right.add-right{gap:6px}.add-words .row.row{font-size:16px}.add-words .desc{font-size:14px}}" +
    ".product.sold-out .ill{opacity:.45}" +
    ".product .sold{font-weight:700;text-transform:uppercase;letter-spacing:.08em;font-size:13px}" +
    ".product .stock{margin:0;font-weight:700;font-size:14px}" +
    ".order-opts{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 4px}" +
    ".order-opt{display:flex;align-items:center;gap:8px}" +
    ".pill.order-add{min-height:44px;padding:0 14px;font-size:14px}" +
    ".pill.order-add.plus{width:44px;padding:0;font-size:22px;line-height:1}" +
    ".order-count{font-weight:700;font-size:14px}" +
    ".order-opt[data-product].has-qty .order-add,.order-opt[data-product]:not(.has-qty) .stepper{display:none}";
  document.head.appendChild(style);

  // Each menu item as a card, as on Uber Eats. The name, price and two lines of
  // description on the left, the photo filling the tile's right side to its edge, and a round + on the photo's corner.
  function cardStyles() {
    var line = brand === "tommy" ? "2px solid var(--rule)" : "5px solid var(--ink)";
    var ring = brand === "tommy" ? "2px solid #000" : "3px solid #000"; // round the + and its counter, on the photo
    var clamp = "display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;";
    return "" +
      ".mcard{position:relative;display:grid;grid-template-columns:minmax(0,1fr);min-height:104px;box-sizing:border-box;overflow:hidden;" +
        "border:" + line + ";background:var(--surface-print,#fff);color:var(--ink)}" +
      ".mcard.has-photo{grid-template-columns:minmax(0,1fr) clamp(116px,40%,176px);min-height:144px}" +
      "" +
      // Sections one under another across the full width, instead of the printed menu's columns. Each section's
      // tiles sit side by side, as many to a row as fit.
      "[data-section-flow]{display:flex!important;flex-direction:column;align-items:stretch;gap:0}" +
      "[data-section-flow] > .col:not([hidden]){display:contents}" +
      ".cols > .col::before,.pizza-cols > div::before{display:none!important}" +
      "[data-section-flow] [data-section]{margin-top:0}" +
      // Tommy Sugo's sections sit closer together: the page's own column gaps (.cols, .pizza-cols) give way to a
      // 32px space under each section's tiles, and the extras and the line before Cold Drinks are pulled in too.
      (brand === "tommy" ? "[data-section-flow]{gap:0!important}.pizza-cols > div{gap:0!important}" +
        "[data-section-flow] [data-menu-items]{margin:12px 0 32px!important}" +
        ".extras{margin-top:8px!important}.menu-break{margin:40px 0 32px!important}" : "") +
      "[data-menu-items]{display:grid!important;grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr));" +
        "gap:16px;margin:16px 0 48px}" +
      ".mcard-words{display:flex;flex-direction:column;gap:6px;min-width:0;padding:16px}" +
      ".mcard:not(.has-photo) .mcard-words{padding-right:72px}" +
      ".mcard-name{font-size:18px;font-weight:700;line-height:1.25;" + clamp + "-webkit-line-clamp:2}" +
      ".mcard-price{font-size:15px;font-weight:600;font-variant-numeric:tabular-nums}" +
      ".mcard-desc{margin:0;font-size:14px;line-height:1.4;opacity:.72;" + clamp + "-webkit-line-clamp:2}" +
      ".mcard-photo{position:relative;background:#f4f4f2;overflow:hidden}" +
      ".mcard-photo img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}" +
      // Drinks are product shots on white: shown whole, with room around them, instead of cropped to the edges.
      ".mcard-photo.fit{background:var(--surface-print,#fff)}" +
      ".mcard-photo.fit img{inset:12px;width:calc(100% - 24px);height:calc(100% - 24px);object-fit:contain}" +
      // The can: a square as big as the space allows, centred, and the name on its band (34-67% across, 49-66% down).
      ".mcard-can{position:absolute;inset:10px;container-type:size;display:flex;align-items:center;justify-content:center}" +
      // The drawing has a wide margin round the can, so it's drawn larger than its box: the can itself fills the space.
      ".can-box{position:relative;width:min(100cqw,100cqh);height:min(100cqw,100cqh);container-type:inline-size;transform:translateY(5%) scale(1.3)}" +
      ".mcard-photo.fit .can-box img{inset:0;width:100%;height:100%}" +
      ".can-label{position:absolute;left:34.1%;top:48.6%;width:33.5%;height:16.8%;display:flex;align-items:center;" +
        "justify-content:center;text-align:center;color:#fff;font-family:var(--poster);font-weight:600;" +
        "text-transform:uppercase;letter-spacing:.02em;line-height:.9;font-size:7.5cqw;overflow:hidden}" +
      ".can-label.two{font-size:6.4cqw}.can-label.long{font-size:5.4cqw}" +
      ".mcard-add{position:absolute;right:10px;bottom:10px}" +
      ".mcard-add .order-opts{margin:0}" +
      ".mcard-add .order-opt{position:relative}" +
      ".mcard-add .pill.order-add.plus{width:40px;height:40px;min-height:40px;padding:0;border:" + ring + ";border-radius:50%;" +
        "background:#fff;color:#000;font-size:24px;box-shadow:0 2px 8px rgba(0,0,0,.28)}" +
      ".mcard-add .stepper{border:" + ring + ";border-radius:999px;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.28)}" +
      ".mcard-add .stepper button{width:38px;height:38px;color:#000;border-radius:50%}" +
      ".mcard-add .stepper output{color:#000;min-width:24px;font-size:17px}" +
      ".mcard-add .order-count{position:absolute;bottom:100%;right:0;margin-bottom:6px;padding:2px 8px;border-radius:999px;" +
        "background:#000;color:#fff;font-size:12px;white-space:nowrap}" +
      ".mcard-add .order-count:empty{display:none}" +
      "@media (max-width:400px){.mcard.has-photo{grid-template-columns:minmax(0,1fr) 40%;min-height:124px}" +
        ".mcard-words{padding:12px}.mcard-name{font-size:16px}.mcard-desc{font-size:13px}}";
  }

  function get(table) {
    var q = conf.url.replace(/\/$/, "") + "/rest/v1/" + table +
      "?select=*&brand=eq." + brand + "&is_hidden=eq.false&order=sort_order.asc,name.asc";
    return fetch(q, { headers: { apikey: conf.key, Authorization: "Bearer " + conf.key } }).then(function (r) {
      if (!r.ok) throw new Error(table + " " + r.status);
      return r.json();
    });
  }

  // Brands and sections are extras: if they can't be read, the page carries on with catalog-config.js.
  function getOptional(path) {
    var q = conf.url.replace(/\/$/, "") + "/rest/v1/" + path;
    return fetch(q, { headers: { apikey: conf.key, Authorization: "Bearer " + conf.key } }).then(function (r) {
      return r.ok ? r.json() : null;
    }).catch(function () { return null; });
  }

  function money(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    return "R" + (n % 1 ? n.toFixed(2) : String(n));
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  // Item images may be uploads (full URLs) or the site's own files (relative paths).
  function img(src, cls, alt) {
    var i = el("img", cls);
    i.src = src;
    i.alt = alt || "";
    i.loading = "lazy";
    i.decoding = "async";
    return i;
  }

  function priceSpan(cls, v) {
    var s = el("span", cls, money(v) || "–");
    if (!money(v)) s.setAttribute("aria-label", "Not available");
    return s;
  }

  // An item with sizes in Yoco (Single and Double, say) lists each size's price, one under the other. Anything else
  // shows its one price.
  function priceCell(cls, it) {
    var sizes = (it.yoco_options || []).filter(function (v) { return v.label && money(v.price); });
    if (sizes.length < 2) return priceSpan(cls, it.price);
    var cell = el("span", (cls ? cls + " " : "") + "sizes");
    sizes.forEach(function (v) {
      var line = el("span", "size");
      line.appendChild(el("span", "size-name", v.label));
      line.appendChild(document.createTextNode(" " + money(v.price)));
      cell.appendChild(line);
    });
    return cell;
  }

  function stepper(label) {
    var st = el("div", "stepper");
    var minus = el("button", null, "−");
    minus.type = "button"; minus.setAttribute("data-step", "-1"); minus.setAttribute("aria-label", "One less " + label);
    var out = el("output", null, "0"); out.setAttribute("aria-live", "polite");
    var plus = el("button", null, "+");
    plus.type = "button"; plus.setAttribute("data-step", "1"); plus.setAttribute("aria-label", "One more " + label);
    st.appendChild(minus); st.appendChild(out); st.appendChild(plus);
    return st;
  }

  // True when Yoco gives this item more than one variant, or anything to choose on the variant.
  function hasChoices(variants) {
    if (!variants || !variants.length) return false;
    return variants.length > 1 || variants.some(function (v) { return (v.groups || []).length; });
  }

  // The Add button for a menu item the team has marked orderable, if it has a Collect price.
  function orderControls(it) {
    if (!it.is_orderable || !money(it.price)) return null;
    var wrap = el("div", "order-opts");
    var opt = el("div", "order-opt");
    var choices = hasChoices(it.yoco_options);
    var add = el("button", "pill order-add", choices ? "+ Choose " + money(it.price) : "+");
    if (!choices) add.classList.add("plus");
    add.type = "button";
    if (choices) {
      // js/order.js opens the options from these, and the cart keeps each choice as its own line.
      opt.setAttribute("data-options", JSON.stringify(it.yoco_options));
      opt.setAttribute("data-option-name", it.name);
      opt.setAttribute("data-option-item", it.id);
      opt.setAttribute("data-option-default", it.yoco_id || "");
      add.setAttribute("data-configure", "");
      add.setAttribute("aria-label", "Choose options for " + it.name + ", from " + money(it.price));
      opt.appendChild(add);
      opt.appendChild(el("span", "order-count"));
    } else {
      opt.setAttribute("data-product", it.name);
      opt.setAttribute("data-price", String(Number(it.price)));
      opt.setAttribute("data-food", "");
      opt.setAttribute("data-item-id", it.id);
      opt.setAttribute("data-item-kind", "menu");
      add.setAttribute("data-step", "1");
      add.setAttribute("aria-label", "Add " + it.name + " to your order, " + money(it.price));
      opt.appendChild(add);
      opt.appendChild(stepper(it.name));
    }
    wrap.appendChild(opt);
    return wrap;
  }

  // Tommy Sugo's pizza drawings from the brand guide, shown on a pizza's card while it has no photo of its own. Kept out
  // of image_url on purpose: that one goes to Uber Eats, which wants a photo.
  var PIZZA_DRAWINGS = ["margherita", "veggie", "shroom", "salami", "chorizo", "hawaiian", "brekkie", "fab", "tasty-wastie",
    "franschhoek", "cha-cha-cha", "pod", "california", "mexican"];
  // Tommy Sugo's cold drinks all show the brand's can drawing, the drink's name written on its black band: the brand
  // has no drawing per drink. It's used even where the drink has a photo, which Uber Eats still gets.
  function drawingFor(it) {
    if (brand !== "tommy") return null;
    var section = it.section || "";
    if (section === "cold-drinks") {
      return { src: "illustrations/section-cold-drinks.svg", label: String(it.name || "").replace(/\s*\d+(\.\d+)?\s*(ml|l)\b.*$/i, "").trim() };
    }
    if (it.image_url || !/^pizza-/.test(section)) return null;
    var slug = String(it.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return PIZZA_DRAWINGS.indexOf(slug) < 0 ? null : { src: "illustrations/pizza-" + slug + ".svg" };
  }

  // The can drawing with a drink's name on its band. The band's place in the drawing (section-cold-drinks.svg's
  // black rectangle, as a share of its viewBox) is fixed, so the name is laid over it in the same proportions.
  function canWithLabel(src, label) {
    var area = el("div", "mcard-can");
    var can = el("div", "can-box");
    can.appendChild(img(src, null, ""));
    var longest = label.split(/\s+/).reduce(function (n, w) { return Math.max(n, w.length); }, 0);
    var name = el("span", "can-label" + (longest > 6 ? " long" : /\s/.test(label) ? " two" : ""), label);
    name.setAttribute("aria-hidden", "true");
    can.appendChild(name);
    area.appendChild(can);
    return area;
  }

  function menuCard(it) {
    var drawing = drawingFor(it);
    var pic = drawing ? drawing.src : it.image_url;
    var card = el("div", "mcard" + (pic ? " has-photo" : ""));
    var words = el("div", "mcard-words");
    words.appendChild(el("div", "mcard-name", it.name));
    var sizes = (it.yoco_options || []).filter(function (v) { return v.label && money(v.price); });
    words.appendChild(el("div", "mcard-price", sizes.length > 1
      ? sizes.map(function (v) { return v.label + " " + money(v.price); }).join(" · ")
      : money(it.price) || ""));
    if (it.description && it.description.trim()) words.appendChild(el("p", "mcard-desc", it.description.trim()));
    card.appendChild(words);
    var spot = card;
    if (pic) {
      // Drinks and drawings are shown whole, with room around them.
      spot = el("div", "mcard-photo" + (drawing || /drink/.test(it.section || "") ? " fit" : ""));
      if (drawing && drawing.label) spot.appendChild(canWithLabel(drawing.src, drawing.label));
      else spot.appendChild(img(pic, null, drawing ? "" : it.name));
      card.appendChild(spot);
    }
    var order = orderControls(it);
    if (order) {
      // A button that opens the choices is a plain + too: the price is already on the card.
      var choose = order.querySelector("[data-configure]");
      if (choose) { choose.textContent = "+"; choose.classList.add("plus"); }
      var add = el("div", "mcard-add");
      add.appendChild(order);
      spot.appendChild(add);
    }
    return card;
  }

  function menuItem(it, kind) {
    if (cards) return menuCard(it);
    var words = menuWords(it, kind);
    // Both brands: the price and + at the right of any item with words under its name or a + to order it. A bare
    // one-line row (a drink with no description, say) keeps its price where it is.
    if (it.image_url || words.classList.contains("item") || (words.classList.contains("pz") && words.querySelector(".desc, .order-opts"))) words = priceAtRight(words);
    if (!it.image_url) return words;
    var box = el("div", "with-photo");
    box.appendChild(img(it.image_url, "item-thumb", it.name));
    box.appendChild(words);
    return box;
  }

  // The name and description on the left, and the price and + on the right.
  function priceAtRight(item) {
    var price = item.querySelector(".row > span + span, .p");
    var order = item.querySelector(".order-opts");
    var side = el("div", "row add-side");
    side.appendChild(price);
    if (order) side.appendChild(order);
    // The price is right beside it, so a button that opens the choices is a plain + too.
    var choose = side.querySelector("[data-configure]");
    if (choose) { choose.textContent = "+"; choose.classList.add("plus"); }
    var left = el("div", "add-words");
    while (item.firstChild) left.appendChild(item.firstChild);
    item.appendChild(left);
    item.appendChild(side);
    item.classList.add("add-right");
    return item;
  }

  function menuWords(it, kind) {
    var order = orderControls(it);
    var hasDesc = !!(it.description && it.description.trim());
    var desc = hasDesc ? el("p", "desc", it.description) : null;

    if (brand === "tommy" && kind !== "single") {
      var pz = el("div", "pz");
      pz.appendChild(el("span", "name", it.name));
      // One price, the Collect price: the delivery apps set their own. A Deliver price kept in the admin isn't shown.
      pz.appendChild(priceCell("p", it));
      if (desc) pz.appendChild(desc);
      if (order) pz.appendChild(order);
      return pz;
    }

    var row = el("div", "row" + (hasDesc || it.image_url ? "" : " small") + (kind === "cd" ? " pr" : ""));
    row.appendChild(el("span", null, it.name));
    row.appendChild(priceCell(null, it));
    if (!hasDesc && !it.image_url && !order) return row;
    var item = el("div", "item");
    item.appendChild(row);
    if (desc) item.appendChild(desc);
    if (order) item.appendChild(order);
    return item;
  }

  function shopItem(it) {
    var label = it.cart_name || it.name;
    // A shop item linked to Yoco has no price while Yoco has it disabled or deleted. Counted stock at 0 is sold out too.
    var counted = it.stock !== null && it.stock !== undefined;
    var soldOut = it.is_sold_out || (it.yoco_id && !money(it.price)) || (counted && it.stock <= 0);
    var a = el("article", "product" + (soldOut ? " sold-out" : ""));
    a.setAttribute("data-product", label);
    a.setAttribute("data-item-id", it.id);
    a.setAttribute("data-item-kind", "shop");
    if (money(it.price)) a.setAttribute("data-price", String(Number(it.price)));
    // order.js won't let the order go above this.
    if (counted) a.setAttribute("data-stock", String(it.stock));
    if (it.image_url) a.appendChild(img(it.image_url, "ill", it.image_alt));
    var body = el("div", "product-body");
    body.appendChild(el("h3", null, it.name));
    if (it.description) body.appendChild(el("p", "desc", it.description));
    if (counted && !soldOut) body.appendChild(el("p", "stock", it.stock + " in stock"));
    var foot = el("div", "product-foot");
    foot.appendChild(el("span", "price", money(it.price) || "TBC"));
    if (soldOut) {
      foot.appendChild(el("span", "sold", "Sold out"));
    } else {
      foot.appendChild(stepper(it.name));
    }
    body.appendChild(foot);
    a.appendChild(body);
    return a;
  }

  function bySection(rows) {
    var map = {};
    rows.forEach(function (r) { (map[r.section] = map[r.section] || []).push(r); });
    return map;
  }

  // Visitors only get visible sections back, so a section the page knows but the table left out is hidden or deleted.
  // The brand row says the tables are in place and seeded; without it, nothing here changes.
  function applySections(brandRows, sectionRows) {
    if (!brandRows || !brandRows.length || !sectionRows) return;
    ["menu", "shop"].forEach(function (kind) {
      var fromConfig = cfg[kind];
      var live = sectionRows.filter(function (s) { return s.kind === kind; }).map(function (s) {
        return { key: s.key, title: s.title, prices: s.prices };
      });
      var keys = live.map(function (s) { return s.key; });
      fromConfig.forEach(function (s) {
        if (keys.indexOf(s.key) < 0) gone[s.key] = true;
      });
      live.forEach(function (s) {
        // A section the page doesn't know yet gets its block from the page's template.
        if (!fromConfig.filter(function (c) { return c.key === s.key; }).length) addBlock(kind, s.key);
        drawTitle(s);
      });
      sections[kind] = live;
      order = order || {};
      order[kind] = keys;
    });
    hideGone();
  }

  function hideGone() {
    document.querySelectorAll("[data-section]").forEach(function (box) {
      box.hidden = box.getAttribute("data-section").split(" ").every(function (k) { return gone[k]; });
    });
    document.querySelectorAll("[data-section-block]").forEach(function (block) {
      block.hidden = !!gone[block.getAttribute("data-section-block")];
    });
    Object.keys(gone).forEach(function (key) {
      // Emptied as well as hidden, so nothing in a hidden section can stay in the cart.
      document.querySelectorAll('[data-menu-items="' + key + '"],[data-shop-items="' + key + '"]').forEach(function (slot) { slot.textContent = ""; });
    });
  }

  // A section added in the admin, with no place on the page: drawn from the flow's template, after its last block
  // for now. arrange() then moves it to its place. Returns the price columns the template is written for.
  function addBlock(kind, key) {
    var hook = kind === "menu" ? "data-menu-items" : "data-shop-items";
    if (document.querySelector("[" + hook + '="' + key + '"]')) return null;
    var tpl = document.querySelector('template[data-section-template="' + kind + '"]');
    if (!tpl) return null;
    var block = tpl.content.firstElementChild.cloneNode(true);
    ["data-section-block", "data-section", "data-section-title", hook].forEach(function (a) {
      if (block.hasAttribute(a)) block.setAttribute(a, key);
      block.querySelectorAll("[" + a + "]").forEach(function (n) { n.setAttribute(a, key); });
    });
    var flow = tpl.parentNode, blocks = blocksIn(flow), last = blocks[blocks.length - 1];
    if (last) last.parentNode.insertBefore(block, last.nextSibling);
    else (flow.querySelector(".col") || flow).appendChild(block);
    return { prices: tpl.getAttribute("data-prices") };
  }

  function blocksIn(flow) {
    return Array.prototype.filter.call(flow.querySelectorAll("[data-section-block]"), function (b) {
      return b.parentNode.closest("[data-section-flow]") === flow;
    });
  }

  // ---------- Section order ----------
  // Puts the sections in the admin's order. Sections with nothing on show are hidden first, so the columns balance
  // what's actually there.
  function arrange(menuRows, shopRows) {
    if (!order) return;
    var count = {}, weight = {};
    menuRows.concat(shopRows).forEach(function (r) {
      count[r.section] = (count[r.section] || 0) + 1;
      // Roughly how tall the item draws: a line, two with a description or image, a bit more with an Add button.
      weight[r.section] = (weight[r.section] || 2.5) + ((r.description || "").trim() || r.image_url ? 2 : 1) + (r.is_orderable ? 0.5 : 0);
    });
    order.menu.concat(order.shop).forEach(function (key) { if (!count[key]) gone[key] = true; });
    hideGone();

    function rank(block) {
      var key = block.getAttribute("data-section-block");
      var kind = block.querySelector("[data-shop-items]") || block.hasAttribute("data-shop-items") ? "shop" : "menu";
      var i = order[kind].indexOf(key);
      return i < 0 ? Infinity : i;
    }
    function sorted(nodes, rankOf) {
      return nodes.map(function (n, i) { return { n: n, r: rankOf(n), i: i }; })
        .sort(function (a, b) { return a.r - b.r || a.i - b.i; })
        .map(function (x) { return x.n; });
    }

    document.querySelectorAll("[data-section-flow]").forEach(function (flow) {
      var blocks = blocksIn(flow);
      var want = sorted(blocks, rank);
      var cols = Array.prototype.filter.call(flow.children, function (c) { return c.classList.contains("col"); });
      if (cols.length) fillColumns(cols, want, weight); else placeInOrder(blocks, want);
    });

    // Groups keep their flows together, and go where their first section is.
    var parents = [];
    document.querySelectorAll("[data-section-group]").forEach(function (g) {
      if (parents.indexOf(g.parentNode) < 0) parents.push(g.parentNode);
    });
    parents.forEach(function (parent) {
      var groups = Array.prototype.filter.call(parent.children, function (c) { return c.hasAttribute("data-section-group"); });
      placeInOrder(groups, sorted(groups, function (g) {
        return Math.min.apply(null, [Infinity].concat(Array.prototype.map.call(g.querySelectorAll("[data-section-block]"), rank)));
      }));
    });
  }

  // Puts `want` into the places `now` holds, one for one, leaving everything around them where it is.
  function placeInOrder(now, want) {
    var marks = now.map(function (n) {
      var m = document.createComment("");
      n.parentNode.insertBefore(m, n);
      return m;
    });
    marks.forEach(function (m, i) { m.parentNode.replaceChild(want[i], m); });
  }

  // Newspaper columns: in order, down the first column, then the next, each ending where the running total is
  // closest to its share. A note at the foot of a column (anything that isn't a block) stays at the foot.
  function fillColumns(cols, want, weight) {
    var shown = want.filter(function (b) { return !b.hidden; });
    function w(b) { return weight[b.getAttribute("data-section-block")] || 2.5; }
    var total = shown.reduce(function (sum, b) { return sum + w(b); }, 0);
    var per = cols.map(function () { return []; });
    var c = 0, done = 0;
    shown.forEach(function (b) {
      var target = (c + 1) * total / cols.length;
      if (c < cols.length - 1 && per[c].length && Math.abs(done + w(b) - target) > Math.abs(done - target)) c++;
      per[c].push(b);
      done += w(b);
    });
    per[cols.length - 1] = per[cols.length - 1].concat(want.filter(function (b) { return b.hidden; }));
    cols.forEach(function (col, i) {
      var foot = Array.prototype.filter.call(col.children, function (n) { return !n.hasAttribute("data-section-block"); })[0] || null;
      per[i].forEach(function (b, k) {
        col.insertBefore(b, foot);
        // The space above a heading is only for headings that follow another section.
        var head = b.firstElementChild;
        if (head && !b.hidden) head.classList.toggle("gap-top", k > 0);
      });
    });
    // A column left with no section and no note is dropped, and the rest share the width (the page's grid reads --cols).
    var open = 0;
    cols.forEach(function (col, i) {
      var empty = !per[i].some(function (b) { return !b.hidden; }) &&
        !Array.prototype.some.call(col.children, function (n) { return !n.hasAttribute("data-section-block"); });
      col.hidden = empty;
      if (!empty) open++;
    });
    cols[0].parentNode.style.setProperty("--cols", String(Math.max(open, 1)));
  }

  function drawTitle(sec) {
    document.querySelectorAll('[data-section-title="' + sec.key + '"]').forEach(function (head) {
      // Merle's headings are set in capitals. Tommy Sugo's pizza groups sit under "Pizza", so they drop the prefix.
      var text = brand === "merles" ? sec.title.toUpperCase() : sec.title;
      if (head.classList.contains("grp")) text = text.split(" · ").pop();
      if (head.textContent.replace(/\s+/g, " ").trim() === text) return;
      var ill = head.querySelector(".sec-ill");
      head.textContent = "";
      if (!ill) { head.textContent = text; return; }
      // Keep the illustration on the same line as the last word.
      var words = text.split(" ");
      var end = el("span", "head-end", words.pop());
      end.appendChild(ill);
      if (words.length) head.appendChild(document.createTextNode(words.join(" ") + " "));
      head.appendChild(end);
    });
  }

  function drawMenu(rows) {
    var map = bySection(rows);
    sections.menu.forEach(function (sec) {
      var slots = document.querySelectorAll('[data-menu-items="' + sec.key + '"]');
      if (!slots.length) return;
      var items = map[sec.key] || [];
      var per = Math.ceil(items.length / slots.length);
      slots.forEach(function (slot, i) {
        slot.textContent = "";
        items.slice(i * per, (i + 1) * per).forEach(function (it) { slot.appendChild(menuItem(it, sec.prices)); });
      });
    });
    var byName = {};
    rows.forEach(function (r) { byName[r.name.trim().toLowerCase()] = r; });
    document.querySelectorAll("[data-price-of]").forEach(function (s) {
      var r = byName[s.getAttribute("data-price-of").trim().toLowerCase()];
      if (r && money(r.price)) s.textContent = money(r.price);
    });
  }

  // The extras a customer can add, from the items' Yoco modifiers. Only what costs extra: "Standard" isn't an extra.
  function drawExtras(rows) {
    document.querySelectorAll("[data-extras]").forEach(function (list) {
      var keys = list.getAttribute("data-extras").split(" ");
      var groups = [], byId = {};
      rows.filter(function (r) { return keys.indexOf(r.section) >= 0; }).forEach(function (r) {
        (r.yoco_options || []).forEach(function (v) {
          (v.groups || []).forEach(function (g) {
            if (!byId[g.id]) { byId[g.id] = { name: g.name, names: [] }; groups.push(byId[g.id]); }
            g.modifiers.forEach(function (m) {
              if (Number(m.price) && byId[g.id].names.indexOf(m.name) < 0) byId[g.id].names.push(m.name);
            });
          });
        });
      });
      groups = groups.filter(function (g) { return g.names.length; });
      if (!groups.length) return;
      list.textContent = "";
      groups.forEach(function (g) {
        var li = el("li");
        li.appendChild(el("strong", null, g.name));
        li.appendChild(el("span", null, g.names.join(", ")));
        list.appendChild(li);
      });
    });
  }

  function drawShop(rows) {
    // Keep anything already in the cart if the shopper was quick.
    var qty = {};
    document.querySelectorAll("[data-product]").forEach(function (p) {
      var o = p.querySelector("output");
      if (o && o.textContent !== "0") qty[p.getAttribute("data-product")] = o.textContent;
    });
    var map = bySection(rows);
    sections.shop.forEach(function (sec) {
      var grid = document.querySelector('[data-shop-items="' + sec.key + '"]');
      if (!grid) return;
      grid.textContent = "";
      (map[sec.key] || []).forEach(function (it) {
        var a = shopItem(it);
        var o = a.querySelector("output");
        // Never more than is in stock now.
        var keep = qty[a.getAttribute("data-product")];
        var stock = a.getAttribute("data-stock");
        if (o && keep) o.textContent = String(stock === null ? keep : Math.min(Number(keep), Number(stock)));
        grid.appendChild(a);
      });
    });
  }

  Promise.all([
    get("menu_items"),
    get("shop_items"),
    getOptional("brands?select=*&key=eq." + brand),
    getOptional("sections?select=*&brand=eq." + brand + "&order=sort_order.asc")
  ]).then(function (res) {
    applySections(res[2], res[3]);
    // Only once the live menu is here: the built-in menu, shown if it can't be read, keeps the printed layout.
    if (cards) { var cs = document.createElement("style"); cs.textContent = cardStyles(); document.head.appendChild(cs); }
    drawMenu(res[0]);
    drawExtras(res[0]);
    drawShop(res[1]);
    arrange(res[0], res[1]);
    document.dispatchEvent(new CustomEvent("catalog:rendered"));
  }).catch(function (err) {
    console.warn("Live menu unavailable, showing the built-in menu.", err);
  });
})();
