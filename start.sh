#!/usr/bin/env bash
#
# 贾维·思 · 培养计划知识图谱 —— 一键启动
#
#   ./start.sh              启动并打开浏览器
#   ./start.sh --check      只检查环境与数据
#   ./start.sh --port 9000  指定端口
#

set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  [错误] 未检测到 Node.js"
  echo ""
  echo "  请先安装 Node.js（v18 或更高版本）："
  echo "    https://nodejs.org"
  echo ""
  exit 1
fi

# 部分系统上 node 版本过低时给出明确提示
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "  [错误] Node.js 版本过低，需要 v18 以上，当前为 $(node -v)"
  exit 1
fi

exec node start.js "$@"
