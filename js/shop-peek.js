// While a shop is closed, its "opens soon" banner shows a peek at what's coming: each product's drawing and name, taken
// from the shop list hidden below it, so the peek follows the shop as the catalogue changes it. Nothing here can be
// bought: the list itself stays hidden until the shop opens. On the combined shop, where products carry data-brand, the
// brands take turns and each tile says whose it is. data-shop-peek="12": how many to show (8 if not given).
var PEEK_BRANDS = { tommy: "Tommy Sugo", merles: "Merle's" };
(function () {
  function fill() {
    document.querySelectorAll("[data-shop-peek]").forEach(function (peek) {
      var wrap = peek.closest(".wrap");
      var list = (wrap && wrap.querySelector("[data-shop-closed]")) || document.querySelector("[data-shop-closed]");
      if (!list) return;
      var seen = {};
      var items = [];
      list.querySelectorAll(".product, .mcard, [data-product]").forEach(function (p) {
        var h = p.querySelector("h3");
        var name = ((h && h.textContent) || p.getAttribute("data-product") || "").trim();
        var img = p.querySelector("img");
        if (!name || seen[name.toLowerCase()]) return;
        seen[name.toLowerCase()] = true;
        items.push({ name: name, src: img ? img.getAttribute("src") : null, brand: p.getAttribute("data-brand") });
      });
      // Brands take turns, so both show even when one has more.
      var byBrand = {}, order = [];
      items.forEach(function (it) {
        var b = it.brand || "";
        if (!byBrand[b]) { byBrand[b] = []; order.push(b); }
        byBrand[b].push(it);
      });
      if (order.length > 1) {
        items = [];
        for (var n = 0; order.some(function (b) { return byBrand[b][n]; }); n++) {
          order.forEach(function (b) { if (byBrand[b][n]) items.push(byBrand[b][n]); });
        }
      }
      var max = Number(peek.getAttribute("data-shop-peek")) || 8;
      peek.textContent = "";
      items.slice(0, max).forEach(function (it) {
        var li = document.createElement("li");
        if (it.src) {
          var i = document.createElement("img");
          i.src = it.src;
          i.alt = "";
          i.loading = "lazy";
          i.decoding = "async";
          li.appendChild(i);
        }
        var s = document.createElement("span");
        s.textContent = it.name;
        li.appendChild(s);
        if (order.length > 1 && PEEK_BRANDS[it.brand]) {
          var who = document.createElement("small");
          who.textContent = PEEK_BRANDS[it.brand];
          li.appendChild(who);
        }
        peek.appendChild(li);
      });
      peek.hidden = !items.length;
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fill);
  else fill();
  document.addEventListener("catalog:rendered", fill);
})();
