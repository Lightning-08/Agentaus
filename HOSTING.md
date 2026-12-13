# Hosting the Agentaus app — no-backend options (first-time hoster guide)

Written 2026-11-26. This file stays in the package as the reference for how and
where to publish the browser-native build.

## Why this app needs no backend server

Agentaus is plain HTML, CSS and JavaScript. It talks to its model provider
(AgentAUS) directly from the browser, and the browser-native build keeps all your
data — chats, templates, pages, files — in the browser's own storage
(IndexedDB/localStorage), not on any server.

"Static hosting" is all that's needed: a host that stores your files and serves
them over HTTPS with no application code running on their side. There is nothing
to install, patch, back up or monitor on the server. If the host vanishes
tomorrow, you lose nothing but the ability to *download* the page — your data is
in the browser, your source is in Git.

One consequence worth knowing: hosting bandwidth limits never touch your stored
files. The app bundle is ~5.3 MB per page load; even a modest host serves tens of
thousands of loads a month before breathing hard.

---

## The options compared (free tiers, as of Nov 2026)

| | **GitHub Pages** | **Cloudflare Pages** | **Netlify Free** |
|---|---|---|---|
| **What you get** | Static sites from a Git repo | Static sites + optional edge functions | Static sites + serverless functions |
| **Site size cap** | 1 GB published site; source repo recommended ≤1 GB | None published | None published |
| **Bandwidth** | Soft 100 GB/month (not metered; GitHub may throttle if hugely exceeded) | Unlimited for static assets | Credit-based: bandwidth costs 20 credits/GB → ~15 GB/month if spent on nothing else |
| **Builds** | Auto-build on push; 10 builds/hour soft limit; 10-min deploy timeout | 500 builds/month free, 1 concurrent, 20-min timeout | 300 credits/month total; each deploy costs 15 credits (~20 deploys) |
| **Site can be paused/taken down?** | Effectively not (usage-based Guidelines for non-commercial use) | No free-tier pause mechanism for static | **Yes.** Run out of 300 credits → *all* your projects paused account-wide ("Site not available"); free tier can't buy credits; Netlify may also change/remove the free tier at any time per its agreement |
| **Custom domain** | Yes, free | Yes (100/project) | Yes |
| **Repo must be public?** | Yes on free GitHub | No (private repos fine) | No |
| **Best for** | You already use it — zero setup | Moving off GitHub; unlimited bandwidth | Quick drag-and-drop deploys, paid later |

Sources checked 2026-11-26: GitHub Pages limits docs and repository-limits docs;
Cloudflare Pages limits and Pages-Functions/Workers pricing docs; Netlify pricing,
credit-billing and free-tier agreement docs.

---

## Recommendation: stay on GitHub Pages

You already publish at `https://oly-ai08.github.io/Agentaus_fork/` and it works.
Nothing about the browser-native build changes that. The only limits you ever need
to remember:

- **Published site ≤ 1 GB total** — your whole app is ~5.3 MB. Fine.
- **100 GB/month bandwidth, soft** — even 5,000 full page loads ≈ 26 GB.
  Fine. (Files you add in the app don't count — they live in the browser.)
- **No single file over 100 MiB in the repo** (50 MiB warns). Keep app.js under
  that (it's 5.2 MB today).
- **Free GitHub requires a public repo** — that's why the live page works with
  no billing on your account. Don't put secrets (API keys) in the repo; the app
  keeps your key in browser memory, not in the code, and so should you.

If you ever want to move: Cloudflare Pages is the closest "set and forget"
alternative (unlimited bandwidth, private repo). Avoid Netlify's free tier for a
page you care about — the credit model can pause the whole site account-wide when
the monthly 300 credits run out, and you can't buy more on free.

---

## Updating the live page (60-second checklist)

Your live files at `oly-ai08.github.io/Agentaus_fork` were byte-identical to this
package's `Agentaus.html` / `app.js` / `styles.css` before the browser-native
build (verified by SHA-256 on 2026-11-26). This package now carries that build,
so to publish it:

1. Copy the changed files into the `Agentaus_fork` repo on GitHub. Note: the
   local `Agentaus.html` is served on the live site as `index.html`. Copy
   `Agentaus.html` (→ `index.html`), `app.js`, `styles.css` and the new
   `manifest.webmanifest`, `sw.js` and the `icons/` folder — either push via
   git, or drag-and-drop in the GitHub web UI (files up to 25 MiB per upload;
   5.2 MB app.js is fine).
2. GitHub auto-builds and serves it at
   `https://oly-ai08.github.io/Agentaus_fork/` within a minute or two.
3. Hard-refresh the page (Ctrl/Cmd+Shift+R) and check the title bar / console for
   the new version string.

If the page is ever hosted elsewhere, points 1–2 change only in the *where*; the
files themselves are static and portable.

---

## Where your data lives (so you never confuse it with hosting)

| Data | Where | How big |
|---|---|---|
| Chats, appearance, templates, pages, task profiles, layout | Browser `localStorage` | 5 MiB hard cap per site |
| File library | Browser IndexedDB | Up to ~60% of disk (Chrome/Safari), 10 GiB (Firefox); no app-level cap in this build — the browser quota is the limit |
| Local-folder editing with Undo | Optional Node "PC companion" (`server.mjs`, kept in this package) | Your own disk |
| AgentAUS API key, pairing token | Browser tab memory only | — |

The hosting provider never stores any of it. Moving hosts loses nothing except
bookmarks.
