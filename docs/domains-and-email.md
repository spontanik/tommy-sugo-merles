# Domains and email

Where everything lives (moved to mmmunch.com in December 2026, see "Moving to mmmunch.com" below):

| Address | What it serves |
| --- | --- |
| `www.mmmunch.com` | The main page, both kitchens (`index.html`), with Events, the Shop and the Gallery |
| `mmmunch.com` | Forwards to `www.mmmunch.com` |
| `tommy.mmmunch.com` | Tommy Sugo (`tommy-sugo.html`) |
| `merles.mmmunch.com` | Merle's (`merles-schnitz.html`) |
| `admin.mmmunch.com` | mmmunch admin, the admin (`admin/index.html`), and the kitchen screen (`/kitchen`) |
| `spontanik.co.za`, `www.`, `tommy.`, `merles.`, `admin.` | Forward to the same page on mmmunch.com |
| `merles.co.za`, `merleschnitz.co.za`, `merlesschnitz.co.za`, `merleschnitz.com`, `merlesschnitzel.com` (and `www.` of each) | Forward to the same page on `merles.mmmunch.com` |
| `tommysugopizza.co.za`, `tommysugopizza.com` (and `www.` of each) | Forward to the same page on `tommy.mmmunch.com` |
| `tommysugofood.co.za` (and `www.`) | Forwards to the same page on `www.mmmunch.com` (it was the Shopify store until December 2026) |

The admin moved too. Uber Eats and Xero send the admin back after signing in, to the address set in their developer
dashboards (`UBER_REDIRECT` in `_shared/uber.ts`, `XERO_REDIRECT` in `_shared/xero.ts`), and Supabase's invite and
password-reset emails go to its Site URL. All of them are `https://admin.mmmunch.com/` now, and the dashboards have to
say the same. Kitchen screens have to sign in again at the new address: a sign-in belongs to one address.

`order.html`, `account.html`, the images and scripts are shared, so they open at every address.

The site is hosted on **Vercel** (the paid account that has the other projects), because GitHub Pages can only serve one
custom domain. The `routes` in `vercel.json` say which page each address serves, and `js/sites.js` points the links
between sites at the right address. On any other address (a local copy, GitHub Pages, the `vercel.app` address) the pages
link to each other as files, as before. `.vercelignore` keeps `docs/`, `supabase/` and the README out of the deployment.

`vercel.json` uses `routes`, not `rewrites`, on purpose: Vercel serves an existing file before it looks at `rewrites`, so a
rewrite can't make `/` show `tommy-sugo.html` while `index.html` exists. Routes are checked first.

Who holds what:

- `mmmunch.com`, `spontanik.co.za` and the five Merle's domains: GoDaddy.
- `tommysugofood.co.za`, `tommysugopizza.co.za` and `tommysugopizza.com`: domains.co.za.

## Moving to mmmunch.com

Steps 1 to 6 below are how spontanik.co.za was first set up. The move to mmmunch.com, in this order:

1. Merge the code change (`vercel.json`, `js/sites.js`, `js/cart.js`, `_shared/orders.ts`). Until the new domains point
   at Vercel, it changes nothing that anyone sees except that `spontanik.co.za` forwards to an address that doesn't open
   yet. Both are closed until launch anyway.
2. Vercel → **Settings → Domains**: add `www.mmmunch.com`, `mmmunch.com`, `tommy.mmmunch.com`, `merles.mmmunch.com`
   and `admin.mmmunch.com`. Keep all the spontanik.co.za domains: they do the forwarding.
3. GoDaddy → **mmmunch.com → DNS**: delete the parked **A** records for `@` and the **CNAME** for `www`, then add what
   Vercel shows for each name (usually **A `@` → `76.76.21.21`**, **CNAME `www`, `tommy`, `merles`, `admin` →
   `cname.vercel-dns.com`**). Wait until Vercel shows **Valid Configuration** for all five.
4. Supabase → **Authentication → URL Configuration**: Site URL `https://admin.mmmunch.com/`, and add
   `https://www.mmmunch.com/**`, `https://tommy.mmmunch.com/**`, `https://merles.mmmunch.com/**` and
   `https://admin.mmmunch.com/**` to Redirect URLs. Keep the spontanik ones for links already sent.
5. Deploy the functions that send order links or name the admin, now that the new addresses open:
   `supabase functions deploy order-create payfast-notify yoco-payment-webhook order-admin order-status my-orders kitchen uber-admin xero-admin --project-ref awazfdglfhmkejrctnkz --no-verify-jwt`
6. Order emails from mmmunch.com: see step 5 below, with `mmmunch.com` in place of `spontanik.co.za`. Resend's free plan
   has no free domain slot, so it needs one first. Once Resend shows the domain as **Verified**, change **Send from** in
   mmmunch admin → Tommy Sugo → Settings → Order Emails (for example `Tommy Sugo <tommy@mmmunch.com>`), and send a test.
7. Uber Eats: the app's privacy policy is `https://www.mmmunch.com/privacy.html` and its redirect URI
   `https://admin.mmmunch.com/`. Xero (developer.xero.com → the app → Configuration): add the redirect URI
   `https://admin.mmmunch.com/`. Until each is changed, signing in to that service from the admin fails. The Xero
   connection already made keeps working: it doesn't need the redirect again.

Do the steps in this order. Step 4 is the only one that can break something if it's done too early.

## 1. Put the site on Vercel

1. Vercel → **Add New → Project**, import `spontanik/tommy-sugo-merles` from GitHub. If the repo isn't listed, give
   Vercel's GitHub app access to it (**Adjust GitHub App Permissions**).
2. Framework preset **Other**, root directory `./`, no build command. **Deploy**.
3. Open the `something.vercel.app` address it gives you and check the site and `/admin/` work.
4. **Settings → Domains**: add `spontanik.co.za`. When Vercel offers to add `www.spontanik.co.za` as a redirect, accept.
5. Add `tommy.spontanik.co.za`, `merles.spontanik.co.za` and `admin.spontanik.co.za`, each connected to Production.
   A route in `vercel.json` does nothing for a domain that isn't added here.

Pushing to `main` now deploys to both GitHub Pages and Vercel. Leave GitHub Pages on: order emails already sent link to
the `github.io` address.

## 2. Point spontanik.co.za at Vercel (GoDaddy)

GoDaddy → **My Products → spontanik.co.za → DNS**. Right now it shows GoDaddy's parking page.

1. Delete the two **A** records for `@` (`3.33.130.190` and `15.197.148.33`) and the **CNAME** for `www`.
2. Add the records Vercel shows next to each domain under Settings → Domains. They usually look like this, but Vercel
   sometimes gives a project its own IP or CNAME: **use Vercel's values**.

| Type | Name | Value |
| --- | --- | --- |
| A | `@` | `76.76.21.21` |
| CNAME | `www` | `cname.vercel-dns.com` |
| CNAME | `tommy` | `cname.vercel-dns.com` |
| CNAME | `merles` | `cname.vercel-dns.com` |
| CNAME | `admin` | `cname.vercel-dns.com` |

DNS takes between minutes and a few hours. When all the domains show **Valid Configuration**, Vercel gets an HTTPS
certificate for each one by itself. Check that all four open and each shows the right page.

## 3. Tell Supabase about the new addresses

Supabase → project `tommy-sugo-merles` → **Authentication → URL Configuration**:

- **Site URL**: `https://admin.spontanik.co.za/`
- **Redirect URLs**: `https://spontanik.co.za/**`, `https://tommy.spontanik.co.za/**`,
  `https://merles.spontanik.co.za/**`, `https://admin.spontanik.co.za/**`, and
  `https://spontanik.github.io/tommy-sugo-merles/**` until nobody uses that address.

Done on 2026-11-08. Before that there were no redirect URLs, so every link went to the Site URL.

Account confirmations and password resets then go back to the address the person signed up on.

## 4. Deploy the order functions (only after step 2 works)

Order emails and Yoco Checkout now return to the brand's own subdomain (`siteUrl` in
`supabase/functions/_shared/orders.ts`). The functions that build those links are `order-create`, `yoco-payment-webhook`
and `order-admin` (Send email again). All of them run with verify_jwt off:

```bash
supabase functions deploy order-create yoco-payment-webhook order-admin --project-ref awazfdglfhmkejrctnkz --no-verify-jwt
```

Done on 2026-11-08 (order-create v3, yoco-payment-webhook v2, order-admin v2).

If these are deployed before `tommy.spontanik.co.za` opens, customers come back from paying to a page that doesn't load.
(The payment still goes through, and the order is still saved.)

## 5. Send email from spontanik.co.za (Resend)

For now both brands send from `spontanik.co.za`. The Resend team is **myeinv**, on the free plan: 3 domains, 3,000 emails
a month, 100 a day. Its 3 domains are `spontanik.co.za`, `terrainhq.co.za` and `terrainhq.net`, so `merles.co.za` or
`tommysugofood.co.za` need a free domain slot first (upgrade to Pro, $20 a month for 10, or a separate team for the brands).

`spontanik.co.za` was added on 2026-11-08, region **Ireland (eu-west-1)**, with **Manual setup** (not Auto configure,
which asks for access to the GoDaddy account). Its records at GoDaddy:

| Type | Name | Value |
| --- | --- | --- |
| TXT | `resend._domainkey` | `p=MIGfMA0GCSq…` (the DKIM key Resend shows, different for every domain) |
| CNAME | `send` | `send.forge.rmta.net` |
| CNAME | `rsend` | `rsend-euw1.forge.rmta.net` |

These only add `send.`, `rsend.` and `resend._domainkey.` names, so they don't touch the website. Resend also suggests a
`_dmarc` record; `spontanik.co.za` already has GoDaddy's (`p=quarantine`), which is fine because Resend signs as
`spontanik.co.za`. In the dashboard, GoDaddy adds the domain itself, so the name is just `send`, not
`send.spontanik.co.za`.

The same three kinds of record work for any later domain. At domains.co.za (`tommysugofood.co.za`), check whether the name
field wants the short name or the full one, and don't change the Shopify records.

### Use it

1. Resend → **API Keys → Create**: permission **Sending access**, domain `spontanik.co.za`. Make one key for order emails
   and another for Supabase (step 6), so either can be withdrawn on its own.
2. mmmunch admin → **Tommy Sugo → Settings → Order Emails**: send from `Tommy Sugo <tommy@spontanik.co.za>`, paste the key,
   **Save**. Then use **Send email again** on a test order in the Orders tab to check it arrives.
3. Merle's has no Order Emails card yet: its checkout is still a prototype. When it takes real orders, it can send from
   `Merle's <merles@spontanik.co.za>`.

## 6. Account emails (Supabase custom SMTP)

Customer account emails (confirm your account, reset your password) are sent by Supabase Auth, not by the order
functions. Supabase sends them from **one address for the whole project**, whichever brand the customer signed up on. So
pick one:

- **`hello@spontanik.co.za`** (recommended): neutral for both brands, and `spontanik.co.za` is already in Resend.
- `tommy@spontanik.co.za`: then Merle's customers get account emails from Tommy Sugo.

Supabase → **Authentication → Emails → SMTP Settings** → Enable custom SMTP:

| Field | Value |
| --- | --- |
| Host | `smtp.resend.com` |
| Port | `465` |
| Username | `resend` |
| Password | a Resend API key with sending access to that domain |
| Sender email | the address you picked |
| Sender name | e.g. `Tommy Sugo & Merle's` |

Until this is set, only the Supabase project's team members receive account emails.

**Set up on 2026-12-09:** sender `Tommy Sugo & Merle's <hello@mmmunch.com>` (hello@ is an alias of the tommy@ inbox, so
replies arrive there), through Resend with the key **mmmunch-accounts** (sending access, mmmunch.com only). The email
wording is still Supabase's default (Authentication → Emails → Templates).

## The Merle's domains

`merles.co.za`, `merleschnitz.co.za`, `merlesschnitz.co.za`, `merleschnitz.com` and `merlesschnitzel.com` are each added
in Vercel (with `www.`), and point there from GoDaddy: **A `@`** to the two addresses Vercel shows and **CNAME `www`** to
its `vercel-dns` name. One route in `vercel.json` forwards them all to the same page on `merles.mmmunch.com`. To add
another, add it to that route's host pattern and do the same in Vercel and GoDaddy.

## The Tommy Sugo pizza domains

`tommysugopizza.co.za` and `tommysugopizza.com` are registered at domains.co.za. They're set up like the Merle's
domains (added in Vercel with `www.`, A and CNAME records at domains.co.za), and their own route in `vercel.json`
forwards them to `tommy.mmmunch.com`.

## tommysugofood.co.za

It pointed at Shopify until December 2026 (the store is still at its `.myshopify.com` address). Now it's set up like
the pizza domains (added in Vercel with `www.`, A and CNAME records at domains.co.za), and it shares the spontanik.co.za
route in `vercel.json`, which forwards it to `www.mmmunch.com`.

## Receiving email (Google Workspace)

Email is received by the **spontanik.co.za** Google Workspace. `mmmunch.com`, `mmmunch.co.za`, `tommysugofood.co.za`,
`tommysugopizza.co.za` and `tommysugopizza.com` are **user alias domains** of it, so every user and alias gets the same
name at each of them: mail to privacy@mmmunch.com goes to privacy@spontanik.co.za. The one account is
**tommy@spontanik.co.za** (so also tommy@mmmunch.com), and privacy@, orders@, iamnothappy@, hello@, merles@ and tomer@
(its old name) are its alternative emails. Add more there (Admin → Directory → Users → the user → Add alternative
emails), or as groups; an address that doesn't exist bounces.

The website's forms (the enquiry on the Events page, and the "vote for your town / suburb" forms on the Events, Tommy
Sugo and Merle's pages) are sent by `js/site-form.js` to the `site-message` function, which emails them to
tommy@mmmunch.com through Tommy Sugo's order-email setup (Resend), with the visitor's address as Reply-To. Deploy it with
`--no-verify-jwt`.

Each paid website order is emailed there too ("New Tommy Sugo order #1042: name, total"), as well as the customer's
confirmation: `sendNewOrderNotice` in `_shared/orders.ts`, called by `yoco-payment-webhook` and `payfast-notify`. It
leaves out the collection code, which staff never see, and marks test payments [TEST]. Both use `STAFF_INBOX` in
`_shared/orders.ts`; change it there and deploy `site-message`, `yoco-payment-webhook` and `payfast-notify`.

Each of those domains has Google's MX record (`smtp.google.com`, or the five `aspmx` ones on mmmunch.com),
`v=spf1 include:_spf.google.com ~all`, and a DKIM key at `google._domainkey` (Admin → Apps → Google Workspace → Gmail →
Authenticate email shows it, and must say "Authenticating email with DKIM"). The Resend records (`send.`, `rsend.`,
`resend._domainkey`) are separate names, so order emails are unaffected.

Until December 2026 mmmunch.com's mail went to Resend instead (MX `receive-euw1.forge.rmta.net`), and a
`mail-forward` function forwarded it on. That function, its Resend webhook and its full-access Resend key were
removed on 2026-12-09; it's in the git history if it's ever needed. The Supabase secrets `FORWARD_TO` and
`RESEND_INBOUND_KEY` it read are no longer used and can be deleted
(`supabase secrets unset FORWARD_TO RESEND_INBOUND_KEY --project-ref awazfdglfhmkejrctnkz`).
