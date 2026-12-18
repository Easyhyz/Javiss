/**
 * UserContext —— 把"某个账户"和它自己的数据文件绑定起来
 *
 * 背景：本项目原先只有"一个全局数据集"（infra/seed/mock/*、infra/seed/school/*）。
 * 多账户要求每个账户各有一份备忘录 / 课表 / 校历 / 培养方案。
 * 这个模块就是那层"按账号取数据"的中间层，避免 server.js 里到处拼路径。
 *
 * 目录结构（即用户口中的"数据库"，实际是服务器上的一个文件夹）：
 *   data/users/users.json            账户表（只存 scrypt 哈希 + 盐，不存明文）
 *   data/users/<账号>/calendar.json  校历
 *   data/users/<账号>/schedule.json  课表
 *   data/users/<账号>/memos.json     备忘录
 *   data/users/<账号>/plans.json     选课计划（最多 3 套）
 *   data/users/<账号>/plan.json      培养方案图谱
 *   data/users/<账号>/records.json   修读记录
 *
 * 设计要点：
 *   1. ★ 每个账户的 store 实例**相互独立**：MemoStore.forFile() / PlanStore.forFile()
 *      各自绑定一个文件，绝无串号可能。
 *   2. ★ 校历/课表允许用户自己改（格式不保证统一），因此都走"该账号的文件"，
 *      而不是全局默认文件；读不到时优雅降级为空结构，不抛错。
 *   3. 校历缺失时**回落到学校默认校历**：新账号没传校历也能正常看日历。
 */

const fs = require('fs');

const paths = require('./paths');
const users = require('./users-store');
const MemoStore = require('./memo-store');
const PlanStore = require('./plan-store');
const { getSchoolData } = require('./school-loader');

/** 空课表结构：让前端/接口在"还没导入课表"时也能正常工作 */
function emptySchedule() {
  return {
    title: '',
    term: '',
    note: '',
    anonymized: true,
    source: {},
    courses: [],
    sessions: [],
    intensive: [],
  };
}

/**
 * 取某账户的绑定上下文。
 * 每次调用都新建实例，但底层只是"函数 + 路径"，开销可忽略；
 * 这样也避免了"改密码/换账号后还拿到旧实例"的问题。
 *
 * @param {string} username
 * @returns {{
 *   username: string,
 *   dir: string,
 *   memos: object,
 *   plans: object,
 *   calendarPath: string,
 *   schedulePath: string,
 *   planPath: string,
 *   recordsPath: string,
 *   school: function,
 *   plan: function,
 *   records: function,
 *   hasSchedule: function,
 * }}
 */
function forUser(username) {
  const dir = users.userDir(username);
  const calendarPath = users.userFile(username, 'calendar.json');
  const schedulePath = users.userFile(username, 'schedule.json');

  return {
    username,
    dir,
    calendarPath,
    schedulePath,
    planPath: users.userFile(username, 'plan.json'),
    recordsPath: users.userFile(username, 'records.json'),

    /** 该账户的备忘录仓库 */
    memos: MemoStore.forFile(users.userFile(username, 'memos.json')),

    /** 该账户的选课计划仓库 */
    plans: PlanStore.forFile(users.userFile(username, 'plans.json')),

    /**
     * 该账户的校历 + 课表。
     * 校历文件不存在时回落到学校默认校历（新账号开箱可用）。
     * 课表不存在时返回空课表。
     */
    school(opts = {}) {
      const cal = fs.existsSync(calendarPath) ? calendarPath : paths.calendarPath();
      const sched = fs.existsSync(schedulePath) ? schedulePath : null;
      const data = getSchoolData({
        calendarPath: cal,
        schedulePath: sched || paths.schedulePath(),
        force: opts.force,
      });
      // 该账号没有自己的课表时，明确给出空课表，避免显示成"别人的课表"
      if (!sched) {
        return { ...data, schedule: emptySchedule(), scheduleMissing: true };
      }
      return data;
    },

    /** 该账户的培养方案图谱 */
    plan() {
      return users.getUserPlan(username);
    },

    /** 该账户的修读记录 */
    records() {
      return users.getUserRecords(username);
    },

    /** 该账户是否已有自己的课表文件 */
    hasSchedule() {
      return fs.existsSync(schedulePath);
    },
  };
}

module.exports = { forUser, emptySchedule };
