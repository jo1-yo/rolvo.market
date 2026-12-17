/* Rolvo Market — integrations. Empty values = demo mode: every flow still runs, nothing leaves the browser.
   Fill these to go live (see README → "Going live"). Only publishable / public keys belong here; secrets go in the server function's env. */
const CONFIG = {
  supabaseUrl: "https://wjohvxtwjuqihhmuqily.supabase.co",          // https://<ref>.supabase.co — Auth for Google, phone (SMS) and email codes
  supabaseKey: "sb_publishable_yDSnbcBAtqkt7CT9JD2ADQ_2aOKB6xq",          // publishable (anon) key
  googleClientId: "238383868330-l5l5nav4vb6gadjb1859fb7p7f1sh9hq.apps.googleusercontent.com",       // …apps.googleusercontent.com — Google's own button + account chooser (Google Identity Services).
                            // With Supabase set too, the Google token is verified server-side; alone it's a browser-only prototype.
  emailCodes: true,         // live: show "sign in with an email code". Turn on after Supabase → Emails has {{ .Token }} and custom SMTP
  smsCodes: false,          // live: show "sign in with a phone code". Turn on after an SMS provider (Twilio Verify) is connected
  codeLength: 6,            // digits in the email / SMS code; must match Supabase → Authentication → Email / Phone → OTP length
  stripePk: "",             // pk_live_… (or pk_test_…): the one value that opens card payments. Empty = payments are closed on the live site, demo only for signed-out local demos
  paypalClientId: "",       // PayPal REST app client id (sandbox first)
  beta: false,              // true = beta testing: a project can be started, but opening its conversation shows a window saying we received it (ui.js openBetaWindow). Off since 2026-12-13: chat and wallet are open
  betaContact: "janezzz@stanford.edu",   // shown in the beta window (only while beta is true): who to email with questions
  mcpUrl: "",               // https://mcp.rolvo.market/mcp — Connect to your AI (server/mcp/worker.js). Empty = the page says "Opening soon"
  posthogKey: "phc_vKk3XmaiSEiobL6oZVq8WCGnDnjbuXVoYNyzRHpZYYRW",           // phc_… — PostHog project API key (public). Empty = no analytics: nothing is loaded or sent (analytics.js)
  posthogHost: "https://us.i.posthog.com",   // or https://eu.i.posthog.com for an EU project
  posthogReplay: false,     // true also records sessions for replay. Off for now: decide on consent first. Admin and conversations are never recorded (analytics.js, vChats)
  paymentsUrl: "https://wjohvxtwjuqihhmuqily.supabase.co/functions/v1/payments",   // https://<ref>.supabase.co/functions/v1/payments — creates PaymentIntents and PayPal orders server-side
  adminEmails: ["team@rolvo.demo", "janezhang555l@gmail.com", "kh3443@barnard.edu"],   // live, also set role = 'admin' in market_profiles (see market.sql)
  // Featured creators, by handle from creators.js. They are listed first: home film wall, Creators page (Best match)
  // and every search they match. Order here = order on the site. A creator with no film or cover image still shows nowhere.
  featured: [
    "ali", "anugrah-pratap-singh", "natalia-but", "johnny-kim", "ofri-margalit", "ouzani-mohamed-lamine",
    "tariq-bakkali", "kartikye-kashyap", "omar-soto", "stas-mareev", "jay-pirabakaran", "razwan-latif",
    "daly-hadjtaieb", "bulat-visual", "jcl-aragon", "abdul-okuev", "daniele-zanini",
    "moaz-genidy", "filip-krejci", "t-j-misny",
  ],
  supportEmail: "janezzz@stanford.edu",         // shown on the privacy and terms pages; also the support email on Google's consent screen
};
const LIVE = {
  auth: !!(CONFIG.supabaseUrl && CONFIG.supabaseKey),
  google: !!((CONFIG.supabaseUrl && CONFIG.supabaseKey) || CONFIG.googleClientId),
  stripe: !!(CONFIG.stripePk && CONFIG.paymentsUrl),
  paypal: !!(CONFIG.paypalClientId && CONFIG.paymentsUrl),
};
// Supabase's client library is only needed live; loaded here so it's ready before auth.js runs.
if (LIVE.auth) document.write('<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/dist/umd/supabase.js" integrity="sha384-BWcjm9OdFth9TbhCxZPdm+gAOUMAzQy9nmTs12ioXdCcbVnJaPMn+fMUoQCLt60R" crossorigin="anonymous"><\/script>');
