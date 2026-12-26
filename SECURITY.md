# Security Architecture & Ethical Hacking Threat Model

This document explains **every realistic attack vector** against a hosted Instagram media extractor, how an attacker tries to exploit it, how **Suprasūtā Media Extractor** defends against it in code, and what you should verify before deploying publicly to Vercel.

---

## Architecture & Trust Boundaries

```mermaid
flowchart LR
  User["Browser / Mobile PWA"] -->|"HTTPS + HttpOnly Cookie + CSRF Origin Check"| API["Vercel Serverless API (/api/*)"]
  Ext["Chrome/Edge/Brave MV3 Extension"] -->|"HTTPS + 24h Scoped Bearer Token"| API
  Ext -->|"Read-only DOM (Active Tab)"| IGTab["Open instagram.com Tab"]
  API -->|"SSRF-Allowlisted Fetch (No Redirect Blind Follow)"| IG["instagram.com Public Endpoints"]
  API -->|"HMAC-Signed 15m Token Only"| MediaProxy["/api/media"]
  MediaProxy -->|"HTTPS CDN Allowlist + 50MB Cap + MIME Check"| CDN["*.cdninstagram.com / *.fbcdn.net"]
```

**Trust rule:** Everything coming from the user, query parameters, captions, upstream HTML, and redirects is treated as **untrusted**.

---

## Threat Matrix (Attack → Defense → Verification)

| # | Attack Vector | How Attackers Exploit It | Defense in Our Codebase | Test Coverage |
|---|---|---|---|---|
| 1 | **SSRF (Server-Side Request Forgery)** | Supplying `http://127.0.0.1`, `http://169.254.169.254/latest/meta-data/`, decimal/hex/octal IPs, IPv6 `::1`, or redirect chains to probe internal/cloud metadata services. | `api/_lib/urlSafety.ts` blocks private/loopback/link-local/metadata/obfuscated IPs, enforces HTTPS, rejects credentials & custom ports, and uses `redirect: 'manual'` re-checking every hop (max 3). | `tests/urlSafety.test.ts` |
| 2 | **Open Media Proxy Abuse** | Using `/api/media?url=...` to bounce malicious traffic through your Vercel IP or host phishing/illegal files under your domain. | `/api/media` accepts **only** a short-lived (15 min) HMAC-SHA256 signed token bound to an allowlisted Meta CDN URL (`*.cdninstagram.com`, `*.fbcdn.net`). | `tests/authAndSecurity.test.ts` |
| 3 | **XSS (Cross-Site Scripting)** | Injecting `<script>` or HTML event handlers inside malicious Instagram captions, usernames, or filenames. | Zero `dangerouslySetInnerHTML`, zero `innerHTML`, zero `eval`. Strict A+ CSP (`script-src 'self'; style-src 'self'; frame-ancestors 'none'`) in `vercel.json`. | `tests/extensionAndHeaders.test.ts` |
| 4 | **Zip-Slip & Path Traversal** | Malicious filenames like `../../etc/passwd` or Windows reserved names (`CON`, `NUL`, `COM1`) escaping extraction directories or breaking Windows saves. | `api/_lib/filename.ts` and `src/lib/export.ts` strip traversal tokens, control chars, null bytes, reserved names, and force allowlisted extensions (`.jpg`, `.png`, `.webp`, `.mp4`). | `tests/filename.test.ts` |
| 5 | **CSV Formula Injection (CWE-1236)** | A caption starting with `=CMD\|' /C calc'!A0` or `@SUM(...)` executing formulas when opened in Excel/Sheets. | `sanitizeCsvCell()` prefixes leading `=`, `+`, `-`, `@`, tab, or CR with a single quote (`'`). | `tests/filename.test.ts` |
| 6 | **Brute-Force & User Enumeration** | Guessing your login passphrase rapidly or measuring response times to discover valid invited emails. | `scrypt` salted hashes (`N=16384`), `crypto.timingSafeEqual`, dummy-hash execution when email doesn't match, generic error messages, and per-IP rate limiting (8/min). | `tests/authAndSecurity.test.ts` |
| 7 | **Session Forgery & Cookie Theft** | Forging cookies, reading session tokens via JS, or stealing cookies over HTTP. | HMAC-SHA256 signed cookies with `HttpOnly; Secure; SameSite=Strict; Path=/`. Fail-closed if `SESSION_SECRET` is missing or `< 24` chars. | `tests/authAndSecurity.test.ts` |
| 8 | **CSRF (Cross-Site Request Forgery)** | A malicious website triggering `POST /api/extract` or `POST /api/auth/logout` using the browser's cookie. | `SameSite=Strict` cookies **plus** `isCsrfSafe()` checking `Origin` and `Sec-Fetch-Site` headers against allowed origins. | `api/_lib/security.ts` |
| 9 | **DoS / Vercel Bill-Shock** | Sending huge JSON payloads, giant upstream HTML, 500 MB videos, or flooding `/api/extract`. | JSON body cap (16–64 KB), HTML cap (2 MB), media cap (50 MB), strict `AbortController` timeouts (10–15s), per-user/IP sliding-window rate limits with bounded memory map. | `tests/authAndSecurity.test.ts` |
| 10 | **Extension Over-Permissioning & Supply Chain** | Compromised extensions reading all websites (`<all_urls>`) or executing remote scripts. | Manifest V3 with least-privilege permissions (`activeTab`, `scripting`, `storage`, `downloads`), host scope restricted to `instagram.com`, strict extension CSP, 24h scoped Bearer token (never stores passwords). | `tests/extensionAndHeaders.test.ts` |
| 11 | **Tracking-Link Fingerprinting** | Pasted URLs carry `utm_source`, `dmpr`, `avpt`, `evlk`, `bqrl`, `fqnt` identifiers that reveal who shared a link. | Both client and server normalize every URL and strip all query parameters before storing, deduplicating, or fetching. | `tests/urlSafety.test.ts` |
| 12 | **Secret Leakage in Git / Logs** | Accidentally committing `.env`, cookies, API keys, or printing tokens into browser logs/service worker cache. | `.gitignore` blocks `.env*`, `*.pem`, `*.key`, `cookies*.txt`; `sw.js` explicitly skips all `/api/*` requests; Vault stores only public post metadata (no tokens). | `.gitignore`, `public/sw.js` |

---

## Known Limitations (Honest Ethical Engineering)
1. **In-memory rate limiting on serverless:** On Vercel, each cold-started serverless instance has its own memory map. It blocks burst abuse effectively for personal/invite-only use; for high-traffic public launches, swap `RateLimiter` for **Upstash Redis** rate limiting.
2. **Instagram cloud IP limits:** Serverless platforms share datacenter IPs, so Instagram may occasionally serve HTTP 429 or a login wall to Vercel. Use the companion **Chrome/Edge/Brave Extension** when that happens—it reads only the public media already rendered in your own active tab without bypassing any security or CAPTCHA.
3. **No cookie-based scraping on server:** To protect your personal Instagram account from flagging/bans, this app intentionally does **not** ask you to upload your Instagram session cookie to a cloud server.

---

## Pre-Deployment Security Checklist
- [ ] Generate a fresh 32+ byte `SESSION_SECRET`:
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
- [ ] Generate a strong passphrase hash with `npm run hash-password -- "YourLongUniquePassphrase"` and put it inside `APP_USERS_JSON` in **Vercel → Settings → Environment Variables**.
- [ ] Never commit `.env.local` to Git.
- [ ] Leave `ALLOWED_EXTENSION_ORIGINS` empty unless you explicitly want your unpacked extension calling `/api/extract` over CORS, then lock it to your exact `chrome-extension://<id>`.
- [ ] Run `npm test && npm run build` after every change.
- [ ] Optionally run `npm audit` periodically and keep dependencies updated.
- [ ] Enable **Vercel Deployment Protection** or **Spend Management alerts** in your Vercel dashboard.
