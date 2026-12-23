/**
 * F&O 4-Slot Execution Desk — Cloudflare Worker Backend v3.1.0 (Math & Systems Audit Build)
 * Option A: Pure Cloudflare Workers + Static Assets + KV + Cron
 * Tuned for Fyers API v3 Standard Plan (5 req/s, 50 req/min, 5,000 req/day)
 *
 * Credentials resolution order:
 *   1. Cloudflare Secrets: env.FYERS_APP_ID / env.FYERS_APP_SECRET / env.FYERS_REDIRECT_URI
 *   2. Server-side KV Vault: auth:credentials (set via Config & Auth UI, never echoed back to client)
 */

const FYERS_AUTH_BASE = 'https://api-t1.fyers.in/api/v3';
const FYERS_DATA_BASE = 'https://api-t1.fyers.in/data';
const FYERS_FO_CSV_URL = 'https://public.fyers.in/sym_details/NSE_FO.csv';

const STANDARD_LIMITS = {
  BATCH_SIZE: 50,
  MIN_DELAY_MS: 260,
  MAX_PER_MINUTE: 42,
  MAX_PER_DAY: 4650,
  MAX_PASS2_FINALISTS: 6,
  MAX_HIST_FETCH_PER_SCAN: 6,
  FETCH_TIMEOUT_MS: 10000
};

// Official NSE Equity / F&O Weekday Trading Holidays (Dec 2026 – Dec 2027)
const NSE_TRADING_HOLIDAYS = new Set([
  '2026-12-25', // Christmas
  '2027-01-26', // Republic Day
  '2027-03-10', // Id-Ul-Fitr (Ramadan Eid)
  '2027-03-22', // Holi
  '2027-03-26', // Good Friday
  '2027-04-14', // Dr. Baba Saheb Ambedkar Jayanti
  '2027-04-15', // Shri Ram Navami
  '2027-04-19', // Shri Mahavir Jayanti
  '2027-05-17', // Bakri Eid
  '2027-06-16', // Moharram
  '2027-10-29'  // Diwali-Laxmi Pujan (Muhurat Trading only)
]);

// Warm isolate memory cache for today's completed-candle daily indicators & next-month expiry epoch
const ISOLATE_CACHE = {
  istDate: null,
  dailyIndicators: new Map(),
  nextExpiryTimestamp: null,
  scanInFlight: false
};

const SECTOR_INDICES = {
  BANKING: 'NSE:NIFTYBANK-INDEX',
  FINANCE: 'NSE:FINNIFTY-INDEX',
  IT: 'NSE:NIFTYIT-INDEX',
  AUTO: 'NSE:NIFTYAUTO-INDEX',
  PHARMA: 'NSE:NIFTYPHARMA-INDEX',
  METAL: 'NSE:NIFTYMETAL-INDEX',
  ENERGY: 'NSE:NIFTYENERGY-INDEX',
  FMCG: 'NSE:NIFTYFMCG-INDEX',
  REALTY: 'NSE:NIFTYREALTY-INDEX',
  INFRA: 'NSE:NIFTYINFRA-INDEX',
  PSE: 'NSE:NIFTYPSE-INDEX',
  CONSUMER: 'NSE:NIFTYCONSUMPTION-INDEX'
};

const STOCK_SECTOR_MAP = {
  HDFCBANK: 'BANKING', ICICIBANK: 'BANKING', SBIN: 'BANKING', KOTAKBANK: 'BANKING', AXISBANK: 'BANKING',
  INDUSINDBK: 'BANKING', BANKBARODA: 'BANKING', PNB: 'BANKING', CANBK: 'BANKING', AUBANK: 'BANKING',
  FEDERALBNK: 'BANKING', IDFCFIRSTB: 'BANKING', BANDHANBNK: 'BANKING', RBLBANK: 'BANKING', YESBANK: 'BANKING',
  UNIONBANK: 'BANKING', INDIANB: 'BANKING',
  BAJFINANCE: 'FINANCE', BAJAJFINSV: 'FINANCE', JIOFIN: 'FINANCE', CHOLAFIN: 'FINANCE', SHRIRAMFIN: 'FINANCE',
  MUTHOOTFIN: 'FINANCE', 'M&MFIN': 'FINANCE', LICHSGFIN: 'FINANCE', PFC: 'FINANCE', RECLTD: 'FINANCE',
  IRFC: 'FINANCE', HDFCLIFE: 'FINANCE', SBILIFE: 'FINANCE', ICICIGI: 'FINANCE', ICICIPRULI: 'FINANCE',
  SBICARD: 'FINANCE', HDFCAMC: 'FINANCE', BSE: 'FINANCE', CDSL: 'FINANCE', MCX: 'FINANCE', ANGELONE: 'FINANCE',
  MANAPPURAM: 'FINANCE', LTF: 'FINANCE', PNBHOUSING: 'FINANCE', HUDCO: 'FINANCE', PAYTM: 'FINANCE', POLICYBZR: 'FINANCE',
  TCS: 'IT', INFY: 'IT', HCLTECH: 'IT', WIPRO: 'IT', TECHM: 'IT', LTIM: 'IT', PERSISTENT: 'IT',
  COFORGE: 'IT', MPHASIS: 'IT', LTTS: 'IT', KPITTECH: 'IT', TATAELXSI: 'IT', OFSS: 'IT', CYIENT: 'IT', BSOFT: 'IT',
  MARUTI: 'AUTO', 'M&M': 'AUTO', TMPV: 'AUTO', 'BAJAJ-AUTO': 'AUTO', EICHERMOT: 'AUTO',
  HEROMOTOCO: 'AUTO', TVSMOTOR: 'AUTO', ASHOKLEY: 'AUTO', BHARATFORG: 'AUTO', MOTHERSON: 'AUTO', BOSCHLTD: 'AUTO',
  EXIDEIND: 'AUTO', SONACOMS: 'AUTO', TIINDIA: 'AUTO', APOLLOTYRE: 'AUTO', MRF: 'AUTO', BALKRISIND: 'AUTO',
  SUNPHARMA: 'PHARMA', CIPLA: 'PHARMA', DRREDDY: 'PHARMA', DIVISLAB: 'PHARMA', LUPIN: 'PHARMA',
  AUROPHARMA: 'PHARMA', ALKEM: 'PHARMA', TORNTPHARM: 'PHARMA', ZYDUSLIFE: 'PHARMA', BIOCON: 'PHARMA',
  GLENMARK: 'PHARMA', GRANULES: 'PHARMA', LAURUSLABS: 'PHARMA', SYNGENE: 'PHARMA', APOLLOHOSP: 'PHARMA', MAXHEALTH: 'PHARMA',
  TATASTEEL: 'METAL', HINDALCO: 'METAL', JSWSTEEL: 'METAL', VEDL: 'METAL', JINDALSTEL: 'METAL',
  NMDC: 'METAL', SAIL: 'METAL', NATIONALUM: 'METAL', HINDZINC: 'METAL', APLAPOLLO: 'METAL', ADANIENT: 'METAL',
  RELIANCE: 'ENERGY', ONGC: 'ENERGY', NTPC: 'ENERGY', POWERGRID: 'ENERGY', COALINDIA: 'ENERGY',
  BPCL: 'ENERGY', IOC: 'ENERGY', HINDPETRO: 'ENERGY', GAIL: 'ENERGY', TATAPOWER: 'ENERGY',
  ADANIGREEN: 'ENERGY', ADANIENSOL: 'ENERGY', ATGL: 'ENERGY', JSWENERGY: 'ENERGY', TORNTPOWER: 'ENERGY',
  NHPC: 'ENERGY', SJVN: 'ENERGY', IEX: 'ENERGY', PETRONET: 'ENERGY', IGL: 'ENERGY', MGL: 'ENERGY', OIL: 'ENERGY',
  HINDUNILVR: 'FMCG', ITC: 'FMCG', NESTLEIND: 'FMCG', BRITANNIA: 'FMCG', TATACONSUM: 'FMCG',
  GODREJCP: 'FMCG', DABUR: 'FMCG', MARICO: 'FMCG', COLPAL: 'FMCG', VBL: 'FMCG', UBL: 'FMCG', UNITDSPR: 'FMCG',
  DLF: 'REALTY', GODREJPROP: 'REALTY', LODHA: 'REALTY', OBEROIRLTY: 'REALTY', PRESTIGE: 'REALTY', PHOENIXLTD: 'REALTY', NBCC: 'REALTY',
  LT: 'INFRA', ULTRACEMCO: 'INFRA', GRASIM: 'INFRA', AMBUJACEM: 'INFRA', SHREECEM: 'INFRA', ACC: 'INFRA',
  DALBHARAT: 'INFRA', ADANIPORTS: 'INFRA', BHARTIARTL: 'INFRA', INDUSTOWER: 'INFRA', IDEA: 'INFRA',
  SIEMENS: 'INFRA', ABB: 'INFRA', CUMMINSIND: 'INFRA', CGPOWER: 'INFRA', BHEL: 'INFRA',
  HAL: 'PSE', BEL: 'PSE', BDL: 'PSE', MAZDOCK: 'PSE', IRCTC: 'PSE', CONCOR: 'PSE', RVNL: 'PSE',
  TRENT: 'CONSUMER', TITAN: 'CONSUMER', ETERNAL: 'CONSUMER', DMART: 'CONSUMER', ASIANPAINT: 'CONSUMER',
  PIDILITIND: 'CONSUMER', HAVELLS: 'CONSUMER', VOLTAS: 'CONSUMER', BLUESTARCO: 'CONSUMER', DIXON: 'CONSUMER',
  AMBER: 'CONSUMER', CROMPTON: 'CONSUMER', POLYCAB: 'CONSUMER', KEI: 'CONSUMER', INDIGO: 'CONSUMER',
  INDHOTEL: 'CONSUMER', JUBLFOOD: 'CONSUMER', NYKAA: 'CONSUMER', KALYANKJIL: 'CONSUMER', PAGEIND: 'CONSUMER',
  NAUKRI: 'CONSUMER', KAYNES: 'CONSUMER', SUPREMEIND: 'CONSUMER', ASTRAL: 'CONSUMER', SRF: 'INFRA', PIIND: 'INFRA', UPL: 'INFRA'
};

const INDEX_UNDERLYINGS = new Set([
  'NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50', 'INDIAVIX'
]);

const DEFAULT_SETTINGS = {
  capital: 300000,
  maxRiskPct: 1.5,
  maxPortfolioHeatPct: 4.5,
  mode: 'AUTO',
  minScoreTrending: 72,
  minScoreChoppy: 82,
  maxAtrPct: 70,
  maxIvp: 75,
  maxSpreadPct: 0.75,
  minRR: 2.0,
  carryMinProfitPct: 15,
  mwplBanLimit: 95,
  mwplCarryCap: 82
};

// -------------------- Precision, Tick Rounding & IST Date Math --------------------

function roundTick(price, tick = 0.05) {
  const n = Number(price);
  if (!Number.isFinite(n)) return 0;
  const step = Number(tick) > 0 ? Number(tick) : 0.05;
  return Number((Math.round(n / step) * step).toFixed(2));
}

function getIstParts(date = new Date()) {
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const dow = d.getUTCDay();
  const minsOfDay = hour * 60 + minute;
  return {
    istDate: `${year}-${month}-${day}`,
    istTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} IST`,
    hour,
    minute,
    dow,
    minsOfDay,
    isWeekday: dow >= 1 && dow <= 5,
    isFriday: dow === 5
  };
}

function istDateFromEpochSec(epochSec) {
  return getIstParts(new Date(Number(epochSec) * 1000)).istDate;
}

function dateOffsetYmd(istDateStr, deltaDays) {
  const [y, m, d] = istDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getSessionWindow(ist = getIstParts()) {
  const m = ist.minsOfDay;
  if (!ist.isWeekday || NSE_TRADING_HOLIDAYS.has(ist.istDate)) {
    return { id: 'WEEKEND', label: 'Market Holiday / Weekend', allowNewEntries: false, rvolMin: 1.5, cadenceMin: 0 };
  }
  if (m < 9 * 60 + 15) return { id: 'PRE_MARKET', label: 'Pre-Market Sync', allowNewEntries: false, rvolMin: 1.5, cadenceMin: 0 };
  if (m < 9 * 60 + 25) return { id: 'OPEN_STABILIZE', label: 'Opening Stabilization (9:15–9:25 · Observe Only)', allowNewEntries: false, rvolMin: 1.6, cadenceMin: 2 };
  if (m < 11 * 60 + 15) return { id: 'PRIME_1', label: 'Prime Momentum Window 1 (9:25–11:15)', allowNewEntries: true, rvolMin: 1.4, cadenceMin: 2 };
  if (m < 13 * 60 + 30) return { id: 'MIDDAY', label: 'Midday Caution (11:15–1:30 · RVOL ≥ 1.35x)', allowNewEntries: true, rvolMin: 1.35, cadenceMin: 4 };
  if (m < 14 * 60 + 55) return { id: 'PRIME_2', label: 'Prime Swing Window 2 (1:30–2:55)', allowNewEntries: true, rvolMin: 1.4, cadenceMin: 2 };
  if (m <= 15 * 60 + 28) return { id: 'CARRY_AUDIT', label: '3:05 PM Carry-Forward Audit (No New Intraday)', allowNewEntries: false, rvolMin: 1.5, cadenceMin: 4 };
  return { id: 'AFTER_HOURS', label: 'Market Closed', allowNewEntries: false, rvolMin: 1.5, cadenceMin: 0 };
}

/**
 * Piecewise U-shaped NSE intraday cumulative volume curve (9:15 = 555m to 15:30 = 930m).
 * Returns 1.0 outside regular hours so pre-market/after-hours manual scans against full-day volume
 * never artificially inflate RVOL or projected turnover by 20x.
 */
function expectedSessionVolumeFraction(minsOfDay) {
  if (minsOfDay < 555 || minsOfDay >= 930) return 1.0;
  const elapsed = minsOfDay - 555;
  if (elapsed <= 30) return 0.05 + (elapsed / 30) * 0.14;          // 9:15..9:45  -> 5%..19%
  if (elapsed <= 120) return 0.19 + ((elapsed - 30) / 90) * 0.27;  // 9:45..11:15 -> 19%..46%
  if (elapsed <= 255) return 0.46 + ((elapsed - 120) / 135) * 0.22;// 11:15..13:30 -> 46%..68%
  return 0.68 + ((elapsed - 255) / 120) * 0.32;                    // 13:30..15:30 -> 68%..100%
}

function nextSixThirtyAmIstEpoch(now = new Date()) {
  const ist = getIstParts(now);
  const today0100Utc = Date.UTC(
    Number(ist.istDate.slice(0, 4)),
    Number(ist.istDate.slice(5, 7)) - 1,
    Number(ist.istDate.slice(8, 10)),
    1, 0, 0
  );
  if (now.getTime() < today0100Utc) return today0100Utc;
  return today0100Utc + 24 * 60 * 60 * 1000;
}

function tradingDaysBetween(nowMs, expirySec) {
  if (!expirySec || !Number.isFinite(Number(expirySec))) return 12;
  const IST_OFFSET = 5.5 * 60 * 60 * 1000;
  const startIst = new Date(nowMs + IST_OFFSET);
  const endIst = new Date(Number(expirySec) * 1000 + IST_OFFSET);

  const cur = new Date(Date.UTC(startIst.getUTCFullYear(), startIst.getUTCMonth(), startIst.getUTCDate()));
  const end = new Date(Date.UTC(endIst.getUTCFullYear(), endIst.getUTCMonth(), endIst.getUTCDate()));
  if (cur > end) return 0;

  const minsToday = startIst.getUTCHours() * 60 + startIst.getUTCMinutes();
  if (minsToday >= 15 * 60 + 30) {
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  let days = 0;
  while (cur <= end) {
    const dow = cur.getUTCDay();
    if (dow >= 1 && dow <= 5) {
      const ymd = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}-${String(cur.getUTCDate()).padStart(2, '0')}`;
      if (!NSE_TRADING_HOLIDAYS.has(ymd)) days++;
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return days;
}

function parseExpiryToEpochSec(raw) {
  if (!raw) return 0;
  const trimmed = String(raw).trim();
  if (/^\d{9,13}$/.test(trimmed)) {
    const n = Number(trimmed);
    return n > 1e12 ? Math.floor(n / 1000) : n;
  }
  const dmy = /^(\d{2})-(\d{2})-(\d{4})$/.exec(trimmed);
  if (dmy) {
    return Math.floor(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]), 10, 0, 0) / 1000);
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

// -------------------- Crypto, Credentials & Settings Helpers --------------------

async function sha256Hex(str) {
  const data = new TextEncoder().encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hashBuffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function resolveFyersCredentials(env, origin) {
  const envAppId = (env.FYERS_APP_ID || '').trim();
  const envSecret = (env.FYERS_APP_SECRET || '').trim();
  const envRedirect = (env.FYERS_REDIRECT_URI || '').trim();

  if (envAppId && envSecret) {
    return {
      appId: envAppId,
      appSecret: envSecret,
      redirectUri: envRedirect || `${origin}/auth/callback`,
      source: 'CLOUDFLARE_SECRET'
    };
  }

  const kvCreds = await env.SCANNER_KV.get('auth:credentials', 'json');
  const kvAppId = (kvCreds?.appId || '').trim();
  const kvSecret = (kvCreds?.appSecret || '').trim();
  const kvRedirect = (kvCreds?.redirectUri || '').trim();

  return {
    appId: kvAppId,
    appSecret: kvSecret,
    redirectUri: kvRedirect || envRedirect || `${origin}/auth/callback`,
    source: kvAppId && kvSecret ? 'KV_VAULT' : 'NONE'
  };
}

function sanitizeSettings(input = {}) {
  const clamp = (val, lo, hi, fallback) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
  };
  return {
    capital: clamp(input.capital, 25000, 50000000, DEFAULT_SETTINGS.capital),
    maxRiskPct: clamp(input.maxRiskPct, 0.25, 10, DEFAULT_SETTINGS.maxRiskPct),
    maxPortfolioHeatPct: clamp(input.maxPortfolioHeatPct, 1, 20, DEFAULT_SETTINGS.maxPortfolioHeatPct),
    mode: input.mode === 'DEMO' ? 'DEMO' : 'AUTO',
    minScoreTrending: clamp(input.minScoreTrending, 50, 95, DEFAULT_SETTINGS.minScoreTrending),
    minScoreChoppy: clamp(input.minScoreChoppy, 60, 95, DEFAULT_SETTINGS.minScoreChoppy),
    maxAtrPct: clamp(input.maxAtrPct, 40, 100, DEFAULT_SETTINGS.maxAtrPct),
    maxIvp: clamp(input.maxIvp, 35, 95, DEFAULT_SETTINGS.maxIvp),
    maxSpreadPct: clamp(input.maxSpreadPct, 0.25, 3.0, DEFAULT_SETTINGS.maxSpreadPct),
    minRR: clamp(input.minRR, 1.2, 4.0, DEFAULT_SETTINGS.minRR),
    carryMinProfitPct: clamp(input.carryMinProfitPct, 5, 50, DEFAULT_SETTINGS.carryMinProfitPct),
    mwplBanLimit: clamp(input.mwplBanLimit, 85, 100, DEFAULT_SETTINGS.mwplBanLimit),
    mwplCarryCap: clamp(input.mwplCarryCap, 70, 94, DEFAULT_SETTINGS.mwplCarryCap)
  };
}

// -------------------- Batched In-Memory Quota Guard (1 KV Write per Scan) --------------------

async function loadQuotaSession(env) {
  const { istDate } = getIstParts();
  const key = `quota:${istDate}`;
  const raw = await env.SCANNER_KV.get(key, 'json');
  const nowMin = Math.floor(Date.now() / 60000);
  const state = raw
    ? {
        istDate,
        dayCount: Number(raw.dayCount || 0),
        minuteEpoch: nowMin,
        minuteCount: raw.minuteEpoch === nowMin ? Number(raw.minuteCount || 0) : 0
      }
    : { istDate, dayCount: 0, minuteEpoch: nowMin, minuteCount: 0 };

  let dirty = false;

  return {
    remainingInMinute() {
      const curMin = Math.floor(Date.now() / 60000);
      const used = state.minuteEpoch === curMin ? state.minuteCount : 0;
      return Math.max(0, STANDARD_LIMITS.MAX_PER_MINUTE - used);
    },
    checkAndReserve() {
      const curMin = Math.floor(Date.now() / 60000);
      if (state.minuteEpoch !== curMin) {
        state.minuteEpoch = curMin;
        state.minuteCount = 0;
      }
      if (state.dayCount >= STANDARD_LIMITS.MAX_PER_DAY) {
        throw new Error(`Daily Fyers Standard safety cap (${STANDARD_LIMITS.MAX_PER_DAY}/5000) reached.`);
      }
      if (state.minuteCount >= STANDARD_LIMITS.MAX_PER_MINUTE) {
        throw new Error(`Per-minute Fyers Standard safety cap (${STANDARD_LIMITS.MAX_PER_MINUTE}/50) reached. Cooldown active.`);
      }
      state.dayCount += 1;
      state.minuteCount += 1;
      dirty = true;
    },
    snapshot() {
      const curMin = Math.floor(Date.now() / 60000);
      return {
        istDate: state.istDate,
        dayCount: state.dayCount,
        minuteEpoch: curMin,
        minuteCount: state.minuteEpoch === curMin ? state.minuteCount : 0,
        limitDay: 5000,
        limitMin: 50
      };
    },
    async flush() {
      if (!dirty) return;
      dirty = false;
      await env.SCANNER_KV.put(key, JSON.stringify(state), { expirationTtl: 172800 });
    }
  };
}

// -------------------- Fyers V3 Data REST Client (GET-Native, Timeout & 429 Resilient) --------------------

async function fyersDataGet(env, appId, authToken, quotaSession, path, query = {}, allowRetry = true) {
  quotaSession.checkAndReserve();

  const url = new URL(`${FYERS_DATA_BASE}${path}`);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `${appId}:${authToken}`,
      Accept: 'application/json'
    },
    signal: AbortSignal.timeout(STANDARD_LIMITS.FETCH_TIMEOUT_MS)
  });

  if (res.status === 401 || res.status === 403) {
    await env.SCANNER_KV.delete('auth:token');
    throw new Error('Fyers access token expired or unauthorized (HTTP 401). Please log in again.');
  }

  if (res.status === 429) {
    if (allowRetry) {
      await sleep(1250);
      return fyersDataGet(env, appId, authToken, quotaSession, path, query, false);
    }
    throw new Error('Fyers HTTP 429 rate-limit encountered. Cooldown engaged.');
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error(`Invalid JSON from Fyers ${path} (HTTP ${res.status})`);
  }

  const errCode = Number(payload?.code);
  if (errCode === -8 || errCode === -15 || errCode === -16 || errCode === -17) {
    await env.SCANNER_KV.delete('auth:token');
    throw new Error('Fyers access token expired (daily 6:30 AM IST reset). Please log in again.');
  }
  if (errCode === -429 || errCode === 429) {
    if (allowRetry) {
      await sleep(1250);
      return fyersDataGet(env, appId, authToken, quotaSession, path, query, false);
    }
    throw new Error('Fyers API rate-limit code (-429). Cooldown engaged.');
  }
  if (payload?.s === 'error') {
    throw new Error(payload?.message || `Fyers error (${payload?.code ?? 'unknown'}) on ${path}`);
  }

  return payload;
}

/**
 * Official Fyers V3 GET /data/quotes (max 50 comma-separated symbols per request).
 */
async function fetchQuotesBatched(env, appId, token, quotaSession, symbols) {
  const unique = [...new Set(symbols.filter(Boolean))];
  const out = {};
  for (let i = 0; i < unique.length; i += STANDARD_LIMITS.BATCH_SIZE) {
    const batch = unique.slice(i, i + STANDARD_LIMITS.BATCH_SIZE);
    const data = await fyersDataGet(env, appId, token, quotaSession, '/quotes', {
      symbols: batch.join(',')
    });
    if (Array.isArray(data?.d)) {
      for (const item of data.d) {
        if (item?.s === 'ok' && item?.n && item?.v && typeof item.v.lp === 'number') {
          out[item.n] = item.v;
        }
      }
    }
    if (i + STANDARD_LIMITS.BATCH_SIZE < unique.length) {
      await sleep(STANDARD_LIMITS.MIN_DELAY_MS);
    }
  }
  return out;
}

async function fetchFuturesDepth(env, appId, token, quotaSession, futSymbol) {
  const data = await fyersDataGet(env, appId, token, quotaSession, '/depth', {
    symbol: futSymbol,
    ohlcv_flag: 1
  });
  const entry = data?.d?.[futSymbol];
  if (!entry) return null;
  const oi = Number(entry.oi || 0);
  const pdoi = Number(entry.pdoi || 0);
  let oiPct = Number(entry.oipercent);
  if (!Number.isFinite(oiPct)) {
    oiPct = pdoi > 0 ? Number((((oi - pdoi) / pdoi) * 100).toFixed(2)) : 0;
  }
  return {
    oi,
    pdoi,
    oiChg: oi - pdoi,
    oiPct: Number(oiPct.toFixed(2)),
    totalBuyQty: Number(entry.totalbuyqty || 0),
    totalSellQty: Number(entry.totalsellqty || 0)
  };
}

/**
 * Compute real Daily Wilder ATR(14), EMA(20), EMA(50), Annualized HV(20), ADV(20), PDH/PDL, 10D Swing High/Low
 * strictly from COMPLETED daily candles prior to todayIstDate.
 */
function computeIndicatorsFromDailyCandles(candles, todayIstDate) {
  if (!Array.isArray(candles) || candles.length < 15) return null;

  const completed = candles
    .filter((c) => Array.isArray(c) && c.length >= 6 && istDateFromEpochSec(c[0]) < todayIstDate)
    .sort((a, b) => a[0] - b[0]);

  if (completed.length < 15) return null;

  const closes = completed.map((c) => Number(c[4]));
  const highs = completed.map((c) => Number(c[2]));
  const lows = completed.map((c) => Number(c[3]));
  const vols = completed.map((c) => Number(c[5]));
  const n = completed.length;

  // 1. Wilder's 14-Day ATR
  const trs = [];
  for (let i = 1; i < n; i++) {
    const hl = highs[i] - lows[i];
    const hc = Math.abs(highs[i] - closes[i - 1]);
    const lc = Math.abs(lows[i] - closes[i - 1]);
    trs.push(Math.max(hl, hc, lc));
  }
  let atr = trs.slice(0, 14).reduce((s, v) => s + v, 0) / 14;
  for (let i = 14; i < trs.length; i++) {
    atr = (atr * 13 + trs[i]) / 14;
  }

  // 2. Standard EMA helper
  const calcEma = (arr, period) => {
    if (arr.length <= period) return arr.reduce((s, v) => s + v, 0) / arr.length;
    const k = 2 / (period + 1);
    let ema = arr.slice(0, period).reduce((s, v) => s + v, 0) / period;
    for (let i = period; i < arr.length; i++) {
      ema = arr[i] * k + ema * (1 - k);
    }
    return ema;
  };
  const ema20 = calcEma(closes, 20);
  const ema50 = calcEma(closes, 50);

  // 3. 20-Day Annualized Historical Volatility (HV20 %)
  const logRets = [];
  const startRet = Math.max(1, n - 20);
  for (let i = startRet; i < n; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) {
      logRets.push(Math.log(closes[i] / closes[i - 1]));
    }
  }
  let hv20 = null;
  if (logRets.length >= 10) {
    const mean = logRets.reduce((s, v) => s + v, 0) / logRets.length;
    const variance = logRets.reduce((s, v) => s + (v - mean) ** 2, 0) / (logRets.length - 1);
    hv20 = Number((Math.sqrt(variance) * Math.sqrt(252) * 100).toFixed(1));
  }

  // 4. 20-Day Average Daily Volume (ADV20) & Structural Levels
  const recentVols = vols.slice(-20);
  const adv20 = Math.round(recentVols.reduce((s, v) => s + v, 0) / recentVols.length);
  const pdh = highs[n - 1];
  const pdl = lows[n - 1];
  const pdc = closes[n - 1];
  const high10d = Math.max(...highs.slice(-10));
  const low10d = Math.min(...lows.slice(-10));

  return {
    atr14: Number(atr.toFixed(2)),
    ema20: Number(ema20.toFixed(2)),
    ema50: Number(ema50.toFixed(2)),
    hv20,
    adv20,
    pdh: roundTick(pdh),
    pdl: roundTick(pdl),
    pdc: roundTick(pdc),
    high10d: roundTick(high10d),
    low10d: roundTick(low10d)
  };
}

// -------------------- Streaming NSE_FO.csv Parser (~218 F&O Stocks) --------------------

async function syncSymbolMaster(env) {
  const res = await fetch(FYERS_FO_CSV_URL, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download NSE_FO.csv (HTTP ${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  const futuresByUnderlying = new Map();

  const processLine = (line) => {
    if (!line || line.length < 20) return;
    if (line.indexOf('FUT,') === -1) return;
    const cols = splitCsvLine(line);
    if (cols.length < 18) return;

    const optType = (cols[16] || '').trim();
    if (optType !== 'XX') return;

    const ticker = (cols[9] || '').trim();
    if (!ticker.startsWith('NSE:') || !ticker.endsWith('FUT')) return;

    const underlying = (cols[13] || '').trim().toUpperCase();
    if (!underlying || INDEX_UNDERLYINGS.has(underlying)) return;

    const lotSize = parseInt(cols[3], 10) || 0;
    const tickSize = parseFloat(cols[4]) || 0.05;
    const expiryEpoch = parseExpiryToEpochSec(cols[8]);
    if (!lotSize || !expiryEpoch) return;

    if (!futuresByUnderlying.has(underlying)) futuresByUnderlying.set(underlying, []);
    futuresByUnderlying.get(underlying).push({
      futSymbol: ticker,
      expiryEpoch,
      lotSize,
      tickSize
    });
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      processLine(line);
    }
  }
  if (buffer.trim()) processLine(buffer.trim());

  const nowMs = Date.now();
  const stocks = [];
  const frontExpiries = [];
  const nextExpiries = [];

  for (const [underlying, contracts] of futuresByUnderlying.entries()) {
    const valid = contracts
      .filter((c) => c.expiryEpoch * 1000 > nowMs - 12 * 3600 * 1000)
      .sort((a, b) => a.expiryEpoch - b.expiryEpoch);
    if (!valid.length) continue;

    const front = valid[0];
    const next = valid[1] || valid[0];
    frontExpiries.push(front.expiryEpoch);
    nextExpiries.push(next.expiryEpoch);

    stocks.push({
      symbol: underlying,
      spotSymbol: `NSE:${underlying}-EQ`,
      frontFut: front.futSymbol,
      frontExpiry: front.expiryEpoch,
      frontLot: front.lotSize,
      nextFut: next.futSymbol,
      nextExpiry: next.expiryEpoch,
      nextLot: next.lotSize,
      tickSize: front.tickSize,
      sector: STOCK_SECTOR_MAP[underlying] || 'BROAD_MARKET'
    });
  }

  stocks.sort((a, b) => a.symbol.localeCompare(b.symbol));
  frontExpiries.sort((a, b) => a - b);
  nextExpiries.sort((a, b) => a - b);

  const medianFront = frontExpiries.length ? frontExpiries[Math.floor(frontExpiries.length / 2)] : null;
  const medianNext = nextExpiries.length ? nextExpiries[Math.floor(nextExpiries.length / 2)] : null;

  const ist = getIstParts();
  const master = {
    syncedAt: new Date().toISOString(),
    istDate: ist.istDate,
    count: stocks.length,
    frontExpiry: medianFront,
    nextExpiry: medianNext,
    dte: medianFront ? tradingDaysBetween(nowMs, medianFront) : 12,
    stocks
  };

  await env.SCANNER_KV.put('master:fo', JSON.stringify(master), { expirationTtl: 86400 * 3 });
  return master;
}

// -------------------- NSE EOD Parser (MWPL / Delivery / ATR Upload) --------------------

function parseNseEodUpload(text, existingMap = {}, mwplBanLimit = 95) {
  const map = { ...existingMap };
  const trimmed = text.trim();
  if (!trimmed) return { count: 0, map };

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    const items = Array.isArray(parsed) ? parsed : Object.entries(parsed).map(([symbol, v]) => ({ symbol, ...v }));
    for (const row of items) {
      const sym = String(row.symbol || row.SYMBOL || '').trim().toUpperCase();
      if (!sym) continue;
      map[sym] = { ...(map[sym] || {}), ...row, symbol: sym };
      if (Number(map[sym].mwpl) >= mwplBanLimit) map[sym].ban = true;
    }
    return { count: items.length, map };
  }

  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { count: 0, map };
  const headers = splitCsvLine(lines[0]).map((h) => h.trim().toUpperCase());

  const findCol = (candidates) => headers.findIndex((h) => candidates.some((c) => h.includes(c)));
  const iSym = findCol(['SYMBOL', 'NSE SYMBOL', 'UNDERLYING']);
  const iMwpl = findCol(['MWPL', 'USED LIMIT', '% OF MWPL']);
  const iOi = findCol(['COMBINED OPEN INTEREST', 'NSE OPEN INTEREST']);
  const iDeliv = findCol(['DELIV_PER', 'DELIVERY', 'DELIV']);
  const iAtr = findCol(['ATR14', 'ATR']);
  const iEma20 = findCol(['EMA20', '20EMA']);
  const iEma50 = findCol(['EMA50', '50EMA']);
  const iHv = findCol(['HV20', 'HIST_VOL']);
  const iIvp = findCol(['IVP', 'IV_PCT']);
  const iEarn = findCol(['EARNINGS', 'EVENT_DAYS']);
  const iBan = findCol(['BAN']);

  let updated = 0;
  for (let r = 1; r < lines.length; r++) {
    const cols = splitCsvLine(lines[r]).map((c) => c.trim());
    const sym = (cols[iSym >= 0 ? iSym : 0] || '').toUpperCase();
    if (!sym || sym.length > 20) continue;

    const prev = map[sym] || { symbol: sym };
    if (iMwpl >= 0) {
      const val = parseFloat(cols[iMwpl].replace('%', ''));
      if (Number.isFinite(val)) {
        if (val <= 150) {
          prev.mwpl = val;
        } else if (iOi >= 0) {
          const oiVal = parseFloat(cols[iOi]);
          if (Number.isFinite(oiVal) && val > 0) prev.mwpl = Number(((oiVal / val) * 100).toFixed(1));
        }
      }
    }
    if (iBan >= 0) {
      const b = cols[iBan].toUpperCase();
      prev.ban = b === 'YES' || b === 'TRUE' || b === '1' || b === 'BAN';
    }
    if (iDeliv >= 0 && Number.isFinite(parseFloat(cols[iDeliv]))) prev.delivery3d = parseFloat(cols[iDeliv]);
    if (iAtr >= 0 && Number.isFinite(parseFloat(cols[iAtr]))) prev.atr14 = parseFloat(cols[iAtr]);
    if (iEma20 >= 0 && Number.isFinite(parseFloat(cols[iEma20]))) prev.ema20 = parseFloat(cols[iEma20]);
    if (iEma50 >= 0 && Number.isFinite(parseFloat(cols[iEma50]))) prev.ema50 = parseFloat(cols[iEma50]);
    if (iHv >= 0 && Number.isFinite(parseFloat(cols[iHv]))) prev.hv20 = parseFloat(cols[iHv]);
    if (iIvp >= 0 && Number.isFinite(parseFloat(cols[iIvp]))) prev.ivp = parseFloat(cols[iIvp]);
    if (iEarn >= 0 && Number.isFinite(parseInt(cols[iEarn], 10))) prev.earningsDays = parseInt(cols[iEarn], 10);

    if (Number(prev.mwpl) >= mwplBanLimit) prev.ban = true;
    map[sym] = prev;
    updated++;
  }
  return { count: updated, map };
}

// -------------------- Market Regime & Carry-Forward Gatekeeper --------------------

function classifyRegime(niftyQ, vixQ, advCount, decCount, settings) {
  const vix = Number(vixQ?.lp || 13.8);
  const vixChp = Number(vixQ?.chp || 0);
  const niftyChp = Number(niftyQ?.chp || 0);
  const niftyLp = Number(niftyQ?.lp || 0);
  const niftyAtp = Number(niftyQ?.atp || 0);
  const adRatio = decCount > 0 ? advCount / decCount : advCount;

  if (vix > 20 || vixChp > 8) {
    return {
      code: 'HIGH_VIX',
      label: 'High-Volatility / Event',
      bias: niftyChp >= 0 ? 'BULLISH' : 'BEARISH',
      minScore: Math.max(settings.minScoreTrending + 6, 78),
      maxFreshSlots: 3,
      sizeScale: 0.6,
      targetDelta: 0.58,
      deltaMin: 0.52,
      deltaMax: 0.65,
      niftyLp,
      niftyChp: Number(niftyChp.toFixed(2)),
      vix: Number(vix.toFixed(2)),
      vixChp: Number(vixChp.toFixed(2)),
      advCount,
      decCount,
      adRatio: Number(adRatio.toFixed(2))
    };
  }

  // Index quotes often omit `atp`, so also detect clear trend days via breadth + % move
  const trending =
    Math.abs(niftyChp) >= 0.75 ||
    (Math.abs(niftyChp) >= 0.40 && (adRatio >= 1.55 || adRatio <= 0.65)) ||
    (niftyLp > 0 && niftyAtp > 0 && Math.abs((niftyLp - niftyAtp) / niftyAtp) * 100 >= 0.25);

  if (trending) {
    return {
      code: 'TRENDING',
      label: niftyChp >= 0 ? 'Trending Bullish' : 'Trending Bearish',
      bias: niftyChp >= 0 ? 'BULLISH' : 'BEARISH',
      minScore: settings.minScoreTrending,
      maxFreshSlots: 4,
      sizeScale: 1.0,
      targetDelta: 0.56,
      deltaMin: 0.50,
      deltaMax: 0.62,
      niftyLp,
      niftyChp: Number(niftyChp.toFixed(2)),
      vix: Number(vix.toFixed(2)),
      vixChp: Number(vixChp.toFixed(2)),
      advCount,
      decCount,
      adRatio: Number(adRatio.toFixed(2))
    };
  }

  return {
    code: 'CHOPPY',
    label: 'Choppy / Rangebound',
    bias: 'NEUTRAL',
    minScore: settings.minScoreChoppy,
    maxFreshSlots: 2,
    sizeScale: 0.85,
    targetDelta: 0.60,
    deltaMin: 0.55,
    deltaMax: 0.65,
    niftyLp,
    niftyChp: Number(niftyChp.toFixed(2)),
    vix: Number(vix.toFixed(2)),
    vixChp: Number(vixChp.toFixed(2)),
    advCount,
    decCount,
    adRatio: Number(adRatio.toFixed(2))
  };
}

function classifyFuturesOi(chp, oiPct) {
  if (!Number.isFinite(oiPct)) return { tag: 'OI Unverified', freshBuildup: false, score: 5 };
  if (chp >= 0 && oiPct >= 1.8) return { tag: `Long Buildup (+${oiPct}% OI)`, freshBuildup: true, score: 10 };
  if (chp < 0 && oiPct >= 1.8) return { tag: `Short Buildup (+${oiPct}% OI)`, freshBuildup: true, score: 10 };
  if (chp >= 0 && oiPct <= -1.0) return { tag: `Short Covering (${oiPct}% OI · Intraday)`, freshBuildup: false, score: 4 };
  if (chp < 0 && oiPct <= -1.0) return { tag: `Long Unwinding (${oiPct}% OI · Intraday)`, freshBuildup: false, score: 4 };
  return { tag: `Moderate OI (${oiPct >= 0 ? '+' : ''}${oiPct}%)`, freshBuildup: oiPct > 0.5, score: oiPct > 0.5 ? 7 : 5 };
}

function evaluateCarryForwardGate(pos, spotQ, optLtp, eod, ist, fallbackDte, settings) {
  const spotLp = Number(spotQ?.lp || pos.entrySpot);
  const spotHigh = Number(spotQ?.high_price || spotLp);
  const spotLow = Number(spotQ?.low_price || spotLp);
  const spotAtp = Number(spotQ?.atp || spotLp);
  const spotChp = Number(spotQ?.chp || 0);

  let closePosPct;
  if (spotHigh - spotLow < 0.01) {
    closePosPct = spotChp >= 0 ? 100 : 0;
  } else {
    closePosPct = ((spotLp - spotLow) / (spotHigh - spotLow)) * 100;
  }

  const pnlPct = pos.entryOpt > 0 ? ((optLtp - pos.entryOpt) / pos.entryOpt) * 100 : 0;
  const isCE = pos.type === 'CE';
  const minProfit = ist.isFriday ? 25 : settings.carryMinProfitPct;
  const mwpl = Number.isFinite(Number(eod?.mwpl)) ? Number(eod.mwpl) : null;
  const earnDays = Number.isFinite(Number(eod?.earningsDays)) ? Number(eod.earningsDays) : null;
  const holdDay = Number(pos.holdDay || 1);
  const contractDte = pos.expiryEpoch ? tradingDaysBetween(Date.now(), pos.expiryEpoch) : fallbackDte;

  const mwplOk = mwpl === null || mwpl < settings.mwplCarryCap;
  const eventOk = earnDays === null || earnDays > 3;

  const checks = [
    {
      id: 'profit',
      label: `Profit Cushion (≥ +${minProfit}%)`,
      pass: pnlPct >= minProfit,
      value: `${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%`
    },
    {
      id: 'close',
      label: isCE ? 'Strong Close (Top 25% & ≥ VWAP)' : 'Weak Close (Bottom 25% & ≤ VWAP)',
      pass: isCE ? (closePosPct >= 75 && spotLp >= spotAtp) : (closePosPct <= 25 && spotLp <= spotAtp),
      value: `${closePosPct.toFixed(0)}% of range`
    },
    {
      id: 'overnight',
      label: `Overnight Risk (MWPL < ${settings.mwplCarryCap}%, No Event ≤ 3d)`,
      pass: mwplOk && eventOk,
      value: `${mwpl !== null ? `MWPL ${mwpl}%` : 'MWPL Verify EOD'} · ${earnDays !== null ? `Event ${earnDays}d` : 'No Flag'}`
    },
    {
      id: 'timestop',
      label: '3-Day Time-Stop (Day 1 or Day 2 only)',
      pass: holdDay < 3,
      value: `Day ${holdDay} of 3`
    },
    {
      id: 'weekend',
      label: ist.isFriday ? 'Friday Gate (Delta ≥ 0.55 & DTE ≥ 10)' : 'Weekday Carry (No Weekend Decay)',
      pass: !ist.isFriday || (Math.abs(pos.delta || 0.55) >= 0.55 && contractDte >= 10),
      value: ist.isFriday ? `Δ ${Math.abs(pos.delta || 0.55).toFixed(2)} · ${contractDte} DTE` : `Mon–Thu (${contractDte} DTE)`
    }
  ];

  const canCarry = checks.every((c) => c.pass);
  return {
    canCarry,
    verdict: canCarry ? 'ELIGIBLE TO CARRY FORWARD' : 'EXIT INTRADAY BEFORE 3:20 PM',
    pnlPct: Number(pnlPct.toFixed(1)),
    contractDte,
    checks
  };
}

// -------------------- 6-Layer Live 2-Pass Scanner Engine --------------------

async function runLiveFullScan(env, appId, token, settings) {
  if (ISOLATE_CACHE.scanInFlight) {
    const cached = await env.SCANNER_KV.get('scan:latest', 'json');
    if (cached) return cached;
  }
  const existingLock = await env.SCANNER_KV.get('scan:lock');
  if (existingLock) {
    const cached = await env.SCANNER_KV.get('scan:latest', 'json');
    if (cached) return cached;
  }

  const quotaSession = await loadQuotaSession(env);

  // Guard against Cron + Manual scan collisions inside the same 60s window
  const remMin = quotaSession.remainingInMinute();
  if (remMin < 22) {
    const secToNextMin = 60 - Math.floor((Date.now() % 60000) / 1000);
    if (secToNextMin <= 14) {
      await sleep((secToNextMin + 1) * 1000);
    } else {
      throw new Error(`Fyers per-minute quota cooldown (${remMin} calls left this minute). Retry in ~${secToNextMin}s.`);
    }
  }

  ISOLATE_CACHE.scanInFlight = true;
  await env.SCANNER_KV.put('scan:lock', String(Date.now()), { expirationTtl: 60 });

  try {
    const nowMs = Date.now();
    const ist = getIstParts(new Date(nowMs));
    const session = getSessionWindow(ist);
    const isLiveMarket = !['WEEKEND', 'PRE_MARKET', 'AFTER_HOURS'].includes(session.id);

    if (ISOLATE_CACHE.istDate !== ist.istDate) {
      ISOLATE_CACHE.istDate = ist.istDate;
      ISOLATE_CACHE.dailyIndicators.clear();
      ISOLATE_CACHE.nextExpiryTimestamp = null;
    }

    // 1. Load or sync ~218-stock master
    let master = await env.SCANNER_KV.get('master:fo', 'json');
    if (!master || master.istDate !== ist.istDate || !master.stocks?.length) {
      master = await syncSymbolMaster(env);
    }
    const frontDte = master.frontExpiry ? tradingDaysBetween(nowMs, master.frontExpiry) : master.dte;
    // Roll to next month only in the final 3 trading days (prevents illiquid early rollover)
    const useNextMonth = frontDte <= 3;
    const activeDte = useNextMonth && master.nextExpiry
      ? tradingDaysBetween(nowMs, master.nextExpiry)
      : frontDte;

    // 2. Load today's optional NSE EOD upload & cached daily history indicators
    const [eodWrap, storedDailyHist] = await Promise.all([
      env.SCANNER_KV.get(`eod:nse:${ist.istDate}`, 'json'),
      env.SCANNER_KV.get(`hist:daily:${ist.istDate}`, 'json')
    ]);
    const eodMap = eodWrap?.map || {};
    const dailyHistObj = storedDailyHist || {};
    for (const [sym, ind] of Object.entries(dailyHistObj)) {
      if (!ISOLATE_CACHE.dailyIndicators.has(sym)) {
        ISOLATE_CACHE.dailyIndicators.set(sym, ind);
      }
    }
    let dailyHistDirty = false;

    // 3. Macro & Sector Index Quotes (1 GET /data/quotes call)
    const macroSymbols = ['NSE:NIFTY50-INDEX', 'NSE:INDIAVIX-INDEX', ...Object.values(SECTOR_INDICES)];
    const macroQuotes = await fetchQuotesBatched(env, appId, token, quotaSession, macroSymbols);
    await sleep(STANDARD_LIMITS.MIN_DELAY_MS);

    // 4. Pass 1: Fetch ALL ~218 Spot + Front/Next Futures Quotes (10 GET /data/quotes calls)
    const spotSymbols = master.stocks.map((s) => s.spotSymbol);
    const futSymbols = master.stocks.map((s) => (useNextMonth ? s.nextFut : s.frontFut));

    const spotQuotes = await fetchQuotesBatched(env, appId, token, quotaSession, spotSymbols);
    await sleep(STANDARD_LIMITS.MIN_DELAY_MS);
    const futQuotes = await fetchQuotesBatched(env, appId, token, quotaSession, futSymbols);

    let advCount = 0;
    let decCount = 0;
    for (const s of master.stocks) {
      const q = spotQuotes[s.spotSymbol];
      if (!q) continue;
      if ((q.chp || 0) >= 0) advCount++;
      else decCount++;
    }

    const niftyQ = macroQuotes['NSE:NIFTY50-INDEX'] || {};
    const vixQ = macroQuotes['NSE:INDIAVIX-INDEX'] || {};
    const regime = classifyRegime(niftyQ, vixQ, advCount, decCount, settings);
    const scoreCutoff = regime.minScore;
    const minMovePct = session.id === 'MIDDAY' ? 1.0 : 0.75;
    const volFrac = expectedSessionVolumeFraction(ist.minsOfDay);

    const pass1Rejected = [];
    const pass2Rejected = [];
    const pass1Candidates = [];

    for (const st of master.stocks) {
      const sq = spotQuotes[st.spotSymbol];
      const futSym = useNextMonth ? st.nextFut : st.frontFut;
      const fq = futQuotes[futSym];
      if (!sq || !sq.lp || sq.lp <= 0) continue;

      const eod = eodMap[st.symbol] || {};
      const cachedInd = ISOLATE_CACHE.dailyIndicators.get(st.symbol) || null;
      const lp = Number(sq.lp);
      const ch = Number(sq.ch || 0);
      const rawPrev = Number(sq.prev_close_price);
      const prevClose = (Number.isFinite(rawPrev) && rawPrev > 0)
        ? rawPrev
        : (cachedInd?.pdc || (lp - ch > 0 ? roundTick(lp - ch) : lp));

      const high = Number(sq.high_price || lp);
      const low = Number(sq.low_price || lp);
      const atp = Number(sq.atp || lp);
      const chp = Number.isFinite(Number(sq.chp)) && sq.chp !== 0
        ? Number(sq.chp)
        : (prevClose > 0 ? ((lp - prevClose) / prevClose) * 100 : 0);
      const vol = Number(sq.volume || 0);

      const direction = chp >= 0 ? 'CE' : 'PE';
      const isCE = direction === 'CE';

      const secIdxSym = SECTOR_INDICES[st.sector] || 'NSE:NIFTY50-INDEX';
      const secQ = macroQuotes[secIdxSym] || niftyQ;
      const niftyChp = Number(niftyQ.chp || 0);
      const secChp = Number(secQ.chp || niftyChp);
      const sectorAlpha = Number((secChp - niftyChp).toFixed(2));
      const stockAlpha = Number((chp - secChp).toFixed(2));

      // Pass-1 ATR estimate: never let placeholder self-reject moves > 1.91%; enforce strict ATR in Pass 2
      const intradayRange = Math.max(0.01, high - low);
      const trueRangeToday = Math.max(intradayRange, Math.abs(high - prevClose), Math.abs(low - prevClose));
      const effectiveRangeUsed = 0.65 * trueRangeToday + 0.35 * intradayRange;

      const hasRealAtr = Boolean(eod.atr14 || cachedInd?.atr14);
      const atr14Est = Number(eod.atr14 || cachedInd?.atr14 || Math.max(lp * 0.035, intradayRange * 1.6));
      const atrConsumedPct = Number(((effectiveRangeUsed / Math.max(0.05, atr14Est)) * 100).toFixed(1));
      const vwapStretch = Math.abs(lp - atp) / Math.max(0.05, atr14Est * 0.35);

      const mwpl = Number.isFinite(Number(eod.mwpl)) ? Number(eod.mwpl) : null;
      const isBan = Boolean(eod.ban) || (mwpl !== null && mwpl >= settings.mwplBanLimit);
      const nearBan = mwpl !== null && mwpl >= settings.mwplCarryCap && mwpl < settings.mwplBanLimit;
      const earningsDays = Number.isFinite(Number(eod.earningsDays)) ? Number(eod.earningsDays) : null;

      if (isBan) {
        pass1Rejected.push({ symbol: st.symbol, sector: st.sector, spot: lp, chp: Number(chp.toFixed(2)), stage: 'Layer 1', reason: `NSE F&O Ban (MWPL ${mwpl ?? '≥95'}%)` });
        continue;
      }
      if (earningsDays !== null && earningsDays <= 4) {
        pass1Rejected.push({ symbol: st.symbol, sector: st.sector, spot: lp, chp: Number(chp.toFixed(2)), stage: 'Layer 1', reason: `Event/Earnings in ${earningsDays}d (≤ 4d buffer)` });
        continue;
      }
      if (hasRealAtr && atrConsumedPct > settings.maxAtrPct) {
        pass1Rejected.push({ symbol: st.symbol, sector: st.sector, spot: lp, chp: Number(chp.toFixed(2)), stage: 'Layer 1', reason: `Real 14D ATR Exhausted (${atrConsumedPct}% > ${settings.maxAtrPct}%)` });
        continue;
      }
      if (vwapStretch > (hasRealAtr ? 2.2 : 2.8)) {
        pass1Rejected.push({ symbol: st.symbol, sector: st.sector, spot: lp, chp: Number(chp.toFixed(2)), stage: 'Layer 1', reason: `Overextended from VWAP (${vwapStretch.toFixed(1)}× intraday ATR)` });
        continue;
      }
      if (Math.abs(chp) < minMovePct) {
        pass1Rejected.push({ symbol: st.symbol, sector: st.sector, spot: lp, chp: Number(chp.toFixed(2)), stage: 'Pass 1', reason: `Low directional velocity (${chp >= 0 ? '+' : ''}${chp.toFixed(2)}% < ${minMovePct}%)` });
        continue;
      }
      if ((isCE && lp < atp) || (!isCE && lp > atp)) {
        pass1Rejected.push({ symbol: st.symbol, sector: st.sector, spot: lp, chp: Number(chp.toFixed(2)), stage: 'Pass 1', reason: isCE ? 'Price below VWAP on Long setup' : 'Price above VWAP on Short setup' });
        continue;
      }

      const futLp = Number(fq?.lp || lp);
      const basisPct = Number((((futLp - lp) / lp) * 100).toFixed(2));
      const basisHealthy = basisPct >= -0.6 && basisPct <= 1.25;

      const projectedFullDaySpotCr = ((lp * vol) / 1e7) / Math.max(0.05, volFrac);
      const futTurnoverCr = ((futLp * Number(fq?.volume || 0)) / 1e7) / Math.max(0.05, volFrac);
      if (projectedFullDaySpotCr < 25 && futTurnoverCr < 35) {
        pass1Rejected.push({ symbol: st.symbol, sector: st.sector, spot: lp, chp: Number(chp.toFixed(2)), stage: 'Layer 1', reason: `Thin Underlying Turnover (~₹${projectedFullDaySpotCr.toFixed(0)} Cr est.)` });
        continue;
      }

      const rangePos = (lp - low) / intradayRange;
      const triggerClean = isCE ? rangePos >= 0.72 : rangePos <= 0.28;
      const secAligned = isCE ? sectorAlpha >= 0 : sectorAlpha <= 0;
      const stockLeads = isCE ? stockAlpha >= 0.4 : stockAlpha <= -0.4;
      const macroAligned =
        regime.bias === 'NEUTRAL' ||
        (regime.bias === 'BULLISH' && isCE) ||
        (regime.bias === 'BEARISH' && !isCE);

      const preRank =
        (triggerClean ? 12 : 5) +
        (secAligned ? 9 : 3) +
        (stockLeads ? 8 : 3) +
        (macroAligned ? 8 : 0) +
        (basisHealthy ? 5 : 2) +
        Math.min(12, Math.abs(chp) * 3) +
        Math.min(8, Math.log10(Math.max(10, projectedFullDaySpotCr)) * 3);

      pass1Candidates.push({
        ...st,
        direction,
        spot: lp,
        chp: Number(chp.toFixed(2)),
        atp: Number(atp.toFixed(2)),
        high,
        low,
        prevClose,
        volume: vol,
        futSymbol: futSym,
        futLp,
        basisPct,
        basisHealthy,
        sectorAlpha,
        stockAlpha,
        macroAligned,
        triggerClean,
        projectedFullDaySpotCr: Number(projectedFullDaySpotCr.toFixed(1)),
        mwpl: mwpl ?? 'EOD N/A',
        nearBan,
        eod,
        preRank
      });
    }

    pass1Candidates.sort((a, b) => b.preRank - a.preRank);
    const finalists = pass1Candidates.slice(0, STANDARD_LIMITS.MAX_PASS2_FINALISTS);

    // 5A. Pass 2: Real Daily Candles (120d lookback, cached/day) + Option Chain + True Futures OI
    let histFetchesThisScan = 0;
    const prelimAudit = [];

    for (const cand of finalists) {
      try {
        let ind = ISOLATE_CACHE.dailyIndicators.get(cand.symbol) || null;
        if (!ind && histFetchesThisScan < STANDARD_LIMITS.MAX_HIST_FETCH_PER_SCAN) {
          histFetchesThisScan++;
          await sleep(STANDARD_LIMITS.MIN_DELAY_MS);
          try {
            const histData = await fyersDataGet(env, appId, token, quotaSession, '/history', {
              symbol: cand.spotSymbol,
              resolution: 'D',
              date_format: '1',
              range_from: dateOffsetYmd(ist.istDate, -120),
              range_to: ist.istDate
            });
            ind = computeIndicatorsFromDailyCandles(histData?.candles, ist.istDate);
            if (ind) {
              ISOLATE_CACHE.dailyIndicators.set(cand.symbol, ind);
              dailyHistObj[cand.symbol] = ind;
              dailyHistDirty = true;
            }
          } catch {
            ind = null;
          }
        }

        // Enforce REAL 14-Day Wilder ATR exhaustion in Pass 2
        const intradayRange = Math.max(0.01, cand.high - cand.low);
        const trueRangeToday = Math.max(intradayRange, Math.abs(cand.high - cand.prevClose), Math.abs(cand.low - cand.prevClose));
        const effectiveRangeUsed = 0.65 * trueRangeToday + 0.35 * intradayRange;
        const atr14 = Number(cand.eod.atr14 || ind?.atr14 || Math.max(cand.spot * 0.032, intradayRange * 1.4));
        const atrConsumedPct = Number(((effectiveRangeUsed / Math.max(0.05, atr14)) * 100).toFixed(1));

        if ((cand.eod.atr14 || ind?.atr14) && atrConsumedPct > settings.maxAtrPct) {
          pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · ATR', reason: `Real 14D ATR Exhausted (${atrConsumedPct}% > ${settings.maxAtrPct}%)` });
          continue;
        }

        const rvol = ind?.adv20 > 0
          ? Number((cand.volume / Math.max(1, ind.adv20 * volFrac)).toFixed(2))
          : null;
        const rvolHardFloor = session.id === 'MIDDAY' ? 1.35 : 0.95;
        if (isLiveMarket && rvol !== null && rvol < rvolHardFloor) {
          pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · RVOL', reason: `Weak Intraday RVOL (${rvol}x < ${rvolHardFloor}x)` });
          continue;
        }

        // Option Chain (strikecount=10, greeks=1)
        await sleep(STANDARD_LIMITS.MIN_DELAY_MS);
        const ocQuery = { symbol: cand.spotSymbol, strikecount: 10, greeks: 1 };
        if (useNextMonth && ISOLATE_CACHE.nextExpiryTimestamp) {
          ocQuery.timestamp = ISOLATE_CACHE.nextExpiryTimestamp;
        }
        let oc = await fyersDataGet(env, appId, token, quotaSession, '/options-chain-v3', ocQuery);

        const expiries = Array.isArray(oc?.data?.expiryData) ? oc.data.expiryData : [];
        let expiryUsed = expiries[0] || null;
        if (useNextMonth) {
          const frontEpoch = parseExpiryToEpochSec(expiries[0]?.expiry) || cand.frontExpiry;
          const nextEntry =
            expiries.find((e) => parseExpiryToEpochSec(e.expiry) > frontEpoch + 5 * 86400) ||
            expiries[1] ||
            expiries[0];

          if (nextEntry?.expiry && String(ocQuery.timestamp || '') !== String(nextEntry.expiry)) {
            ISOLATE_CACHE.nextExpiryTimestamp = nextEntry.expiry;
            await sleep(STANDARD_LIMITS.MIN_DELAY_MS);
            oc = await fyersDataGet(env, appId, token, quotaSession, '/options-chain-v3', {
              symbol: cand.spotSymbol,
              strikecount: 10,
              timestamp: nextEntry.expiry,
              greeks: 1
            });
          }
          expiryUsed = nextEntry || expiryUsed;
        }

        // True Live Futures OI via Market Depth
        await sleep(STANDARD_LIMITS.MIN_DELAY_MS);
        let futDepth = null;
        try {
          futDepth = await fetchFuturesDepth(env, appId, token, quotaSession, cand.futSymbol);
        } catch {
          futDepth = null;
        }

        const chain = oc?.data?.optionsChain || [];
        const legs = chain.filter((c) => c.option_type === cand.direction && Number(c.strike_price) > 0 && Number(c.ltp) > 0);
        if (!legs.length) {
          pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · Chain', reason: 'Empty Option Chain legs from Fyers' });
          continue;
        }

        const scoredLegs = legs
          .map((l) => {
            const g = l.greeks || l;
            const absDelta = Math.abs(Number(g.delta ?? 0.5));
            const inIdeal = absDelta >= regime.deltaMin && absDelta <= regime.deltaMax;
            const dist = Math.abs(absDelta - regime.targetDelta);
            return { leg: l, g, absDelta, inIdeal, dist };
          })
          .filter((x) => x.absDelta >= 0.38 && x.absDelta <= 0.72);

        const pool = scoredLegs.length
          ? scoredLegs
          : legs.map((l) => ({ leg: l, g: l.greeks || l, absDelta: Math.abs(Number((l.greeks || l).delta ?? 0.5)), inIdeal: false, dist: 0.2 }));
        pool.sort((a, b) => (Number(b.inIdeal) - Number(a.inIdeal)) || (a.dist - b.dist));

        prelimAudit.push({
          cand,
          ind,
          atr14: Number(atr14.toFixed(2)),
          atrConsumedPct,
          rvol,
          oc,
          expiryUsed,
          futDepth,
          chosen: pool[0]
        });
      } catch (err) {
        pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · API', reason: err.message });
      }
    }

    if (dailyHistDirty) {
      await env.SCANNER_KV.put(`hist:daily:${ist.istDate}`, JSON.stringify(dailyHistObj), { expirationTtl: 86400 });
    }

    // 5B. Single Batched GET /data/quotes for ALL chosen option strikes + ALL pinned active option contracts
    const rawPinned = await env.SCANNER_KV.get('positions:active', 'json');
    const pinnedPositions = Array.isArray(rawPinned) ? rawPinned : [];

    const optionQuoteSymbols = [
      ...prelimAudit.map((p) => p.chosen.leg.symbol),
      ...pinnedPositions.map((p) => p.optionSymbol)
    ].filter(Boolean);

    let optionQuotes = {};
    if (optionQuoteSymbols.length) {
      await sleep(STANDARD_LIMITS.MIN_DELAY_MS);
      optionQuotes = await fetchQuotesBatched(env, appId, token, quotaSession, optionQuoteSymbols);
    }

    // Evaluate Pinned Carry-Forward Positions
    const pinnedSlots = pinnedPositions.slice(0, 4).map((pos) => {
      const sq = spotQuotes[`NSE:${pos.symbol}-EQ`];
      const oq = optionQuotes[pos.optionSymbol];
      const spotNow = Number(sq?.lp || pos.entrySpot);
      const hasLiveOpt = Boolean(oq && Number(oq.lp) > 0);
      const optNow = hasLiveOpt
        ? roundTick(oq.lp)
        : roundTick(Math.max(0.05, pos.entryOpt + (spotNow - pos.entrySpot) * (pos.type === 'CE' ? 1 : -1) * Math.abs(pos.delta || 0.55)));
      const carryAudit = evaluateCarryForwardGate(pos, sq, optNow, eodMap[pos.symbol], ist, activeDte, settings);
      const perUnitRisk = Math.max(0, Number(pos.entryOpt) - Number(pos.optSl));
      const riskPerLot = Math.round(perUnitRisk * Number(pos.lotSize || 1));
      return {
        ...pos,
        isPinned: true,
        direction: pos.type,
        spot: spotNow,
        chp: Number((sq?.chp ?? 0).toFixed ? sq.chp.toFixed(2) : (sq?.chp || 0)),
        optLtp: optNow,
        optLiveQuote: hasLiveOpt,
        carryAudit,
        trailedToCost: perUnitRisk === 0,
        riskPerLot,
        totalRisk: riskPerLot * (pos.lots || 1),
        tickTimestamp: Date.now()
      };
    });

    const maxPortfolioHeat = Math.round(settings.capital * (settings.maxPortfolioHeatPct / 100));
    const pinnedHeat = pinnedSlots.reduce((sum, p) => sum + (p.totalRisk || 0), 0);

    // 5C. Final 6-Layer Audit & Scoring of Pass-2 Finalists
    const audited = [];
    for (const entry of prelimAudit) {
      const { cand, ind, atr14, atrConsumedPct, rvol, oc, expiryUsed, futDepth, chosen } = entry;
      const isCE = cand.direction === 'CE';
      const leg = chosen.leg;
      const g = chosen.g;
      const oq = optionQuotes[leg.symbol];

      const optLtp = roundTick(oq?.lp || leg.ltp || 0);
      const rawBid = Number(oq?.bid || 0);
      const rawAsk = Number(oq?.ask || 0);

      // During live market hours, reject dead order books where bid/ask is 0 instead of faking 0% spread
      if (isLiveMarket && oq && (rawBid <= 0 || rawAsk <= 0)) {
        pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · Spread', reason: `Illiquid Option Book (No live Bid/Ask on ${leg.strike_price} ${cand.direction})` });
        continue;
      }

      const bid = roundTick(rawBid > 0 ? rawBid : optLtp);
      const ask = roundTick(rawAsk > 0 ? rawAsk : optLtp);
      const spreadAbs = Number(Math.max(0, ask - bid).toFixed(2));
      const spreadPct = optLtp > 0 ? Number(((spreadAbs / optLtp) * 100).toFixed(2)) : 99;
      const lotSize = useNextMonth ? cand.nextLot : cand.frontLot;
      const strikeOiLots = Math.round(Number(leg.oi || 0) / Math.max(1, lotSize));

      const rawIv = Number(g.iv ?? 0);
      const iv = Number((rawIv > 0 && rawIv < 2 ? rawIv * 100 : rawIv).toFixed(1));
      const gamma = Math.max(0, Number(g.gamma ?? 0));
      const theta = Number(Number(g.theta ?? 0).toFixed(2));
      const vega = Number(Number(g.vega ?? 0).toFixed(2));
      const delta = Number(chosen.absDelta.toFixed(2));

      // Hard Gate 3: Smooth Bid-Ask Spread & Rollover-Aware Strike OI
      const effectiveMaxSpreadPct = useNextMonth ? Math.max(settings.maxSpreadPct, 1.25) : settings.maxSpreadPct;
      const spreadTooWide = spreadAbs > 0.15 && spreadPct > effectiveMaxSpreadPct;
      if (spreadTooWide) {
        pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · Spread', reason: `Wide Bid-Ask Spread (${spreadPct}% > ${effectiveMaxSpreadPct}% · ₹${spreadAbs.toFixed(2)})` });
        continue;
      }

      const minStrikeOiLots = useNextMonth ? 100 : 300;
      if (strikeOiLots < minStrikeOiLots) {
        pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · OI', reason: `Thin Strike OI (${strikeOiLots} lots < ${minStrikeOiLots})` });
        continue;
      }

      // Hard Gate 5: IV Overpricing (honors settings.maxIvp cleanly; neutral fallback when iv === 0)
      const hv20 = Number(cand.eod.hv20 || ind?.hv20 || 0) || null;
      const ivToHv = hv20 && iv > 0 ? Number((iv / hv20).toFixed(2)) : null;
      let ivp;
      if (Number.isFinite(Number(cand.eod.ivp))) {
        ivp = Number(cand.eod.ivp);
      } else if (iv <= 0) {
        ivp = 55; // Missing Greek from feed -> neutral, never fake 0% cheap IV
      } else if (ivToHv !== null) {
        ivp = Math.min(96, Math.max(12, Math.round(ivToHv * 48)));
      } else {
        ivp = Math.min(90, Math.max(12, Math.round((iv / Math.max(14, regime.vix * 2.3)) * 55)));
      }

      if (ivp > settings.maxIvp) {
        pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · IV', reason: `Overpriced IV (IV ${iv}%${hv20 ? ` vs HV20 ${hv20}%` : ''} · IVP ~${ivp}% > ${settings.maxIvp}%)` });
        continue;
      }

      // True Concentrated OI Wall Detection (uses prev_oi for accurate unwinding %, picks nearest major wall)
      const chain = oc?.data?.optionsChain || [];
      const aheadSameType = chain.filter((c) =>
        c.option_type === cand.direction &&
        Number(c.strike_price) > 0 &&
        (isCE ? Number(c.strike_price) > cand.spot * 1.002 : Number(c.strike_price) < cand.spot * 0.998)
      );
      const avgAheadOi = aheadSameType.length
        ? aheadSameType.reduce((s, c) => s + Number(c.oi || 0), 0) / aheadSameType.length
        : 0;
      const maxAheadOi = aheadSameType.length
        ? Math.max(...aheadSameType.map((c) => Number(c.oi || 0)))
        : 0;

      const blockingWalls = aheadSameType
        .filter((c) => {
          const oi = Number(c.oi || 0);
          const oich = Number(c.oich || 0);
          const prevOi = Number(c.prev_oi || Math.max(1, oi - oich));
          const unwindingFast = prevOi > 0 && (oich / prevOi) < -0.05;
          return oi >= Math.max(avgAheadOi * 2.0, lotSize * 500) && oi >= maxAheadOi * 0.60 && !unwindingFast;
        })
        .sort((a, b) => Math.abs(Number(a.strike_price) - cand.spot) - Math.abs(Number(b.strike_price) - cand.spot));

      const oiWall = blockingWalls[0] || aheadSameType.slice().sort((a, b) => Number(b.oi || 0) - Number(a.oi || 0))[0];
      const wallStrike = oiWall
        ? Number(oiWall.strike_price)
        : roundTick(isCE ? cand.spot + atr14 * 1.8 : cand.spot - atr14 * 1.8);
      const wallDist = Math.abs(wallStrike - cand.spot);

      // Near-ATM writer unwinding & local OI balance
      const nearBand = chain.filter((c) => Number(c.strike_price) > 0 && Math.abs(Number(c.strike_price) - cand.spot) <= atr14 * 1.2);
      let nearCallOi = 0, nearPutOi = 0, nearCallChg = 0, nearPutChg = 0;
      for (const c of nearBand) {
        if (c.option_type === 'CE') { nearCallOi += Number(c.oi || 0); nearCallChg += Number(c.oich || 0); }
        if (c.option_type === 'PE') { nearPutOi += Number(c.oi || 0); nearPutChg += Number(c.oich || 0); }
      }
      const writerUnwinding = isCE ? (nearCallChg < 0 || nearPutChg > nearCallChg) : (nearPutChg < 0 || nearCallChg > nearPutChg);
      const localPcr = nearCallOi > 0 ? Number((nearPutOi / nearCallOi).toFixed(2)) : 1.0;

      // Hard Gate 6: Structural Spot SL, Targets (inversion-safe) & Minimum R:R Gate
      const slDist = Math.min(atr14 * 0.75, Math.max(atr14 * 0.40, Math.abs(cand.spot - cand.atp) * 1.05));
      const spotSl = roundTick(isCE ? cand.spot - slDist : cand.spot + slDist, cand.tickSize);
      const rawT1 = isCE ? cand.spot + slDist * 1.5 : cand.spot - slDist * 1.5;
      const rawT2 = isCE ? cand.spot + slDist * 2.5 : cand.spot - slDist * 2.5;
      const effectiveCeiling = blockingWalls.length ? wallStrike : rawT2;
      const spotT2 = roundTick(isCE ? Math.min(effectiveCeiling, rawT2) : Math.max(effectiveCeiling, rawT2), cand.tickSize);
      const t2Span = Math.abs(spotT2 - cand.spot);
      const spotT1 = roundTick(
        isCE ? Math.min(rawT1, cand.spot + t2Span * 0.65) : Math.max(rawT1, cand.spot - t2Span * 0.65),
        cand.tickSize
      );
      const rrRatio = Number((t2Span / Math.max(0.01, slDist)).toFixed(2));

      if (rrRatio < settings.minRR) {
        pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · R:R', reason: `OI Wall @ ₹${wallStrike} blocks target (R:R ${rrRatio}x < ${settings.minRR}x)` });
        continue;
      }

      // -------- 5-Pillar 100-Point Conviction Score --------
      const ema20 = cand.eod.ema20 ?? ind?.ema20 ?? null;
      const ema50 = cand.eod.ema50 ?? ind?.ema50 ?? null;
      const htfAligned = (ema20 !== null && ema50 !== null)
        ? (isCE ? (cand.spot > ema20 && ema20 >= ema50 * 0.995) : (cand.spot < ema20 && ema20 <= ema50 * 1.005))
        : null;
      const brokePdLevel = ind
        ? (isCE ? cand.spot > ind.pdh : cand.spot < ind.pdl)
        : cand.triggerClean;
      const htfClearanceOk = ind
        ? (isCE ? (cand.spot >= ind.high10d || (ind.high10d - cand.spot) >= slDist * 2.0) : (cand.spot <= ind.low10d || (cand.spot - ind.low10d) >= slDist * 2.0))
        : true;

      const scoreA =
        (htfAligned === true ? 10 : htfAligned === null ? 6 : 2) +
        (brokePdLevel && cand.triggerClean ? 10 : (brokePdLevel || cand.triggerClean) ? 7 : 4) +
        (htfClearanceOk ? 5 : 2);

      const secAligned = isCE ? cand.sectorAlpha >= 0 : cand.sectorAlpha <= 0;
      const stockLeads = isCE ? cand.stockAlpha >= 0.4 : cand.stockAlpha <= -0.4;
      const deliv = cand.eod.delivery3d ?? null;
      const delivPts = deliv !== null ? (deliv >= 50 ? 5 : deliv >= 38 ? 3 : 1) : (rvol && rvol >= 1.8 ? 4 : 3);
      const scoreB = (secAligned ? 8 : 3) + (stockLeads ? 7 : 3) + delivPts;

      const oiClass = classifyFuturesOi(cand.chp, futDepth?.oiPct);
      const rvolPts = rvol !== null
        ? (rvol >= 2.0 ? 10 : rvol >= 1.5 ? 8 : rvol >= 1.2 ? 6 : 4)
        : (cand.projectedFullDaySpotCr >= 150 ? 8 : 6);
      const basisPts = cand.basisHealthy ? 5 : 2;
      const scoreC = Math.min(25, rvolPts + oiClass.score + basisPts);

      const scoreD =
        (wallDist >= atr14 ? 7 : 4) +
        (writerUnwinding ? 5 : 2) +
        ((isCE ? localPcr >= 0.70 : localPcr <= 1.05) ? 3 : 1);

      const scoreE =
        (ivp < 45 ? 8 : ivp < 60 ? 5 : 2) +
        (atrConsumedPct >= 22 && atrConsumedPct <= 58 ? 7 : 4);

      const macroPenalty = (!cand.macroAligned && regime.code === 'TRENDING') ? 8 : 0;
      const totalScore = Math.max(0, Math.min(100, scoreA + scoreB + scoreC + scoreD + scoreE - macroPenalty));

      // -------- Layer 4: Second-Order Delta-Gamma Option SL, Targets (No-Arbitrage Bounded) & Sizing --------
      const limitEntry = roundTick(Math.max(ask + 0.05, ask * 1.002));
      const slippage = Math.max(0.10, limitEntry * 0.005);
      const linearDrop = delta * slDist;
      const gammaCushion = Math.min(linearDrop * 0.35, 0.5 * gamma * slDist * slDist);
      const structuralOptSl = roundTick(Math.max(0.05, limitEntry - linearDrop + gammaCushion - slippage));
      const hardCapOptSl = roundTick(Math.max(0.05, limitEntry * 0.72));

      const estOptSl = structuralOptSl;
      const optSlPct = limitEntry > 0 ? Number((((limitEntry - estOptSl) / limitEntry) * 100).toFixed(1)) : 0;

      if (optSlPct > 52) {
        pass2Rejected.push({ symbol: cand.symbol, sector: cand.sector, spot: cand.spot, chp: cand.chp, stage: 'Pass 2 · Leverage', reason: `Excessive Strike Leverage (-${optSlPct}% option loss at Spot SL)` });
        continue;
      }

      const t1Move = Math.abs(spotT1 - cand.spot);
      const t2Move = Math.abs(spotT2 - cand.spot);
      const optT1Gain = Math.min(t1Move * 0.95, delta * t1Move + Math.min(delta * t1Move * 0.35, 0.5 * gamma * t1Move * t1Move));
      const optT2Gain = Math.min(t2Move * 0.95, delta * t2Move + Math.min(delta * t2Move * 0.45, 0.5 * gamma * t2Move * t2Move));
      const optT1 = roundTick(limitEntry + optT1Gain);
      const optT2 = roundTick(limitEntry + optT2Gain);

      const riskPerLot = Math.round(Math.max(0.05, limitEntry - estOptSl) * lotSize);
      const maxTradeRisk = Math.round(settings.capital * (settings.maxRiskPct / 100) * regime.sizeScale);
      const oneLotOversize = riskPerLot > maxTradeRisk;
      const suggestedLots = oneLotOversize ? 0 : Math.max(1, Math.floor(maxTradeRisk / riskPerLot));

      const expiryEpoch = parseExpiryToEpochSec(expiryUsed?.expiry) || (useNextMonth ? cand.nextExpiry : cand.frontExpiry);
      const contractDte = expiryEpoch ? tradingDaysBetween(nowMs, expiryEpoch) : activeDte;

      audited.push({
        symbol: cand.symbol,
        spotSymbol: cand.spotSymbol,
        sector: cand.sector,
        direction: cand.direction,
        spot: cand.spot,
        chp: cand.chp,
        atp: cand.atp,
        pdh: ind?.pdh ?? null,
        pdl: ind?.pdl ?? null,
        ema20,
        ema50,
        rvol,
        hv20,
        sectorAlpha: cand.sectorAlpha,
        stockAlpha: cand.stockAlpha,
        oiBuildupTag: oiClass.tag,
        futOiPct: futDepth?.oiPct ?? null,
        basisPct: cand.basisPct,
        atr14,
        atrConsumedPct,
        mwpl: cand.mwpl,
        carryAllowed: !cand.nearBan && oiClass.freshBuildup,
        nearBan: cand.nearBan,
        optionSymbol: leg.symbol,
        strike: leg.strike_price,
        expiryLabel: expiryUsed?.date || (useNextMonth ? 'Next Month' : 'Current Month'),
        expiryEpoch,
        dte: contractDte,
        autoRolled: useNextMonth,
        lotSize,
        optLtp,
        bid,
        ask,
        limitEntry,
        spreadAbs,
        spreadPct,
        strikeOiLots,
        delta,
        gamma: Number(gamma.toFixed(4)),
        theta,
        vega,
        iv,
        ivp,
        pcr: localPcr,
        oiWallStrike: wallStrike,
        writerUnwinding,
        spotSl,
        spotT1,
        spotT2,
        estOptSl,
        hardCapOptSl,
        optSlPct,
        optT1,
        optT2,
        rrRatio,
        riskPerLot,
        suggestedLots,
        oneLotOversize,
        heatBlocked: false,
        totalScore,
        pillars: {
          structure: scoreA,
          sectorInst: scoreB,
          volOi: scoreC,
          optionChain: scoreD,
          volTiming: scoreE
        },
        tickTimestamp: Date.now()
      });
    }

    // 6. 4-Slot Portfolio Engine (Pinned + Max 1/Sector + Portfolio Heat Cap + Live-Only Hysteresis)
    const prevScan = await env.SCANNER_KV.get('scan:latest', 'json');
    const prevFreshMap = new Map(
      prevScan?.mode === 'LIVE'
        ? (prevScan.activeSlots || []).filter((s) => !s.isPinned).map((s) => [s.symbol, s.totalScore])
        : []
    );

    const usedSectors = new Set(pinnedSlots.map((p) => p.sector));
    const usedSymbols = new Set(pinnedSlots.map((p) => p.symbol));
    const maxFreshAllowed = Math.min(Math.max(0, 4 - pinnedSlots.length), regime.maxFreshSlots);

    const eligibleFresh = audited
      .filter((a) => !usedSymbols.has(a.symbol) && a.totalScore >= scoreCutoff)
      .sort((a, b) => {
        const sA = a.totalScore + (prevFreshMap.has(a.symbol) ? 12 : 0);
        const sB = b.totalScore + (prevFreshMap.has(b.symbol) ? 12 : 0);
        return sB - sA;
      });

    const selectedFresh = [];
    const runnerUps = [];
    let remainingHeat = Math.max(0, maxPortfolioHeat - pinnedHeat);

    for (const item of eligibleFresh) {
      if (selectedFresh.length >= maxFreshAllowed) {
        runnerUps.push({ ...item, runnerUpReason: '4-Slot Capacity Full' });
        continue;
      }
      if (usedSectors.has(item.sector)) {
        runnerUps.push({ ...item, runnerUpReason: `Sector Cap (${item.sector} occupied)` });
        continue;
      }
      usedSectors.add(item.sector);

      const heatLimitedLots = Math.floor(remainingHeat / Math.max(1, item.riskPerLot));
      const finalLots = item.oneLotOversize ? 0 : Math.min(item.suggestedLots, heatLimitedLots);
      const heatBlocked = !item.oneLotOversize && finalLots === 0;
      if (finalLots > 0) remainingHeat = Math.max(0, remainingHeat - finalLots * item.riskPerLot);

      selectedFresh.push({
        ...item,
        isPinned: false,
        suggestedLots: finalLots,
        heatBlocked,
        observeOnly: !session.allowNewEntries
      });
    }

    for (const item of audited) {
      if (!usedSymbols.has(item.symbol) && item.totalScore < scoreCutoff) {
        runnerUps.push({ ...item, runnerUpReason: `Score ${item.totalScore} < ${scoreCutoff} cutoff` });
      }
    }

    // Prioritize Pass-2 rejections at the top so the Rejected Audit tab never hides finalist failures
    const prioritizedRejected = [...pass2Rejected, ...pass1Rejected];

    const snapshot = {
      scannedAt: new Date().toISOString(),
      istTime: ist.istTime,
      mode: 'LIVE',
      eodUploadedAt: eodWrap?.uploadedAt || null,
      masterCount: master.count,
      frontDte,
      dte: activeDte,
      autoRolled: useNextMonth,
      regime,
      session,
      scoreCutoff,
      maxPortfolioHeat,
      funnel: {
        universe: master.count,
        pass1Passed: pass1Candidates.length,
        pass2Audited: finalists.length,
        activeSlots: pinnedSlots.length + selectedFresh.length,
        pinnedCount: pinnedSlots.length,
        freshCount: selectedFresh.length,
        rejectedCount: prioritizedRejected.length
      },
      activeSlots: [...pinnedSlots, ...selectedFresh],
      runnerUps,
      rejected: prioritizedRejected.slice(0, 120),
      quota: quotaSession.snapshot()
    };

    await env.SCANNER_KV.put('scan:latest', JSON.stringify(snapshot), { expirationTtl: 86400 });
    return snapshot;
  } finally {
    ISOLATE_CACHE.scanInFlight = false;
    await quotaSession.flush().catch(() => {});
    await env.SCANNER_KV.delete('scan:lock').catch(() => {});
  }
}

// -------------------- QA-Consistent 218-Stock Demo Snapshot --------------------

function buildDemoSnapshot(rawPinnedFromKv, settings, quota) {
  const ist = getIstParts();
  const session = getSessionWindow(ist);
  const dte = 9;
  const maxTradeRisk = Math.round(settings.capital * (settings.maxRiskPct / 100));
  const maxPortfolioHeat = Math.round(settings.capital * (settings.maxPortfolioHeatPct / 100));

  const effectivePinned = rawPinnedFromKv === null
    ? [
        {
          symbol: 'TRENT',
          optionSymbol: 'NSE:TRENT26DEC6900CE',
          type: 'CE',
          strike: 6900,
          expiryLabel: '29-12-2026',
          expiryEpoch: Math.floor(Date.UTC(2026, 11, 29, 10, 0, 0) / 1000),
          entrySpot: 6912.0,
          entryOpt: 214.5,
          spotSl: 6815.0,
          optSl: 162.0,
          lots: 1,
          lotSize: 100,
          holdDay: 2,
          enteredAt: 'Yesterday 14:18 IST',
          sector: 'CONSUMER',
          delta: 0.56
        }
      ]
    : rawPinnedFromKv;

  const pinnedSlots = effectivePinned.slice(0, 4).map((pos) => {
    const spotNow = roundTick(pos.entrySpot * 1.021);
    const optNow = roundTick(pos.entryOpt * 1.26);
    const carryAudit = evaluateCarryForwardGate(
      pos,
      { lp: spotNow, high_price: roundTick(spotNow * 1.003), low_price: roundTick(pos.entrySpot * 0.996), atp: roundTick(spotNow * 0.994), chp: 2.1 },
      optNow,
      { mwpl: 38.4, earningsDays: 29 },
      ist,
      dte,
      settings
    );
    const perUnitRisk = Math.max(0, Number(pos.entryOpt) - Number(pos.optSl));
    const riskPerLot = Math.round(perUnitRisk * Number(pos.lotSize || 1));
    return {
      ...pos,
      isPinned: true,
      direction: pos.type,
      spot: spotNow,
      chp: 2.1,
      optLtp: optNow,
      optLiveQuote: true,
      carryAudit,
      trailedToCost: perUnitRisk === 0,
      riskPerLot,
      totalRisk: riskPerLot * (pos.lots || 1),
      tickTimestamp: Date.now()
    };
  });

  const demoFreshCandidates = [
    {
      symbol: 'ICICIBANK', spotSymbol: 'NSE:ICICIBANK-EQ', sector: 'BANKING', direction: 'CE',
      spot: 1348.6, chp: 2.18, atp: 1336.4, pdh: 1341.0, pdl: 1318.5, ema20: 1322.4, ema50: 1298.0, rvol: 2.14, hv20: 18.2,
      sectorAlpha: 0.84, stockAlpha: 0.72,
      oiBuildupTag: 'Long Buildup (+6.4% OI)', futOiPct: 6.4, basisPct: 0.34, atr14: 24.5, atrConsumedPct: 48.2,
      mwpl: 31.2, carryAllowed: true, nearBan: false,
      optionSymbol: 'NSE:ICICIBANK26DEC1340CE', strike: 1340, expiryLabel: '29-12-2026',
      expiryEpoch: Math.floor(Date.UTC(2026, 11, 29, 10, 0, 0) / 1000), dte, autoRolled: false,
      lotSize: 700, optLtp: 29.8, bid: 29.7, ask: 29.85, limitEntry: 29.9, spreadAbs: 0.15, spreadPct: 0.50,
      strikeOiLots: 4820, delta: 0.58, gamma: 0.0082, theta: -1.45, vega: 1.92, iv: 19.4, ivp: 36, pcr: 1.12,
      oiWallStrike: 1380, writerUnwinding: true, spotSl: 1334.0, spotT1: 1370.5, spotT2: 1380.0,
      estOptSl: 22.15, hardCapOptSl: 21.55, optSlPct: 25.9, optT1: 44.55, optT2: 52.1, rrRatio: 2.15, totalScore: 89,
      pillars: { structure: 23, sectorInst: 18, volOi: 22, optionChain: 13, volTiming: 13 }
    },
    {
      symbol: 'M&M', spotSymbol: 'NSE:M&M-EQ', sector: 'AUTO', direction: 'CE',
      spot: 3118.0, chp: 2.65, atp: 3088.5, pdh: 3095.0, pdl: 3042.0, ema20: 3054.0, ema50: 2988.5, rvol: 2.35, hv20: 23.4,
      sectorAlpha: 1.12, stockAlpha: 0.91,
      oiBuildupTag: 'Long Buildup (+5.1% OI)', futOiPct: 5.1, basisPct: 0.41, atr14: 74.0, atrConsumedPct: 52.0,
      mwpl: 26.8, carryAllowed: true, nearBan: false,
      optionSymbol: 'NSE:M&M26DEC3100CE', strike: 3100, expiryLabel: '29-12-2026',
      expiryEpoch: Math.floor(Date.UTC(2026, 11, 29, 10, 0, 0) / 1000), dte, autoRolled: false,
      lotSize: 175, optLtp: 88.4, bid: 88.1, ask: 88.6, limitEntry: 88.8, spreadAbs: 0.50, spreadPct: 0.57,
      strikeOiLots: 2140, delta: 0.56, gamma: 0.0031, theta: -3.65, vega: 4.10, iv: 24.8, ivp: 42, pcr: 1.08,
      oiWallStrike: 3220, writerUnwinding: true, spotSl: 3078.0, spotT1: 3178.0, spotT2: 3218.0,
      estOptSl: 68.45, hardCapOptSl: 63.95, optSlPct: 22.9, optT1: 127.95, optT2: 160.3, rrRatio: 2.50, totalScore: 86,
      pillars: { structure: 22, sectorInst: 18, volOi: 21, optionChain: 13, volTiming: 12 }
    },
    {
      symbol: 'SUNPHARMA', spotSymbol: 'NSE:SUNPHARMA-EQ', sector: 'PHARMA', direction: 'CE',
      spot: 1846.5, chp: 2.05, atp: 1829.2, pdh: 1834.0, pdl: 1809.0, ema20: 1816.0, ema50: 1789.0, rvol: 1.92, hv20: 20.1,
      sectorAlpha: 0.68, stockAlpha: 0.85,
      oiBuildupTag: 'Long Buildup (+4.3% OI)', futOiPct: 4.3, basisPct: 0.28, atr14: 34.0, atrConsumedPct: 51.0,
      mwpl: 29.4, carryAllowed: true, nearBan: false,
      optionSymbol: 'NSE:SUNPHARMA26DEC1840CE', strike: 1840, expiryLabel: '29-12-2026',
      expiryEpoch: Math.floor(Date.UTC(2026, 11, 29, 10, 0, 0) / 1000), dte, autoRolled: false,
      lotSize: 350, optLtp: 44.2, bid: 44.05, ask: 44.3, limitEntry: 44.4, spreadAbs: 0.25, spreadPct: 0.57,
      strikeOiLots: 1840, delta: 0.55, gamma: 0.0058, theta: -1.85, vega: 2.40, iv: 21.6, ivp: 38, pcr: 1.05,
      oiWallStrike: 1900, writerUnwinding: true, spotSl: 1825.5, spotT1: 1878.0, spotT2: 1899.0,
      estOptSl: 33.9, hardCapOptSl: 31.95, optSlPct: 23.6, optT1: 64.6, optT2: 81.25, rrRatio: 2.50, totalScore: 84,
      pillars: { structure: 21, sectorInst: 17, volOi: 21, optionChain: 13, volTiming: 12 }
    },
    {
      symbol: 'BEL', spotSymbol: 'NSE:BEL-EQ', sector: 'PSE', direction: 'CE',
      spot: 318.4, chp: 2.40, atp: 314.2, pdh: 315.5, pdl: 309.0, ema20: 310.2, ema50: 302.8, rvol: 2.48, hv20: 29.8,
      sectorAlpha: 0.92, stockAlpha: 0.78,
      oiBuildupTag: 'Long Buildup (+5.8% OI)', futOiPct: 5.8, basisPct: 0.36, atr14: 8.6, atrConsumedPct: 49.5,
      mwpl: 41.0, carryAllowed: true, nearBan: false,
      optionSymbol: 'NSE:BEL26DEC315CE', strike: 315, expiryLabel: '29-12-2026',
      expiryEpoch: Math.floor(Date.UTC(2026, 11, 29, 10, 0, 0) / 1000), dte, autoRolled: false,
      lotSize: 2850, optLtp: 11.4, bid: 11.35, ask: 11.4, limitEntry: 11.45, spreadAbs: 0.05, spreadPct: 0.44,
      strikeOiLots: 3420, delta: 0.57, gamma: 0.024, theta: -0.48, vega: 0.42, iv: 31.2, ivp: 44, pcr: 1.02,
      oiWallStrike: 332, writerUnwinding: true, spotSl: 313.2, spotT1: 326.2, spotT2: 331.4,
      estOptSl: 8.7, hardCapOptSl: 8.25, optSlPct: 24.0, optT1: 16.65, optT2: 20.85, rrRatio: 2.50, totalScore: 82,
      pillars: { structure: 21, sectorInst: 17, volOi: 20, optionChain: 12, volTiming: 12 }
    }
  ];

  const usedSectors = new Set(pinnedSlots.map((p) => p.sector));
  const usedSymbols = new Set(pinnedSlots.map((p) => p.symbol));
  const pinnedHeat = pinnedSlots.reduce((sum, p) => sum + (p.totalRisk || 0), 0);
  let remainingHeat = Math.max(0, maxPortfolioHeat - pinnedHeat);

  const freshSlots = [];
  const demoRunnerUps = [];

  for (const x of demoFreshCandidates) {
    if (usedSymbols.has(x.symbol)) continue;
    const riskPerLot = Math.round((x.limitEntry - x.estOptSl) * x.lotSize);
    const oneLotOversize = riskPerLot > maxTradeRisk;
    const rawLots = oneLotOversize ? 0 : Math.max(1, Math.floor(maxTradeRisk / riskPerLot));

    if (x.totalScore < settings.minScoreTrending) {
      demoRunnerUps.push({ ...x, runnerUpReason: `Score ${x.totalScore} < ${settings.minScoreTrending} cutoff` });
      continue;
    }
    if (pinnedSlots.length + freshSlots.length >= 4) {
      demoRunnerUps.push({ ...x, runnerUpReason: '4-Slot Capacity Full' });
      continue;
    }
    if (usedSectors.has(x.sector)) {
      demoRunnerUps.push({ ...x, runnerUpReason: `Sector Cap (${x.sector} occupied)` });
      continue;
    }
    usedSectors.add(x.sector);
    const heatLimitedLots = Math.floor(remainingHeat / Math.max(1, riskPerLot));
    const suggestedLots = oneLotOversize ? 0 : Math.min(rawLots, heatLimitedLots);
    const heatBlocked = !oneLotOversize && suggestedLots === 0;
    if (suggestedLots > 0) remainingHeat = Math.max(0, remainingHeat - suggestedLots * riskPerLot);

    freshSlots.push({
      ...x,
      isPinned: false,
      riskPerLot,
      oneLotOversize,
      heatBlocked,
      suggestedLots,
      observeOnly: !session.allowNewEntries,
      tickTimestamp: Date.now()
    });
  }

  demoRunnerUps.push(
    {
      symbol: 'SBIN', sector: 'BANKING', direction: 'CE', spot: 864.2, chp: 1.94,
      optionSymbol: 'NSE:SBIN26DEC860CE', strike: 860, optLtp: 21.6, delta: 0.56, ivp: 39,
      totalScore: 84, runnerUpReason: 'Sector Cap (BANKING occupied by ICICIBANK)'
    },
    {
      symbol: 'ETERNAL', sector: 'CONSUMER', direction: 'CE', spot: 286.4, chp: 3.15,
      optionSymbol: 'NSE:ETERNAL26DEC285CE', strike: 285, optLtp: 9.6, delta: 0.55, ivp: 48,
      totalScore: 81, runnerUpReason: 'Sector Cap (CONSUMER occupied by TRENT)'
    },
    {
      symbol: 'TMPV', sector: 'AUTO', direction: 'PE', spot: 774.5, chp: -2.12,
      optionSymbol: 'NSE:TMPV26DEC780PE', strike: 780, optLtp: 24.4, delta: 0.55, ivp: 52,
      totalScore: 78, runnerUpReason: 'Sector Cap (AUTO occupied by M&M)'
    }
  );

  return {
    scannedAt: new Date().toISOString(),
    istTime: ist.istTime,
    mode: 'DEMO',
    eodUploadedAt: null,
    masterCount: 218,
    frontDte: dte,
    dte,
    autoRolled: false,
    scoreCutoff: settings.minScoreTrending,
    maxPortfolioHeat,
    regime: {
      code: 'TRENDING',
      label: 'Trending Bullish',
      bias: 'BULLISH',
      minScore: settings.minScoreTrending,
      maxFreshSlots: 4,
      sizeScale: 1.0,
      niftyLp: 24486.4,
      niftyChp: 0.74,
      vix: 13.42,
      vixChp: -2.8,
      advCount: 149,
      decCount: 69,
      adRatio: 2.16
    },
    session,
    funnel: {
      universe: 218,
      pass1Passed: 14,
      pass2Audited: 6,
      activeSlots: pinnedSlots.length + freshSlots.length,
      pinnedCount: pinnedSlots.length,
      freshCount: freshSlots.length,
      rejectedCount: 204
    },
    activeSlots: [...pinnedSlots, ...freshSlots],
    runnerUps: demoRunnerUps,
    rejected: [
      { symbol: 'GRANULES', sector: 'PHARMA', spot: 598.4, chp: 1.4, stage: 'Layer 1', reason: 'NSE F&O Ban (MWPL 98.4% ≥ 95%)' },
      { symbol: 'RBLBANK', sector: 'BANKING', spot: 162.8, chp: 2.3, stage: 'Layer 1', reason: 'NSE F&O Ban (MWPL 96.1% ≥ 95%)' },
      { symbol: 'INFY', sector: 'IT', spot: 1942.0, chp: 1.85, stage: 'Layer 1', reason: 'Event/Earnings in 3d (≤ 4d buffer)' },
      { symbol: 'DIXON', sector: 'CONSUMER', spot: 17890.0, chp: 4.82, stage: 'Pass 2 · ATR', reason: 'Real 14D ATR Exhausted (84.2% > 70%)' },
      { symbol: 'INDUSINDBK', sector: 'BANKING', spot: 984.5, chp: -3.2, stage: 'Pass 2 · IV', reason: 'Overpriced IV (IV 49.6% vs HV20 31.2% · IVP 84%)' },
      { symbol: 'HDFCBANK', sector: 'BANKING', spot: 1812.0, chp: 0.92, stage: 'Pass 2 · R:R', reason: 'OI Wall @ ₹1820 blocks target (R:R 1.15x < 2.0x)' },
      { symbol: 'ATGL', sector: 'ENERGY', spot: 718.0, chp: 1.65, stage: 'Pass 2 · Spread', reason: 'Wide Bid-Ask Spread (1.42% > 0.75%)' }
    ],
    quota
  };
}

// -------------------- Token Exchange Helper --------------------

async function exchangeAuthCodeForToken(env, appId, appSecret, authCode) {
  const appIdHash = await sha256Hex(`${appId}:${appSecret}`);
  const tokenRes = await fetch(`${FYERS_AUTH_BASE}/validate-authcode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      appIdHash,
      code: authCode.trim()
    }),
    signal: AbortSignal.timeout(10000)
  });
  const tokenData = await tokenRes.json();
  if (tokenData?.s !== 'ok' || !tokenData?.access_token) {
    throw new Error(tokenData?.message || `Token exchange failed (code ${tokenData?.code ?? 'unknown'})`);
  }

  const expiresAt = nextSixThirtyAmIstEpoch();
  const ttl = Math.max(300, Math.floor((expiresAt - Date.now()) / 1000));
  await env.SCANNER_KV.put(
    'auth:token',
    JSON.stringify({
      accessToken: tokenData.access_token,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
      istDate: getIstParts().istDate
    }),
    { expirationTtl: ttl }
  );
  return { expiresAt: new Date(expiresAt).toISOString() };
}

// -------------------- Main Worker Entrypoint (fetch + scheduled) --------------------

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (!env.SCANNER_KV && (path.startsWith('/api/') || path.startsWith('/auth/'))) {
        return jsonResp({
          error: 'KV namespace binding SCANNER_KV is not attached yet. In Cloudflare Dashboard -> Settings -> Bindings, add a KV Namespace with Variable name SCANNER_KV.'
        }, 503);
      }

      // -------- OAuth 2.0 & Server-Side Credential Vault --------
      if (path === '/auth/credentials' && request.method === 'POST') {
        const body = await request.json();
        const appId = String(body.appId || '').trim();
        const appSecret = String(body.appSecret || '').trim();
        const redirectUri = String(body.redirectUri || '').trim();
        if (!appId || !appSecret) {
          return jsonResp({ error: 'Both App ID (e.g. SPXXXXE7-100) and Secret Key are required.' }, 400);
        }
        await env.SCANNER_KV.put('auth:credentials', JSON.stringify({ appId, appSecret, redirectUri }));
        return jsonResp({
          ok: true,
          appIdMasked: `${appId.slice(0, 4)}****${appId.slice(-4)}`,
          redirectUri: redirectUri || `${url.origin}/auth/callback`
        });
      }

      if (path === '/auth/manual-code' && request.method === 'POST') {
        const creds = await resolveFyersCredentials(env, url.origin);
        if (!creds.appId || !creds.appSecret) {
          return jsonResp({ error: 'Save your Fyers App ID & Secret Key first.' }, 400);
        }
        const body = await request.json();
        const rawInput = String(body.codeOrUrl || '').trim();
        if (!rawInput) return jsonResp({ error: 'Paste the redirected URL or auth_code.' }, 400);

        let authCode = rawInput;
        if (rawInput.includes('auth_code=')) {
          try {
            const parsed = new URL(rawInput);
            authCode = parsed.searchParams.get('auth_code') || '';
          } catch {
            const m = /[?&]auth_code=([^&]+)/.exec(rawInput);
            authCode = m ? decodeURIComponent(m[1]) : '';
          }
        }
        if (!authCode) return jsonResp({ error: 'Could not extract auth_code from input.' }, 400);

        const out = await exchangeAuthCodeForToken(env, creds.appId, creds.appSecret, authCode);
        return jsonResp({ ok: true, expiresAt: out.expiresAt });
      }

      if (path === '/auth/login') {
        const creds = await resolveFyersCredentials(env, url.origin);
        if (!creds.appId || !creds.appSecret) {
          return Response.redirect(
            `${url.origin}/?auth=error&openConfig=1&msg=${encodeURIComponent('Enter your Fyers App ID & Secret Key in Config & Auth first')}`,
            302
          );
        }
        const state = crypto.randomUUID().replace(/-/g, '');
        await env.SCANNER_KV.put(`auth:state:${state}`, '1', { expirationTtl: 600 });

        const authUrl = new URL(`${FYERS_AUTH_BASE}/generate-authcode`);
        authUrl.searchParams.set('client_id', creds.appId);
        authUrl.searchParams.set('redirect_uri', creds.redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('state', state);
        return Response.redirect(authUrl.toString(), 302);
      }

      if (path === '/auth/callback') {
        const authCode = url.searchParams.get('auth_code');
        const state = url.searchParams.get('state');
        if (!authCode || !state) {
          return Response.redirect(`${url.origin}/?auth=error&msg=missing_code_or_state`, 302);
        }
        const validState = await env.SCANNER_KV.get(`auth:state:${state}`);
        if (!validState) {
          return Response.redirect(`${url.origin}/?auth=error&msg=invalid_or_expired_state`, 302);
        }
        await env.SCANNER_KV.delete(`auth:state:${state}`);

        const creds = await resolveFyersCredentials(env, url.origin);
        try {
          await exchangeAuthCodeForToken(env, creds.appId, creds.appSecret, authCode);
          return Response.redirect(`${url.origin}/?auth=success`, 302);
        } catch (ex) {
          return Response.redirect(`${url.origin}/?auth=error&msg=${encodeURIComponent(ex.message)}`, 302);
        }
      }

      if (path === '/auth/status') {
        const creds = await resolveFyersCredentials(env, url.origin);
        const tok = await env.SCANNER_KV.get('auth:token', 'json');
        return jsonResp({
          configured: Boolean(creds.appId && creds.appSecret),
          credentialSource: creds.source,
          authenticated: Boolean(tok?.accessToken),
          appIdMasked: creds.appId ? `${creds.appId.slice(0, 4)}****${creds.appId.slice(-4)}` : null,
          redirectUri: creds.redirectUri,
          expiresAt: tok?.expiresAt || null
        });
      }

      if (path === '/auth/logout' && request.method === 'POST') {
        await env.SCANNER_KV.delete('auth:token');
        return jsonResp({ ok: true });
      }

      // -------- Dashboard State & Settings API --------
      if (path === '/api/state' && request.method === 'GET') {
        const [storedSettings, tok, rawPinned, creds, quotaSess, latestScan] = await Promise.all([
          env.SCANNER_KV.get('settings:user', 'json'),
          env.SCANNER_KV.get('auth:token', 'json'),
          env.SCANNER_KV.get('positions:active', 'json'),
          resolveFyersCredentials(env, url.origin),
          loadQuotaSession(env),
          env.SCANNER_KV.get('scan:latest', 'json')
        ]);

        const settings = sanitizeSettings(storedSettings || {});
        const quota = quotaSess.snapshot();
        let scan = latestScan;

        if (!tok?.accessToken || settings.mode === 'DEMO' || !scan) {
          scan = buildDemoSnapshot(rawPinned, settings, quota);
        }
        return jsonResp({
          auth: {
            configured: Boolean(creds.appId && creds.appSecret),
            credentialSource: creds.source,
            appIdMasked: creds.appId ? `${creds.appId.slice(0, 4)}****${creds.appId.slice(-4)}` : null,
            authenticated: Boolean(tok?.accessToken),
            expiresAt: tok?.expiresAt || null,
            redirectUri: creds.redirectUri
          },
          settings,
          positions: Array.isArray(rawPinned) ? rawPinned : [],
          scan
        });
      }

      if (path === '/api/settings' && request.method === 'POST') {
        const body = await request.json();
        const prev = (await env.SCANNER_KV.get('settings:user', 'json')) || {};
        const next = sanitizeSettings({ ...prev, ...body });
        await env.SCANNER_KV.put('settings:user', JSON.stringify(next));
        return jsonResp({ ok: true, settings: next });
      }

      // -------- Manual Triggers: Sync Master / Scan Now / EOD Upload --------
      if (path === '/api/sync-master' && request.method === 'POST') {
        const master = await syncSymbolMaster(env);
        return jsonResp({ ok: true, count: master.count, dte: master.dte, syncedAt: master.syncedAt });
      }

      if (path === '/api/scan-now' && request.method === 'POST') {
        const [storedSettings, tok, creds] = await Promise.all([
          env.SCANNER_KV.get('settings:user', 'json'),
          env.SCANNER_KV.get('auth:token', 'json'),
          resolveFyersCredentials(env, url.origin)
        ]);
        const settings = sanitizeSettings(storedSettings || {});
        if (!tok?.accessToken || !creds.appId || settings.mode === 'DEMO') {
          const [rawPinned, quotaSess] = await Promise.all([
            env.SCANNER_KV.get('positions:active', 'json'),
            loadQuotaSession(env)
          ]);
          return jsonResp({
            ok: true,
            scan: buildDemoSnapshot(rawPinned, settings, quotaSess.snapshot()),
            note: tok?.accessToken ? 'Demo mode selected in Config' : 'Demo mode (login to Fyers for live 218-stock scan)'
          });
        }
        const scan = await runLiveFullScan(env, creds.appId, tok.accessToken, settings);
        return jsonResp({ ok: true, scan });
      }

      if (path === '/api/eod-upload' && request.method === 'POST') {
        const text = await request.text();
        const storedSettings = await env.SCANNER_KV.get('settings:user', 'json');
        const settings = sanitizeSettings(storedSettings || {});
        const { istDate } = getIstParts();
        const key = `eod:nse:${istDate}`;
        const prev = (await env.SCANNER_KV.get(key, 'json')) || { map: {} };
        const { count, map } = parseNseEodUpload(text, prev.map, settings.mwplBanLimit);
        await env.SCANNER_KV.put(key, JSON.stringify({ uploadedAt: new Date().toISOString(), map }), { expirationTtl: 86400 * 2 });
        return jsonResp({ ok: true, updatedRows: count, totalSymbols: Object.keys(map).length });
      }

      if (path === '/api/universe' && request.method === 'GET') {
        const master = await env.SCANNER_KV.get('master:fo', 'json');
        const currentDte = master?.frontExpiry ? tradingDaysBetween(Date.now(), master.frontExpiry) : (master?.dte ?? 12);
        return jsonResp({
          syncedAt: master?.syncedAt || null,
          count: master?.count || 0,
          dte: currentDte,
          stocks: master?.stocks || []
        });
      }

      // -------- Cross-Device Pinned Carry-Forward Positions --------
      if (path === '/api/positions' && request.method === 'POST') {
        const body = await request.json();
        const rawList = await env.SCANNER_KV.get('positions:active', 'json');
        const list = Array.isArray(rawList) ? rawList : [];

        if (body.action === 'add') {
          const filtered = list.filter((p) => p.symbol !== body.symbol);
          if (filtered.length >= 4) return jsonResp({ error: 'All 4 slots are occupied by active positions.' }, 400);
          const pos = {
            symbol: String(body.symbol || '').toUpperCase(),
            optionSymbol: String(body.optionSymbol || ''),
            type: body.type === 'PE' ? 'PE' : 'CE',
            strike: Number(body.strike),
            expiryLabel: String(body.expiryLabel || ''),
            expiryEpoch: Number(body.expiryEpoch || 0),
            entrySpot: roundTick(body.entrySpot),
            entryOpt: roundTick(body.entryOpt),
            spotSl: roundTick(body.spotSl),
            optSl: roundTick(body.optSl),
            lots: Math.max(1, parseInt(body.lots, 10) || 1),
            lotSize: Math.max(1, parseInt(body.lotSize, 10) || 1),
            holdDay: Math.min(3, Math.max(1, parseInt(body.holdDay, 10) || 1)),
            enteredAt: getIstParts().istTime,
            sector: String(body.sector || 'BROAD_MARKET'),
            delta: Number(body.delta || 0.55)
          };
          filtered.push(pos);
          await env.SCANNER_KV.put('positions:active', JSON.stringify(filtered));
          return jsonResp({ ok: true, positions: filtered });
        }

        if (body.action === 'remove') {
          const filtered = list.filter((p) => p.symbol !== body.symbol);
          await env.SCANNER_KV.put('positions:active', JSON.stringify(filtered));
          return jsonResp({ ok: true, positions: filtered });
        }

        if (body.action === 'trailBreakeven') {
          let updated;
          if (list.some((p) => p.symbol === body.symbol)) {
            updated = list.map((p) =>
              p.symbol === body.symbol ? { ...p, optSl: p.entryOpt, spotSl: p.entrySpot } : p
            );
          } else if (body.fallbackPos) {
            updated = [...list, { ...body.fallbackPos, optSl: body.fallbackPos.entryOpt, spotSl: body.fallbackPos.entrySpot }];
          } else {
            updated = list;
          }
          await env.SCANNER_KV.put('positions:active', JSON.stringify(updated));
          return jsonResp({ ok: true, positions: updated });
        }

        if (body.action === 'setDay') {
          const targetDay = Math.min(3, Math.max(1, parseInt(body.holdDay, 10) || 1));
          let updated;
          if (list.some((p) => p.symbol === body.symbol)) {
            updated = list.map((p) => (p.symbol === body.symbol ? { ...p, holdDay: targetDay } : p));
          } else if (body.fallbackPos) {
            updated = [...list, { ...body.fallbackPos, holdDay: targetDay }];
          } else {
            updated = list;
          }
          await env.SCANNER_KV.put('positions:active', JSON.stringify(updated));
          return jsonResp({ ok: true, positions: updated });
        }

        return jsonResp({ error: 'Unknown action' }, 400);
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      return jsonResp({ error: err?.message || 'Internal Worker Error' }, 500);
    }
  },

  // -------- Scheduled Cron Engine (Non-Overlapping UTC -> IST Adaptive Cadence) --------
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      (async () => {
        if (!env.SCANNER_KV) return;
        const ist = getIstParts();
        if (!ist.isWeekday || NSE_TRADING_HOLIDAYS.has(ist.istDate)) return;

        // 08:25 AM IST (55 2 * * 1-5 UTC): Sync Fyers NSE_FO.csv (~218 F&O stocks, 0 Data API calls)
        if (controller.cron === '55 2 * * 1-5') {
          await syncSymbolMaster(env);
          return;
        }

        const session = getSessionWindow(ist);
        if (session.cadenceMin === 0) return;

        // Midday & Carry-Audit: run every 4 min (skip odd 2-min ticks)
        if (session.cadenceMin === 4 && Math.floor(ist.minute / 2) % 2 === 1) return;

        const [tok, creds, storedSettings] = await Promise.all([
          env.SCANNER_KV.get('auth:token', 'json'),
          resolveFyersCredentials(env, 'https://localhost'),
          env.SCANNER_KV.get('settings:user', 'json')
        ]);
        if (!tok?.accessToken || !creds.appId) return;

        const settings = sanitizeSettings(storedSettings || {});
        if (settings.mode === 'DEMO') return;

        await runLiveFullScan(env, creds.appId, tok.accessToken, settings);
      })()
    );
  }
};
