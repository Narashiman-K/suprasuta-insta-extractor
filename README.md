# Suprasūtā Media Extractor

A private, security-hardened web app (React + Vite + TypeScript + PWA + Vercel Serverless Functions) and companion **Chrome / Edge / Brave Manifest V3 Extension** built with the **Suprasūtā** backlit card design system and logo.

Designed for personal curation of **AI notes, single images, multi-image carousels, and learning reels**.

---

## Features
- **Suprasūtā Theme & Logo:** Exact obsidian dark mode & crisp light mode toggle with amber, rose, sapphire, violet, teal, gold, and emerald backlit cards.
- **Mobile PWA:** Responsive touch-first interface installable on Android & iOS home screens.
- **4 Focused Modes:**
  1. **Single Link:** Paste one `/p/` or `/reel/` URL → Preview & Download or Immediate Download.
  2. **Multi Links:** Paste messy multi-line text → automatically extracts Instagram URLs, strips tracking params (`utm_source`, `dmpr`, `avpt`, `evlk`, `bqrl`, `fqnt`), removes duplicates, and flags invalid/unsafe URLs.
  3. **Batch Queue:** Polite pacing delay, skip already-saved Vault duplicates, filename templates, auto-ZIP bundling, `metadata.json` & spreadsheet-safe `metadata.csv`, pause/retry controls, and live progress bar.
  4. **Vault & Security:** Local searchable history (for cross-session deduplication), CSV/JSON exports, 24h scoped Browser Extension token generator, and active Security Center.
- **Browser Extension (`extension/`):** Least-privilege MV3 extension for Chrome, Edge, and Brave that grabs already-rendered media or collects clean deduplicated links right from the Instagram tab you're viewing.
- **Security & Testing:** See [`SECURITY.md`](SECURITY.md) for the full threat model and ethical hacking defenses.

---

## Local Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Generate your invite-only password hash & session secret:**
   ```bash
   npm run hash-password -- "YourStrongUniquePassphrase123!"
   ```

3. **Create `.env.local`** (copy from `.env.example`):
   ```env
   SESSION_SECRET=<paste-generated-secret>
   APP_USERS_JSON=[{"email":"you@example.com","name":"Owner","hash":"scrypt$..."}]
   ```

4. **Run tests & build:**
   ```bash
   npm test
   npm run build
   ```

5. **Run locally:**
   - UI only: `npm run dev` (runs on `http://localhost:5173`)
   - Full UI + Vercel Serverless APIs: install Vercel CLI (`npm i -g vercel`) and run `vercel dev`

---

## Deploy to Vercel

1. Push this repo to a **private** GitHub repository (make sure `.env.local` is not tracked).
2. Import the project in **Vercel** (auto-detects Vite + `vercel.json`).
3. Add **Environment Variables** in Vercel Project Settings:
   - `SESSION_SECRET` (random 32+ byte base64url string)
   - `APP_USERS_JSON` (JSON array with your email, display name, and `scrypt$...` hash)
   - Optional: `ALLOWED_EXTENSION_ORIGINS` (`chrome-extension://<your-extension-id>`)
4. Deploy! Open your HTTPS Vercel URL on laptop or mobile, sign in, and optionally tap **Add to Home Screen** on mobile.

---

## Load the Chrome / Edge / Brave Extension

1. Open:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder inside this project.
4. Open any Instagram post or reel tab, click the **Suprasūtā** icon, and choose **Grab Post Media** or **Collect Page Links**.

> **Note:** Instagram frequently blocks or login-walls shared cloud datacenter IPs (like Vercel). Whenever the serverless extractor reports a login wall or HTTP 429, simply use the companion Browser Extension on the open Instagram tab.

---

## Respectful Use
Only download public or authorized content for personal study/archival, respect creators' copyrights, and follow platform terms. This tool intentionally contains **no** CAPTCHA bypasses, anti-bot evasion, or unauthorized private-account access.
