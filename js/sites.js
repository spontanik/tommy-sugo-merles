/* Where each site lives. On mmmunch.com every site has its own address: the main page on www.mmmunch.com, the brands
   on tommy. and merles., and the admin on admin. (the routes in vercel.json serve the right file at each
   one). Anywhere else
   (a local copy, GitHub Pages) everything is one folder, so the pages link to each other as files.

   Links marked data-site="tommy" (or home, merles, admin, events, shop, gallery) are pointed at the right address when the page
   loads. Events, the Gallery and the combined Shop are pages on the main address (www.mmmunch.com/events.html). Their
   href stays as the file, so they still work locally. Load this from the page's folder: js/sites.js, or ../js/sites.js
   from the admin.

   Until launch, vercel.json sends every visitor on those addresses to the coming-soon page. The admin address still serves
   all the pages, so there (and only there) the links stay on it as files: View site in the admin opens the real pages,
   and the links between them work. At launch, set CLOSED to false, and in vercel.json remove the two 307 redirects and the route that serves
   coming-soon.html at www.mmmunch.com/. */
(function () {
  var DOMAIN = "mmmunch.com";
  var CLOSED = true;
  var SUBDOMAINS = { home: "www.", tommy: "tommy.", merles: "merles.", admin: "admin.", events: "www.", shop: "www.", gallery: "www." };
  var FILES = { home: "index.html", tommy: "tommy-sugo.html", merles: "merles-schnitz.html", admin: "admin/", events: "events.html", shop: "shop.html", gallery: "gallery.html" };
  var LIVE_PATHS = { events: "events.html", shop: "shop.html", gallery: "gallery.html" }; // the rest are each address's home page

  var host = location.hostname;
  var live = (host === DOMAIN || host.slice(-DOMAIN.length - 1) === "." + DOMAIN) && !(CLOSED && host === "admin." + DOMAIN);
  var inAdmin = /\/admin\/[^/]*$/.test(location.pathname);

  // The site's address, with an optional hash ("#menu"). Unknown sites go to the main page.
  function url(site, hash) {
    if (!(site in FILES)) site = "home";
    hash = hash || "";
    if (live) return "https://" + SUBDOMAINS[site] + DOMAIN + "/" + (LIVE_PATHS[site] || "") + hash;
    return (inAdmin ? "../" : "") + FILES[site] + hash;
  }

  function point(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll("[data-site]"), function (a) {
      a.href = url(a.getAttribute("data-site"), a.getAttribute("data-site-hash") || "");
    });
  }

  if (live) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { point(); });
    else point();
  }

  window.Sites = { url: url, live: live, point: point };
})();
