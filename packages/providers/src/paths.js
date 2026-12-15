/**
 * 路径常量集中管理，避免各模块用相对路径各自推算。
 */
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');

module.exports = {
  ROOT,
  PLAN_PATH: path.join(ROOT, 'infra/seed/plan/zstu-2024-0809/extracted.fixed.json'),
  MOCK_STUDENTS_PATH: path.join(ROOT, 'infra/seed/mock/students.json'),
  PUBLIC_DIR: path.join(ROOT, 'apps/web/public'),
  DATA_DIR: path.join(ROOT, 'data'),
};
