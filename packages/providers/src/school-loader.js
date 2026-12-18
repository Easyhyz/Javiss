/**
 * 校历 / 课表 加载器
 *
 * 路径可配置（与 memos 的约定保持一致，见 paths.js）：
 *   JAVIS_CALENDAR_PATH  默认 infra/seed/school/calendar.json
 *   JAVIS_SCHEDULE_PATH  默认 infra/seed/school/schedule.json
 *
 * 为什么要做成可配置：换学年、换学校、或把课表放在 U 盘/网络盘上时，
 * 只改环境变量即可，不必动代码，也不必把文件拷进仓库。
 *
 * 与 weather.js 同样的降级原则：**永不抛错**。
 * 校历/课表是附加信息，缺文件、JSON 坏了都只应表现为"这一天没有课/没有事件"，
 * 绝不能让日历本身打不开。
 */
const fs = require('fs');
const core = require('../../kg-core/src');
const paths = require('./paths');

const CACHE_TTL_MS = 30 * 1000; // 30 秒，够挡住一次页面刷新的重复读取

let cache = { at: 0, key: '', value: null };

function isJson(p) {
  return /\.json$/i.test(p);
}

/**
 * 读并解析一个 JSON 数据文件。
 * @returns {{ok:boolean, data:any, path:string, error:string|null, mtimeMs:number|null}}
 */
function readDataFile(filePath) {
  const result = { ok: false, data: null, path: filePath, error: null, mtimeMs: null };
  try {
    if (!filePath) throw new Error('路径为空');
    const st = fs.statSync(filePath);
    result.mtimeMs = st.mtimeMs;
    const text = fs.readFileSync(filePath, 'utf-8');
    // 去掉 UTF-8 BOM：有些 Windows 工具会写 BOM，JSON.parse 会直接报错
    const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    result.data = JSON.parse(clean);
    result.ok = true;
  } catch (err) {
    result.error = err && err.code === 'ENOENT'
      ? `文件不存在: ${filePath}`
      : `${err.message}`;
  }
  return result;
}

/**
 * 同时拿到校历与课表。
 *
 * 两个文件互不依赖：校历坏了不影响课表，反之亦然。
 * @param {object} [opts]
 * @param {boolean} [opts.force] 忽略缓存
 */
function getSchoolData(opts = {}) {
  const calPath = opts.calendarPath || paths.calendarPath();
  const schedPath = opts.schedulePath || paths.schedulePath();
  const key = `${calPath}\u0000${schedPath}`;
  const now = Date.now();

  // 多账户场景下每个账号的校历/课表不同：缓存按路径区分，
  // 只有路径完全一致时才复用（缓存只存最后一份，简单且足够）。
  if (!opts.force && cache.value && cache.key === key && now - cache.at < CACHE_TTL_MS) {
    return cache.value;
  }

  const calFile = readDataFile(calPath);
  const schedFile = readDataFile(schedPath);

  // 运行时只支持 JSON（PDF 需先用 tools/pdf-to-schedule.js 转换）。
  // 若有人把环境变量指向 PDF，给出**明确**提示，而不是静默当空数据。
  const hint = (r) => {
    if (r.ok) return null;
    if (r.path && !isJson(r.path)) {
      return `${r.path} 不是 JSON。运行时只读 JSON；PDF 请先用 node tools/pdf-to-schedule.js 转换后再指向输出文件。`;
    }
    return r.error;
  };

  const value = {
    ok: calFile.ok || schedFile.ok,
    calendar: core.normalizeCalendar(calFile.ok ? calFile.data : null),
    schedule: core.normalizeSchedule(schedFile.ok ? schedFile.data : null),
    sources: {
      calendar: { path: calPath, ok: calFile.ok, error: hint(calFile), mtimeMs: calFile.mtimeMs },
      schedule: { path: schedPath, ok: schedFile.ok, error: hint(schedFile), mtimeMs: schedFile.mtimeMs },
    },
    // 至少有一个文件没读到就算降级；前端据此显示提示，但不影响日历使用
    degraded: !(calFile.ok && schedFile.ok),
    loadedAt: new Date(now).toISOString(),
  };

  cache = { at: now, key, value };
  return value;
}

/** 清缓存（测试用；也便于换文件后立刻生效） */
function clearCache() {
  cache = { at: 0, key: '', value: null };
}

module.exports = {
  getSchoolData,
  readDataFile,
  clearCache,
  CACHE_TTL_MS,
};
