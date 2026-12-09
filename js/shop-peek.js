// While a shop is closed, its "opens soon" banner shows a peek at what's coming: each product's drawing and name, taken
// from the shop list hidden below it, so the peek follows the shop as the catalogue changes it. Nothing here can be
// bought: the list itself stays hidden until the shop opens.
(function () {
  function fill() {
    document.querySelectorAll("[data-shop-peek]").forEach(function (peek) {
      var list = peek.closest(".wrap") && peek.closest(".wrap").querySelector("[data-shop-closed]");
      if (!list) return;
      var seen = {};
      var items = [];
      list.querySelectorAll(".product, .mcard, [data-product]").forEach(function (p) {
        var h = p.querySelector("h3");
        var name = ((h && h.textContent) || p.getAttribute("data-product") || "").trim();
        var img = p.querySelector("img");
        if (!name || seen[name.toLowerCase()]) return;
        seen[name.toLowerCase()] = true;
        items.push({ name: name, src: img ? img.getAttribute("src") : null });
      });
      peek.textContent = "";
      items.slice(0, 8).forEach(function (it) {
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
        peek.appendChild(li);
      });
      peek.hidden = !items.length;
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fill);
  else fill();
  document.addEventListener("catalog:rendered", fill);
})();
