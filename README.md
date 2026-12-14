# Rolvo

A marketplace for AI filmmakers. Clients find the person who made a film they liked, pay into escrow, review watermarked cuts and release payment on approval.

- **Live:** https://rolvo.market/ · [creator site](https://rolvo.market/creator/) · [admin](https://rolvo.market/admin/) (GitHub Pages from `main`, no build step; every push to `main` deploys)
- **Addresses:** the market is the root of this repo and is served at `rolvo.market` (the `CNAME` file; domain and DNS are at Cloudflare, HTTPS enforced). Old `/market/…` links forward to the root. Every path in the code is relative, so the address lives only in DNS, the Pages custom domain and the allowed URLs in Google and Supabase.
- **Names:** the product is **Rolvo** and the repo is `rolvo.market`. It was called Promptflix first, and a few internal names were kept on purpose: the Cloudflare Worker `promptflix`, the `pfm.*` storage keys and the ledger account `"promptflix"`. Don't rename them in passing.
- **Last brought up to date:** 2026-12-13.
- **For coding agents:** read [`AGENTS.md`](AGENTS.md) first. It lists the rules and the traps.

## Status at a glance

Beta ended on 2026-12-13 (`beta: false` in `config.js`): the chat and the wallet are open. Sign-in and accounts are real and shared (Supabase). Signed in on the live site, a conversation, its order forms and both wallets live in the database, so the client and the creator see the same thing on their own devices. Money is in **demo mode** until Stripe keys are set (see [Turning on chat and real top-ups](#turning-on-chat-and-real-top-ups)). The older order flow (deposit, first cut, revisions, balance) still lives in each browser and is used only for conversations that are not in the database.

| Piece | State | What's missing (details in [What's not done](#whats-not-done)) |
| --- | --- | --- |
| Client, creator and admin sites | ✅ Live at rolvo.market | Orders, chats and favourites are per browser |
| Sign-in: Google | ✅ Live (Google's own button, token checked by Supabase) | Brand verification, so Google's screen shows the Rolvo name and logo |
| Sign-in: email codes | ✅ Live (sent from a Gmail account as "Rolvo Market") | A sender on rolvo.market (e.g. Resend) |
| Sign-in: phone codes | 🟡 Hidden live (`smsCodes: false`); demo shows the code on screen | A paid SMS provider |
| Accounts in the database | ✅ Live: `market_profiles`, `market_logins`. One email can be a client and a creator | — |
| Admin: Overview, Clients, Creators | ✅ Live, read from the database; Verify writes to it | Orders, Payments and Trust views still read the browser's own data |
| Wallet, both sides (client: Account → Wallet; creator: Wallet) | 🟡 Code done. Add funds, pay an order form, release to the creator minus the 10% fee, creator requests a withdrawal. Runs as a demo ledger until the SQL below is run and Stripe is connected | Run `market.sql` (Parts 5 and 6) in Supabase; Stripe keys; the payments function deployed; `wallet_mode` set to `test` or `live`. Parts 5 and 6 have not been run against a real Postgres |
| Chat between client and creator | 🟡 Open. In the database with Realtime when both are signed in (`chat.js`, `market.sql` Part 3): text, links, a product-link card, order forms. Clicked through with a stand-in database client, not yet with two real accounts on the live project | Run the current `market.sql`; an admin confirms each claimed creator profile (Admin → Creators) before client messages reach it; email notice for a new message |
| Payments in: card through Stripe (order amount + card fee) | 🟡 Code done, demo mode | Supabase function deployed, Stripe test keys, server-side order amounts |
| Creator wallet: balance, payout method, withdrawals (Stripe Connect) | 🟡 Demo works; live code written, never run against Stripe | Stripe account with Connect enabled, function deployed, orders in the database |
| Escrow, revisions, contract breaks | 🟡 Working in the browser ledger, for browser-only conversations | Database conversations use order forms and release instead; deliveries for them are not built |
| Match a reference (client `#/match`, "Start from a video you like") | ✅ Live. Takes a link, a file or a sentence; needs an account | Other sites' videos can't be read; category guess is rough; phone speed untested |
| Favourites and Orders pages (client) | ✅ Live | Saved in the browser only; they don't follow an account to another device |
| Creators: 418 in the data, 362 shown (those with a film or a cover image), 20 featured first | ✅ Live, all unclaimed | Outreach. "Copy invite" copies a message; Rolvo sends no email |
| Analytics (PostHog) | ✅ Live on the three sites. Session replay off | Consent banner decision before replay is turned on |
| Privacy policy and terms | ✅ Live (draft) | Legal review |
| Repo checks and tests on every PR | ✅ GitHub Actions | The tests cover the order and money rules and the payments function; no browser test |
| Connect to your AI (client `#/connect`): remote MCP server + JSON API, read-only | 🟡 Worker deployed (workers.dev) and `mcp.sql` run. The site still says "coming soon" | Custom domain `mcp.rolvo.market`, then set `mcpUrl` (see [Connect to your AI](#connect-to-your-ai)) |
| `@claude` in a PR or issue comment | 🟡 Workflow in place, skips itself | Repo secret `ANTHROPIC_API_KEY` (see [How we work](#how-we-work)). The automatic PR review was removed: with no key it showed a green tick without reading anything |
| Select showcase (`select/`) | ✅ Live | — |

**Open pull requests (2026-12-13):** this session's branch `session-1213` carries what was draft #22 (database chat, order forms, wallet) merged onto `main`, plus beta off, product links, the two-sided wallet, release and the 10% fee; #22 can be closed once it merges. #53 to #56 are small fixes to the browser order flow and are independent.

## Repo map

| Path | What it is |
| --- | --- |
| repo root (`index.html`, `*.js`, `styles.css`) | **The marketplace.** The client site, and the scripts all three sites share. |
| [`creator/`](creator/) · [`admin/`](admin/) | HTML shells for the other two sites. They load the same scripts as the client site. |
| [`market/`](market/) | Forwarding pages only, so links to the old `/market/…` addresses keep working. |
| [`privacy/`](privacy/) · [`terms/`](terms/) | Privacy policy and terms (needed for Google sign-in branding). |
| [`server/`](server/) | SQL for Supabase ([`market.sql`](server/market.sql), already run on the live project) and the payments Edge Function (Deno, not deployed). |
| [`server/mcp/`](server/mcp/) · [`wrangler.toml`](wrangler.toml) | Connect to your AI: a Cloudflare Worker (remote MCP server and JSON API over the creator list) and the SQL for personal keys and the call log. Deployed on workers.dev; not yet linked from the site. |
| [`tools/`](tools/) | Python pipeline that builds `creators.js` from research data; `filmmeta.py`, which builds `filmmeta.js` (each film's shape and cover still); and `embed.mjs`, which builds `embeds.js` (film fingerprints for Match a reference). |
| [`DESIGN.md`](DESIGN.md) | The visual system. Read it before any UI change. |
| [`select/`](select/) | Rolvo Select: a curated showcase where every film plays inside the site. Creator names hidden on purpose. |
| [`scripts/check.mjs`](scripts/check.mjs) | Repo checks, run locally and in CI. |
| [`tests/`](tests/) | `node --test`. Order and escrow rules in `store.js`; the payments function with Supabase, Stripe and PayPal stubbed. No dependencies, no network. |
| [`.github/workflows/`](.github/workflows/) | CI: `check` (required), `claude` (`@claude` mentions, needs a key). |

## Tech stack

**Front end**
- Plain HTML, CSS and JavaScript. No framework, no bundler, no npm, no build step. Files are served exactly as committed.
- Classic `<script>` tags (not ES modules), loaded in a fixed order. All files share one global scope.
- Rendering: a small `h(tag, attrs, ...children)` DOM helper in `ui.js`. Each site has a `render()` that rebuilds the main view from state.
- Routing: hash router (`#/creators`, `#/chat/:id`, …). `route()` and `go()` in `ui.js`.
- Styling: one stylesheet, [`styles.css`](styles.css). Warm off-white canvas, dark ink, frosted panes, pill buttons, no accent colour. The full system is in [`DESIGN.md`](DESIGN.md). CSS custom properties in `:root`. Mobile-first, works down to 375 px.
- Fonts: Inter (400, 500, 600) from Google Fonts. Icons: inline SVG.
- Match a reference is the one page that loads outside code: [transformers.js](https://github.com/huggingface/transformers.js) 4.3.2 from jsDelivr and the image model `Xenova/mobileclip_s0` (about 45 MB, cached by the browser) from Hugging Face, both fetched only when a visitor gives a reference. The site itself still has no npm and no build step.
- Browser APIs: `localStorage`, IndexedDB (uploaded preview files), Web Speech API (voice answers in onboarding), `crypto.subtle` (sign-in nonce).

**Data (today)**
- Accounts are in Supabase (see **Auth**). Everything else is in the browser.
- [`store.js`](store.js) is the browser data layer: a `DB` object over one JSON blob in `localStorage` (key `pfm.v3`), plus `Files` over IndexedDB (`pfm-files`) for uploaded cuts.
- Every `DB` method is meant to map onto one Supabase table or RPC later. Keep method names and record shapes stable.
- Seed data: [`seed.js`](seed.js) (taxonomy, styles, brief keywords, demo clients) and generated [`creators.js`](creators.js) and [`filmmeta.js`](filmmeta.js).

**Auth** ([`auth.js`](auth.js))
- One sheet for sign-in and sign-up: one email-or-phone field, then Google's button, and a line pointing to the other site ("Are you a filmmaker? Join as a creator"). No passwords. Live, the phone option is hidden until `smsCodes` is on.
- Google: Google Identity Services (`accounts.google.com/gsi/client`). Google renders its own button and account chooser and returns a signed ID token bound to a one-time nonce. With Supabase configured, the token is verified server-side with `supabase.auth.signInWithIdToken`.
- Email and phone: Supabase Auth OTP (`signInWithOtp`, `verifyOtp`).
- Demo mode (no keys): codes are generated and shown on screen.
- Sessions are kept per site (`merchant`, `creator`, `admin`), so one browser can play both sides of a deal. One email can hold a client account and a creator account; the public sites take any email, and the admin console only the addresses in `adminEmails`.
- `Cloud` in `auth.js` mirrors the signed-in account to `market_profiles` and logs each sign-in in `market_logins`.

**Payments** ([`pay.js`](pay.js), [`server/functions/payments/index.ts`](server/functions/payments/index.ts))
- Stripe Payment Element (cards) and PayPal JS SDK Buttons (PayPal balance only; PayPal's own card option is turned off so all cards go through Stripe).
- Server: one Supabase Edge Function (Deno, no dependencies) that creates Stripe PaymentIntents, creates and captures PayPal orders, verifies the Stripe webhook signature (HMAC SHA-256), and records payments in `market_payments`.
- Card numbers never touch Rolvo.

**Backend:** Supabase project "Rolvo" (free plan). In use today: Auth, and Postgres with row-level security for accounts, the sign-in log and Connect-to-your-AI keys. The `market_orders` and `market_payments` tables exist but nothing writes to them yet. Schema: [`server/market.sql`](server/market.sql) and [`server/mcp/mcp.sql`](server/mcp/mcp.sql). Storage and Edge Functions are not in use yet. See [How Rolvo uses Supabase](#how-rolvo-uses-supabase).

**Analytics** ([`analytics.js`](analytics.js)): PostHog (US cloud), on only when `posthogKey` is set. Pageviews are sent by hand with a `route` (the hash path, never its query, so search words stay in the browser). A visitor is anonymous until sign-in, then events carry the account id, never the name or email. Session replay is off (`posthogReplay`); if turned on it never runs on admin and masks all page text.

**Media**
- Creator films are embedded from where the creator posted them: YouTube (`youtube-nocookie.com`), Vimeo, or MP4 files from X (`video.twimg.com`).
- Covers: for YouTube an HD frame from the film, chosen by `tools/filmmeta.py`; Vimeo's still at 1280 px; otherwise the creator's site image. Films show at their own shape (`filmmeta.js`), so portrait films are tall and nothing is cropped.
- X's video CDN refuses requests with a cross-site referrer, so every page sets `<meta name="referrer" content="no-referrer">`. YouTube and Vimeo iframes set their own policy.

**Data pipeline** ([`tools/`](tools/)): Python 3 standard library plus `curl` and macOS `sips`. YouTube IDs are checked with oEmbed; X posts come from the public fxtwitter API.

**Pinned third-party scripts**

| Script | Version | Loaded by |
| --- | --- | --- |
| `@supabase/supabase-js` (UMD, jsDelivr) | 2.117.3 | `config.js` (only when Supabase keys are set) |
| Google Identity Services | Google-hosted, unversioned | `auth.js`, when a Google client ID is set |
| `posthog-js` (PostHog's install snippet) | 1.455.2 | `analytics.js`, when `posthogKey` is set |
| Stripe.js | v3 | `pay.js`, live mode only |
| PayPal JS SDK | PayPal-hosted, unversioned | `pay.js`, live mode only |

**Hosting and CI:** GitHub Pages (`.nojekyll`, custom domain `rolvo.market` from this repo's `CNAME` file). The Connect-to-your-AI Worker is on Cloudflare and builds from this repo on every push; Cloudflare adds a "Workers Builds" check to each PR, which is not required to merge. GitHub Actions runs [`scripts/check.mjs`](scripts/check.mjs) and the tests on every pull request.

## How the market works

**Three sites, one data layer**

| Site | Path | Who it's for | Script |
| --- | --- | --- | --- |
| Client | `/` | Startups, brands, agencies and studios hiring AI filmmakers | `merchant.js` (`APP = "merchant"`) |
| Creator | `/creator/` | Filmmakers: claim a crawled profile or apply, then work orders from an inbox | `creator.js` (`APP = "creator"`) |
| Admin | `/admin/` | The Rolvo team: money, verification, discovery, disputes | `admin.js` (`APP = "admin"`) |

Script load order on every site: `seed.js` → `creators.js` → `filmmeta.js` → `config.js` → `analytics.js` → `store.js` → `ui.js` → `auth.js` → `pay.js` → `chat.js` → `voice.js` → (`connect.js` on the client site) → the site script. The site script defines `APP` and calls `bootShared()`.

**Order lifecycle** (`o.status` in `store.js`)

```
negotiating ──accept terms (both)──▶ agreed ──pay deposit──▶ in_production ──first cut──▶ trial_review
                                                                                         │
                         pass: deposit released to creator ◀─────────────────────────────┤
                         fail: deposit refunded, order cancelled ◀───────────────────────┘
revising ──revision (up to the agreed count)──▶ revising ──approve final──▶ final_due ──pay balance──▶ completed
Either side can end early at any stage: cancelled (counts toward the 10-per-30-days break limit).
```

Escrow per order (browser order flow): `escrow.deposit` is `none | held | released | refunded`; `escrow.balance` is `none | released`. Rolvo keeps 10% (`FEES.commission`) of every release; whoever pays by card pays the card fee on top (`FEES.card`); creators withdraw from $25 (`FEES.minPayout`). All money rules are the `FEES` object at the top of `store.js`; the database mirrors the fee in `market_settings.fee_pct`. Each payment is recorded with method (`card` / `paypal`), processor reference and `live` / `demo` mode.

**What a client does**

1. **Browse without an account.** A first visit opens two picture questions (what are you making, which film is closest). Home is a wall of films at their own shapes under the tags Discover and For you; featured creators come first. **Creators** lists everyone with a film or a cover. Every film plays in the site.
2. **Sign in or sign up in one step** with Google or an email code.
3. **Onboard in 5 steps:** who you are and your work email, category, product, picks between example films, then budget and timing. Form steps can be answered by voice. A work email on the company's own domain verifies instantly; everyone else goes to admin review.
4. **Save** films and creators to **Favourites**; follow projects in **Orders** (In progress / Finished).
5. **Start a project** from a creator's profile: a name, an optional **product link** (what the film is for) and the job. It opens a chat with the creator.
6. **Talk and agree in the chat.** Messages go back and forth; web addresses are clickable; the + opens tools: **Order form** (what is made, kind, price, pay with), **Product link** (a card with the address and a note), **Wallet**, Details. If the creator hasn't joined, the chat says the message is saved and not delivered yet.
7. **Pay an accepted order form from the wallet** (add funds by card first). Rolvo holds the money. One conversation can carry several forms, e.g. a flat fee now and a bonus later.
8. **Release** the payment when the work is right: the creator's wallet gets the price minus the 10% platform fee.
9. Browser-only conversations (demo mode, or signed out of the database) still use the older flow: deposit, watermarked first cut, revisions, balance, clean master, reviews.

**Match a reference** (`#/match`, the "Start from a video you like" bar on the home page; needs an account). The client gives a video they like and gets films that look like it.

- **What can be read:** a file from their computer (six frames across its length), a YouTube link (the cover and three mid-film stills), or a direct `.mp4` / `.webm` / `.mov` link. Instagram, TikTok, Vimeo and most other sites don't let a browser read their video; there the client picks the kind and look by hand and films are ranked on those two tags.
- **How it ranks:** the frames go through a small CLIP image model in the visitor's browser and become one fingerprint. [`embeds.js`](embeds.js) holds the same fingerprint for every film in the library. Films are ordered by how close the two are, two per creator at most. Nothing is uploaded.
- **"We read it as":** kind and look are voted by the ten closest films and shown as chips the client can change; changing them nudges the order slightly. The guess leans toward Business & Brand because most of the library is.
- **Then:** opening a matched film and starting a project puts the reference link and tags into the brief.
- **Keep it in step:** run `tools/embed.mjs` after `creators.js` changes (see the comment at the top of that file). A film with no fingerprint is ranked last. The model must stay `fp32` on both sides; its 8-bit version gives unusable vectors.

**What a creator does:** claims a profile built from their public work, or signs up and applies in 4 steps (who you are and tools, what you make, links to work, pricing); accepts or counters terms; delivers cuts; tracks payouts.

- Work links are optional at sign-up and can be added later from Profile. A creator with no film is not listed in the market until one is added.
- Pricing is a starting level (Free, Under $1k, $1k to $3k, $3k to $8k, $8k and up) with sample films beside each, plus an exact number that may be 0. The samples come from category estimates, not prices anyone quoted.
- **Typical delivery time** runs from Same day to A month or more. It means paid deposit to first cut, not how fast they reply.
- **Work** (`#/work`) lets creators and applicants browse other creators' films by category. Until a creator sets rates, the site shows a category estimate marked `~`, never a made-up quote.

**Admin views:** Overview (money, funnel, sign-ins and payments by method, needs attention, activity) · Orders · Payments · Clients (one-click Verify / Revoke) · Creators (profile, the creator's own site, Copy invite) · Discovery · Trust (early endings, failed pre-reviews, break limits) · Integrations (which pieces are live or demo). Live, Overview, Clients and Creators read real accounts from the database (`Live` in `admin.js`) and Verify writes through the `market_set_verified` function; the other views still show the browser's own data.

**Creators on the site:** `creators.js` holds 418 real people: about 120 from the team's research list and 300 from the outreach list. 362 are shown, those with a film (259) or at least a cover image from their own site (103); the rest stay hidden until a work link is added. Films and covers come from their own YouTube and Vimeo uploads (IDs checked with oEmbed), their X posts or their portfolio pages; the outreach list's were scraped and not reviewed one by one. None has claimed a profile yet, and prices are labelled estimates. `featured` in `config.js` (20 handles) decides who is listed first. Rebuild with [`tools/README.md`](tools/README.md), then re-run `tools/filmmeta.py` and `tools/embed.mjs`.

## Run it locally

```bash
cd rolvo.market
python3 -m http.server 8131
# http://localhost:8131/          client
# http://localhost:8131/creator/  creator
# http://localhost:8131/admin/    admin
# Use port 8131: Google sign-in only works on the origins registered in Google Cloud.
node scripts/check.mjs                   # repo checks (Node 22+)
node --test                              # tests/ (order and money rules, payments function)
```

`python3 -m http.server` lets the browser cache scripts. After editing, hard-reload (Cmd+Shift+R) or you may test old code.

**Reset demo** (bottom corner) wipes the browser's data.

### Demo accounts

Demo mode means `supabaseUrl` / `supabaseKey` are empty in `config.js`. The committed file has them set, so a local copy signs in against the live project; blank the two values locally (don't commit that) to use the accounts below. In demo mode no email or SMS is sent: the 6-digit code appears on screen.

| Sign in as | How | What you'll see |
| --- | --- | --- |
| New client | Any email, phone number, or Google | Account created, then the 5-step onboarding |
| `dev@northstar.app` | Email code | Verified client, straight to projects |
| `mia@lumen.coffee` | Email code | Client who still has onboarding to do |
| A real creator | Creator site → **Claim profile** → search a name → any login | Their crawled profile becomes an account with an inbox |
| `team@rolvo.demo` | Admin site, email code or Google | The admin backend. Other addresses are refused |

Live (Supabase keys set in `config.js`, as on rolvo.market) there are no demo accounts and no on-screen codes: codes arrive by email. Admin opens only for an address in `adminEmails`, and any other address is refused before a code is sent.

## Configuration

All switches live in [`config.js`](config.js). Empty values keep that piece in demo mode, independently of the others. **Only public or publishable values go in this file; it is served to every visitor.** Secrets go in Supabase function env (`supabase secrets set`) or in the Supabase / Google dashboards.

| Key | Value | Turns on |
| --- | --- | --- |
| `supabaseUrl`, `supabaseKey` | `https://<ref>.supabase.co`, publishable key | Real email/SMS codes; server-verified Google sign-in |
| `googleClientId` | `….apps.googleusercontent.com` | Google's own sign-in button |
| `stripePk` | `pk_test_…` / `pk_live_…` | Card payments (also needs `paymentsUrl`) |
| `paypalClientId` | PayPal REST app client ID | PayPal payments (also needs `paymentsUrl`) |
| `paymentsUrl` | `https://<ref>.supabase.co/functions/v1/payments` | The payments function |
| `emailCodes`, `smsCodes` | `true` / `false` | Live only: show the email-code / phone-code option in the sign-in sheet |
| `codeLength` | number | Digits in a code; must equal Supabase's OTP length |
| `beta` | `true` / `false` | `false` since 2026-12-13. `true` blurs the chat and the creator wallet under a window that says the project was received |
| `betaContact` | email | Shown in that window while `beta` is `true` |
| `mcpUrl` | `https://mcp.rolvo.market/mcp` | The Connect to your AI page and its links; empty = "coming soon" |
| `posthogKey`, `posthogHost` | `phc_…`, PostHog host | Analytics. Empty key = nothing is loaded or sent |
| `posthogReplay` | `true` / `false` | Session replay. Leave off until consent is decided |
| `featured` | list of creator handles | Who is listed first, in this order |
| `adminEmails` | list | Who may try to open admin. The data admin sees is guarded in the database by `role = 'admin'` |
| `supportEmail` | email | Contact shown on privacy and terms |

## Going live

Every integration is optional and independent. Fill [`config.js`](config.js) one piece at a time; anything left empty stays in demo mode.

**Google sign-in** (done for rolvo.market; kept as a record and for a new environment)

Sign-in uses Google's own "Continue with Google" button. Clicking it opens Google's account chooser on accounts.google.com, which returns an ID token signed by Google.

1. Google Cloud Console → **Google Auth Platform** → Clients → Create client → **Web application**.
2. Authorized JavaScript origins: `http://localhost`, `http://localhost:8131` and `https://rolvo.market` and `https://www.rolvo.market`. No redirect URI is needed. Copy the client ID (the secret is only for Supabase, step 5).
3. Paste the client ID into `googleClientId`. The button now works, but the token is only checked in the browser. That's fine for a prototype; it isn't proof of identity for orders or money.
4. **Audience:** while the app is in Testing, only listed test users can sign in. Click **Publish app** to open it to everyone. It only asks for name, email and picture (non-sensitive scopes), so Google doesn't need to review it.
5. **Branding:** set the home page `https://rolvo.market/`, privacy policy `https://rolvo.market/privacy/`, terms `https://rolvo.market/terms/`, and authorized domain `rolvo.market` (verify it in Google Search Console). Brand verification then shows the Rolvo name and logo on Google's screen.
6. **Server-checked sessions:** with `supabaseUrl` and `supabaseKey` also set, each Google token goes to Supabase (`signInWithIdToken`), which checks Google's signature, our client ID and a one-time nonce before opening a session. In Supabase → Authentication → Sign In / Providers → Google, enable it and paste the same client ID and its secret. Google's screen then names rolvo.market, not supabase.co.

Google sign-in is free and doesn't use Google Cloud credits or need billing.

**Email and phone codes (Supabase Auth)**

1. Create a Supabase project. Set `supabaseUrl` and `supabaseKey` (the publishable key). Free projects pause after a week without traffic; use a paid plan once real users depend on it.
2. Email (live now):
   - **SMTP** (Authentication → Emails → SMTP Settings): the built-in sender only reaches your own team at 2 emails an hour, so custom SMTP is required. Today it's Gmail: host `smtp.gmail.com`, port 465, username and sender = the Gmail address, password = a Gmail app password (myaccount.google.com/apppasswords, needs 2-Step Verification), sender name `Rolvo Market`. Gmail allows about 500 emails a day. Supabase then caps auth email at 30 an hour; raise it in Authentication → Rate Limits.
   - **Templates** (Authentication → Emails → Templates): new users get **Confirm sign up**, returning users get **Magic link**. Both show the code with `{{ .Token }}`; no link needed.
   - **Code length**: Authentication → Sign In / Providers → Email → Email OTP Length is set to 6. It must equal `codeLength` in `config.js`; new projects may default to 8.
   - Supabase allows one code per address every 60 seconds, so the sheet's Resend button waits 60 seconds when live.
3. Phone: enable the Phone provider and connect an SMS provider (Twilio, MessageBird or Vonage).
   Live, each option stays hidden until `emailCodes` / `smsCodes` is `true` in `config.js`. Today email is on and phone is off.
4. Add `https://rolvo.market/` to Authentication → URL Configuration → Redirect URLs.

**Accounts in the database**

Run [`server/market.sql`](server/market.sql) once in the Supabase SQL editor. From then on:

- Every sign-up gets a row in `market_profiles` (email, phone, name, avatar, sign-in methods, role, company, onboarding answers, verified flag). Every sign-in adds a row to `market_logins`.
- After Supabase Auth succeeds the site calls the `market_enter` function (`Cloud` in [`auth.js`](auth.js)). The database marks the account as a client, a creator or both (`is_client`, `is_creator`; creator answers go in the `creator_*` columns), and never grants admin.
- Onboarding answers and profile edits are pushed to the signed-in account's row. People can only edit their own descriptive fields; role, verification, email and phone change only through the SQL functions.
- Make yourself an admin by hand after your first sign-in: `update market_profiles set role = 'admin' where email = 'you@example.com';` and add the same address to `adminEmails` in config.js.
- If the SQL hasn't been run, sign-in still works and a console warning says accounts aren't being stored.

Favourites, the older order flow and creator approval are still browser-only (see below). Re-run `market.sql` after it changes; it is written to be run again safely.

**Chats (Supabase tables + Realtime)**

`market.sql` Part 3 adds `market_chats` (one per project) and `market_messages`. Signed in on the live site, starting a project creates the chat in the database and both sides read the same rows; `chat.js` listens through Realtime, with a slow poll behind it.

- Nobody writes the tables directly. Opening a chat, sending and marking read go through SQL functions that check the caller; row-level security lets only the two sides and admins read.
- A chat with a creator who has no account is stored with no creator attached. The client sees "Saved · not delivered yet"; nothing claims an invite was sent.
- Claiming a crawled profile (`r_…`) proves nothing, so its chats reach an account only after an admin presses **Confirm** in Admin → Creators → Creator accounts (`market_confirm_creator`). A creator who applied on the site (`c_…`) is linked without that step.
- A product link is ordinary message text in a fixed shape (`Product link`, the address, an optional note), drawn as a card; the link given when the project starts is kept in the chat's `meta`. Only `http(s)` addresses become links, and they open in a new tab.
- If Part 3 hasn't been run, or in demo mode, conversations stay in the browser as before, and live they carry a line saying the other side can't see them.

### Turning on chat and real top-ups

In this order. Steps 1 and 2 make the chat real; 3 to 7 make the money real.

1. Supabase → SQL editor: run the whole of [`server/market.sql`](server/market.sql) again (safe to repeat). It adds order forms, the wallet ledger, release, the fee and withdrawal requests.
2. For each creator who signs up and claims a listed profile: Admin → Creators → Creator accounts → **Confirm**. Until then a client's messages to that profile are stored and not delivered.
3. Stripe (the company account): copy the publishable key into `stripePk` in `config.js`, and set `paymentsUrl` to `https://<ref>.supabase.co/functions/v1/payments`.
4. Deploy the function and give it the secret key (never in the repo):
   ```bash
   supabase functions deploy payments --no-verify-jwt
   supabase secrets set STRIPE_SECRET_KEY=sk_... STRIPE_WEBHOOK_SECRET=whsec_... ALLOWED_ORIGIN=https://rolvo.market
   ```
5. Stripe → Developers → Webhooks: send `payment_intent.succeeded` to the same URL; its signing secret is `STRIPE_WEBHOOK_SECRET`.
6. Say what kind of money the wallet holds: `update market_settings set value = 'test' where key = 'wallet_mode';` with test keys. Add funds with card `4242 4242 4242 4242` and check the balance moves.
7. Real money: live keys in steps 3 to 5, `supabase secrets set WALLET_LIVE=true`, and `wallet_mode` = `live`. Only wallet top-ups run with live keys: the amount credited is what Stripe's webhook says was collected, never a number from the browser. Paying an order by card directly still refuses live keys.

Withdrawals are requests for now: the creator's balance drops at once and the team sends the money by hand. Stripe Connect payouts (below) are written and have never been run.


**Payments and payouts (Stripe + Stripe Connect)**

How the money moves:

1. The client pays the deposit or balance **plus the card processing fee** (2.9% + $0.30, grossed up so the order amount arrives whole). It lands in the platform's Stripe balance, tagged with the order id. That balance is the escrow.
2. A release (first cut passed, final approved) is a Stripe **Transfer** to the creator's connected account, minus the 10% platform fee.
3. Each creator has a Stripe Connect **Express** account. Stripe's hosted page collects their identity and bank account or debit card. Their payout schedule is manual, so the money waits in their Stripe balance until they press Withdraw in the Wallet. Standard payouts are free to the creator; instant payouts cost them 1%.

**The fee, and why Rolvo doesn't lose money on it.** Rolvo's only income is the platform fee: 10% of every payment released to a creator. Clients pay no subscription and no platform fee. The sums, to check against [stripe.com/pricing](https://stripe.com/pricing) and [stripe.com/connect/pricing](https://stripe.com/connect/pricing):

| Cost to Rolvo | Who covers it |
| --- | --- |
| Card processing, 2.9% + $0.30 per charge | The payer, on top of the amount, grossed up so the amount arrives whole (`cardFee` in `store.js`). Smallest top-up is $10 |
| Connect: $2 per creator in a month they are paid out, plus 0.25% + $0.25 per payout | The 10% fee. The smallest withdrawal is $25, and a creator who has $25 to withdraw has already left Rolvo $2.78, more than the $2.31 that payout costs (`tests/store.test.mjs` checks this) |
| International cards (+1.5%) and currency conversion (+1%) | The 10% fee, once the money is spent. Not passed on |
| A lost dispute: the amount plus $15 | Nobody yet. Only earnings can be withdrawn, never money added by card, which limits card cash-out; a reserve or a hold period comes before volume |

Change the fee in three places together: `FEES.commission` (`store.js`, what the site says), `market_settings.fee_pct` (the database, what is actually taken) and `COMMISSION_PCT` (the payments function).

PayPal checkout still exists but only appears when `paypalClientId` is set. Leave it empty: PayPal money can't be paid out through Stripe Connect.

Stripe setup, done by whoever legally owns the account (in the US an individual needs an SSN or ITIN):

- Create the account at stripe.com; test mode needs no verification. Turn on Connect and choose Express accounts.
- In Connect settings, set the instant payout fee creators pay (1%) if you want it collected by Stripe.
- Non-US creators are onboarded as cross-border "recipient" accounts. Which countries Stripe supports changes; Stripe returns an error for the rest, and those creators need another route.

Card numbers never touch Rolvo: Stripe's Payment Element and PayPal's buttons collect them. The server part is one Supabase Edge Function, [`server/functions/payments`](server/functions/payments/index.ts).

1. Run [`server/market.sql`](server/market.sql) in the Supabase SQL editor.
2. Deploy the function:
   ```bash
   supabase functions deploy payments --no-verify-jwt
   supabase secrets set STRIPE_SECRET_KEY=sk_test_... STRIPE_WEBHOOK_SECRET=whsec_... ALLOWED_ORIGIN=https://rolvo.market
   ```
3. In config.js set `stripePk` (`pk_test_...`) and `paymentsUrl` (`https://<ref>.supabase.co/functions/v1/payments`). Supabase sign-in must be live too: payouts identify the creator by their session.
4. In Stripe → Developers → Webhooks, point `payment_intent.succeeded` at the same URL.
5. Test with Stripe card `4242 4242 4242 4242`. For payouts, onboard a test creator with Stripe's test identity values and the test debit card `4000 0566 5566 5556`.

**Before real money**

- The function trusts the amount from the browser only in test/sandbox mode. It refuses `sk_live_` keys and `PAYPAL_ENV=live` until orders are written to `market_orders` and `ORDERS_IN_DB=true`, so amounts come from the server.
- The Stripe Connect code (onboarding, balance, withdraw, release) has been written but **never run against Stripe**; expect fixes on first test. `connect_release` trusts the browser and is test-mode only. Real releases need order state changes to run on the server.
- A client and a creator on two different devices can't share an order yet, because orders live in each browser. This blocks real payments more than anything else.
- The function is deployed with `--no-verify-jwt` because Stripe's webhook has no Supabase session. The payout actions check the caller's session themselves; `stripe_intent` and the PayPal actions don't know who is calling. Once orders are in the database, each of them must check that the caller is that order's client.
- More in [Security model and known gaps](#security-model-and-known-gaps).
- Accounts (sign-ups, sign-ins, onboarding answers) are stored in Supabase once it's configured. Orders, chats, deliveries and the ledger still live in the browser. Moving the rest of `store.js` onto Supabase tables is the next step; each method maps onto one table or RPC.

### Connect to your AI

Lets a client's own agent (Claude, ChatGPT, Cursor…) search creators and read profiles. [`server/mcp/worker.js`](server/mcp/worker.js) is one Cloudflare Worker with no dependencies: `POST /mcp` is a remote MCP server (Streamable HTTP) with three read-only tools, `search_creators`, `get_creator` and `list_categories`; `GET /v1/creators`, `/v1/creators/{handle}` and `/v1/categories` are the same reads as JSON. It reads `creators.js` and `config.js` from the live site, so the site's deploy is its data deploy. It never returns a creator's email or social link.

Every call needs a personal key. A signed-in client makes one on `#/connect`; only its hash is stored (`market_agent_keys`) and each tool call is logged against the account (`market_agent_calls`). Sending messages, orders and booking calls are not built: they wait for messages and orders to live in the database.

1. ✅ Supabase → SQL editor: run [`server/mcp/mcp.sql`](server/mcp/mcp.sql) (after `market.sql`). Done on the live project.
2. ✅ Cloudflare: the Worker `promptflix` is connected to this repo and builds from [`wrangler.toml`](wrangler.toml), so a merge to `main` deploys it. It answers on its workers.dev address. Its variables are public values only (site address, Supabase URL and publishable key).
3. To do: Cloudflare → Workers → `promptflix` → Settings → Domains & Routes → add the custom domain `mcp.rolvo.market`. Only that subdomain: `rolvo.market` itself must stay on GitHub Pages.
4. To do: set `mcpUrl: "https://mcp.rolvo.market/mcp"` in `config.js`. Until then the nav entry says "coming soon" and no address is shown. Not yet tested end to end with a real key.

Local test: serve the site on 8131, run the Worker's `fetch` with `SITE=http://localhost:8131` and a `DEV_KEY` (a test key accepted without Supabase; never set it in production), then `npx @modelcontextprotocol/inspector --cli http://localhost:8788/mcp/<DEV_KEY> --transport http --method tools/list`.

## How Rolvo uses Supabase

Supabase's three official Next.js examples are the reference for this backend. Rolvo is a static site, so not everything carries over. What each one teaches, what Rolvo does today, and what's left:

| Reference | What it shows | Rolvo today | Gap |
| --- | --- | --- | --- |
| [Auth starter](https://github.com/supabase/supabase/tree/master/examples/auth/nextjs-full) | Two Supabase clients: one for the browser, one for the server that reads the session from **cookies**; a proxy refreshes the session on every request; protected pages check the user on the server before rendering. | No server renders pages, so there is only the browser client (`Auth.client()` in `auth.js`). The session is kept in `localStorage`, one key per site (`pfm.sb.merchant` / `creator` / `admin`), which is why one browser can hold both sides. | Nothing the browser does is a security boundary: hiding a page or checking `adminEmails` is only presentation. Every rule has to live in Postgres or in an Edge Function. Cookie sessions only matter if the site moves to Next.js. |
| [User management](https://github.com/supabase/supabase/tree/master/examples/user-management/nextjs-user-management) | A `profiles` table keyed to `auth.users`, filled by a trigger on sign-up; row-level security so people change only their own row; avatars in Storage with their own policies. | `market_profiles`, filled by the `market_new_user` trigger. Stricter than the example: a row is readable only by its owner or an admin (the example's profiles are public), and **column grants** let the owner change descriptive fields only. Role, verification, email and phone change only inside `security definer` functions. | Storage isn't used: uploaded cuts sit in the uploader's IndexedDB. When they move, use a private bucket, one folder per order, a policy that checks the order's two parties, and signed URLs that expire. |
| [Slack clone](https://github.com/supabase/supabase/tree/master/examples/slack-clone/nextjs-slack-clone) | Channels and messages with row-level security; tables added to the `supabase_realtime` publication so inserts reach subscribed browsers; roles and permissions in tables, put into the JWT by an auth hook and checked by an `authorize()` function. | Chats are in the database with Realtime (`chat.js`, `market.sql` Part 3). Admin is one column, checked by `market_is_admin()` (a lookup on each check; fine at this size). | In Realtime, row-level security decides who hears a row, so a chat's select policy is also its privacy. If roles grow beyond admin, move them into a roles table and a JWT claim as the example does. |

Two rules follow, and new tables should keep to them:

- **Client and creator are sides of a deal, not roles.** One login can be both (`is_client`, `is_creator`). What someone may read or change comes from their relation to the row (`client_id = auth.uid()` or `creator_id = auth.uid()` on that order or chat), never from "is a creator". Only admin is a role.
- **The browser reads through row-level security and writes through functions.** A direct `update` from the browser is allowed only for columns with no consequence (the owner's own profile text). Anything that moves an order, money, verification or ownership is an RPC or the Edge Function, which checks who is calling and reads amounts from the database.

## Security model and known gaps

What is enforced today, and where:

| Rule | Enforced by |
| --- | --- |
| A visitor who isn't signed in reads nothing from the database | Row-level security on every table (no policy matches without a session); the account tables also have no grant for `anon` |
| People read only their own account and sign-in history; admins read all | Row-level security on `market_profiles`, `market_logins` |
| People can't make themselves admin or verified, or change their email | Column grants; `market_enter` never sets admin; `market_set_verified` is admin-only |
| The admin console opens only for admins | `market_enter('admin')` raises for anyone else |
| No secret key in the repo | `scripts/check.mjs` on every PR |
| Live payment keys can't be used while amounts come from the browser | The payments function refuses `sk_live_` and `PAYPAL_ENV=live` until `ORDERS_IN_DB=true` |

Known gaps, none exploitable for money today because no payment key is live. Each one has to be closed before it is:

- **`local_id` and `creator_local_id` are written by the account's owner.** They say which browser record or listed profile an account claims to be; they don't prove it. `connect_release` finds the creator to pay by `creator_local_id`, so it must stay test-only. Orders need the creator's account id (`uuid`), set by an admin-confirmed claim.
- **`market_orders` isn't ready for use.** `creator_id` is text, so no policy can let a creator read their own orders; `status` accepts any text; `market_payments.order_id` doesn't reference an order.
- **`stripe_intent`, `paypal_create` and `paypal_capture` don't identify the caller** (see [Before real money](#going-live)). `connect_release` accepts any signed-in account and an amount from the browser.
- **One `verified` flag serves both sides** of an account. Verifying a company as a client also marks the same login verified as a creator.
- **Recorded amounts differ by method:** a Stripe payment is recorded as the order amount, a PayPal one as the amount charged (order amount plus fee).
- **The local store and the database can disagree.** The browser's copy is the working copy and is pushed to `market_profiles` after each change; the database copy only fills gaps on sign-in.

## What's not done

In rough priority order. Each item says where the work goes.

**1. A real backend (blocks almost everything else)**
- [x] Supabase project ("Rolvo"), accounts and the sign-in log in the database, admin reading them.
- [ ] Paid Supabase plan once real users depend on it; free projects pause after a week idle.
- [ ] Keep the SQL as numbered migration files (Supabase CLI) instead of one file run by hand, so the repo and the live database can't drift apart unnoticed.
- [ ] Move the rest of `store.js` from `localStorage` to Supabase tables with row-level security: orders, messages, deliveries, payments, ledger, reviews, breaks, favourites, creator claims. Keep the `DB` method names; swap their bodies for queries/RPCs. Today **each browser has its own data**, so a creator never sees the project a client started. Conversations, order forms and wallets are in the database since 2026-12-13; the older order flow is not.
- [x] Chat back on (`beta: false`, 2026-12-13).
- [ ] Move uploaded cuts from IndexedDB to Supabase Storage (or Mux / Cloudflare Stream) with signed, expiring URLs.
- [x] Chats in Supabase with Realtime (`chat.js`, `market.sql` Part 3), order forms in the chat (Part 4), links and product-link cards. Left: a run with two real accounts on the live project; deliveries for database chats; an admin view of chats waiting on creators who haven't joined; email notice for a new message.
- [x] Wallet for both sides, release with the 10% platform fee, withdrawal requests (`market.sql` Parts 5 and 6, `Wallet` in `pay.js`). Left: run the SQL on the live project; Stripe keys and the deployed function for real top-ups; an admin list of withdrawal requests (today: `select * from market_wallet_ledger where kind = 'payout'`) and sending them (by hand, then Stripe Connect); refunds of a paid form that is never delivered (by hand: an `adjust` row); legal review of holding customer balances before large volume.
- [ ] Admin Orders, Payments and Trust views from the database. (Accounts already are: the database only returns other people's rows to `role = 'admin'`, so editing `adminEmails` in the browser shows nothing real.)

**1b. Matching and the creator side of the market**
- [ ] Client briefs that creators can see and answer. Needs a `briefs` table first (data is per browser today), a weekly cap on outreach, and new copy for the creator landing page, which says clients don't post jobs.
- [ ] Better reading of a reference: a server function that sends frames to a vision model and returns kind, look and a one-line description. Today's in-browser model only compares how frames look.
- [ ] Read references from Instagram, TikTok and Vimeo (needs a server to fetch a still).
- [ ] Test Match a reference on phones; the first use downloads about 45 MB.

**2. Sign-in**
- [x] Google sign-in and email codes live on rolvo.market.
- [ ] Google Cloud: verify `rolvo.market` in Search Console and submit brand verification, so Google's screen shows the Rolvo name and logo.
- [ ] Supabase Auth: a paid SMS provider (Twilio or similar), then `smsCodes: true`.
- [ ] Move email codes off Gmail to a sender on rolvo.market (e.g. Resend, `noreply@rolvo.market`). Gmail allows about 500 a day.

**3. Payments**
- [ ] Deploy `server/functions/payments`, set Stripe and PayPal **test** keys, add the Stripe webhook, run a full test order.
- [ ] Compute amounts on the server from `market_orders` (`ORDERS_IN_DB=true`). Until then the function refuses live keys.
- [ ] Real refunds through Stripe / PayPal (today a refund is a ledger entry).
- [ ] Creator payouts: first test run of the Stripe Connect flow in test mode; server-side releases; refunds through Stripe (today a refund is only a ledger entry); a route for creators in countries Stripe can't pay; tax forms.
- [ ] Receipts and invoices; sales tax / VAT.
- [ ] Type-check the Deno function in CI (`deno check`). It's parsed and its behaviour is tested with stubs (`tests/payments.test.mjs`), but its types aren't checked.

**4. Trust and content protection**
- [ ] Server-side watermarking of preview cuts. The current watermark and blur are browser overlays: they discourage casual copying but don't stop a screen recording or a direct file URL.
- [ ] Clean master delivered only after the balance is captured, through a signed URL.
- [ ] Dispute flow (today: end the contract early, and admin can see the chat).
- [ ] Stronger client verification than "work email matches website domain".

**5. Creators and growth**
- [ ] Get listed creators to claim their profiles. Outreach is done by hand outside the site: admin's "Copy invite" copies a message, and no email is sent by Rolvo.
- [ ] Review the 300 outreach-list profiles; their films and covers were scraped and not checked one by one. 56 creators have no film or cover and are hidden.
- [ ] Take-down path for creators who don't want a listing (the privacy page promises it by email).
- [ ] Re-host or refresh covers: they hotlink YouTube and X, and links can break.
- [ ] Email / push notifications for new messages, terms, deliveries and payments.

**6. Product**
- [ ] Brief reader and matching use a keyword list (`LEXICON` in `seed.js`, `DB.readBrief` / `DB.match`). Replace with an LLM.
- [ ] Voice onboarding asks scripted questions through the Web Speech API (Chrome / Safari only). Replace with a real voice agent.
- [x] Analytics (PostHog).
- [ ] Error reporting. A consent banner, if session replay or EU traffic calls for one.
- [ ] Favourites in the database so they follow an account.
- [x] Own domain: `rolvo.market`, registered at Cloudflare. DNS points to GitHub Pages and the `CNAME` file is in this repo. The origin also has to be listed in Google Cloud and Supabase.
- [ ] Legal review of privacy and terms. They're a first draft.

## Client call notes (2026-12-13)

A call with a startup client who already buys UGC videos through a creator platform and wants the same for AI video. What they asked for is the plan of record for the next weeks.

**How they want to pay**
- A **flat fee per video** plus **performance pay by views**: one amount at 10,000 views, another at 100,000, another at 1,000,000. On UGC platforms the flat fee is small ($10 to $15 a video) and the performance pay can be large ($1,000 to $2,000 at a million views).
- "I would be willing to pay a lot of money if something works." What they want first is room to experiment cheaply across many creators.

**How Rolvo earns**
- Either a monthly subscription from the client, or a cut of what creators are paid: 10% to 20% is what UGC platforms take. Decision for now: **no subscription, 10% of every payment released to a creator** (see [the fee](#going-live)).

**How the work runs**
- The client writes one requirements document: what kind of video they want. Creators who understand it and want it start working.
- The client works with **10 to 20 creators at a time**, not one. The model they used is SideShift: it feels like Slack, the client sees creator profiles and talks to all of their creators in one place.
- On UGC platforms each creator posts from their own account, so the video looks like it came from a user. AI video can start the same way: the creator posts it.
- With about 30 creators ready, they expect more startups and merchants to try it: the model already works for UGC.

**Agreed next steps**
- [x] Platform usable: chat open, product links, wallet, order forms, release with the fee (this session; needs the steps in [Turning on chat and real top-ups](#turning-on-chat-and-real-top-ups) on the live project).
- [ ] Connect Stripe.
- [ ] Onboard the creators who replied to outreach first, and tell every creator contacted that the conversation now happens on Rolvo. Then onboard the client and message them when it works.

**What the product does not do yet for this model**
- [ ] One brief sent to many creators at once, and one place for the client to talk to all of them (today: one chat per creator).
- [ ] Performance pay tied to views: a rule on the order form (views → amount), a way to read or confirm view counts, and the payment made when a tier is reached. Today a bonus is a second order form sent by hand.
- [ ] Posting: who posts, from which account, and how the client checks it went up.
- [ ] A subscription, if the cut alone turns out too small on $10 to $15 videos: 10% of $15 is $1.50, so small flat fees only pay off through volume and the performance tiers.


## How we work

These are the team's rules, for people and for coding agents alike. [`AGENTS.md`](AGENTS.md) carries the same rules in short form; if you change one, change both.

**1. One work session, one branch, one pull request.**
- Start from the latest `main`, every time: `git fetch origin && git switch -c <branch> origin/main`. Push the branch to this repo, not to a fork.
- Everything asked for in that session goes onto that branch as further commits. Do not open a pull request per small change: several branches that each touch `styles.css` conflict with each other and each waits for its own checks.
- Look at the work in the local preview (`python3 -m http.server 8131`). The live site does not change until the merge.
- Open one pull request when the session's work is done, and merge it when the owner says to ship. Merging deploys at once.
- Exception: a change to payments, sign-in or the database SQL gets a pull request of its own and a careful read before it merges. A mistake there loses money or leaks data.

**2. What `main` requires.** Changes go in through a pull request; the **check** workflow must pass; the branch must be up to date with `main` (press **Update branch** on the pull request, or rebase, if `main` has moved). No approval is required: with two people, every merge was bypassing it. Never push to `main` directly.

**3. No check that only looks like one.** A workflow that cannot do its job is removed, not left to pass. The automatic Claude review was removed for this reason: without a key it reported success on every pull request without reading it. Bring it back only together with a key.

**What runs on a pull request**

| Workflow | What it does | Needs |
| --- | --- | --- |
| [`check`](.github/workflows/check.yml) | `node --test` (the tests in `tests/`) and `node scripts/check.mjs`: every page's scripts compile **together** (catches a duplicate top-level name across files, which silently breaks the page); the Deno function parses; no secret keys (Stripe, Google client secret, Supabase secret / service role, private keys); no `.DS_Store` or absolute local paths. **Required to merge.** | Nothing |
| [`claude`](.github/workflows/claude.yml) | Mention `@claude` in a PR or issue comment to ask a question or request a change. Claude works on the PR branch (never `main`) and runs the checks before committing. Only the owner and collaborators can trigger it. | Repo secret `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` (Settings → Secrets and variables → Actions). Without one it skips itself |

Cloudflare also adds a "Workers Builds" result to each pull request (the Connect-to-your-AI Worker). It is not required.

**Before opening a pull request**
- Run `node scripts/check.mjs` and `node --test`. If you change a money rule, an order state or the payments function, add or change a test in the same pull request.
- For UI changes, run the site locally and click through the flow you touched at desktop and phone width (the checks don't open a browser). Say in the pull request what you tested and what you did not.
- To join, ask the repo owner to add you under Settings → Collaborators.

## Code map

| File | Role |
| --- | --- |
| `config.js` | Keys and live/demo switches |
| `analytics.js` | PostHog: `track()`, hand-sent pageviews, identify on sign-in |
| `store.js` | Data layer: identities, orders, escrow state machine, ledger, payments, invites |
| `auth.js` | Google / email / phone sign-in: Google's own button (ID token, verified by Supabase when set), Supabase codes, or demo |
| `pay.js` | Checkout sheet: Stripe Payment Element or PayPal Buttons, or demo. `Wallet`: both sides' balance, Add funds, withdrawal requests |
| `chat.js` | Conversations in the database: Realtime, order forms, pay and release |
| `chat.js` | Chats in the database: sync, send, Realtime, read receipts; falls back to the browser when the tables aren't there |
| `ui.js` | Shared UI: `h()`, router, header and footer, sheets, covers, video player, chat and order card, watermarked preview |
| `merchant.js` · `creator.js` · `admin.js` | The three sites. `merchant.js` also holds Favourites, Orders and the questions window; `admin.js` holds `Live`, the database reads |
| `connect.js` | Connect to your AI: the `#/connect` page and the home entry (client site only) |
| `voice.js` | "Talk it through" voice answers for onboarding (Web Speech API) |
| `seed.js` · `creators.js` | Taxonomy, styles and demo clients · generated creator data (don't edit by hand) |
| `filmmeta.js` | Generated: each film's shape and cover still (don't edit by hand) |
| `embeds.js` | Generated image fingerprints of every film, loaded only by Match a reference (don't edit by hand) |
| `privacy/` · `terms/` | Legal pages (contact from `supportEmail`) |
| `server/` | Payments Edge Function and SQL |
| `tools/` | Pipeline that rebuilds `creators.js`; `embed.mjs` rebuilds `embeds.js` |
| `scripts/check.mjs` | Repo checks |
| `tests/` | `helpers.mjs` loads the site scripts or the payments function into a fresh context with stubs; `store.test.mjs`, `payments.test.mjs` |

