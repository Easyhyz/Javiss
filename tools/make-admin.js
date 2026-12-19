/**
 * 创建 / 提升一个管理员账号
 *
 * 为什么需要它：
 *   #19 之后，系统默认只有三个演示学生账号（都是游客）——
 *   登录界面只保留"3 个学生"，不再混进 admin_huang / test 那套账号。
 *   但账号管理（新建/删除/改密/改角色）仍然需要管理员，
 *   所以管理员改成**按需创建**，而不是默认内置。
 *
 * 用法：
 *   node tools/make-admin.js <账号> <密码>
 *   node tools/make-admin.js teacher teacher_pw      # 新建管理员（已存在则提升为管理员）
 *
 * 说明：
 *   · 账号/密码规则与注册一致（英文字母大小写、数字、下划线，长度 ≥1）
 *   · 密码落盘前会做 scrypt 哈希 + 随机盐，不会存明文
 *   · 管理员仍然**看不到别人的备忘录与选课计划**（私有数据只有本人可读写）
 *   · 该账号会出现在「账号管理」列表里，但不会出现在登录面板的"演示学生"快捷入口
 */

'use strict';

const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const usersStore = require(path.join(ROOT, 'packages/providers/src/users-store'));

function main() {
  const username = process.argv[2];
  const password = process.argv[3];

  if (!username || !password) {
    console.log('用法: node tools/make-admin.js <账号> <密码>');
    console.log('示例: node tools/make-admin.js teacher teacher_pw');
    process.exitCode = 1;
    return;
  }

  usersStore.ensureInitialized();

  const v = usersStore.validateCredentials(username, password);
  if (!v.ok) {
    console.error(`账号或密码不合规：${v.error}`);
    process.exitCode = 1;
    return;
  }

  const existing = usersStore.getUserRaw(username);
  if (existing) {
    if (existing.role === 'admin') {
      // 角色已经是管理员：不改密码，避免"跑一次工具就把密码重置了"
      console.log(`账号「${username}」已经是管理员。如需改密码，请在登录后用「账号管理」重置。`);
      return;
    }
    const r = usersStore.setRole(username, 'admin');
    if (!r.ok) {
      console.error(`提升失败：${r.error}`);
      process.exitCode = 1;
      return;
    }
    console.log(`已把「${username}」提升为管理员（密码未改动）。`);
    return;
  }

  const r = usersStore.createUser(username, password, 'admin');
  if (!r.ok) {
    console.error(`创建失败：${r.error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`已创建管理员「${username}」。`);
  console.log('提示：该账号与其它账号一样，只能读写自己的备忘录 / 课表 / 校历 / 选课计划。');
}

main();
