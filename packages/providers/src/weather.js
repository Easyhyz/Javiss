/**
 * WeatherProvider —— 天气数据（P0 公开）
 *
 * 数据源：Open-Meteo（https://open-meteo.com），**免 API key、免注册**。
 *
 * 为什么不用和风天气：架构文档原定和风，但它需要 key，而本项目的合规基调是
 * "代码里找不到一行凭证"。免 key 数据源与这个基调一致，且省掉密钥管理。
 *
 * 设计要点：
 *  1. 零依赖：只用 Node 内置 http/https，不引入任何 npm 包。
 *  2. 内存缓存 10 分钟：天气变化慢，避免每次开页面都打接口。
 *  3. ★ 失败必须优雅降级（本模块最重要的约束）：
 *     天气是页面的**附加**信息，图谱才是核心功能。接口不可达时返回
 *     ok:false + degraded，由前端显示"--"，**绝不抛异常打断主流程**。
 *  4. 有陈旧缓存时优先返回陈旧数据并标记 stale，而不是直接退化成"--"。
 */

const http = require('http');
const https = require('https');

/** 默认定位：杭州（浙江理工大学所在城市） */
const DEFAULT_LOCATION = { latitude: 30.2636, longitude: 120.1405, name: '杭州' };

const CACHE_TTL_MS = 10 * 60 * 1000;
const FORECAST_DAYS = 10; // 需求要求"至少七天"，这里取 10 天留余量
const REQUEST_TIMEOUT_MS = 8000;

/**
 * WMO 天气代码 → 中文描述 + 图标。
 * Open-Meteo 用的是 WMO 4677 编码，与国内"晴/多云/阴/小雨"习惯不同，
 * 必须显式映射，否则界面会直接显示数字代码。
 */
const WMO = {
  0: { text: '晴', icon: '☀️' },
  1: { text: '晴间多云', icon: '🌤️' },
  2: { text: '多云', icon: '⛅' },
  3: { text: '阴', icon: '☁️' },
  45: { text: '有雾', icon: '🌫️' },
  48: { text: '雾凇', icon: '🌫️' },
  51: { text: '小毛毛雨', icon: '🌦️' },
  53: { text: '毛毛雨', icon: '🌦️' },
  55: { text: '大毛毛雨', icon: '🌦️' },
  56: { text: '冻毛毛雨', icon: '🌧️' },
  57: { text: '强冻毛毛雨', icon: '🌧️' },
  61: { text: '小雨', icon: '🌧️' },
  63: { text: '中雨', icon: '🌧️' },
  65: { text: '大雨', icon: '🌧️' },
  66: { text: '冻雨', icon: '🌧️' },
  67: { text: '强冻雨', icon: '🌧️' },
  71: { text: '小雪', icon: '🌨️' },
  73: { text: '中雪', icon: '🌨️' },
  75: { text: '大雪', icon: '🌨️' },
  77: { text: '雪粒', icon: '🌨️' },
  80: { text: '小阵雨', icon: '🌦️' },
  81: { text: '阵雨', icon: '🌦️' },
  82: { text: '强阵雨', icon: '⛈️' },
  85: { text: '小阵雪', icon: '🌨️' },
  86: { text: '阵雪', icon: '🌨️' },
  95: { text: '雷阵雨', icon: '⛈️' },
  96: { text: '雷阵雨伴冰雹', icon: '⛈️' },
  99: { text: '强雷暴伴冰雹', icon: '⛈️' },
};

/** 未知代码要显式返回占位，而不是 undefined（否则界面会出现空白） */
function describeWeather(code) {
  return WMO[code] || { text: `未知(${code})`, icon: '❓' };
}

/** 夜间覆盖：晴/晴间多云在夜里的图标应换掉，否则半夜显示太阳 */
function nightAdjust(code, info, isDay) {
  if (isDay) return info;
  if (code === 0) return { text: '晴', icon: '🌙' };
  if (code === 1) return { text: '晴间多云', icon: '☾' };
  if (code === 2) return { text: '多云', icon: '☁️' };
  return info;
}

function buildUrl(location, days, baseUrl) {
  const base =
    baseUrl || process.env.JAVIS_WEATHER_BASE || 'https://api.open-meteo.com/v1/forecast';
  const params = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current:
      'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: 'Asia/Shanghai',
    forecast_days: String(days),
  });
  return `${base}?${params.toString()}`;
}

/** 极简 GET → JSON。支持 https/http，带超时，且保证 Promise 只结算一次。 */
function httpGetJson(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const mod = url.startsWith('https:') ? https : http;
    const req = mod.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return finish(new Error(`天气接口返回 HTTP ${res.statusCode}`));
      }
      let data = '';
      res.setEncoding('utf-8');
      res.on('data', (c) => {
        data += c;
      });
      res.on('end', () => {
        try {
          finish(null, JSON.parse(data));
        } catch {
          finish(new Error('天气接口返回的不是合法 JSON'));
        }
      });
      res.on('error', finish);
    });

    req.on('error', finish);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('天气接口请求超时')));
  });
}

/** 把接口原始响应规整成前端可直接渲染的结构 */
function normalize(raw, location, fetchedAt) {
  if (!raw || !raw.current || !raw.daily || !Array.isArray(raw.daily.time)) {
    throw new Error('天气接口返回结构不符（缺少 current / daily.time）');
  }

  const c = raw.current;
  const d = raw.daily;
  const isDay = c.is_day === 1 || c.is_day === true;
  const curInfo = nightAdjust(c.weather_code, describeWeather(c.weather_code), isDay);

  const daily = d.time.map((date, i) => {
    const info = describeWeather(d.weather_code[i]);
    return {
      date,
      code: d.weather_code[i],
      text: info.text,
      icon: info.icon,
      tempMax: d.temperature_2m_max ? d.temperature_2m_max[i] : null,
      tempMin: d.temperature_2m_min ? d.temperature_2m_min[i] : null,
      precipProb: d.precipitation_probability_max ? d.precipitation_probability_max[i] : null,
    };
  });

  return {
    ok: true,
    source: 'open-meteo',
    sensitivity: 'P0_PUBLIC',
    fetchedAt,
    timezone: raw.timezone || 'Asia/Shanghai',
    location,
    current: {
      time: c.time,
      temperature: c.temperature_2m,
      apparentTemperature: c.apparent_temperature ?? null,
      humidity: c.relative_humidity_2m ?? null,
      windSpeed: c.wind_speed_10m ?? null,
      isDay,
      code: c.weather_code,
      text: curInfo.text,
      icon: curInfo.icon,
    },
    daily,
    forecastDays: daily.length,
  };
}

let _cache = null; // { at:number, payload:object }

/**
 * 取天气。任何失败都不抛异常，而是返回可判定的降级结果。
 * @param {object} opts { force, location, baseUrl, timeoutMs }
 */
async function getWeather(opts = {}) {
  const location = opts.location || DEFAULT_LOCATION;
  const now = Date.now();

  if (!opts.force && _cache && now - _cache.at < CACHE_TTL_MS) {
    return _cache.payload;
  }

  try {
    const raw = await httpGetJson(
      buildUrl(location, FORECAST_DAYS, opts.baseUrl),
      opts.timeoutMs || REQUEST_TIMEOUT_MS
    );
    const payload = normalize(raw, location, new Date().toISOString());
    _cache = { at: now, payload };
    return payload;
  } catch (err) {
    // 有旧缓存时，宁可给"过期但真实"的数据，也不要变成"--"
    if (_cache) {
      return {
        ..._cache.payload,
        stale: true,
        degraded: true,
        error: err.message,
      };
    }
    return {
      ok: false,
      degraded: true,
      source: 'open-meteo',
      sensitivity: 'P0_PUBLIC',
      error: err.message,
      location,
      current: null,
      daily: [],
      forecastDays: 0,
    };
  }
}

function clearCache() {
  _cache = null;
}

module.exports = {
  getWeather,
  clearCache,
  describeWeather,
  normalize,
  buildUrl,
  DEFAULT_LOCATION,
  FORECAST_DAYS,
  CACHE_TTL_MS,
};
