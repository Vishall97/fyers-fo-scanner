# F&O 4-Slot Execution Desk — GitHub → Cloudflare Workers & Pages (Zero-CLI Deploy)

Deploy this 218-stock NSE F&O 4-Slot Options Buying Scanner & PWA directly from **GitHub to Cloudflare Workers & Pages** using only your browser — **no laptop terminal or CLI commands required**.

## Repository Structure (Upload These Directly to GitHub Repo Root)
```text
├── wrangler.jsonc              # Cloudflare Workers + Static Assets + Auto-Provisioned KV + Cron
├── package.json                # Installs Wrangler v4 automatically during Cloudflare Build
├── .gitignore
├── README.md
├── src/
│   └── worker.js               # Fyers V3 OAuth, NSE_FO.csv streamer, 2-Pass 218-stock scanner
└── public/
    ├── index.html              # Minimalist white-mode PWA UI
    ├── styles.css              # Mobile-first frozen column & safe-area styles
    ├── app.js                  # Interactive dashboard, scroll preservation, offline handling
    ├── sw.js                   # Service Worker (offline snapshot + app-shell cache)
    ├── manifest.webmanifest    # Standalone PWA manifest
    └── icons/                  # 192px, 512px, maskable 512px, 180px iOS touch icon
```

---

## Zero-CLI Deployment Guide (Browser Only)

### Step 1: Upload to GitHub
1. Unzip `fyers-fo-scanner-github-cloudflare-v3.zip`.
2. Create a new **Private** repository on GitHub (e.g., `fyers-fo-scanner`).
3. On the empty repo page, click **uploading an existing file**, drag **all files and folders from the unzipped folder** (`wrangler.jsonc`, `package.json`, `.gitignore`, `README.md`, `src/`, `public/`) directly into GitHub so `wrangler.jsonc` sits at the **root** of the repository, and click **Commit changes**.

### Step 2: Connect GitHub in Cloudflare Workers & Pages
1. Open **Cloudflare Dashboard → Compute (Workers) → Workers & Pages → Create**.
2. Click **Import a repository** (under **Workers** — not legacy Pages, because Workers supports Static Assets + Cron Triggers + KV together).
3. Authorize GitHub and select your `fyers-fo-scanner` repository.
4. Confirm the build settings:
   - **Project name:** `fyers-fo-scanner-pwa`
   - **Build command:** *(leave blank)*
   - **Deploy command:** `npx wrangler deploy`
5. Click **Create and deploy**.
   - Wrangler v4 automatically provisions and binds the `SCANNER_KV` namespace on first deploy (no manual KV ID needed).
   - Once complete, note your live HTTPS URL: `https://fyers-fo-scanner-pwa.<your-subdomain>.workers.dev`.

### Step 3: Add Your 2 Fyers Secrets in Cloudflare Dashboard
1. Open your deployed Worker → **Settings → Variables and Secrets → Add**.
2. Add two **Secret** entries (select type **Secret**):
   - `FYERS_APP_ID` = Your Fyers App ID (e.g., `SPXXXXE7-100`)
   - `FYERS_APP_SECRET` = Your Fyers Secret Key
3. Click **Deploy** to save.
   *(You do not need to set `FYERS_REDIRECT_URI` manually — the Worker automatically derives `https://<your-worker-url>/auth/callback`.)*

### Step 4: Register Redirect URI in Fyers API Dashboard
1. Open your deployed PWA URL in a browser, tap **Config & Auth → Copy Redirect URI**.
2. Paste that exact URL (`https://fyers-fo-scanner-pwa.<your-subdomain>.workers.dev/auth/callback`) as the **Redirect URL** in your Fyers API Dashboard app settings and save.

### Step 5: Lock With Cloudflare Zero Trust Access (Free, Recommended)
1. Go to **Cloudflare Zero Trust → Access → Applications → Add an application → Self-Hosted**.
2. Enter your Worker domain and add an **Allow** policy for your personal email (One-Time PIN).
3. Add a **Bypass** policy for `/manifest.webmanifest` and `/icons/*` so iOS/Android can install the PWA icons cleanly.

### Step 6: Install as a PWA on Phone & Tablet
- **Android (Chrome):** Open your URL → tap **Install App** on the top banner.
- **iPhone / iPad (Safari):** Open your URL → tap **Share** → **Add to Home Screen**.

### Daily Morning Routine
- At ~8:45–9:10 AM IST, open the PWA on any device → **Config & Auth → Get Auth Code (Login to Fyers)**.
- Your token (valid until 6:30 AM IST next day), 218-stock scan results, and pinned Carry-Forward trades stay synced across every device via `SCANNER_KV`.
