// 雙城公開資料整合
//   - 新北市 (data.ntpc.gov.tw): 即時垃圾車 GPS + 路線站點
//   - 台北市 (data.taipei): 僅有排程路線(每站抵達/離開時間),沒公開即時 GPS
//   - 兩市 API 都沒有每車次的垃圾類型; accepts 為空代表未知,不是不收任何類型。
//
// 兩家都不回 CORS;開發使用 Vite proxy,正式環境使用 vercel.json rewrites。

import {
  DEFAULT_LOCATION, WASTE_TYPES, WEEKLY,
  GUIDE, DATA_SOURCE, taipeiWeekdayIdx,
} from './staticData.js';

const NTPC_BASE = '/api/ntpc';
const NTPC_DATASET_TRUCKS = '28ab4122-60e1-4065-98e5-abccb69aaca6';
const NTPC_DATASET_ROUTES = 'edc3ad26-8ae7-4916-a00b-bc6048d19bf8';

const TPE_BASE = '/api/taipei';
const TPE_DATASET_ROUTES = 'a6e90031-7ec4-4089-afb5-361a4efe7202';

// ── geo utils ─────────────────────────────────────────────
export function haversineKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// realtime 車的 forward ETA 本來就是亂猜 (距離 / 15km/h),
// 因為車不一定朝向使用者。保留 helper 但只給「距離資訊」之用,不再用來算 eta。
function estimateEta(distanceKm) {
  return Math.max(1, Math.round((distanceKm / 15) * 60));
}

// NTPC API 的時間字串形如 "2026/05/23 09:08:32" — 沒有時區,但一定是台北時間 (UTC+8)。
// 不能直接 Date.parse:那會用「瀏覽器本機時區」解讀 (Sydney 使用者會差 3 小時,
// 剛上報的車被當成 3 小時前 → 全部判定 stale),Safari 對這種非 ISO 格式也可能回 NaN。
// 所以手動拆欄位、明確以 +08:00 換算。帶時區的 ISO 字串則交給 Date.parse。失敗回 null。
const NAIVE_DATETIME_RE = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
export function parseNtpcTime(s) {
  if (!s) return null;
  const str = String(s).trim();
  const m = str.match(NAIVE_DATETIME_RE);
  if (m) {
    const [, y, mo, d, h, mi, sec = '0'] = m;
    return new Date(Date.UTC(+y, +mo - 1, +d, +h - 8, +mi, +sec));
  }
  const ms = Date.parse(str);
  return Number.isNaN(ms) ? null : new Date(ms);
}

// 一台車目前是不是「已過時、不再有意義」?
//   realtime (NTPC): GPS 最後上報超過 staleMinutes (預設 30 分) 就視為已收工/掉訊
//   scheduled (台北): 今天該車次已過 (跨日 wrap 過去),今天不會再出現
export function isTruckStale(truck, { staleMinutes = 30 } = {}) {
  if (!truck) return false;
  if (truck.realtime) {
    const dt = parseNtpcTime(truck.time);
    if (!dt) return true; // 解析不出來就當作已過時
    return (Date.now() - dt.getTime()) / 60000 > staleMinutes;
  }
  return Boolean(truck.passedToday);
}

// 「附近垃圾車」排序:今天即將來的(非 stale)排最前面,已收工/今天班次已過(要等明天)的沉到底;
// 同一組內再依距離近到遠。
export function compareTruckPriority(a, b) {
  const aDone = isTruckStale(a) ? 1 : 0;
  const bDone = isTruckStale(b) ? 1 : 0;
  if (aDone !== bDone) return aDone - bDone;   // 即將來的在前,已結束/明天的在後
  return (a.distance ?? Infinity) - (b.distance ?? Infinity); // 同組內依距離
}

// 把任一 Date 拆成「Asia/Taipei」當地的 year/month/day/hour/minute/second。
// 所有班次時刻、是否過期、是否跨日都以 Taipei 為準,避免使用者本機時區干擾。
export function taipeiParts(date = new Date()) {
  // sv-SE locale 給 "YYYY-MM-DD HH:mm:ss" 格式,方便拆
  const s = date.toLocaleString('sv-SE', {
    timeZone: 'Asia/Taipei',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
  const [d, t] = s.split(' ');
  const [year, month, day] = d.split('-').map(Number);
  const [hour, minute, second] = t.split(':').map(Number);
  return { year, month, day, hour, minute, second };
}

function deriveStatus(timeStr) {
  const dt = parseNtpcTime(timeStr);
  if (!dt) return 'scheduled';
  const ageMin = (Date.now() - dt.getTime()) / 60000;
  if (ageMin < 2) return 'approaching';
  if (ageMin < 5) return 'enroute';
  return 'scheduled';
}

// HHMM "1630" → minutes-since-midnight 990
function hhmmToMinutes(hhmm) {
  const s = String(hhmm).padStart(4, '0');
  return parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(2), 10);
}

// ── fetchers ──────────────────────────────────────────────
async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} @ ${url}`);
  return res.json();
}

// 新北市即時垃圾車
async function fetchNtpcTrucks() {
  const url = `${NTPC_BASE}/api/datasets/${NTPC_DATASET_TRUCKS}/json?page=0&size=1000`;
  const rows = await fetchJson(url);
  return rows
    .filter((r) => r.longitude && r.latitude)
    .map((r) => ({
      id: `NT-${r.lineid}-${r.car}`,
      route: `${r.cityname} ${r.lineid}`,
      currentStop: r.location,
      accepts: [],
      latlng: { lat: parseFloat(r.latitude), lng: parseFloat(r.longitude) },
      status: deriveStatus(r.time),
      car: r.car,
      cityname: r.cityname,
      lineid: r.lineid,
      time: r.time,
      source: 'ntpc',
      realtime: true,
    }));
}

// 新北市站點 (lazy: 3.4MB / 11s,只有地址搜尋會用)
export async function fetchNtpcStops() {
  const url = `${NTPC_BASE}/api/datasets/${NTPC_DATASET_ROUTES}/json?page=0&size=5000`;
  const rows = await fetchJson(url);
  return rows
    .filter((r) => r.longitude && r.latitude && r.name)
    .map((r) => ({
      id: `NT-${r.lineid}-${r.rank}`,
      name: r.name,
      city: r.city,
      village: r.village,
      linename: r.linename,
      time: r.time,
      latlng: { lat: parseFloat(r.latitude), lng: parseFloat(r.longitude) },
      source: 'ntpc',
    }));
}

// 台北市排程站點 —— data.taipei 每頁上限 1000,4015 筆要分頁
// 先抓第 1 頁拿到 count,後續分頁平行抓 (序列 5×6s → 平行 ~6s)
async function fetchTaipeiCityRoutes() {
  const pageSize = 1000;
  const url = (offset) =>
    `${TPE_BASE}/api/v1/dataset/${TPE_DATASET_ROUTES}?scope=resourceAquire&limit=${pageSize}&offset=${offset}`;
  const first = await fetchJson(url(0));
  const total = first.result.count;
  const restOffsets = [];
  for (let offset = pageSize; offset < total; offset += pageSize) restOffsets.push(offset);
  const restPages = await Promise.all(restOffsets.map((off) => fetchJson(url(off))));
  const all = [first.result.results, ...restPages.map((p) => p.result.results)].flat();
  return all.filter((r) => r.經度 && r.緯度 && r.地點);
}

// 從台北排程資料整理出「與時間無關」的結構 (可以安全地放進 cache):
//   stops: 以「地點」去重,給地址搜尋用
//   trips: 每一趟車 (車號+路線+車次) 及其完整站點清單
// 時間相關的欄位 (ETA、是否靠站、是否已過) 一律在 projectTrip() 依「當下」與「使用者位置」計算,
// 避免 cache 裡凍結了一小時前的 ETA,也避免只拿到該車「第一站」而不是「離你最近的那一站」。
function buildTaipeiTrips(rows) {
  const stopMap = new Map();
  const tripMap = new Map();
  for (const r of rows) {
    const latlng = { lat: parseFloat(r.緯度), lng: parseFloat(r.經度) };
    const stopKey = `TP-${r.行政區}-${r.地點}`;
    if (!stopMap.has(stopKey)) {
      stopMap.set(stopKey, {
        id: stopKey,
        name: r.地點,
        city: r.行政區,
        village: r.里別,
        linename: r.路線,
        time: r.抵達時間,
        latlng,
        source: 'taipei',
      });
    }
    const tripKey = `TP-${r.車號}-${r.路線}-${r.車次}`;
    let trip = tripMap.get(tripKey);
    if (!trip) {
      trip = {
        id: tripKey,
        route: `${r.行政區} ${r.路線}`,
        car: r.車號,
        cityname: r.行政區,
        lineid: r.路線,
        stops: [],
      };
      tripMap.set(tripKey, trip);
    }
    trip.stops.push({
      name: r.地點,
      latlng,
      arr: hhmmToMinutes(r.抵達時間),
      leave: hhmmToMinutes(r.離開時間),
    });
  }
  return { stops: [...stopMap.values()], trips: [...tripMap.values()] };
}

// 台北市週三、週日停收 (見 WEEKLY)。排程推算到「下一個有收的日子」。
const isServiceDay = (idx) => (WEEKLY[((idx % 7) + 7) % 7]?.types?.length ?? 0) > 0;

// baseMs = 這次計算所用的「整分」時間點。ETA (分鐘) 一律相對於它;
// 顯示時刻時用 baseMs + eta,畫面晚幾分鐘才 render (例如 useMemo 快取) 也不會漂移。
export function taipeiNowContext(date = new Date()) {
  const p = taipeiParts(date);
  return {
    nowMin: p.hour * 60 + p.minute,
    dayIdx: taipeiWeekdayIdx(date),
    baseMs: Math.floor(date.getTime() / 60000) * 60000,
  };
}

// 某一站距今要再過幾天才會有車:今天有收且還沒離站 → 0;否則往後找第一個有收的日子。
function serviceDayOffset(ctx, leaveMin) {
  let k = isServiceDay(ctx.dayIdx) && leaveMin >= ctx.nowMin ? 0 : 1;
  while (k < 8 && !isServiceDay(ctx.dayIdx + k)) k++;
  return k;
}

function stopTiming(stop, ctx) {
  const dayOffset = serviceDayOffset(ctx, stop.leave);
  const atStop = dayOffset === 0 && stop.arr <= ctx.nowMin && ctx.nowMin <= stop.leave;
  const eta = atStop ? 0 : Math.max(0, stop.arr + dayOffset * 1440 - ctx.nowMin);
  return { dayOffset, atStop, eta };
}

const hhmm = (min) =>
  `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// 把一趟台北排程車「投影」到某個中心點:
//   有 center → 取這趟車離 center 最近的那一站 (= 你要倒垃圾的地方),ETA 算到那一站
//   沒 center → 取這趟車接下來最早會到的那一站
export function projectTrip(trip, center, ctx = taipeiNowContext()) {
  let best = null;
  let bestScore = Infinity;
  let bestTiming = null;
  for (const st of trip.stops) {
    const timing = stopTiming(st, ctx);
    const score = center ? haversineKm(center, st.latlng) : timing.eta;
    if (score < bestScore || (score === bestScore && timing.eta < bestTiming.eta)) {
      best = st; bestScore = score; bestTiming = timing;
    }
  }
  if (!best) return null;
  const { atStop, eta, dayOffset } = bestTiming;
  return {
    id: trip.id,
    route: trip.route,
    currentStop: best.name,
    accepts: [],
    latlng: best.latlng,
    status: atStop ? 'at_stop' : 'scheduled',
    atStop,
    car: trip.car,
    cityname: trip.cityname,
    lineid: trip.lineid,
    time: atStop ? `靠站中 ${hhmm(best.arr)}–${hhmm(best.leave)}` : `預計 ${hhmm(best.arr)}`,
    source: 'taipei',
    realtime: false,
    scheduledArriveMin: eta,
    eta,
    etaBaseMs: ctx.baseMs,
    // 今天已不會再到這一站 (已過站或今天停收) → 排序沉底、不進「下一班」
    passedToday: dayOffset > 0,
    trip,
  };
}

// 對任一中心點重新投影台北排程車;realtime 車原樣回傳
function reprojectTruck(tr, center, ctx) {
  return tr.trip ? { ...tr, ...projectTrip(tr.trip, center, ctx) } : tr;
}

// ── cache (stale-while-revalidate via localStorage) ──────
// raw 快取:純抓回來的 record list,跟 userLocation 無關。
// userLocation 變了不用重抓,只 re-decorate。
// v2: 台北資料改存「與時間無關」的 trips (v1 存的是算好 ETA 的車,會凍結在抓取當下)
const CACHE_KEY = 'tw-truck-map:raw:v2';
const CACHE_HARD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function readRawCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const { ts, data } = JSON.parse(raw);
    if (Date.now() - ts > CACHE_HARD_MAX_AGE_MS) return null;
    return { ts, data };
  } catch { return null; }
}

function writeRawCache(data) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data }));
  } catch (e) {
    // localStorage 滿了 / 隱私模式之類,失敗就算了
    console.warn('cache write failed:', e?.message);
  }
}

function mergeNtpcStopsIntoCache(ntpcStops) {
  const cur = readRawCache();
  if (!cur) return;
  writeRawCache({ ...cur.data, ntpcStops });
}

// ── public API ────────────────────────────────────────────
// 初次載入:NTPC trucks + Taipei routes (平行)。NTPC stops 拖到搜尋時才抓。
async function fetchRawTaipeiData() {
  const cached = readRawCache();
  const [ntpcResult, taipeiResult] = await Promise.all([
    fetchNtpcTrucks().then((rows) => ({ rows, updatedAt: Date.now() })),
    fetchTaipeiCityRoutes()
      .then((rows) => ({ rows, updatedAt: Date.now() }))
      .catch((err) => {
        console.warn('Taipei API failed:', err);
        return {
          trips: cached?.data?.taipeiTrips || [],
          stops: cached?.data?.taipeiStops || [],
          updatedAt: cached?.data?.sourceUpdatedAt?.taipei ?? cached?.ts ?? null,
        };
      }),
  ]);
  const { stops: taipeiStops, trips: taipeiTrips } = taipeiResult.rows
    ? buildTaipeiTrips(taipeiResult.rows)
    : { stops: taipeiResult.stops, trips: taipeiResult.trips };
  return {
    ntpcTrucks: ntpcResult.rows,
    taipeiTrips,
    taipeiStops,
    ntpcStops: null,
    sourceUpdatedAt: {
      ntpc: ntpcResult.updatedAt,
      taipei: taipeiResult.updatedAt,
    },
  };
}

// 「下一班」hero:先看這個半徑內、今天還會來的車,依「最快到」排序;半徑內都沒有才退回最近的。
const HERO_RADIUS_KM = 0.5;

function formatDataTimestamp(timestamp) {
  if (!Number.isFinite(timestamp)) return '—';
  return new Date(timestamp).toLocaleString('zh-TW', {
    hour12: false,
    timeZone: 'Asia/Taipei',
  });
}

function processRaw(raw, userLocation, fetchedAt = Date.now()) {
  const sourceUpdatedAt = raw.sourceUpdatedAt
    ? {
        ntpc: raw.sourceUpdatedAt.ntpc,
        taipei: raw.sourceUpdatedAt.taipei,
      }
    : { ntpc: fetchedAt, taipei: fetchedAt };
  const ctx = taipeiNowContext();
  const etaBaseMs = ctx.baseMs;
  const taipeiTrucks = (raw.taipeiTrips || [])
    .map((trip) => projectTrip(trip, userLocation, ctx))
    .filter(Boolean);
  const allTrucks = [...raw.ntpcTrucks, ...taipeiTrucks].map((tr) => {
    const distance = haversineKm(userLocation, tr.latlng);
    // realtime 車不算 forward eta (距離 /15 km/h 沒語意,車不必朝你來),
    // 顯示時改用 tr.time 的最後 GPS 上報時間。
    // scheduled 台北車的 eta 是排程到下一站的分鐘數,維持有效。
    const eta = tr.realtime ? null : tr.scheduledArriveMin;
    return {
      ...tr,
      eta,
      reportedAt: tr.realtime ? tr.time : null,
      distance: Math.round(distance * 10) / 10,
    };
  });
  // 今天即將來的排前面,已收工/明天的沉到底(同組依距離)
  allTrucks.sort(compareTruckPriority);

  const stops = raw.ntpcStops
    ? [...raw.ntpcStops, ...raw.taipeiStops]
    : raw.taipeiStops;

  // 「下一班」hero 只挑「即將抵達」的車 — 排除掉 GPS 已掉訊或今天班次已過的。
  // allTrucks 是依距離排序;hero 要的是「最快來到你附近」,所以半徑內改依 ETA 排
  // (realtime 車沒有 forward ETA,視為 0 → 附近有即時車時優先顯示)。
  const upcoming = allTrucks.filter((tr) => !isTruckStale(tr));
  const nearby = upcoming.filter((tr) => tr.distance <= HERO_RADIUS_KM);
  // 半徑內不足 3 台時,用半徑外最近的補滿 (「今日其餘班次」才不會變空)
  const nearbySorted = [...nearby].sort((a, b) => (a.eta ?? 0) - (b.eta ?? 0) || a.distance - b.distance);
  const heroPicks = [
    ...nearbySorted,
    ...upcoming.filter((tr) => tr.distance > HERO_RADIUS_KM),
  ].slice(0, 3);
  const scheduleToday = heroPicks.map((tr) => {
    // 顯示時間: realtime → 最後 GPS 上報時刻; scheduled → now + eta
    let time = '—';
    let basis = null;
    if (tr.realtime) {
      basis = parseNtpcTime(tr.time);
    } else if (typeof tr.eta === 'number') {
      basis = new Date(etaBaseMs + tr.eta * 60000);
    }
    if (basis) {
      const p = taipeiParts(basis);
      time = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
    }
    return {
      time,
      types: tr.accepts,
      route: tr.route,
      eta: tr.eta,
      etaBaseMs,
      atStop: tr.atStop || false,
      reportedAt: tr.realtime ? tr.time : null,
      realtime: tr.realtime,
      status: tr.atStop ? 'at_stop' : 'upcoming',
    };
  });

  return {
    userLocation,
    trucks: allTrucks,
    stops,
    stopsFull: Boolean(raw.ntpcStops), // SearchScreen 可拿來顯示「載入中」
    scheduleToday,
    lastUpdated: formatDataTimestamp(fetchedAt),
    fetchedAt,
    sourceUpdatedAt: {
      ntpc: formatDataTimestamp(sourceUpdatedAt.ntpc),
      taipei: formatDataTimestamp(sourceUpdatedAt.taipei),
    },
    dataSource: DATA_SOURCE,
    wasteTypes: WASTE_TYPES,
    weekly: WEEKLY,
    todayIdx: taipeiWeekdayIdx(),
    guide: GUIDE,
  };
}

// 同步讀 cache (給初次 paint 用,如果有的話)。回傳 processed data 或 null。
export function getCachedTaipeiData(userLocation = DEFAULT_LOCATION) {
  const cached = readRawCache();
  return cached ? processRaw(cached.data, userLocation, cached.ts) : null;
}

// 首屏立即渲染用的空骨架:靜態內容(類型/指南/星期)齊全、trucks 為空。
// 真資料抓回後再 setData 替換,使用者不必盯著全螢幕 loading。
export function getSkeletonTaipeiData(userLocation = DEFAULT_LOCATION) {
  return {
    userLocation,
    trucks: [],
    stops: [],
    stopsFull: false,
    scheduleToday: [],
    lastUpdated: '—',
    fetchedAt: null,
    sourceUpdatedAt: { ntpc: '—', taipei: '—' },
    dataSource: DATA_SOURCE,
    wasteTypes: WASTE_TYPES,
    weekly: WEEKLY,
    todayIdx: taipeiWeekdayIdx(),
    guide: GUIDE,
    loading: true,
  };
}

export async function fetchTaipeiData(userLocation = DEFAULT_LOCATION) {
  const raw = await fetchRawTaipeiData();
  // 保留上次抓過的 ntpcStops (如果還在 cache 裡的話)
  const existing = readRawCache();
  if (existing?.data?.ntpcStops) raw.ntpcStops = existing.data.ntpcStops;
  writeRawCache(raw);
  return processRaw(raw, userLocation);
}

// 搜尋頁第一次掛載時呼叫:lazy 抓 NTPC stops 並合進 cache
export async function ensureNtpcStops() {
  const cached = readRawCache();
  if (cached?.data?.ntpcStops) return cached.data.ntpcStops; // 已經有了
  const ntpcStops = await fetchNtpcStops();
  mergeNtpcStopsIntoCache(ntpcStops);
  return ntpcStops;
}

// 套用使用者在「附近垃圾車」面板上設定的篩選條件。
//   source: 'all' = 不限;'realtime' = 只看新北即時車;'scheduled' = 只看台北排程車
//   types : 必須與 truck.accepts 至少有一個交集 (空陣列等於藏全部)
export function applyTruckFilter(trucks, filter) {
  if (!filter || !trucks?.length) return trucks || [];
  const { source = 'all', types } = filter;
  const allTypesAllowed = !types || types.length === 3;
  if (source === 'all' && allTypesAllowed) return trucks;
  return trucks.filter((tr) => {
    if (source === 'realtime' && !tr.realtime) return false;
    if (source === 'scheduled' && tr.realtime) return false;
    if (!allTypesAllowed) {
      if (!types || types.length === 0) return false;
      if (tr.accepts?.length && !tr.accepts.some((a) => types.includes(a))) return false;
    }
    return true;
  });
}

// 以任意中心點重算 trucks 的距離 + 排序 + 取前 N / 限制半徑。
// realtime 車不再算 forward eta (顯示時用 reportedAt);scheduled 車 eta 是排程固定值,不動。
export function trucksNearCenter(trucks, center, { limit = 20, maxKm = Infinity } = {}) {
  if (!center || !trucks?.length) return [];
  const ctx = taipeiNowContext();
  return trucks
    .map((t0) => {
      // 台北排程車換成「離這個中心點最近的那一站」再算距離 / ETA
      const tr = reprojectTruck(t0, center, ctx);
      const dist = haversineKm(center, tr.latlng);
      return {
        ...tr,
        distance: Math.round(dist * 10) / 10,
        // realtime: 維持 null;scheduled: 排程值不變
        eta: tr.realtime ? null : tr.eta,
      };
    })
    .filter((tr) => tr.distance <= maxKm)
    .sort(compareTruckPriority)
    .slice(0, limit);
}

// ── nearest truck for arbitrary location ─────────────────
// 給定收藏地點的座標,找「最靠近它」的車。
//   realtime 車 (NTPC GPS): 不提供 forward eta;UI 改用 reportedAt 顯示最後上報時間
//   scheduled 車 (Taipei): eta = 排程已算好的 minutes-until-arrive
// 台北排程車會先投影到「離這個地點最近的那一站」。常常好幾趟車共用同一站,
// 所以在「最近距離 + 150m」(走路一兩分鐘) 內再挑:今天還會來的優先,其次最快到的。
const NEAREST_TIE_KM = 0.15;
export function nearestTruckForLocation(latlng, trucks) {
  if (!latlng || !trucks?.length) return null;
  const ctx = taipeiNowContext();
  const projected = trucks.map((t0) => {
    const tr = reprojectTruck(t0, latlng, ctx);
    return { tr, d: haversineKm(latlng, tr.latlng) };
  });
  const minDist = Math.min(...projected.map((p) => p.d));
  if (!Number.isFinite(minDist)) return null;
  const candidates = projected
    .filter((p) => p.d <= minDist + NEAREST_TIE_KM)
    .sort((a, b) =>
      (isTruckStale(a.tr) ? 1 : 0) - (isTruckStale(b.tr) ? 1 : 0)
      || (a.tr.realtime ? 0 : a.tr.eta ?? Infinity) - (b.tr.realtime ? 0 : b.tr.eta ?? Infinity)
      || a.d - b.d);
  const best = candidates[0].tr;
  const distance = Math.round(candidates[0].d * 10) / 10;
  const eta = best.realtime ? null : best.eta;
  return {
    truck: best,
    distance,
    eta,
    etaBaseMs: best.etaBaseMs,
    atStop: best.atStop || false,
    reportedAt: best.realtime ? best.time : null,
  };
}

// ── forward geocoding (address → lat/lng) ─────────────────
export async function forwardGeocode(address) {
  if (!address || !address.trim()) return null;
  try {
    const q = encodeURIComponent(address.trim());
    // countrycodes=tw 限縮台灣範圍,避免打到同名他國地址
    const res = await fetch(
      `/api/geocode/search?format=json&q=${q}&countrycodes=tw&limit=1&accept-language=zh-TW`
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arr = await res.json();
    if (!Array.isArray(arr) || arr.length === 0) return null;
    return { lat: parseFloat(arr[0].lat), lng: parseFloat(arr[0].lon) };
  } catch (err) {
    console.warn('forwardGeocode failed:', err);
    return null;
  }
}

// ── reverse geocoding (Nominatim via proxy) ───────────────
// 把 GPS 反查成中文地址,顯示給使用者看。失敗就回原始座標字串。
export async function reverseGeocode({ lat, lng }) {
  try {
    const res = await fetch(
      `/api/geocode/reverse?format=json&lat=${lat}&lon=${lng}&accept-language=zh-TW&zoom=17`
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const a = j.address || {};
    // 拼出 「市 + 區 + 路+號」,避開國家/縣這些粗層級
    const parts = [
      a.city || a.county,
      a.suburb || a.city_district || a.district,
      a.neighbourhood,
      a.road,
      a.house_number,
    ].filter(Boolean);
    return parts.join('') || j.display_name || null;
  } catch (err) {
    console.warn('reverseGeocode failed:', err);
    return null;
  }
}
