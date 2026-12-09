/* Sends the website's forms (events enquiry, town and suburb votes) to the site-message function, which emails them
   to us. SiteForm.send({ form: "enquiry" | "vote", ... }) resolves when it's sent and rejects with a message to show. */
(function () {
  window.SiteForm = {
    send: function (data) {
      var conf = window.SITE_SUPABASE;
      if (!conf || !conf.url) return Promise.reject(new Error("We couldn't reach the server. Please try again."));
      return fetch(conf.url.replace(/\/$/, "") + "/functions/v1/site-message", {
        method: "POST",
        headers: { apikey: conf.key, Authorization: "Bearer " + conf.key, "Content-Type": "application/json" },
        body: JSON.stringify(data)
      }).then(function (r) { return r.json(); }).then(function (res) {
        if (!res.ok) throw new Error(res.error || "We couldn't send that. Please try again.");
      }, function () {
        throw new Error("We couldn't reach the server. Please try again.");
      });
    },

    // A "vote for your town / suburb" form: sends the place and email, then swaps the form for its thank-you.
    // A problem shows in a line above the button.
    vote: function (formId, placeId, emailId, doneId, label) {
      var form = document.getElementById(formId);
      if (!form) return;
      var button = form.querySelector('button[type="submit"]');
      var err = document.createElement("p");
      err.setAttribute("role", "alert");
      err.hidden = true;
      err.style.margin = "0";
      err.style.fontWeight = "700";
      button.parentNode.insertBefore(err, button);
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        button.disabled = true;
        err.hidden = true;
        window.SiteForm.send({
          form: "vote", page: label,
          place: document.getElementById(placeId).value.trim(),
          email: document.getElementById(emailId).value.trim()
        }).then(function () {
          form.hidden = true;
          document.getElementById(doneId).hidden = false;
        }, function (e) {
          err.textContent = e.message;
          err.hidden = false;
        }).then(function () { button.disabled = false; });
      });
    }
  };
})();
