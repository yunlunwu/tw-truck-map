// 以下欄位官方 open API 沒提供,保留為本機靜態設定。
// wasteTypes 是顯示用的色票 / icon;weekly / guide 屬於教學內容,與即時車輛位置無關。
// 收藏地點 (favorites) 純由使用者自行新增,localStorage 為唯一來源。

export const WASTE_TYPES = {
  general: { label: '一般垃圾', color: '#6B7280', bg: '#F3F4F6', icon: '🗑' },
  recycle: { label: '資源回收', color: '#0F7B5A', bg: '#E8F3EE', icon: '♻' },
  food:    { label: '廚餘',    color: '#B85C2E', bg: '#FBEEE4', icon: '🍂' },
};

export const WEEKLY = [
  { day: '一', types: ['general', 'food'] },
  { day: '二', types: ['general', 'food', 'recycle'] },
  { day: '三', types: [] },
  { day: '四', types: ['general', 'food'] },
  { day: '五', types: ['general', 'food', 'recycle'] },
  { day: '六', types: ['general', 'food'] },
  { day: '日', types: [] },
];
// 「星期幾」一律以 Asia/Taipei 為準:使用者在其他時區 (例如 Sydney 週一凌晨 = 台北週日晚上)
// 時不能用瀏覽器本機的 getDay()。回傳 0 = 週一 … 6 = 週日 (對應 WEEKLY 的索引)。
const WEEKDAY_IDX = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
export function taipeiWeekdayIdx(date = new Date()) {
  const wd = date.toLocaleString('en-US', { timeZone: 'Asia/Taipei', weekday: 'short' });
  return WEEKDAY_IDX[wd] ?? 0;
}
// 保留舊的常數 export 以免外部引用壞掉;實際資料流改在 processRaw 時即時計算。
export const TODAY_IDX = taipeiWeekdayIdx();

export const GUIDE = [
  { type: 'general', title: '一般垃圾(專用垃圾袋)', rule: '必須使用專用垃圾袋',               items: ['廢紙、衛生紙', '保鮮膜', '口罩', '吸管', '菸蒂', '嬰兒尿布'] },
  { type: 'recycle', title: '資源回收',              rule: '洗淨、瀝乾、壓扁後分類投入',         items: ['紙類', '塑膠瓶', '鐵鋁罐', '玻璃瓶', '乾淨紙容器', '小家電'] },
  { type: 'food',    title: '廚餘',                  rule: '瀝乾水分,分「養豬、菜、加熱」二類',  items: ['生、熟食', '果皮', '菜葉', '茶葉渣', '咖啡渣', '剩飯剩菜'] },
];

export const DATA_SOURCE = '臺北市環保局 · data.taipei / 新北市環保局 · data.ntpc.gov.tw';

// 當 geolocation 被拒絕或不可用時的預設位置(新北市永和區)
export const DEFAULT_LOCATION = { lat: 25.009805, lng: 121.526576, name: '新北市永和區' };

// 給人在國外、想看台北/新北的人:設定裡可把地點釘到台灣某點(覆蓋 GPS,存 localStorage)。
export const LOCATION_PRESETS = [
  { id: 'taipei',  name: '台北車站', lat: 25.0478, lng: 121.5173 },
  { id: 'yonghe',  name: '新北永和', lat: 25.0098, lng: 121.5266 },
  { id: 'banqiao', name: '新北板橋', lat: 25.0143, lng: 121.4672 },
];
