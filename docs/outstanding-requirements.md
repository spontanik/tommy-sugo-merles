# Outstanding requirements

Work that has been agreed or identified but not built yet. Add new items at the bottom of the right section; when one
ships, delete it (the pull request is the record).

Started 10 December 2026, from the security review done before live payments
([pull request 113](https://github.com/spontanik/tommy-sugo-merles/pull/113)).

## Security

### 1. Two-step sign-in for the admin page

**Why:** the admin at `admin.mmmunch.com` signs in with a password only, and there is one admin account. Anyone who
gets that password can see every customer's details, change prices and switch ordering on or off.

**What's needed:**

- A screen in `admin/index.html` to enrol an authenticator app (scan a QR code, enter the 6-digit code).
- A code prompt at sign-in for an account that has enrolled.
- A server check: the admin functions (`order-admin`, `yoco-admin`, `uber-admin`, `xero-admin`, `prices`,
  `menu-check`, and the admin-only actions in `kitchen`) and the admin database policies must refuse a session that
  hasn't passed the second step. Without this, the prompt is only cosmetic.
- A way back in if the phone is lost (a second authenticator, or a reset only the database owner can do).

**Notes:** Supabase Auth supports authenticator apps on the Free plan; the work is in our page and functions. Decide
whether kitchen logins need it too (probably not: they sit on a shared tablet).

**Until then:** the admin account needs a long, unique password used nowhere else.

### 2. Tighten kitchen logins, before the first kitchen account is added

**Why:** a kitchen login can do more than the kitchen screen needs. There are no kitchen accounts yet, so nothing is
exposed today.

**What's needed:**

- Limit what a kitchen login can read to active and recent orders, without customer email and phone. Today the
  `kitchen reads orders` policy covers every order ever placed.
- Lock an order after about five wrong collection codes. Today the 4-digit code can be tried without limit (in both
  `kitchen` and `order-admin`).
- Decide whether a kitchen login should be able to switch website ordering back on. Today it can, including while it
  is deliberately held off.
- In `kitchen_user_id`, only match accounts whose email is confirmed.

### 3. Check Resend's signature in `mail-forward`, before it is deployed

**Why:** the function accepts any caller. It can't be made to send mail to someone else, but each call spends a
request on the email key. It isn't deployed today.

**What's needed:** verify the `svix-signature` header against the raw request body, and refuse anything that fails.

### 4. Smaller clean-ups from the review

- Revoke `EXECUTE` from `public` on the six newer functions in the `private` schema (`product_price`,
  `products_changed`, `menu_item_skus`, `uber_price_to_menu`, `menu_item_uber_price_changed`,
  `product_uber_price_changed`). Not reachable today, because the API doesn't expose that schema.
- Stop visitors reading `updated_by` and `mrd_markup` on `store_ordering`, and `updated_by` on `shop_ordering`.
- In the admin's events list, only render a link that starts with `http://` or `https://` (the public page already
  does).
- Remove the rest of the PayFast code: `_shared/payfast.ts`, `getPayfast`, the PayFast columns on
  `yoco_connections`, and the PayFast card in the admin's Settings. Checkout no longer uses any of it.
- Fix the two type errors `deno check` reports in `_shared/yoco-catalogue.ts` (lines 185 and 202).

## Site

### 5. Decide whether Google should list the site

Every page, on every address, is sent with `X-Robots-Tag: noindex, nofollow` (the first rule in `vercel.json`), so
search engines won't list the public sites. If that was only for the pre-launch period, limit the rule to
`admin.mmmunch.com`.

## Needs a paid plan

### 6. Leaked-password protection

Supabase can refuse passwords that have appeared in known breaches, but only on the Pro plan; the project is on Free.
Turn it on under Authentication, Sign In / Providers, Email if the plan is ever upgraded.
