/**
 * 路径常量集中管理，避免各模块用相对路径各自推算。
 */
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');

/** 允许用环境变量覆盖备忘文件位置，便于自动化测试写到临时文件而污染真实数据 */
function memosPath() {
  return process.env.JAVIS_MEMOS_PATH || path.join(ROOT, 'infra/seed/mock/memos.json');
}

/**
 * 校历 JSON 路径。可用 JAVIS_CALENDAR_PATH 覆盖。
 * 校历属**公开的学校信息**（非个人数据），因此放仓库内作为默认值可直接入库；
 * 环境变量留给"换学年/换学校/放外部盘"的场景。
 */
function calendarPath() {
  return process.env.JAVIS_CALENDAR_PATH || path.join(ROOT, 'infra/seed/school/calendar.json');
}

/**
 * 课表 JSON 路径。可用 JAVIS_SCHEDULE_PATH 覆盖。
 * 注意：运行时只读 JSON；PDF 需先用 tools/pdf-to-schedule.js 转换。
 */
function schedulePath() {
  return process.env.JAVIS_SCHEDULE_PATH || path.join(ROOT, 'infra/seed/school/schedule.json');
}

/**
 * 选课计划存储路径。可用 JAVIS_PLANS_PATH 覆盖。
 * 与备忘同理：这是用户自己编的预案（非官方选课结果），属用户数据，
 * 不进 MockProvider，也不该入库。
 */
function plansPath() {
  return process.env.JAVIS_PLANS_PATH || path.join(ROOT, 'infra/seed/mock/plans.json');
}

/**
 * 多账户数据目录。用户规模小，直接用服务器上的文件夹当"数据库"。
 * 可用 JAVIS_USERS_DIR 覆盖（测试隔离用）。
 */
function usersDir() {
  return process.env.JAVIS_USERS_DIR || path.join(ROOT, 'data/users');
}

module.exports = {
  ROOT,
  usersDir,
  get USERS_DIR() {
    return usersDir();
  },
  PLAN_PATH: path.join(ROOT, 'infra/seed/plan/zstu-2024-0809/extracted.fixed.json'),
  MOCK_STUDENTS_PATH: path.join(ROOT, 'infra/seed/mock/students.json'),
  // 备忘录：用户自己写的数据，不是学籍信息，因此不进 MockProvider。
  // 该文件已被 .gitignore 排除（属用户数据，不该入库）。
  // 注意：memo-store 读的是下面这个 getter，而不是固定常量，
  // 这样测试可以通过 JAVIS_MEMOS_PATH 指向临时文件。
  get MEMOS_PATH() {
    return memosPath();
  },
  memosPath,
  // 选课计划：同上，用 getter 便于测试隔离
  get PLANS_PATH() {
    return plansPath();
  },
  plansPath,
  // 校历/课表：默认文件随仓库提供（校历是公开信息；课表已匿名化），
  // 同样用 getter 让运行时读到最新的环境变量。
  get CALENDAR_PATH() {
    return calendarPath();
  },
  get SCHEDULE_PATH() {
    return schedulePath();
  },
  calendarPath,
  schedulePath,
  PUBLIC_DIR: path.join(ROOT, 'apps/web/public'),
  DATA_DIR: path.join(ROOT, 'data'),
};
