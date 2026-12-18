/**
 * MemoStore —— 手动添加的备忘录
 *
 * 存储位置默认：infra/seed/mock/memos.json（该文件已被 .gitignore 排除）
 * 多账户模式：每个账户通过 forFile() 得到独立实例，读写 data/users/<账号>/memos.json。
 *
 * 为什么是服务端文件而不是 localStorage：
 *   备忘录是用户主动录入的内容，需要"换个浏览器 / 刷新后仍在"，并且演示时
 *   别人打开能看到。localStorage 做不到这两点。
 *
 * 设计要点：
 *  1. ★ 原子写：先写临时文件再 rename。直接覆写时若进程中断，会留下半截
 *     JSON，下次启动整份备忘全部读不出来。
 *  2. ★ 全程同步 IO：读-改-写是一个不可分割的序列。若中间插入 await，
 *     两次并发添加就会互相覆盖（丢数据）。
 *  3. 输入严格校验：日期必须是真实存在的日期，文本限长，每日条数设上限，
 *     避免用接口往磁盘塞任意内容。
 *  4. 文件损坏时不抛异常炸掉服务：备份坏文件并以空数据继续，保证页面可用。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const paths = require('./paths');
const { isValidDateKey, todayKey } = require('../../kg-core/src/calendar');

const MAX_TEXT_LEN = 200;
const MAX_PER_DATE = 50;
const MAX_TOTAL = 5000;

const EMPTY = { version: 1, memos: [] };

/**
 * 默认文件路径：每次调用都重新解析（而不是模块加载时定死），
 * 这样测试可以用 JAVIS_MEMOS_PATH 指向临时文件，不会写进用户的真实备忘。
 */
function defaultFilePath() {
  return paths.memosPath ? paths.memosPath() : paths.MEMOS_PATH;
}

/**
 * 创建一个绑定到特定文件的备忘仓库。
 * 不传 filePathFn 时使用全局默认路径，保持旧调用方式完全兼容。
 */
function createStore(filePathFn) {
  function filePath() {
    return filePathFn ? filePathFn() : defaultFilePath();
  }

  /** 读取整库。文件不存在 / 损坏都返回空库，绝不让备忘录拖垮服务启动。 */
  function readAll() {
    const MEMOS_PATH = filePath();
    try {
      if (!fs.existsSync(MEMOS_PATH)) return { ...EMPTY, memos: [] };
      const raw = fs.readFileSync(MEMOS_PATH, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.memos)) return { ...EMPTY, memos: [] };
      return parsed;
    } catch (err) {
      // 文件损坏：留证据再继续，避免用户数据被静默清空
      try {
        const bak = `${MEMOS_PATH}.corrupt-${Date.now()}`;
        fs.renameSync(MEMOS_PATH, bak);
        console.error(`[memo] 备忘文件损坏，已备份到 ${bak}：${err.message}`);
      } catch {
        /* 备份失败也不能阻断主流程 */
      }
      return { ...EMPTY, memos: [] };
    }
  }

  /** 原子写：临时文件 + rename，避免半截文件 */
  function writeAll(data) {
    const MEMOS_PATH = filePath();
    const dir = path.dirname(MEMOS_PATH);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${MEMOS_PATH}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, MEMOS_PATH);
  }

  function normalizeText(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  }

  /** 校验添加请求，返回 { ok, error } 或 { ok:true, value } */
  function validateNew(input) {
    const date = String((input && input.date) || '').trim();
    const text = normalizeText(input && input.text);

    if (!isValidDateKey(date)) {
      return { ok: false, error: `日期格式不合法（需 YYYY-MM-DD 且真实存在）：${date || '(空)'}` };
    }
    if (!text) return { ok: false, error: '备忘内容不能为空' };
    if (text.length > MAX_TEXT_LEN) {
      return { ok: false, error: `备忘内容过长（${text.length} > ${MAX_TEXT_LEN} 字）` };
    }
    return { ok: true, value: { date, text } };
  }

  /** 取某区间内的备忘，按日期升序 */
  function list({ from, to } = {}) {
    const all = readAll().memos;
    const out = all.filter((m) => {
      if (from && m.date < from) return false;
      if (to && m.date > to) return false;
      return true;
    });
    out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt < b.createdAt ? -1 : 1));
    return out;
  }

  /**
   * 添加一条备忘。
   * @returns {{ok:true, memo:object, total:number} | {ok:false, error:string, code:string}}
   */
  function add(input, opts = {}) {
    const v = validateNew(input);
    if (!v.ok) return { ok: false, error: v.error, code: 'INVALID_INPUT' };

    const data = readAll();

    const countForDate = data.memos.filter((m) => m.date === v.value.date).length;
    if (countForDate >= MAX_PER_DATE) {
      return {
        ok: false,
        error: `该日备忘已达上限（${MAX_PER_DATE} 条）`,
        code: 'LIMIT_PER_DATE',
      };
    }
    if (data.memos.length >= MAX_TOTAL) {
      return { ok: false, error: `备忘总数已达上限（${MAX_TOTAL} 条）`, code: 'LIMIT_TOTAL' };
    }

    const memo = {
      id: crypto.randomUUID(),
      date: v.value.date,
      text: v.value.text,
      // type 预留：后续导入课表时复用同一存储，避免改数据结构
      type: 'memo',
      createdAt: new Date().toISOString(),
      source: opts.source || 'manual',
    };

    data.memos.push(memo);
    writeAll(data);
    return { ok: true, memo, total: data.memos.length };
  }

  /** 删除一条。date 一起校验，避免误删其它日期的同 id 项。 */
  function remove(date, id) {
    if (!isValidDateKey(date)) {
      return { ok: false, error: `日期格式不合法：${date || '(空)'}`, code: 'INVALID_INPUT' };
    }
    const data = readAll();
    const idx = data.memos.findIndex((m) => m.id === id && m.date === date);
    if (idx === -1) return { ok: false, error: '未找到该备忘', code: 'NOT_FOUND' };

    const [removed] = data.memos.splice(idx, 1);
    writeAll(data);
    return { ok: true, removed, total: data.memos.length };
  }

  /** 某月有哪些日期带备忘 —— 供日历格子画圆点 */
  function datesWithMemos(from, to) {
    const set = new Set();
    for (const m of list({ from, to })) set.add(m.date);
    return set;
  }

  return {
    list,
    add,
    remove,
    datesWithMemos,
    validateNew,
    readAll,
    writeAll,
    filePath,
    get MEMOS_PATH() {
      return filePath();
    },
    MAX_TEXT_LEN,
    MAX_PER_DATE,
    MAX_TOTAL,
  };
}

const defaultStore = createStore();

module.exports = {
  ...defaultStore,
  // getter 保持"每次访问都重新解析环境变量"的旧语义
  get MEMOS_PATH() {
    return defaultStore.filePath();
  },
  /** 创建绑定到指定文件的独立仓库（多账户用） */
  forFile(filePath) {
    return createStore(() => filePath);
  },
  createStore,
  MAX_TEXT_LEN,
  MAX_PER_DATE,
  MAX_TOTAL,
};
