# 贾维·思（Javis）总体架构建议

> 版本 v1 · 面向 `pro_design/proposal.md` 的四项需求
> 本文给出的是一条**推荐基线**（不是选项菜单），末尾列出需要你们拍板的 5 个决策点。

---

## 0. 一页纸结论（TL;DR）

| 维度 | 推荐方案 | 理由一句话 |
|---|---|---|
| 形态 | **微信小程序优先**，App 后置 | 校园场景 90% 的触达在微信，App 是成本项不是收益项 |
| 前端 | **Taro 3 + React + TypeScript + TDesign** | 一套代码出小程序 / H5 / RN，且与后端共享类型 |
| 后端 | **NestJS + Prisma + PostgreSQL + Redis** | 全栈 TS 单一心智模型，模块化单体足够撑住这个体量 |
| 采集 | **独立 worker 进程**（Playwright + cheerio）+ 适配器模式 | 数据源是脏活，必须隔离，且必须可替换 |
| 图谱 | **PostgreSQL 邻接表 + 递归 CTE**，不上 Neo4j | 单专业 < 300 节点，图数据库是过度设计 |
| 渲染 | H5（G6 / Cytoscape）+ `web-view` 内嵌，小程序原生画布兜底 | 小程序 canvas 做力导向图是自找麻烦 |
| 部署 | **单机 Docker Compose**（2C4G 轻量云）+ Caddy | 学生团队运维预算 ≈ 0 |
| 架构风格 | **模块化单体 + 独立采集 worker** | 不要微服务，2 个人维护不起 |

一句话：**一个 TS 全栈 monorepo，后端按"领域 + 数据源适配器"切模块，采集与推送拆成独立进程，图谱先做成"可用的静态图"再谈交互。**

---

## 1. 先认清主要矛盾：这不是一个"后端 CRUD 项目"

四项需求里，第 2 项（课表/考试/通知/二课）和第 4 项（培养计划图谱）**都不是写代码难，而是数据从哪来**。

```
需求 1  小程序/App        → 纯工程问题，可控
需求 2  个人信息聚合      → ★ 数据获取问题，不可控，项目成败在此
需求 3  zstu.wiki 接入    → 纯集成问题，可控
需求 4  培养计划图谱      → 数据建模 + 渲染问题，可控
```

所以架构的第一优先级不是"选什么框架"，而是**把"数据源"抽象成可替换、可降级、可合规审计的一层**。所有后续设计都围绕这一点展开。

### 1.1 数据源风险矩阵

| 数据源 | 获取难度 | 稳定性 | 合规风险 | 建议策略 |
|---|---|---|---|---|
| 课程表 / 考试安排 | 高（需登录教务） | 低（改版即挂） | **高**（涉及账号密码） | 授权代理登录 + Cookie 托管，强隔离 |
| 成绩 | 高（同上） | 低 | **高** | 同上，且只读、不明文落盘 |
| 学校通知/公告 | 中（多为公开页面） | 中 | 低 | 定时抓取公开页 + 缓存 |
| 二课 / 竞赛 / 体测 | 中高（分散在多个平台） | 低 | 中 | 逐平台适配器，人工兜底录入 |
| 天气 | 低（商业 API） | 高 | 无 | 和风/心知天气，直接买 |
| 培养计划 | 中（PDF / 表格） | 高（低频变更） | 低 | **一次性人工结构化 + LLM 辅助解析**，存库 |
| zstu.wiki | 低（外链） | 中 | 低 | 外链跳转，不做镜像爬取 |

> 关键判断：**培养计划和 zstu.wiki 是"静态资产"，做好一次能用四年；课表和通知是"动态管道"，必须持续维护。** 架构上要把这两类彻底分开——静态资产进数据库+CDN，动态管道进 worker+缓存。

### 1.2 三种数据获取路径（都必须设计，按顺序启用）

```
Path A  官方合作 API        ← 最理想，需信息中心授权，主动去谈
Path B  用户授权代理登录     ← 主力方案，用户授意下代其抓取
Path C  手动导入 / OCR      ← 兜底，永远保留（截图识别、ics 导入、手工填）
```

**架构要求：上层业务代码不得感知用的是哪条路径。** 这是适配器模式存在的全部意义。

---

## 2. 架构原则

1. **数据源即插件**：每个源 = 一个 `Adapter`，实现统一接口，可独立启停、独立限流、独立降级。
2. **静态与动态分离**：培养计划、课程元数据 → 关系库 + CDN；课表、成绩、通知 → 缓存 + 定时刷新。
3. **凭证零信任**：教务密码不落明文、不进日志、不进备份；能不用密码就不用（优先 Cookie）。
4. **降级优先于报错**：教务挂了，用户看到的是"上次同步于 3 小时前"，不是白屏。
5. **模块化单体，不为未来买单**：先一个进程部署，边界用 Nest 模块划清；worker 单独拆是因为它需要不同的伸缩/超时/重试语义。
6. **一切可观测**：每个适配器有健康度指标（成功率、延迟、连续失败数），后台可见。

---

## 3. 系统全景

```mermaid
flowchart TB
  subgraph Client["客户端"]
    MP["微信小程序<br/>Taro + React"]
    H5["H5 / 图谱页<br/>web-view 内嵌"]
    ADM["管理后台<br/>（内部）"]
  end

  subgraph Edge["接入层"]
    NG["Caddy / Nginx<br/>TLS · 限流"]
  end

  subgraph Core["应用层（模块化单体）"]
    AUTH["Auth 模块<br/>微信登录 · JWT"]
    SCH["Schedule 模块<br/>课表/考试"]
    NOTI["Notice 模块<br/>通知/公告"]
    ACT["Activity 模块<br/>二课/竞赛/体测"]
    PLAN["Plan 模块<br/>培养计划/图谱"]
    PUSH["Notify 模块<br/>订阅消息"]
    VAULT["Credential Vault<br/>凭证保险箱"]
  end

  subgraph Worker["采集进程（独立）"]
    ORCH["调度编排<br/>BullMQ"]
    A1["Adapter: 正方教务"]
    A2["Adapter: 通知公告"]
    A3["Adapter: 二课平台"]
    A4["Adapter: 天气 API"]
    A5["Adapter: zstu.wiki"]
  end

  subgraph Infra["基础设施"]
    PG[("PostgreSQL<br/>主数据 + 图谱")]
    RD[("Redis<br/>缓存 · 队列 · 会话")]
    OSS[("对象存储<br/>PDF / 头像")]
    SEC["KMS / 信封加密"]
  end

  MP --> NG
  H5 --> NG
  ADM --> NG
  NG --> AUTH & SCH & NOTI & ACT & PLAN & PUSH
  AUTH --> VAULT
  SCH & NOTI & ACT & PLAN --> PG
  SCH & NOTI & ACT --> RD
  VAULT --> SEC
  SEC --> PG
  PLAN --> OSS
  Worker --> ORCH
  ORCH --> A1 & A2 & A3 & A4 & A5
  A1 -.读凭证.-> VAULT
  A1 & A2 & A3 & A4 & A5 --> PG
  A1 & A2 & A3 & A4 & A5 --> RD
  ORCH --> PUSH
```

---

## 4. 技术选型与理由

### 4.1 前端：Taro 3 + React + TypeScript

| 选项 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| 微信原生 + TDesign WeApp | 性能最好、坑最少、审核最顺 | 出不了 App/H5，图谱要重写 | App 是伪需求时选它 |
| **Taro 3 + React** | 多端一套代码，**与后端共享 TS 类型** | 构建链复杂，canvas 组件差异大 | ✅ **推荐** |
| uni-app + Vue3 | 生态成熟、国内资料多 | 团队若写 React 则心累 | 备选（团队 Vue 强则换） |

**推荐理由的关键不是"多端"，而是类型共享**：`packages/shared` 里的 `ScheduleItem`、`CourseNode` 前后端同一份定义，图谱这种复杂数据结构最怕前后端对不上。多端能力是顺带收益。

**App 的现实做法**：小程序验证 PMF 后，用 Taro 的 RN 产出或 Capacitor 包 H5，**不重写**。不要第一天就为 App 付出成本。

### 4.2 后端：NestJS + Prisma + PostgreSQL

- **NestJS**：模块/依赖注入天然适配"适配器注册表"，测试友好，比 Express 裸写更有结构，又没有 Spring 的重。
- 若你们更熟 Java：**Spring Boot + MyBatis-Plus** 也完全可以，架构图与本文档无关；但会失去 TS 类型共享。
- **PostgreSQL**：JSONB 存通知原文、递归 CTE 做图谱、`pg_trgm` 做搜索，一库顶三库。
- **Prisma** 做 ORM，迁移脚本进版本库。

### 4.3 采集进程：Node + Playwright + cheerio

为什么要独立进程（而不是后端里跑 cron）：

| 理由 | 说明 |
|---|---|
| 超时语义不同 | 抓取一次 30s 是常态，不能拖垮 API 的 P99 |
| 资源形态不同 | 无头浏览器吃内存，需要单独限制/重启 |
| 发布节奏不同 | 教务一改版就要热修适配器，不应牵动主服务 |
| 隔离风险 | 被封 IP 的是 worker，主服务不受影响 |

**技术细节**：
- 登录页有 JS 渲染/滑块 → Playwright（headless Chromium）。
- 纯表单 POST 可登录 → 直接 `undici` + cheerio，轻量得多。
- **先做 spike 验证**：能否用 `undici` 走通登录→课表→成绩，走不通再上 Playwright。这是 M0 的头号任务。

### 4.4 明确"不要做"的事

| 诱惑 | 为什么不 |
|---|---|
| 微服务 / K8s | 2~5 人团队，运维成本 > 收益，一个 Compose 足矣 |
| Neo4j | 单专业课程 < 300 节点，Postgres 递归 CTE 毫秒级返回 |
| GraphQL | 客户端就那几个页面，REST + 类型共享更简单 |
| 自建推送通道 | 微信订阅消息免费且合规，自建 APNs 是纯负担 |
| 自研爬虫框架 | 直接写 adapter，抽象一次就够，别造轮子 |

---

## 5. 数据源接入层（核心设计）

### 5.1 统一接口

```ts
// packages/domain/src/adapter.ts
export interface SourceAdapter<T> {
  readonly id: string;                 // 'jwglxt' | 'zstu-notice' | ...
  readonly tier: 'static' | 'realtime';
  readonly version: string;            // 适配器版本，改版时用于灰度

  /** 健康检查，不消耗用户配额 */
  health(): Promise<HealthReport>;

  /** 拉取：输入用户上下文，输出领域对象 */
  fetch(ctx: FetchContext): Promise<FetchResult<T>>;

  /** 校验：结果是否符合预期结构（防页面改版导致静默错误） */
  validate(raw: unknown): T;
}
```

**要点：**
- `validate` 是灵魂。教务改版时页面仍返回 200，只是字段没了——没有 schema 校验就会"静默产出空课表"，这是最坏的失败模式。
- 每次 `fetch` 记录 `adapter_version + latency + ok/partial/fail`，进监控。
- `partial` 状态要支持：抓到 8 门课中的 6 门，应该展示 6 门 + 提示"部分数据缺失"。

### 5.2 采集调度策略

| 数据 | 刷新频率 | 触发方式 | 备注 |
|---|---|---|---|
| 课表 | 每日 1 次（凌晨）+ 学期初加密到 2h | 定时 | 学期初变动频繁 |
| 考试安排 | 每日 2 次 | 定时 | 考期前 2 周加密 |
| 成绩 | 每日 1 次 + 出分季每小时 | 定时 | 出分季才提频 |
| 学校通知 | 每 30 分钟 | 定时 | 量小、可全局共享，**不需要按用户抓** |
| 二课/竞赛 | 每 6 小时 | 定时 | 分散多平台，逐源配置 |
| 天气 | 每小时 + 预警即时 | 定时 + 天气 API 推送 | 缓存到城市粒度 |
| 培养计划 | 学期初人工触发 | 手动 | 静态资产 |

**关键优化：全局共享 vs 按用户抓取**
- 通知公告、竞赛信息、天气 → **全局抓一次，全用户共享**，成本 O(1)。
- 课表、成绩、二课进度 → **必须按用户**，成本 O(N)，这是唯一需要控制的地方。

> 用户数到 1000 时的现实估算：若每人每天 1 次教务同步、每次 3 个请求、限速 1 req/2s，总计 3000 请求，需约 100 分钟并发跑完——完全可行，但**必须错峰 + 分片 + 令牌桶**，否则会被教务封。

### 5.3 礼貌抓取与反封禁

```
- 令牌桶限流：全局 QPS ≤ 2，单用户串行
- 请求错峰：按 user_id hash 打散到 6 小时窗口
- 指数退避：失败重试 3 次（2s / 8s / 30s），连续失败 > 5 次自动熔断 1 小时
- 连接复用：同一用户复用 Cookie，避免重复登录（登录是最敏感的请求）
- 缓存优先：ETag / Last-Modified，命中则跳过解析
```

### 5.4 凭证管理（最高危区域）

```mermaid
flowchart LR
  U["用户输入<br/>（仅首次）"] --> C["客户端 TLS"]
  C --> S["API 服务"]
  S --> E["AES-256-GCM<br/>+ 数据密钥"]
  DK["数据密钥"] --> KMS["KMS / 主密钥<br/>（环境变量，不入库）"]
  KMS --> E
  E --> DB[("credential 表<br/>密文 + iv + tag + key_version")]
  W["worker"] -.解密（内存中）.-> DB
  W -.禁止.-> LOG["日志 / 备份 / 分析"]
```

**铁律：**
1. **密码绝不落明文**，AES-256-GCM 加密，主密钥放环境变量/KMS，与数据库不同介质。
2. **能存 Cookie 就不存密码**：优先引导"用微信内置浏览器登录教务一次 → 上传 Cookie → 密码丢弃"。
3. **可撤销**：用户随时"解除授权"，删除密文并吊销会话。
4. **最小化**：只请求课表/考试/成绩所需接口，不碰财务、不碰学籍照片。
5. **审计**：谁在何时解密了谁的数据，留痕。
6. **合规告知**：首次使用弹窗明确说明"数据仅用于为你本人展示"，隐私政策可读。

> 这不仅是技术问题。2021 年生效的《个人信息保护法》下，"代用户登录学校系统"属于处理敏感个人信息，需要**单独告知 + 单独同意**，且必须能删除。文档里要把这条写进产品需求，不是后端一个人扛。

---

## 6. 数据模型

### 6.1 核心实体（PostgreSQL）

```
user            id, openid, student_no, college, major, class, plan_id, created_at
credential      user_id, kind, ciphertext, iv, tag, key_version, expires_at, revoked_at
term             id, name, start_date, end_date, week_count
course          id, code, name, credits, hours, category, college   ← 全校课程元数据（静态资产）
course_edge     from_course_id, to_course_id, type, plan_id        ← 图谱边
plan             id, major, grade, year, version, source_file_id
plan_requirement id, plan_id, module, name, required_credits, rule_json
plan_course     plan_id, course_id, semester, requirement_id, is_elective, group_id
enrollment      user_id, course_id, term_id, class_no, teacher, classroom, schedule_json
grade           user_id, course_id, term_id, score, gpa, exam_type, attempt
exam            user_id, course_id, term_id, exam_time, location, seat, type
notice          id, source, title, url, published_at, raw_html, summary, tags, hash
activity        id, source, title, category, deadline, url, raw
weather_snapshot city, date, payload_json, fetched_at
sync_job        user_id, adapter_id, adapter_version, status, started_at, finished_at, error
```

**设计要点：**

- `schedule_json` 用 JSONB 存"周次 × 节次"的原始结构，因为各校课表周次表示法千奇百怪，**不要过早规范化成时间轴**。
- `notice.hash` 去重（教务通知经常同一条发多个栏目）。
- `sync_job` 是降级体验的基础：前端永远能展示"上次同步时间"。
- `course` 是全校共享的**静态资产表**，一次建好所有专业的课都能进去，是图谱的数据基石。

### 6.2 视图层：给前端的是"聚合视图"而非原始表

后端为首页提供一个 BFF 风格的聚合接口：

```
GET /v1/today
→ {
    date, weather,
    courses: [...],          // 今日课程
    exams: [...],            // 近期考试
    deadlines: [...],        // 统一排序的截止事项（二课/竞赛/体测/作业）
    notices: [...],          // 未读公告
    syncedAt: '2026-12-14T08:00:00Z',
    degraded: ['jwglxt']     // 哪些源当前不可用
  }
```

`deadlines` 是产品核心价值的体现——**把所有"有截止日期的事"归一成一个类型**，这是这个 App 区别于教务系统的地方。

---

## 7. 培养计划知识图谱

### 7.1 建模：这是 DAG，不是社交网络

```
节点 = 课程（or 培养方案模块）
边   = 先修关系 PREREQ / 模块归属 BELONGS_TO / 二选一 ALTERNATIVE
坐标 = (学期, 模块)   ← 决定性因素：布局由学期驱动，不是力学驱动
```

**为什么不上图数据库**：一个专业 200~300 门课，递归 CTE 查 4 层先修链 < 10ms。Neo4j 带来的是部署、备份、查询语言三份额外成本，换不来任何东西。

**分层查询（递归 CTE）**：

```sql
-- 求某课程的全部先修闭包，用于高亮"要学这门，得先过哪些"
WITH RECURSIVE prereq AS (
  SELECT e.to_course_id AS id, 1 AS depth
  FROM course_edge e
  WHERE e.from_course_id = $1 AND e.type = 'PREREQ'
  UNION
  SELECT e.to_course_id, p.depth + 1
  FROM course_edge e JOIN prereq p ON e.from_course_id = p.id
  WHERE e.type = 'PREREQ' AND p.depth < 8
)
SELECT c.* FROM course c JOIN prereq p ON c.id = p.id;
```

### 7.2 布局：分层 DAG，不要力导向

```
x 轴 = 学期（第1学期 → 第8学期）
y 轴 = 课程模块（通识 / 学科基础 / 专业核心 / 选修）
节点大小 = 学分
```

力导向（force-directed）在这个场景下是**错的**：它会打乱学期顺序，而学期顺序正是学生最关心的信息。用 `dagre` 或自写分层布局，固定 x = 学期。

### 7.3 着色规则

| 状态 | 颜色 | 判定 |
|---|---|---|
| 未修 | 浅灰 `#E5E7EB` | 无 enrollment 记录 |
| 在修 | 蓝 `#3B82F6` | 当前学期有 enrollment |
| 通过（高分） | 深绿 `#059669` | gpa ≥ 3.5 |
| 通过（一般） | 中绿 `#10B981` | 2.5 ≤ gpa < 3.5 |
| 通过（低分） | 黄绿 `#84CC16` | gpa < 2.5 |
| 挂科 | 红 `#EF4444` | 有不及格且未重修通过 |
| 计划外 | 虚线灰边 | 不在当前 plan 内 |

**同时提供第二个视图**：按培养方案模块的**学分完成度进度条**（通识 32/40、专业核心 18/24…）。学生第一次打开时，进度条比图谱更有用；图谱是"深入探索"时才需要的。

### 7.4 渲染实现

| 场景 | 方案 | 说明 |
|---|---|---|
| 小程序内 | `web-view` 内嵌 H5 | 需备案域名 + 小程序业务域名配置；**建议直接这么做** |
| H5 页面 | **AntV G6 v5** 或 Cytoscape.js | 成熟、支持分层布局、支持自定义节点 |
| 小程序原生兜底 | Canvas 2D 手绘 | 仅画"简化版"（按学期分列），不做交互 |
| 大图性能 | WebGL（Sigma.js） | 300 节点用不上，可忽略 |

**降级策略**：`web-view` 加载失败 → 切到"学期 × 模块"的表格视图（纯 WXML，必可用）。图谱是增强功能，不能成为阻塞项。

### 7.5 培养计划从哪来（务实方案）

纸质/PDF 的培养方案**不要指望全自动解析**。推荐流程：

```
1. 人工把 1~2 个专业的培养方案整理成 CSV/JSON（一次性，2 人天）
2. LLM 辅助：把 PDF 丢给模型抽课程表，人工校对（能省 60% 时间）
3. 先修关系：官方方案里通常没有 → 用课程代码前缀 + 学期顺序推导，再人工修正
4. 存为 plan 的 version，学期初更新一次
```

**先做 1 个专业（比如计算机科学与技术），跑通闭环，再扩专业。** 不要一开始做"支持所有专业选择"。

---

## 8. 主动服务与推送

"主动提供个性化服务"落在三件事上：

| 能力 | 实现 | 触发 |
|---|---|---|
| 上课提醒 | 微信订阅消息 | 上课前 20 分钟（用户可选） |
| 截止提醒 | 订阅消息 | 二课/竞赛截止前 24h、3h |
| 考试提醒 | 订阅消息 | 考前一天 |
| 天气预警 | 订阅消息 | 收到气象预警时 |
| 每日简报 | 订阅消息（可选） | 每日 7:30 |

**技术要点：**
- 微信**订阅消息是一次性的**（一次授权一次推送），长期推送需要用户反复授权——这是产品设计约束，必须提前规划"授权引导"的节奏（例如每次打开 App 时引导订阅下一周的提醒）。
- 推送服务订阅 Redis 队列，与采集 worker 解耦。
- 每条推送必须有 `dedupe_key`（`user:type:ref_id:window`），防止重复轰炸。
- **频控**：单用户单日 ≤ 5 条，超了合并成一条摘要。

---

## 9. 安全与合规

| 层面 | 措施 |
|---|---|
| 传输 | 全站 TLS，HSTS，禁用 HTTP |
| 鉴权 | 微信 `code2session` → JWT（access 2h / refresh 30d），refresh 绑设备 |
| 授权 | RBAC 极简：`student` / `admin` 两角色，不做复杂权限 |
| 凭证 | AES-256-GCM 信封加密，主密钥与库分离，解密仅限 worker 内存 |
| 数据最小化 | 只取展示所需字段；日志脱敏（学号、姓名打码） |
| 可删除 | 用户可"注销并删除全部数据"，级联清理密文 |
| 审计 | 凭证解密、批量导出操作全部留痕 |
| 合规 | 隐私政策 + 单独同意弹窗 + 数据用途声明；**不向第三方提供任何用户数据** |

**明确禁止**：
- ❌ 把用户课表做成"查同学课表"的社交功能（这会让整个项目从"信息聚合"变成"隐私事故"）
- ❌ 明文保存密码
- ❌ 把教务 Cookie 用于自动化抢课（明确违规，且极易导致全站被拉黑）

> 这条红线建议写进 README 第一段。校园项目翻车几乎都翻在这里，不是技术原因。

---

## 10. 部署与运维

### 10.1 起步形态（0~2000 用户）

单台 2C4G 轻量云 + Docker Compose：

```yaml
services:
  caddy:      # 自动 HTTPS，反代
  api:        # NestJS，2 副本
  worker:     # 采集，1 副本（配 memory limit 1G）
  postgres:   # 16-alpine，每日 pg_dump 到对象存储
  redis:      # 7-alpine，AOF
```

**成本**：约 ¥60~100/月。够用到几千用户。

### 10.2 演进触发条件（不要提前优化）

| 信号 | 动作 |
|---|---|
| API P99 > 500ms 持续 | 加 Redis 缓存层，查慢查询 |
| worker 积压 > 1h | worker 加副本（无状态，可水平扩） |
| 单库 IO 瓶颈 | 读写分离 / 静态资产表单独库 |
| 用户 > 2 万 | 再考虑托管 PG（云 RDS）+ 对象存储 CDN |

### 10.3 可观测性（学生团队的最低配）

- **Sentry**（前端 + 后端异常）
- **Pino** 结构化日志 → 简单文件轮转，够用
- **Uptime Kuma** 监控 `/health` 与关键适配器
- **适配器健康看板**（自建，管理后台一个页面）：每个源的成功率 / 延迟 / 连续失败数

---

## 11. 工程结构（monorepo）

```
javiss/
├── apps/
│   ├── miniprogram/          # Taro 小程序（主入口）
│   ├── web/                  # 图谱 H5 + 管理后台（Vite + React）
│   ├── api/                  # NestJS 主服务
│   └── worker/               # 采集/调度/推送 worker
├── packages/
│   ├── shared/               # DTO、Zod schema、常量、工具（前后端共享）
│   ├── domain/               # 领域模型 + Adapter 接口
│   └── adapters/             # 各个数据源适配器（每个目录一个源）
│       ├── jwglxt/
│       ├── zstu-notice/
│       ├── second-class/
│       └── weather/
├── infra/
│   ├── docker-compose.yml
│   ├── migrations/
│   └── seed/                 # 培养计划种子数据（CSV/JSON）
├── docs/
│   ├── proposal.md
│   ├── architecture.md       # 本文件
│   └── adr/                  # 架构决策记录（一个决策一个文件）
└── package.json              # pnpm workspace + turbo
```

**用 pnpm workspace + Turborepo**：增量构建，避免每次全量。

---

## 12. 里程碑

| 阶段 | 周期 | 交付 | 验收标准 |
|---|---|---|---|
| **M0 风险验证** | 1 周 | 教务抓取 spike | 脚本能跑通「登录 → 拿到课表 JSON → 拿到成绩」，**这是 Go/No-Go 关卡** |
| **M1 MVP** | 4 周 | 小程序：登录、今日视图（课表+天气+公告）、静态培养计划浏览 | 5 个同学日常用起来不报错 |
| **M2 数据闭环** | 3 周 | 教务自动同步、考试、成绩、同步状态与降级 | 连续 7 天无人值守运行 |
| **M3 主动服务** | 2 周 | 订阅消息：上课/截止/考试提醒 | 推送到达率 > 90%，无重复 |
| **M4 知识图谱** | 3 周 | 培养计划图谱 H5 + web-view 集成 + 学分进度 | 单专业 300 节点流畅交互 |
| **M5 扩展** | 持续 | zstu.wiki 集成、多专业、AI 摘要 | — |

**M0 必须独占一周。** 如果教务抓不通，整个产品要转向"手动导入 + 公开信息聚合"，架构不变但价值主张大变——这个结论必须在写 4 周业务代码之前拿到。

---

## 13. M0 的验证清单（直接可执行）

```
□ 教务系统域名 / 登录方式（CAS 单点 or 独立表单）确认
□ 是否有验证码？类型（字符 / 滑块 / 点选）？
□ 登录后课表接口是 HTML 表格还是 JSON？
□ 是否需要 Referer / 特定 UA / CSRF token？
□ Cookie 有效期多长？能否跨日复用？
□ 二课 / 体测 / 竞赛分别在哪个平台，是否同一套 SSO？
□ 学校是否有信息化部门可申请数据接口（走 P0 路径的关键）
```

> 建议：找 1~2 个愿意配合的同学，用**他们自己的账号**做验证，全程记录请求。不要用真实账号跑高频测试。

---

## 14. 需要你们拍板的 5 个决策

| # | 决策 | 选项 | 我的建议 |
|---|---|---|---|
| 1 | 是否真的要 App | 只做小程序 / 小程序 + App | **只做小程序**，App 是验证后的动作 |
| 2 | 前端框架 | Taro(React) / uni-app(Vue) | 看团队现有能力，**React 强选 Taro** |
| 3 | 后端语言 | TS(NestJS) / Java(Spring) | 追求类型共享选 TS；团队 Java 强选 Spring，架构不变 |
| 4 | 教务凭证策略 | 存密码 / 只存 Cookie | **只存 Cookie**，密码用完即弃 |
| 5 | 图谱范围 | 全专业 / 单专业先行 | **单专业先行**，跑通再加 |

---

## 15. 一句话总结

**这个项目的架构难点不在技术选型，而在「数据从哪来、能不能合法稳定地拿到」。**
所以：把 60% 的设计精力放在数据源适配层的隔离、降级、监控上，把 20% 放在知识图谱的数据建模上，剩下 20% 才是常规的前后端 CRUD。技术上用**模块化单体 + 独立采集 worker + 全栈 TypeScript**，是当前团队规模下性价比最高的选择。
