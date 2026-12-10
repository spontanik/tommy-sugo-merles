/* Keeps the home hero's frame whole on the first screen, whatever the screen's size.
   The page's styles size the seal, headline, gaps and padding from --fit (1 = full size). This finds the largest
   --fit at which the frame's bottom line still sits above the bottom of the screen, and sets it on the section.
   The screen's height is taken from a 100svh probe, so a phone's address bar sliding away doesn't resize the hero. */
(function () {
  var section = document.querySelector(".fit-screen");
  var frame = section && section.querySelector(".frame");
  if (!frame) return;
  var MIN = 0.3, GAP = 16;

  var probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;left:0;width:0;height:100vh;height:100svh;visibility:hidden;pointer-events:none";
  document.body.appendChild(probe);

  function bottom() { return frame.getBoundingClientRect().bottom + window.scrollY; }

  function fit() {
    if (!frame.offsetParent) return; /* another view is showing */
    var limit = probe.offsetHeight - (probe.offsetHeight < 500 ? 8 : GAP);
    section.style.setProperty("--fit", "1");
    if (bottom() <= limit) return;
    var lo = MIN, hi = 1;
    for (var i = 0; i < 8; i++) {
      var mid = (lo + hi) / 2;
      section.style.setProperty("--fit", mid.toFixed(3));
      if (bottom() <= limit) lo = mid; else hi = mid;
    }
    section.style.setProperty("--fit", lo.toFixed(3));
  }

  var queued = false;
  function later() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () { queued = false; fit(); });
  }

  fit();
  window.addEventListener("resize", later);
  window.addEventListener("load", later);
  window.addEventListener("hashchange", later);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(later);
  /* The header's height changes when its links wrap or the menu button takes over. */
  var header = document.querySelector("header.site");
  if (header && window.ResizeObserver) new ResizeObserver(later).observe(header);
})();
