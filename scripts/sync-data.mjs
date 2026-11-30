import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MACRO_FILE = path.join(ROOT, 'macro-live.json');
const MARKET_FILE = path.join(ROOT, 'live-market-data.json');

const THAI_DAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัส', 'ศุกร์', 'เสาร์'];
const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

function formatThaiDateTime(isoStr) {
  const d = new Date(isoStr);
  // Shift to Asia/Bangkok (UTC+7)
  const bkk = new Date(d.getTime() + 7 * 3600 * 1000);
  const dayName = THAI_DAYS[bkk.getUTCDay()];
  const day = bkk.getUTCDate();
  const mon = THAI_MONTHS[bkk.getUTCMonth()];
  const hh = String(bkk.getUTCHours()).padStart(2, '0');
  const mm = String(bkk.getUTCMinutes()).padStart(2, '0');
  const yyyy = bkk.getUTCFullYear();
  const moNum = String(bkk.getUTCMonth() + 1).padStart(2, '0');
  const ddNum = String(day).padStart(2, '0');
  return {
    date: `${yyyy}-${moNum}-${ddNum} ${hh}:${mm}`,
    dateText: `${dayName} ${day} ${mon} ${hh}:${mm} น.`,
    monthShort: mon
  };
}

function formatEconVal(val, unit, scale, isFomc = false) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (Number.isNaN(num)) return String(val);
  if (isFomc) {
    const low = Math.max(0, num - 0.25);
    return `${low.toFixed(2)}%-${num.toFixed(2)}%`;
  }
  if (scale === 'K') return `${Math.round(num)}K`;
  if (unit === '%') return `${num}%`;
  return `${num}${scale || ''}${unit || ''}`;
}

async function syncMacroCalendar() {
  let current = { latest: [], upcoming: [] };
  try {
    current = JSON.parse(fs.readFileSync(MACRO_FILE, 'utf8'));
  } catch {}

  const now = new Date();
  const fromIso = new Date(now.getTime() - 50 * 86400 * 1000).toISOString();
  const toIso = new Date(now.getTime() + 70 * 86400 * 1000).toISOString();
  const url = `https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&countries=US`;

  const res = await fetch(url, {
    headers: {
      'Origin': 'https://www.tradingview.com',
      'Referer': 'https://www.tradingview.com/',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36'
    }
  });

  if (!res.ok) {
    console.warn('TradingView economic calendar HTTP', res.status);
    return;
  }

  const payload = await res.json();
  const events = Array.isArray(payload.result) ? payload.result : [];
  if (!events.length) return;

  const rules = [
    {
      latestId: 'pce_core',
      upcomingId: 'pce_core_next',
      type: 'inflation',
      isFomc: false,
      latestLabel: p => `🛒 Core PCE (${p ? 'รอบ ' + p : 'ล่าสุด'} - มาตรวัดหลัก Fed)`,
      upcomingLabel: p => `🛒 Core PCE ${p ? 'รอบ ' + p : 'รอบถัดไป'} (มาตรวัดเงินเฟ้อหลักของ Fed MoM)`,
      match: e => e.title === 'Core PCE Price Index MoM'
    },
    {
      latestId: 'gdp_q3',
      upcomingId: 'gdp_q3_prelim',
      type: 'gdp',
      isFomc: false,
      latestLabel: p => `📈 US GDP (${p || 'ไตรมาสล่าสุด'} - อัตราเติบโตเศรษฐกิจ QoQ)`,
      upcomingLabel: p => `📈 US GDP ${p || 'รอบถัดไป'} (ประมาณการเติบโตเศรษฐกิจ QoQ)`,
      match: e => typeof e.title === 'string' && e.title.startsWith('GDP Growth Rate QoQ')
    },
    {
      latestId: 'ppi',
      upcomingId: 'ppi_next',
      type: 'inflation',
      isFomc: false,
      latestLabel: p => `🏭 PPI (${p ? 'รอบ ' + p : 'ล่าสุด'} - ดัชนีราคาผู้ผลิต MoM)`,
      upcomingLabel: p => `🏭 PPI ${p ? 'รอบ ' + p : 'รอบถัดไป'} (ดัชนีราคาผู้ผลิต - เงินเฟ้อโรงงาน MoM)`,
      match: e => e.title === 'PPI MoM'
    },
    {
      latestId: 'cpi',
      upcomingId: 'cpi_next',
      type: 'inflation',
      isFomc: false,
      latestLabel: (p, title) => `🏷️ CPI (${p ? 'รอบ ' + p : 'ล่าสุด'} - เงินเฟ้อผู้บริโภค ${title?.includes('YoY') ? 'YoY' : 'MoM'})`,
      upcomingLabel: (p, title) => `🏷️ CPI ${p ? 'รอบ ' + p : 'รอบถัดไป'} (ดัชนีราคาผู้บริโภค ${title?.includes('YoY') ? 'YoY' : 'MoM'})`,
      match: e => e.title === 'Inflation Rate YoY' || e.title === 'Inflation Rate MoM'
    },
    {
      latestId: 'nfp',
      upcomingId: 'nfp_next',
      type: 'employment',
      isFomc: false,
      latestLabel: p => `💼 Non-Farm Payrolls (${p ? 'รอบ ' + p : 'ล่าสุด'})`,
      upcomingLabel: p => `💼 Non-Farm Payrolls ${p ? 'รอบ ' + p : 'รอบถัดไป'} (การจ้างงานนอกภาคเกษตร)`,
      match: e => e.title === 'Non Farm Payrolls'
    },
    {
      latestId: 'unemp',
      upcomingId: 'unemp_next',
      type: 'unemployment',
      isFomc: false,
      latestLabel: p => `👥 Unemployment Rate (${p ? 'รอบ ' + p : 'ล่าสุด'})`,
      upcomingLabel: p => `👥 Unemployment Rate ${p ? 'รอบ ' + p : 'รอบถัดไป'} (อัตราการว่างงาน)`,
      match: e => e.title === 'Unemployment Rate'
    },
    {
      latestId: 'fomc',
      upcomingId: 'fomc_next',
      type: 'fomc',
      isFomc: true,
      latestLabel: () => `🏛️ FOMC Meeting & Fed Interest Rate Decision`,
      upcomingLabel: () => `🏛️ FOMC Meeting & ดอกเบี้ยนโยบาย Fed (รอบถัดไป)`,
      match: e => e.title === 'Interest Rate' && String(e.indicator || '').includes('FOMC')
    }
  ];

  for (const rule of rules) {
    const matched = events
      .filter(rule.match)
      .sort((a, b) => new Date(a.date) - new Date(b.date));

    // Prefer YoY over MoM on same timestamp for CPI when actual/forecast is present
    const announced = matched.filter(e => e.actual !== null && e.actual !== undefined && e.actual !== '');
    if (announced.length > 0) {
      const lastDateMs = new Date(announced[announced.length - 1].date).getTime();
      const sameDay = announced.filter(e => Math.abs(new Date(e.date).getTime() - lastDateMs) < 3600 * 1000);
      const chosen = sameDay.find(e => e.title === 'Inflation Rate YoY') || sameDay[sameDay.length - 1];
      const dtInfo = formatThaiDateTime(chosen.date);
      const actStr = formatEconVal(chosen.actual, chosen.unit, chosen.scale, rule.isFomc);
      const fcStr = formatEconVal(chosen.forecast, chosen.unit, chosen.scale, rule.isFomc);
      const prevStr = formatEconVal(chosen.previous, chosen.unit, chosen.scale, rule.isFomc);

      const existing = current.latest.find(x => x.id === rule.latestId);
      if (existing && actStr) {
        const isNewerDate = dtInfo.date > (existing.date || '');
        if (isNewerDate) {
          existing.date = dtInfo.date;
          existing.dateText = dtInfo.dateText;
          existing.label = rule.latestLabel(chosen.period || '', chosen.title);
          existing.actual = actStr;
          if (fcStr) existing.forecast = fcStr;
          if (prevStr) existing.previous = prevStr;
          delete existing.impactHtml; // Let dynamic Fed Impact evaluator compute fresh analysis
        }
      }
    }

    const future = matched.filter(e => (e.actual === null || e.actual === undefined || e.actual === '') && new Date(e.date).getTime() >= now.getTime() - 6 * 3600 * 1000);
    if (future.length > 0) {
      const firstDateMs = new Date(future[0].date).getTime();
      const sameDay = future.filter(e => Math.abs(new Date(e.date).getTime() - firstDateMs) < 3600 * 1000);
      const chosenUp = sameDay.find(e => e.title === 'Inflation Rate YoY' && e.forecast != null) || sameDay[0];
      const dtInfo = formatThaiDateTime(chosenUp.date);
      const fcStr = formatEconVal(chosenUp.forecast, chosenUp.unit, chosenUp.scale, rule.isFomc);
      const prevStr = formatEconVal(chosenUp.previous, chosenUp.unit, chosenUp.scale, rule.isFomc);

      const existingUp = current.upcoming.find(x => x.id === rule.upcomingId);
      if (existingUp) {
        const isDifferentCycle = dtInfo.date !== existingUp.date;
        existingUp.date = dtInfo.date;
        existingUp.dateText = dtInfo.dateText;
        existingUp.actual = null;
        if (isDifferentCycle) {
          existingUp.label = rule.upcomingLabel(chosenUp.period || '', chosenUp.title);
          delete existingUp.impactHtml;
        }
        if (fcStr) existingUp.forecast = fcStr;
        if (prevStr) existingUp.previous = prevStr;
      }
    }
  }

  current.latest.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  current.upcoming.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  current.updatedAt = new Date().toISOString();

  fs.writeFileSync(MACRO_FILE, JSON.stringify(current, null, 2) + '\n', 'utf8');
  console.log('Synced macro-live.json successfully');
}

const SP500_LEADERS = [
  { symbol: 'NVDA', name: 'NVIDIA Corporation', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'AAPL', name: 'Apple Inc.', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'GOOGL', name: 'Alphabet Inc. (Google)', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'META', name: 'Meta Platforms Inc.', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'AVGO', name: 'Broadcom Inc.', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'TSLA', name: 'Tesla Inc.', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'AMD', name: 'Advanced Micro Devices', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'QCOM', name: 'Qualcomm Inc.', sector: 'tech', sectorTh: '💻 Tech/AI' },
  { symbol: 'JPM', name: 'JPMorgan Chase & Co.', sector: 'finance', sectorTh: '🏦 Finance' },
  { symbol: 'V', name: 'Visa Inc.', sector: 'finance', sectorTh: '🏦 Finance' },
  { symbol: 'MA', name: 'Mastercard Incorporated', sector: 'finance', sectorTh: '🏦 Finance' },
  { symbol: 'BAC', name: 'Bank of America Corp.', sector: 'finance', sectorTh: '🏦 Finance' },
  { symbol: 'BRK-B', name: 'Berkshire Hathaway Inc.', sector: 'finance', sectorTh: '🏦 Finance' },
  { symbol: 'WFC', name: 'Wells Fargo & Company', sector: 'finance', sectorTh: '🏦 Finance' },
  { symbol: 'XOM', name: 'Exxon Mobil Corporation', sector: 'energy', sectorTh: '⚡ Energy' },
  { symbol: 'CVX', name: 'Chevron Corporation', sector: 'energy', sectorTh: '⚡ Energy' },
  { symbol: 'COP', name: 'ConocoPhillips', sector: 'energy', sectorTh: '⚡ Energy' },
  { symbol: 'CAT', name: 'Caterpillar Inc.', sector: 'energy', sectorTh: '⚡ Energy' },
  { symbol: 'GE', name: 'GE Aerospace', sector: 'energy', sectorTh: '⚡ Energy' },
  { symbol: 'LMT', name: 'Lockheed Martin Corp.', sector: 'energy', sectorTh: '⚡ Energy' },
  { symbol: 'WMT', name: 'Walmart Inc.', sector: 'consumer', sectorTh: '🛍️ Consumer' },
  { symbol: 'COST', name: 'Costco Wholesale Corp.', sector: 'consumer', sectorTh: '🛍️ Consumer' },
  { symbol: 'PG', name: 'Procter & Gamble Co.', sector: 'consumer', sectorTh: '🛍️ Consumer' },
  { symbol: 'KO', name: 'Coca-Cola Company', sector: 'consumer', sectorTh: '🛍️ Consumer' },
  { symbol: 'PEP', name: 'PepsiCo Inc.', sector: 'consumer', sectorTh: '🛍️ Consumer' },
  { symbol: 'MCD', name: "McDonald's Corporation", sector: 'consumer', sectorTh: '🛍️ Consumer' },
  { symbol: 'NKE', name: 'NIKE Inc.', sector: 'consumer', sectorTh: '🛍️ Consumer' },
  { symbol: 'LLY', name: 'Eli Lilly and Company', sector: 'healthcare', sectorTh: '🏥 Health' },
  { symbol: 'UNH', name: 'UnitedHealth Group', sector: 'healthcare', sectorTh: '🏥 Health' },
  { symbol: 'JNJ', name: 'Johnson & Johnson', sector: 'healthcare', sectorTh: '🏥 Health' },
  { symbol: 'ABBV', name: 'AbbVie Inc.', sector: 'healthcare', sectorTh: '🏥 Health' },
  { symbol: 'MRK', name: 'Merck & Co. Inc.', sector: 'healthcare', sectorTh: '🏥 Health' },
  { symbol: 'PFE', name: 'Pfizer Inc.', sector: 'healthcare', sectorTh: '🏥 Health' }
];

async function syncMarketSnapshot() {
  let prev = { ema200: {} };
  try {
    prev = JSON.parse(fs.readFileSync(MARKET_FILE, 'utf8'));
  } catch {}

  const ema200 = { ...(prev.ema200 || {}) };
  const nowMs = Date.now();
  const ua = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36' };

  for (const ld of SP500_LEADERS) {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ld.symbol)}?interval=1d&range=1y&includePrePost=false`;
      const r = await fetch(url, { headers: ua });
      if (!r.ok) continue;
      const d = await r.json();
      const res = d?.chart?.result?.[0];
      if (!res) continue;

      const rawC = res.indicators?.quote?.[0]?.close || [];
      const rawH = res.indicators?.quote?.[0]?.high || [];
      const rawL = res.indicators?.quote?.[0]?.low || [];
      const rawT = res.timestamp || [];

      const closes = [], highs = [], lows = [], tsList = [];
      for (let i = 0; i < rawC.length; i++) {
        if (rawC[i] != null && rawH[i] != null && rawL[i] != null) {
          closes.push(rawC[i]);
          highs.push(rawH[i]);
          lows.push(rawL[i]);
          tsList.push(rawT[i]);
        }
      }
      if (closes.length < 200) continue;

      const k = 2 / 201;
      const emaSeries = new Array(closes.length);
      let sum = 0;
      for (let i = 0; i < 200; i++) sum += closes[i];
      emaSeries[199] = sum / 200;
      for (let i = 200; i < closes.length; i++) {
        emaSeries[i] = closes[i] * k + emaSeries[i - 1] * (1 - k);
      }

      const curEma = Number(emaSeries[closes.length - 1].toFixed(2));
      const curPrice = Number((res.meta.regularMarketPrice || closes[closes.length - 1]).toFixed(2));
      const dist = Number((((curPrice - curEma) / curEma) * 100).toFixed(2));

      let lastTouch = null;
      for (let j = closes.length - 1; j >= 199; j--) {
        const eVal = emaSeries[j];
        if (lows[j] <= eVal * 1.015 && highs[j] >= eVal * 0.985) {
          const tMs = tsList[j] * 1000;
          const dt = new Date(tMs);
          const daysAgo = Math.max(0, Math.floor((nowMs - tMs) / 86400000));
          lastTouch = {
            dateText: `${dt.getUTCDate()} ${THAI_MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear() + 543}`,
            price: Number(closes[j].toFixed(2)),
            daysAgo
          };
          break;
        }
      }

      const isActiveNear = Math.abs(dist) <= 3.5 || (dist > 3.5 && dist <= 6.0 && lastTouch && lastTouch.daysAgo <= 14);
      ema200[ld.symbol] = {
        symbol: ld.symbol,
        name: ld.name,
        sector: ld.sector,
        sectorTh: ld.sectorTh,
        price: curPrice,
        ema200: curEma,
        distFromEma: dist,
        isActiveNear,
        lastTouch
      };
    } catch {}
  }

  const out = {
    updatedAt: new Date().toISOString(),
    updatedAtMs: nowMs,
    ema200
  };
  fs.writeFileSync(MARKET_FILE, JSON.stringify(out), 'utf8');
  console.log('Synced live-market-data.json successfully');
}

await syncMacroCalendar();
await syncMarketSnapshot();
