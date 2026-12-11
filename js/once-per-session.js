/* The site's animations play once per browser session. Each one, as it starts, marks itself seen with a cookie that has
   no expiry date, so the browser drops it when it closes; until then, coming back to that page (in any tab) shows the
   animation already finished, as for people who ask for less motion. Each site address keeps its own cookies, so the
   main site, Tommy Sugo and Merle's each remember their own.
   ?intro=on, ?intro=preview or ?anim=on in the address always plays it, and doesn't count as seeing it (for reviewing:
   animations.html, intro-preview.html).
     OncePerSession.seen("home")  true if it has already played this session
     OncePerSession.mark("home")  it's playing now
   Load it before the scripts that use it. */
(function () {
  var forced = /[?&](intro|anim)=(on|preview)(&|$)/.test(location.search);
  function key(name) { return "mmm_seen_" + name + "=1"; }
  window.OncePerSession = {
    seen: function (name) {
      if (forced) return false;
      try { return document.cookie.split(/;\s*/).indexOf(key(name)) >= 0; } catch (e) { return false; }
    },
    mark: function (name) {
      if (forced) return;
      try { document.cookie = key(name) + "; path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : ""); } catch (e) {}
    }
  };
})();
