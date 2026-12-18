let appState = null;
let activeTab = 'active';
let deferredInstallPrompt = null;
let selectedSymbol = null;
let settingsLoadedOnce = false;

const $ = (id) => document.getElementById(id);

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg, duration = 2900) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add('hidden'), duration);
}

function fmtInr(n) {
  if (n === undefined || n === null || Number.isNaN(Number(n))) return '—';
  return '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

function fyersSpotUrl(symbol) {
  return `https://trade.fyers.in/?symbol=${encodeURIComponent(`NSE:${symbol}-EQ`)}`;
}

function fyersContractUrl(fyersTicker) {
  return `https://trade.fyers.in/?symbol=${encodeURIComponent(fyersTicker)}`;
}

function tradingViewUrl(symbol) {
  return `https://in.tradingview.com/chart/?symbol=${encodeURIComponent('NSE:' + symbol)}`;
}

function snapshotAgeSeconds(iso) {
  if (!iso) return 9999;
  const ms = Date.now() - Date.parse(iso);
  return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 9999;
}

function fmtAge(sec) {
  if (sec < 60) return `${sec}s ago`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s ago`;
}

function getSelectedSlot() {
  if (!selectedSymbol || !appState?.scan?.activeSlots) return null;
  return appState.scan.activeSlots.find((s) => s.symbol === selectedSymbol) || null;
}

// -------------------- Service Worker & PWA Install --------------------

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  $('installBanner').classList.remove('hidden');
});

const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
if (isIos && !isStandalone && !localStorage.getItem('iosInstallDismissed')) {
  $('installText').innerHTML = 'iPhone/iPad: tap <strong>Share</strong> → <strong>Add to Home Screen</strong> for full-screen PWA mode.';
  $('btnInstallPwa').classList.add('hidden');
  $('installBanner').classList.remove('hidden');
}

$('btnInstallPwa').addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $('installBanner').classList.add('hidden');
});

$('btnDismissInstall').addEventListener('click', () => {
  $('installBanner').classList.add('hidden');
  if (isIos) localStorage.setItem('iosInstallDismissed', '1');
});

window.addEventListener('online', () => { $('offlineBanner').classList.add('hidden'); fetchState(); });
window.addEventListener('offline', () => $('offlineBanner').classList.remove('hidden'));

// -------------------- Data Fetching (Scroll-Preserving) --------------------

async function fetchState(silent = false) {
  const activeWrap = $('panelActive');
  const prevScrollLeft = activeWrap.scrollLeft;
  const prevScrollTop = activeWrap.scrollTop;

  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load state');
    appState = data;

    if (data.offlineSnapshot || !navigator.onLine) {
      $('offlineBanner').classList.remove('hidden');
    } else {
      $('offlineBanner').classList.add('hidden');
    }

    renderAll();
    activeWrap.scrollLeft = prevScrollLeft;
    activeWrap.scrollTop = prevScrollTop;

    // Keep open drawer synchronized with latest live quotes & carry-forward audit
    if (!$('drawerBackdrop').classList.contains('hidden') && selectedSymbol) {
      const updated = getSelectedSlot();
      if (updated) renderDrawerContent(updated);
    }
  } catch (err) {
    if (!silent) showToast(err.message, 4000);
  }
}

async function fetchUniverse() {
  const el = $('panelUniverse');
  el.innerHTML = '<div style="padding:16px;color:var(--muted);">Loading NSE_FO.csv master from Cloudflare KV…</div>';
  try {
    const res = await fetch('/api/universe');
    const data = await res.json();
    if (!data.stocks?.length) {
      el.innerHTML = `<div style="padding:16px;">No symbol master synced yet. Open <strong>Config &amp; Auth</strong> and click <strong>Sync NSE_FO.csv</strong> (0 Fyers Data API calls).</div>`;
      return;
    }
    el.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Symbol (${Number(data.count)})</th>
            <th>Sector</th>
            <th>Front-Month Future</th>
            <th>Front Lot</th>
            <th>Next-Month Future</th>
            <th>Next Lot</th>
          </tr>
        </thead>
        <tbody>
          ${data.stocks.map((s) => `
            <tr>
              <td><div class="sym-title">${esc(s.symbol)}</div><div class="sym-sub mono">${esc(s.spotSymbol)}</div></td>
              <td><span class="pill">${esc(s.sector)}</span></td>
              <td class="mono">${esc(s.frontFut)}</td>
              <td>${Number(s.frontLot)}</td>
              <td class="mono">${esc(s.nextFut)}</td>
              <td>${Number(s.nextLot)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  } catch (err) {
    el.innerHTML = `<div style="padding:16px;color:var(--rose);">${esc(err.message)}</div>`;
  }
}

// -------------------- Rendering --------------------

function syncSettingsForm(settings) {
  $('inpCapital').value = settings.capital;
  $('inpRiskPct').value = settings.maxRiskPct;
  $('inpHeatPct').value = settings.maxPortfolioHeatPct;
  $('inpMode').value = settings.mode;
  $('inpMinScoreTrend').value = settings.minScoreTrending;
  $('inpMinScoreChop').value = settings.minScoreChoppy;
  $('inpMaxAtr').value = settings.maxAtrPct;
  $('inpMaxSpread').value = settings.maxSpreadPct;
  $('inpMaxIvp').value = settings.maxIvp;
  $('inpMinRR').value = settings.minRR;
}

function renderAll() {
  if (!appState) return;
  const { auth, settings, scan } = appState;

  const authBadge = $('authBadge');
  if (auth.authenticated) {
    authBadge.className = 'pill pill-green';
    authBadge.textContent = 'Fyers V3 Live';
  } else {
    authBadge.className = 'pill pill-amber';
    authBadge.textContent = auth.configured ? 'Login Required' : 'Setup Keys / Demo';
  }

  const ageSec = snapshotAgeSeconds(scan.scannedAt);
  $('subStatus').textContent = `Updated ${scan.istTime} (${fmtAge(ageSec)}) · ${scan.session.label}`;
  const keyTag = auth.configured ? `Keys Ready (${auth.appIdMasked} · ${auth.credentialSource})` : 'No App ID saved yet';
  $('authDetails').textContent = auth.authenticated
    ? `${keyTag} · Token Active until ${new Date(auth.expiresAt).toLocaleString('en-IN')} · Redirect: ${auth.redirectUri}`
    : `${keyTag} · Register Redirect URI in Fyers App: ${auth.redirectUri}`;

  if (!settingsLoadedOnce || $('configPanel').classList.contains('hidden')) {
    syncSettingsForm(settings);
    settingsLoadedOnce = true;
  }

  const stalePill = $('stalePill');
  if (scan.mode === 'LIVE' && ageSec > 240) {
    stalePill.textContent = `Stale (${fmtAge(ageSec)})`;
    stalePill.className = 'pill pill-amber';
  } else {
    stalePill.className = 'pill hidden';
  }

  const r = scan.regime;
  const regClass = r.code === 'TRENDING' ? 'pill-green' : r.code === 'HIGH_VIX' ? 'pill-red' : 'pill-amber';
  const totalHeat = scan.activeSlots.reduce((sum, s) => {
    if (s.isPinned) return sum + (s.totalRisk || 0);
    return sum + ((s.suggestedLots || 0) * (s.riskPerLot || 0));
  }, 0);
  const heatPct = ((totalHeat / Math.max(1, settings.capital)) * 100).toFixed(1);

  $('regimeRibbon').innerHTML = `
    <div class="metric-box">
      <div class="metric-label">Market Regime</div>
      <div class="metric-val"><span class="pill ${regClass}">${esc(r.label)}</span></div>
      <div class="metric-sub">Cutoff ≥ ${Number(scan.scoreCutoff)}/100 · Max Fresh ${Number(r.maxFreshSlots)}</div>
    </div>
    <div class="metric-box">
      <div class="metric-label">Nifty 50 &amp; Breadth</div>
      <div class="metric-val">${Number(r.niftyLp).toLocaleString('en-IN')} <span class="${r.niftyChp >= 0 ? 'pos' : 'neg'}" style="font-size:13px;">${r.niftyChp >= 0 ? '+' : ''}${r.niftyChp}%</span></div>
      <div class="metric-sub">A/D ${Number(r.advCount)}↑ / ${Number(r.decCount)}↓ (${r.adRatio}x)</div>
    </div>
    <div class="metric-box">
      <div class="metric-label">India VIX &amp; Contract DTE</div>
      <div class="metric-val">${r.vix} <span class="${r.vixChp <= 0 ? 'pos' : 'neg'}" style="font-size:13px;">${r.vixChp >= 0 ? '+' : ''}${r.vixChp}%</span></div>
      <div class="metric-sub">${Number(scan.dte)} DTE ${scan.autoRolled ? `(Rolled from ${Number(scan.frontDte ?? scan.dte)} DTE)` : '· Current Month'}</div>
    </div>
    <div class="metric-box">
      <div class="metric-label">4-Slot Portfolio Heat</div>
      <div class="metric-val">${fmtInr(totalHeat)} <span style="font-size:12px;color:var(--muted);">(${heatPct}% / ${settings.maxPortfolioHeatPct}%)</span></div>
      <div class="metric-sub">Pinned: ${Number(scan.funnel.pinnedCount)} · Fresh: ${Number(scan.funnel.freshCount)}</div>
    </div>
  `;

  const f = scan.funnel;
  $('funnelSteps').innerHTML = `
    <span><strong>${Number(f.universe)}</strong> NSE F&amp;O</span>
    <span class="funnel-arrow">→</span>
    <span><strong>${Number(f.pass1Passed)}</strong> Pass-1</span>
    <span class="funnel-arrow">→</span>
    <span><strong>${Number(f.pass2Audited)}</strong> Hist+Chain+OI</span>
    <span class="funnel-arrow">→</span>
    <span class="pill pill-green"><strong>${Number(f.activeSlots)}/4</strong> Active Slots</span>
  `;

  const q = scan.quota || { dayCount: 0, limitDay: 5000, minuteCount: 0, limitMin: 50 };
  const qPill = $('quotaPill');
  qPill.textContent = `Standard API: ${q.dayCount} / ${q.limitDay} (${q.minuteCount}/m)`;
  qPill.className = q.dayCount > 4000 ? 'pill pill-red' : 'pill';

  const mPill = $('modePill');
  mPill.textContent = scan.mode === 'LIVE' ? 'LIVE 218-STOCK' : 'DEMO PREVIEW';
  mPill.className = scan.mode === 'LIVE' ? 'pill pill-green' : 'pill pill-blue';

  $('cntActive').textContent = scan.activeSlots.length;
  $('cntRunner').textContent = scan.runnerUps.length;
  $('cntRejected').textContent = scan.rejected.length;

  renderActiveTable(scan.activeSlots);
  renderRunnerUpsTable(scan.runnerUps);
  renderRejectedTable(scan.rejected);
}

function renderActiveTable(slots) {
  if (!slots.length) {
    $('panelActive').innerHTML = `<div style="padding:24px;text-align:center;color:var(--muted);">No stocks currently pass all 6 layers (Cutoff ≥ ${Number(appState.scan.scoreCutoff)}). Capital preserved.</div>`;
    return;
  }

  $('panelActive').innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Symbol &amp; Slot</th>
          <th>Spot / %Chg</th>
          <th>Option Contract</th>
          <th>Opt LTP / Spread</th>
          <th>Greeks (Δ · IVP)</th>
          <th>Signal &amp; Risk</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        ${slots.map((s, idx) => {
          const dirPill = s.direction === 'CE' ? 'pill-green' : 'pill-red';
          const slotBadge = s.isPinned
            ? `<span class="pill pill-blue">PINNED · Day ${Number(s.holdDay)}</span>`
            : `<span class="pill pill-green">SCORE ${Number(s.totalScore)}</span>`;

          let statusPill;
          if (s.isPinned) {
            statusPill = `<span class="pill ${s.carryAudit.canCarry ? 'pill-green' : 'pill-red'}">${s.carryAudit.canCarry ? 'Carry OK' : 'Exit 3:20'} (${s.carryAudit.pnlPct >= 0 ? '+' : ''}${s.carryAudit.pnlPct}%)</span>`;
          } else if (s.oneLotOversize) {
            statusPill = `<span class="pill pill-red">1-Lot Oversize</span>`;
          } else if (s.heatBlocked) {
            statusPill = `<span class="pill pill-amber">Heat Cap Full</span>`;
          } else if (s.observeOnly) {
            statusPill = `<span class="pill pill-amber">Observe Only · R:R ${s.rrRatio}x</span>`;
          } else {
            statusPill = `<span class="pill">${Number(s.suggestedLots)} Lot · R:R ${s.rrRatio}x</span>`;
          }

          const riskSub = s.isPinned
            ? (s.trailedToCost ? 'SL @ Cost (₹0 Open Risk)' : `Open Risk ${fmtInr(s.totalRisk)}`)
            : `${esc(s.oiBuildupTag)}${s.rvol ? ` · RVOL ${s.rvol}x` : ''} · 1L ${fmtInr(s.riskPerLot)}`;

          return `
            <tr>
              <td>
                <div class="sym-title">${esc(s.symbol)} <span class="pill ${dirPill}">${esc(s.direction)}</span></div>
                <div class="sym-sub">${slotBadge} · ${esc(s.sector)}</div>
              </td>
              <td>
                <div><strong>${fmtInr(s.spot)}</strong></div>
                <div class="${s.chp >= 0 ? 'pos' : 'neg'}" style="font-size:11.5px;">${s.chp >= 0 ? '+' : ''}${s.chp}%</div>
              </td>
              <td>
                <div class="mono" style="font-weight:600;">${esc(s.strike)} ${esc(s.direction)}</div>
                <div class="sym-sub">${esc(s.expiryLabel)} · Lot ${Number(s.lotSize)}</div>
              </td>
              <td>
                <div><strong>${fmtInr(s.optLtp)}</strong></div>
                <div class="sym-sub">${s.isPinned ? `Entry ${fmtInr(s.entryOpt)}` : `Spread ${s.spreadPct}% (₹${s.spreadAbs ?? '—'})`}</div>
              </td>
              <td>
                <div>Δ <strong>${Math.abs(s.delta || 0.55).toFixed(2)}</strong> ${s.iv ? `· IV ${s.iv}%` : ''}</div>
                <div class="sym-sub">${s.ivp !== undefined ? `IVP ${s.ivp}%${s.hv20 ? ` · HV ${s.hv20}%` : ''} · OI ${s.strikeOiLots}L` : `Hold Day ${Number(s.holdDay)}/3`}</div>
              </td>
              <td>
                <div>${statusPill}</div>
                <div class="sym-sub">${riskSub}</div>
              </td>
              <td>
                <div style="display:flex;gap:6px;">
                  <button class="btn btn-primary btn-sm" onclick="openDrawer(${idx})">${s.isPinned ? 'Manage' : 'Trade Prep'}</button>
                  <a class="btn btn-sm" href="${fyersSpotUrl(s.symbol)}" target="_blank" rel="noopener" style="text-decoration:none;">Chart</a>
                </div>
              </td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
}

function renderRunnerUpsTable(list) {
  if (!list.length) {
    $('panelRunnerUps').innerHTML = '<div style="padding:20px;color:var(--muted);">No runner-ups in queue right now.</div>';
    return;
  }
  $('panelRunnerUps').innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Symbol</th>
          <th>Sector</th>
          <th>Spot / %Chg</th>
          <th>Strike</th>
          <th>Score</th>
          <th>Queue Reason</th>
        </tr>
      </thead>
      <tbody>
        ${list.map((r) => `
          <tr>
            <td><div class="sym-title">${esc(r.symbol)} <span class="pill ${r.direction === 'CE' ? 'pill-green' : 'pill-red'}">${esc(r.direction)}</span></div></td>
            <td>${esc(r.sector)}</td>
            <td>${fmtInr(r.spot)} (<span class="${r.chp >= 0 ? 'pos' : 'neg'}">${r.chp >= 0 ? '+' : ''}${r.chp}%</span>)</td>
            <td class="mono">${esc(r.strike)} ${esc(r.direction)} @ ${fmtInr(r.optLtp)}</td>
            <td><strong>${Number(r.totalScore)}</strong>/100</td>
            <td><span class="pill pill-amber">${esc(r.runnerUpReason)}</span></td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

function renderRejectedTable(list) {
  if (!list.length) {
    $('panelRejected').innerHTML = '<div style="padding:20px;color:var(--muted);">No rejections logged yet.</div>';
    return;
  }
  $('panelRejected').innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Symbol</th>
          <th>Sector</th>
          <th>Spot / %Chg</th>
          <th>Eliminated At</th>
          <th>Hard Gate / Reason</th>
        </tr>
      </thead>
      <tbody>
        ${list.map((r) => `
          <tr>
            <td><strong>${esc(r.symbol)}</strong></td>
            <td>${esc(r.sector)}</td>
            <td>${fmtInr(r.spot)} (<span class="${r.chp >= 0 ? 'pos' : 'neg'}">${r.chp >= 0 ? '+' : ''}${r.chp}%</span>)</td>
            <td><span class="pill">${esc(r.stage)}</span></td>
            <td style="color:var(--rose);font-weight:500;">${esc(r.reason)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

// -------------------- Slide-Over Drawer --------------------

function renderDrawerContent(s) {
  const ageSec = snapshotAgeSeconds(appState?.scan?.scannedAt);
  const isStaleLive = appState?.scan?.mode === 'LIVE' && ageSec > 240;

  const ticket = [
    `FYERS V3 OPTION ORDER TICKET (Limit-Buffer · ₹0.05 Tick)`,
    `Contract : ${s.optionSymbol} (${s.dte ?? appState.scan.dte} DTE)`,
    `Side     : BUY ${s.direction} (${s.suggestedLots || s.lots || 1} lot × ${s.lotSize} qty)`,
    `Limit Px : ₹${s.limitEntry || s.optLtp} (Ask ₹${s.ask ?? s.optLtp} + buffer)`,
    `Spot SL  : ₹${s.spotSl}  →  Structural Opt SL: ₹${s.estOptSl || s.optSl}${s.hardCapOptSl ? ` (-28% Hard Cap: ₹${s.hardCapOptSl})` : ''}`,
    `Targets  : Spot T1 ₹${s.spotT1 || '—'} (Opt ~₹${s.optT1 || '—'}) | T2 ₹${s.spotT2 || '—'} (Opt ~₹${s.optT2 || '—'})`,
    `Note     : Execute in Fyers App (SEBI Apr 2026 Static-IP Rule)`
  ].join('\n');

  let bodyHtml = `
    <div class="drawer-header">
      <div>
        <h2 style="margin:0;font-size:17px;">${esc(s.symbol)} <span class="pill ${s.direction === 'CE' ? 'pill-green' : 'pill-red'}">${esc(s.strike)} ${esc(s.direction)}</span></h2>
        <div class="mono" style="color:var(--muted);margin-top:3px;">${esc(s.optionSymbol)}</div>
      </div>
      <button class="btn btn-sm" onclick="closeDrawer()">Close</button>
    </div>

    ${isStaleLive ? `<div class="card" style="margin-bottom:10px;border-color:#fde68a;background:var(--amber-bg);color:#92400e;font-size:12px;"><strong>Stale Snapshot (${fmtAge(ageSec)}):</strong> Tap <strong>Scan 218 Now</strong> before placing an order in Fyers.</div>` : ''}

    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">
      <a class="btn btn-primary btn-sm" href="${fyersContractUrl(s.optionSymbol)}" target="_blank" rel="noopener" style="text-decoration:none;">Fyers Option Chart</a>
      <a class="btn btn-sm" href="${fyersSpotUrl(s.symbol)}" target="_blank" rel="noopener" style="text-decoration:none;">Fyers Spot</a>
      <a class="btn btn-sm" href="${tradingViewUrl(s.symbol)}" target="_blank" rel="noopener" style="text-decoration:none;">TradingView</a>
      <button class="btn btn-sm" onclick="copyTicket()">Copy Ticket</button>
    </div>
  `;

  if (s.isPinned) {
    const ca = s.carryAudit;
    bodyHtml += `
      <div class="section-title">3:05 PM Carry-Forward Gatekeeper</div>
      <div class="card" style="margin-bottom:10px;border-color:${ca.canCarry ? '#a7f3d0' : '#fecdd3'};background:${ca.canCarry ? 'var(--emerald-bg)' : 'var(--rose-bg)'};">
        <strong style="color:${ca.canCarry ? 'var(--emerald)' : 'var(--rose)'};">${esc(ca.verdict)}</strong>
        <div style="font-size:12px;margin-top:3px;">Unrealized P&amp;L: <strong>${ca.pnlPct >= 0 ? '+' : ''}${ca.pnlPct}%</strong> · Hold Day ${Number(s.holdDay)}/3 · ${s.optLiveQuote ? 'Live Option Quote' : 'Delta Est.'}</div>
      </div>
      ${ca.checks.map((c) => `
        <div class="check-row">
          <span>${c.pass ? '✅' : '❌'} ${esc(c.label)}</span>
          <strong class="mono">${esc(c.value)}</strong>
        </div>
      `).join('')}

      <div class="section-title">Position &amp; Risk Controls (Synced via Cloudflare KV)</div>
      <div style="display:flex;gap:7px;flex-wrap:wrap;margin-bottom:8px;">
        <button class="btn btn-emerald btn-sm" ${s.trailedToCost ? 'disabled' : ''} onclick="trailToBreakeven()">${s.trailedToCost ? 'SL Locked @ Cost (₹0 Risk)' : 'Trail SL to Breakeven (T1 Hit)'}</button>
        <button class="btn btn-rose btn-sm" onclick="removePinned()">Mark Exited &amp; Free Slot</button>
      </div>
      <div style="display:flex;gap:7px;flex-wrap:wrap;">
        <button class="btn btn-sm" onclick="updateHoldDay(1)">Set Day 1</button>
        <button class="btn btn-sm" onclick="updateHoldDay(2)">Set Day 2</button>
        <button class="btn btn-sm" onclick="updateHoldDay(3)">Set Day 3 (Time-Stop)</button>
      </div>
    `;
  } else {
    const p = s.pillars;
    const blocked = s.oneLotOversize || s.heatBlocked;
    bodyHtml += `
      ${s.observeOnly ? `<div class="card" style="margin-bottom:10px;border-color:#fde68a;background:var(--amber-bg);color:#92400e;font-size:12px;"><strong>Session Notice (${esc(appState.scan.session.label)}):</strong> Fresh intraday entries are paused during this window.</div>` : ''}

      <div class="section-title">Delta-Gamma Option Risk &amp; Targets (₹0.05 Tick Rounded)</div>
      <div class="kv-grid">
        <div class="kv-item"><span>Limit-Buffer Entry</span><strong>${fmtInr(s.limitEntry)}</strong></div>
        <div class="kv-item"><span>Structural Opt SL (-${s.optSlPct ?? '—'}%)</span><strong class="neg">${fmtInr(s.estOptSl)}</strong></div>
        <div class="kv-item"><span>Est. Opt T1 / Opt T2</span><strong class="pos">${fmtInr(s.optT1)} / ${fmtInr(s.optT2)}</strong></div>
        <div class="kv-item"><span>Spot SL / T1 / T2</span><strong>${s.spotSl} / ${s.spotT1} / ${s.spotT2}</strong></div>
        <div class="kv-item"><span>1-Lot Risk / Suggested</span><strong class="${blocked ? 'neg' : 'pos'}">${fmtInr(s.riskPerLot)} (${blocked ? 'SKIP' : s.suggestedLots + 'L'})</strong></div>
        <div class="kv-item"><span>Greeks (Δ / Θ / IV)</span><strong>${s.delta} / ${s.theta} / ${s.iv}%</strong></div>
        <div class="kv-item"><span>OI Wall &amp; Band PCR</span><strong>₹${s.oiWallStrike} · PCR ${s.pcr}</strong></div>
        <div class="kv-item"><span>14D ATR Used / RVOL</span><strong>${s.atrConsumedPct}% / ${s.rvol ? s.rvol + 'x' : '—'}</strong></div>
      </div>

      <div class="section-title">5-Pillar Conviction Breakdown (${Number(s.totalScore)}/100)</div>
      ${[
        ['A. Daily EMA + Structural Breakout', p.structure, 25],
        ['B. Sector Alpha & Institutional', p.sectorInst, 20],
        ['C. RVOL, Real Futures OI & Basis', p.volOi, 25],
        ['D. Option Chain & OI Walls', p.optionChain, 15],
        ['E. IV vs HV20 & ATR Timing', p.volTiming, 15]
      ].map(([label, val, max]) => `
        <div class="bar-row">
          <div class="bar-head"><span>${esc(label)}</span><strong>${Number(val)}/${max}</strong></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.round((val / max) * 100)}%;"></div></div>
        </div>
      `).join('')}

      <div class="section-title">1-Tap Fyers Execution Ticket</div>
      <div id="ticketText" class="ticket-box">${esc(ticket)}</div>
      <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-emerald" ${blocked ? 'disabled' : ''} onclick="pinPosition()">Pin as Entered Trade (Syncs to All Devices)</button>
      </div>
      ${s.oneLotOversize ? '<p style="color:var(--rose);font-size:12px;margin-top:6px;">Blocked by 1-Lot Capital Risk Guard: 1 lot exceeds your max risk % per trade.</p>' : ''}
      ${s.heatBlocked ? '<p style="color:var(--amber);font-size:12px;margin-top:6px;">Blocked by Portfolio Heat Cap: adding 1 lot exceeds your total portfolio risk limit.</p>' : ''}
    `;
  }

  $('drawerContent').innerHTML = bodyHtml;
}

window.openDrawer = function (idx) {
  const s = appState?.scan?.activeSlots?.[idx];
  if (!s) return;
  selectedSymbol = s.symbol;
  renderDrawerContent(s);
  $('drawerBackdrop').classList.remove('hidden');
};

window.closeDrawer = function () {
  $('drawerBackdrop').classList.add('hidden');
  selectedSymbol = null;
};

window.copyTicket = async function () {
  const s = getSelectedSlot();
  const el = $('ticketText');
  const txt = el ? el.textContent : (s ? `${s.optionSymbol} @ ₹${s.optLtp}` : '');
  if (!txt) return;
  await navigator.clipboard.writeText(txt);
  showToast('Order ticket copied to clipboard');
};

function buildFallbackPos(s) {
  return {
    symbol: s.symbol,
    optionSymbol: s.optionSymbol,
    type: s.direction,
    strike: s.strike,
    expiryLabel: s.expiryLabel,
    expiryEpoch: s.expiryEpoch || 0,
    entrySpot: s.entrySpot,
    entryOpt: s.entryOpt,
    spotSl: s.spotSl,
    optSl: s.optSl,
    lots: s.lots || 1,
    lotSize: s.lotSize,
    holdDay: s.holdDay || 1,
    enteredAt: s.enteredAt,
    sector: s.sector,
    delta: s.delta
  };
}

window.pinPosition = async function () {
  const s = getSelectedSlot();
  if (!s) return;
  const res = await fetch('/api/positions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'add',
      symbol: s.symbol,
      optionSymbol: s.optionSymbol,
      type: s.direction,
      strike: s.strike,
      expiryLabel: s.expiryLabel,
      expiryEpoch: s.expiryEpoch || 0,
      entrySpot: s.spot,
      entryOpt: s.limitEntry,
      spotSl: s.spotSl,
      optSl: s.estOptSl,
      lots: Math.max(1, s.suggestedLots),
      lotSize: s.lotSize,
      holdDay: 1,
      sector: s.sector,
      delta: s.delta
    })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Could not pin trade', 3500);
  closeDrawer();
  showToast(`${s.symbol} pinned to 4-Slot Board across all devices`);
  fetchState();
};

window.trailToBreakeven = async function () {
  const s = getSelectedSlot();
  if (!s) return;
  await fetch('/api/positions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'trailBreakeven',
      symbol: s.symbol,
      fallbackPos: buildFallbackPos(s)
    })
  });
  showToast(`${s.symbol} SL trailed to cost (₹0 open capital risk)`);
  fetchState();
};

window.removePinned = async function () {
  const s = getSelectedSlot();
  if (!s) return;
  const sym = s.symbol;
  await fetch('/api/positions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'remove', symbol: sym })
  });
  closeDrawer();
  showToast(`${sym} exited · Slot freed`);
  fetchState();
};

window.updateHoldDay = async function (holdDay) {
  const s = getSelectedSlot();
  if (!s) return;
  await fetch('/api/positions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'setDay',
      symbol: s.symbol,
      holdDay,
      fallbackPos: buildFallbackPos(s)
    })
  });
  showToast(`${s.symbol} updated to Day ${holdDay}`);
  fetchState();
};

// -------------------- Event Listeners --------------------

$('drawerBackdrop').addEventListener('click', (e) => {
  if (e.target === $('drawerBackdrop')) closeDrawer();
});

$('btnToggleConfig').addEventListener('click', () => {
  $('configPanel').classList.toggle('hidden');
});

async function triggerScanNow() {
  const btn = $('btnScanNow');
  btn.disabled = true;
  btn.textContent = 'Scanning 218…';
  try {
    const res = await fetch('/api/scan-now', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Scan failed');
    showToast(data.note || `Scanned ${data.scan.funnel.universe} stocks → ${data.scan.funnel.activeSlots} active`);
    await fetchState(true);
  } catch (err) {
    showToast(err.message, 4000);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Scan 218 Now';
  }
}

$('btnScanNow').addEventListener('click', triggerScanNow);

$('btnSaveCreds').addEventListener('click', async () => {
  const appId = $('inpAppId').value.trim();
  const appSecret = $('inpAppSecret').value.trim();
  if (!appId || !appSecret) return showToast('Enter both Fyers App ID and Secret Key');
  const res = await fetch('/auth/credentials', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId, appSecret })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Failed to save credentials', 4000);
  $('inpAppId').value = '';
  $('inpAppSecret').value = '';
  showToast(`Saved keys (${data.appIdMasked}) securely in Cloudflare KV`);
  fetchState(true);
});

$('btnExchangeManual').addEventListener('click', async () => {
  const codeOrUrl = $('inpManualCode').value.trim();
  if (!codeOrUrl) return showToast('Paste the redirected URL or auth_code first');
  const res = await fetch('/auth/manual-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codeOrUrl })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Token exchange failed', 4500);
  $('inpManualCode').value = '';
  showToast('Fyers V3 token generated and synced across devices!');
  fetchState();
});

$('btnSyncMaster').addEventListener('click', async () => {
  showToast('Streaming NSE_FO.csv from Fyers…');
  const res = await fetch('/api/sync-master', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Master sync failed', 4000);
  showToast(`Synced ${data.count} active F&O stocks (${data.dte} DTE)`);
  if (activeTab === 'universe') fetchUniverse();
});

$('btnUploadEod').addEventListener('click', async () => {
  const file = $('eodFileInput').files?.[0];
  if (!file) return showToast('Select an NSE MWPL / Delivery CSV or JSON file first');
  const text = await file.text();
  const res = await fetch('/api/eod-upload', { method: 'POST', body: text });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Upload failed', 4000);
  showToast(`Uploaded ${data.updatedRows} EOD rows (${data.totalSymbols} symbols in KV)`);
});

$('btnSaveSettings').addEventListener('click', async () => {
  const payload = {
    capital: Number($('inpCapital').value) || 300000,
    maxRiskPct: Number($('inpRiskPct').value) || 1.5,
    maxPortfolioHeatPct: Number($('inpHeatPct').value) || 4.5,
    mode: $('inpMode').value,
    minScoreTrending: Number($('inpMinScoreTrend').value) || 72,
    minScoreChoppy: Number($('inpMinScoreChop').value) || 82,
    maxAtrPct: Number($('inpMaxAtr').value) || 70,
    maxSpreadPct: Number($('inpMaxSpread').value) || 0.75,
    maxIvp: Number($('inpMaxIvp').value) || 75,
    minRR: Number($('inpMinRR').value) || 2.0
  };
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (res.ok) {
    const out = await res.json();
    syncSettingsForm(out.settings);
    showToast('Settings saved to Cloudflare KV');
    fetchState();
  }
});

$('btnCopyRedirect').addEventListener('click', async () => {
  const uri = appState?.auth?.redirectUri || `${window.location.origin}/auth/callback`;
  await navigator.clipboard.writeText(uri);
  showToast(`Copied Redirect URI: ${uri}`);
});

$('btnLogout').addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST' });
  showToast('Fyers token cleared');
  fetchState();
});

function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  $('panelActive').classList.toggle('hidden', activeTab !== 'active');
  $('panelRunnerUps').classList.toggle('hidden', activeTab !== 'runnerUps');
  $('panelRejected').classList.toggle('hidden', activeTab !== 'rejected');
  $('panelUniverse').classList.toggle('hidden', activeTab !== 'universe');
  if (activeTab === 'universe') fetchUniverse();
}

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// Handle OAuth callbacks & PWA Home-Screen Shortcuts (?tab=... & ?action=scan)
const params = new URLSearchParams(window.location.search);
if (params.get('openConfig') === '1') {
  $('configPanel').classList.remove('hidden');
}
if (params.get('tab') && ['active', 'runnerUps', 'rejected', 'universe'].includes(params.get('tab'))) {
  switchTab(params.get('tab'));
}
const shouldAutoScan = params.get('action') === 'scan';

if (params.get('auth') === 'success') {
  showToast('Fyers V3 authenticated across all your devices!');
  history.replaceState({}, '', '/');
} else if (params.get('auth') === 'error') {
  showToast(`Auth notice: ${params.get('msg') || 'failed'}`, 4800);
  history.replaceState({}, '', '/');
} else if (params.has('tab') || params.has('action')) {
  history.replaceState({}, '', '/');
}

fetchState().then(() => {
  if (shouldAutoScan) triggerScanNow();
});
setInterval(() => {
  if (!document.hidden && navigator.onLine) fetchState(true);
}, 60000);
