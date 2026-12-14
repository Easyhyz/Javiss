# 贾维·思（Javis）架构方案 v2

> 依据：`pro_design/proposal.md`（含 2026-12 更新）+ `pro_design/problem.md`
> v1 已作废。v2 的唯一变化动因是需求文档新增的**数据要求**那一节——它不是一个技术约束，是一次**产品定位的重新划线**。

---

## 0. 先看这次改了什么，为什么架构要跟着改

| 变化 | v1 的假设 | v2 必须改成 |
|---|---|---|
| 需求 1 去掉 `/app` | 讨论 Taro 多端 / RN 出 App | **纯微信小程序**，技术栈直接收敛，不需要跨端框架 |
| 新增「数据要求」三条 | 设计了整套"代用户登录教务"的方案 | **核心方案要反过来**：不登录、不抓非公开数据、不碰真实凭证 |
| 新增「模块化」分类 | 按"数据源"划分模块 | 改成**按"信息域 + 数据权限"划分**，因为权限才是这次的分类依据 |
| 新增需求 5「关键词检索通知」 | 无 | 需要**全文检索 + 中文分词**，这是一项独立的基础设施需求 |
| 新增 `problem.md`：权限不同 | 无 | **公告/通知分公开与校内两级**，同一条信息对不同用户可见性不同 |

**一句话：v1 是"怎么把学校系统的数据偷出来"，v2 必须是"怎么把公开数据做成好用的产品"。**

这不是妥协，反而让架构变简单了——但那三条数据要求必须被**结构性保证**（写进代码边界），而不是靠"我们注意点"。下面每一节都会对应到具体机制。

---

## 1. 重新解读需求，划出数据权限边界

### 1.1 五个信息域的权限分级

`problem.md` 点出的核心矛盾是「校内公告与官网通知获取权限不同」。把它展开成完整的权限矩阵：

| 信息域 | 数据性质 | 权限级别 | 获取方式 | 编写进 `/data` 的路径 |
|---|---|---|---|---|
| 天气预报 | 公开商业 API | **P0 公开** | 直接调 API | `data/weather` |
| 官网通知 / 公告 | 公开发布 | **P0 公开** | 抓公开页面 / RSS | `data/notice/public` |
| 二课 / 竞赛 / 体测 / 考证 | 公开通知 + 个人进度 | **P1 混合** | 公开部分抓取；个人部分**演示数据** | `data/activity` |
| 每日课程 / 考试信息 | **个人学籍数据** | **P2 私密** | **模拟数据**（硬性要求） | `data/mock/schedule` |
| 培养计划 + 成绩 | **个人学籍数据** | **P2 私密** | 培养计划用**公开的教育部/学校专业方案**；成绩用**模拟数据** | `data/plan` + `data/mock/grade` |
| zstu.wiki 课程学习 | 第三方公开站点 | **P0 公开** | 外链跳转 | `data/course-wiki` |

**P2 的处理是这次架构的分水岭：**

> 需求写明"涉及身份认证、财务、人事、学籍……演示使用模拟数据；不得收集或公开真实账号、口令及个人敏感信息"。

所以：**架构里不存在"凭证保险箱"这个组件了。** 取而代之的是一个**显式的 Mock 数据提供者**，它实现与真实适配器完全相同的接口。这样：

1. 演示效果不损失（课表、成绩、图谱颜色全都能展示）；
2. 合规风险归零（没有登录、没有 Cookie、没有密码）；
3. 未来若学校授权开放数据接口，**只需替换 provider 实现**，业务代码零改动。

这就是 v2 最重要的设计：**用接口一致性把"合规"和"可扩展"同时解决。**

### 1.2 需求与架构的对应关系

```
需求2 个人信息聚合  →  今日视图 BFF（多源归一）+ 权限分级 + Mock provider
需求3 zstu.wiki    →  轻量集成（外链 + 元数据索引），不做镜像爬取
需求4 培养计划图谱  →  静态资产库 + 分层 DAG + 成绩着色（成绩来自 Mock）
需求5 关键词检索    →  PostgreSQL 全文检索 + pg_trgm / 或 Meilisearch
新增 模块化分类     →  按信息域分包，每个域独立开关
```

---

## 2. 架构原则（v2 版）

1. **公开优先**：能只用公开数据实现的功能，绝不设计成需要授权。默认路径永远是公开数据。
2. **权限即代码**：`P0/P1/P2` 标注在领域对象上，由**统一的数据访问层**强制过滤，而不是每个接口自己记得判断。
3. **Mock 是一等公民**：`P2` 数据由 `MockProvider` 提供，与真实 Provider 同接口、同 Schema、同错误语义。演示与真实用同一套代码路径。
4. **信息域即模块**：按 proposal 的模块化分类（生活出行 / 校内活动 / 重要活动 / 官网通知）切分，与产品结构 1:1 对应。
5. **静态与动态分离**：培养计划、课程元数据是静态资产（一次做好用四年）；通知、天气是动态管道（持续刷新）。
6. **合规可审计**：所有数据访问都经过 `data/` 目录，一眼能看出每个字段从哪来、权限几级。

---

## 3. 系统全景（v2）

```mermaid
flowchart TB
  subgraph Client["微信小程序（唯一端）"]
    PG1["首页 · 今日聚合"]
    PG2["公告 / 通知 · 检索"]
    PG3["重要活动 · 截止倒计时"]
    PG4["知识图谱 · web-view H5"]
    PG5["我的 · 演示身份"]
  end

  subgraph Edge["接入层"]
    CADDY["Caddy · TLS · 限流"]
  end

  subgraph API["应用层 · NestJS 模块化单体"]
    BFF["Today BFF<br/>多源聚合 + 降级"]
    NOTI["Notice 模块<br/>列表 · 详情 · 检索"]
    ACT["Activity 模块<br/>二课/竞赛/体测/考证"]
    PLAN["Plan 模块<br/>培养计划 · 图谱"]
    WIKI["Wiki 模块<br/>zstu.wiki 索引"]
    GUARD["DataAccessGuard<br/>★ 权限强制层"]
  end

  subgraph Providers["数据提供层（统一接口）"]
    direction TB
    PPUB["PublicProvider<br/>官网/公告/竞赛"]
    PWEATHER["WeatherProvider<br/>和风天气"]
    PMOCK["MockProvider<br/>★ 课表/考试/成绩"]
    PPLAN["PlanProvider<br/>培养方案·静态"]
  end

  subgraph Worker["采集进程（仅公开数据）"]
    ORCH["调度 · BullMQ"]
    A1["Adapter: 官网通知"]
    A2["Adapter: 校内公告<br/>（公开栏目）"]
    A3["Adapter: 竞赛/活动"]
    A4["Adapter: 天气"]
    A5["Adapter: wiki 索引"]
  end

  subgraph Infra["基础设施"]
    PG[("PostgreSQL<br/>主数据 + 图谱 + FTS")]
    RD[("Redis<br/>缓存 · 队列")]
    OSS[("对象存储<br/>培养方案 PDF")]
  end

  PG1 & PG2 & PG3 & PG4 & PG5 --> CADDY
  CADDY --> BFF & NOTI & ACT & PLAN & WIKI
  BFF & NOTI & ACT & PLAN & WIKI --> GUARD
  GUARD --> PPUB & PWEATHER & PMOCK & PPLAN
  PPUB & PWEATHER & PMOCK & PPLAN --> PG & RD
  PLAN --> OSS
  ORCH --> A1 & A2 & A3 & A4 & A5
  A1 & A2 & A3 & A4 & A5 --> PG
  ORCH -.仅公开数据.-> A1

  style PMOCK fill:#FEF3C7,stroke:#D97706,stroke-width:2px
  style GUARD fill:#DBEAFE,stroke:#2563EB,stroke-width:2px
```

> 对比 v1：`Credential Vault` / `KMS` / 用户凭证表 **全部消失**；新增 `DataAccessGuard`（权限强制）和 `MockProvider`（P2 数据）。

---

## 4. 技术选型（v2，因去掉 App 而大幅收敛）

### 4.1 前端：微信原生小程序 + TDesign

| 选项 | 结论 |
|---|---|
| **微信原生 + TypeScript + TDesign WeApp** | ✅ **推荐**。只有小程序一个端，跨端框架是纯负担 |
| Taro / uni-app | ❌ 不必要。多端能力用不上，反而引入构建复杂度和 canvas 兼容坑 |
| 原生 + Skyline 渲染引擎 | 可选，长列表/图谱兜底页性能更好，但兼容性需验证 |

**为什么这次反过来选原生：** v1 选 Taro 的唯一理由是"共享类型"。原生小程序 + `miniprogram-api-typings` + 从 `packages/shared` 生成 DTO 类型，同样能共享类型，而且省掉一整套构建链。**需求砍掉 App 的那一刻，Taro 的价值就归零了。**

- 状态管理：**不引入 Redux/MobX**，用 `behaviors` + 页面级 `data`，小程序场景足够。
- 请求层：封装 `request` + 拦截器（token 注入、统一错误、loading）。
- 组件库：TDesign WeApp（够用、维护活跃）。

### 4.2 后端：NestJS + Prisma + PostgreSQL

保持不变，理由同 v1。但**模块划分改为按信息域**：

```
apps/api/src/modules/
├── today/        # BFF 聚合
├── notice/       # 公告 + 检索
├── activity/     # 二课/竞赛/体测/考证
├── plan/         # 培养计划 + 图谱
├── wiki/         # zstu.wiki 索引
└── demo/         # 演示身份切换（P2 Mock 的入口）
```

**如果团队更熟 Java**：Spring Boot 完全可以，架构图一字不改。这是我唯一不强推的地方。

### 4.3 检索：PostgreSQL 全文检索（起步）→ Meilisearch（若不够）

需求 5「关键词检索通知」是新增项，要给方案：

| 方案 | 适用 | 结论 |
|---|---|---|
| `ILIKE '%kw%'` | 数据 < 1000 条 | 最简单，但没法排序、没高亮 |
| **PG `tsvector` + `zhparser`/`pg_jieba` + `pg_trgm`** | 1 万条以内 | ✅ **推荐起点**。中文分词 + 标题加权 + 高亮，一个库搞定 |
| Meilisearch | 需要拼音容错、错字容错、即时搜索 | 备选，多一个容器（~100MB 内存） |
| Elasticsearch | — | ❌ 过度设计 |

**中文分词的现实问题**：PG 默认不支持中文。两条路——
- 装 `zhparser` 扩展（生产 Docker 镜像里预装，一次性成本）
- 或退一步：**标题走 `pg_trgm` 模糊匹配 + 正文用 `jieba` 在应用层切词写入 `tsvector` 列**（不需要装扩展，推荐先走这条）

**检索设计要点：**
- 只索引 `title` / `summary` / `tags`，**不索引全文 HTML**（体积和噪音都太大）。
- 检索范围**天然受权限过滤**：P2 的个人数据不进检索索引，这由 `DataAccessGuard` 保证。
- 结果高亮由后端返回 `highlight` 字段，前端渲染，避免小程序端做正则。

### 4.4 明确不做

| 项 | 原因 |
|---|---|
| 微服务 / K8s | 2 人团队，运维成本 > 收益 |
| Neo4j | 单专业 < 300 节点，递归 CTE 毫秒级 |
| 任何形式的教务系统登录 | **数据要求明确禁止** |
| 用户凭证存储 / KMS | 不登录就不需要，删掉整套复杂度 |
| 抓取非公开数据 | 同上 |
| Taro / RN | 只有一个端 |

---

## 5. 数据权限层（v2 核心设计）

### 5.1 权限标注在领域模型上

```ts
// packages/domain/src/sensitivity.ts
export type Sensitivity = 'P0_PUBLIC' | 'P1_MIXED' | 'P2_PRIVATE';

export interface Classified<T> {
  readonly sensitivity: Sensitivity;
  readonly data: T;
  readonly source: 'public_api' | 'scraped' | 'static_asset' | 'mock_demo';
}
```

**规则**：任何从 Provider 出来的数据都必须带 `Classified` 包装。**没有包装的数据不能进入 API 返回值**——用 TypeScript 类型 + ESLint 规则强制（返回类型不匹配就编译不过）。

### 5.2 DataAccessGuard：唯一的出关口

```ts
@Injectable()
export class DataAccessGuard {
  /** 出站前统一校验：P2 只能回给本人，且必须标记为演示数据 */
  assertCanEmit(ctx: RequestContext, item: Classified<unknown>) {
    if (item.sensitivity === 'P2_PRIVATE') {
      if (item.data.ownerUserId !== ctx.userId) throw new ForbiddenException();
      if (!ctx.session.isDemo) throw new Error('P2 数据仅允许演示会话访问');
    }
  }
}
```

三个要点：
1. **单一出口**：所有 Controller 返回值经过一个 interceptor 统一校验，不靠人记。
2. **P2 双重保险**：既要"是本人"，还要"是演示会话"。
3. **可审计**：每次 P2 访问打一条结构化日志（不含内容，只有 `userId/module/field`）。

### 5.3 MockProvider：P2 数据的唯一来源

```ts
// packages/providers/src/mock/mock.provider.ts
export class MockProvider implements ScheduleProvider, ExamProvider, GradeProvider {
  async getSchedule(userId: string, term: string): Promise<Classified<CourseSlot[]>> {
    const data = await loadSeed(`schedule/${userId}.json`); // 预置种子数据
    return { sensitivity: 'P2_PRIVATE', source: 'mock_demo', data };
  }
}
```

**种子数据从哪来**：由团队**自己构造**的、结构真实的课表/成绩数据（课程名用真实课程名，学号姓名用虚构）。放 `infra/seed/mock/`，JSON 格式，方便随时改。

> 这样做的好处：评审时能展示完整的"课表 + 成绩 + 图谱着色"效果，而代码里**找不到一行登录逻辑**——这本身就是给评委看的合规证据。

### 5.4 演示身份切换

小程序"我的"页面提供 `演示身份` 切换（大一新生 / 大三在读 / 有挂科记录的学业预警学生）。切换后课表、成绩、图谱配色全部联动变化。

**这个功能的价值**：它把"Mock"从一个尴尬的限制，变成了一个**产品 Demo 能力**——招生宣传、答辩演示、新人上手都用得上。

---

## 6. 数据模型（v2）

### 6.1 实体

```
user            id, openid, student_no（虚构）, college, major, class, plan_id, is_demo
term            id, name, start_date, end_date, week_count

course          id, code, name, credits, hours, category, college   ← 全校课程元数据（静态资产）
course_edge     from_course_id, to_course_id, type, plan_id        ← 图谱边
plan            id, major, grade, year, version, source_file_id
plan_module     id, plan_id, name, required_credits, sort
plan_course     plan_id, course_id, semester, module_id, is_elective, group_id

enrollment      user_id, course_id, term_id, class_no, teacher, classroom, schedule_json  ← Mock
grade           user_id, course_id, term_id, score, gpa, attempt                          ← Mock
exam            user_id, course_id, term_id, exam_time, location, seat, type              ← Mock

notice          id, source, title, url, published_at, summary, tags,
                visibility(P0|P1), content_hash, search_vec(tsvector)
activity        id, source, title, category, deadline, url, summary,
                visibility, tags, search_vec
wiki_ref        id, course_code, course_name, wiki_url, excerpt          ← zstu.wiki 索引
weather_snapshot city, date, payload_json, fetched_at
sync_job        adapter_id, status, started_at, finished_at, error
```

**关键变化 vs v1：**
- **删掉** `credential` 表（不登录）
- **新增** `visibility` 字段到 `notice` / `activity` —— 这是 `problem.md` 的直接落地
- **新增** `search_vec` —— 需求 5 的检索基础
- **新增** `wiki_ref` —— 需求 3 的轻量集成
- **新增** `plan_module` —— 让「学分完成度」可视化，比纯图谱更实用

### 6.2 visibility 怎么落地 `problem.md` 的权限差异

`problem.md` 说"校内公告与官网通知获取权限不同"，具体表现为：

| 来源 | visibility | 抓取方式 | 展示 |
|---|---|---|---|
| 学校官网公开发布的通知 | `P0` | 抓公开页面 | 所有人可见 |
| 校内 OA / 需登录才能看的公告 | `P1` | **不抓取**，仅收录标题+外链（若标题本身公开） | 可见但标注"需登录校内门户查看" |
| 完全需授权的内部通知 | — | **不接入** | 不展示 |

**设计意义**：对 `P1` 数据，产品给出的不是"内容"而是"**提示 + 官方入口链接**"。这既尊重了权限边界，又真正帮到了用户（知道有这么个通知、知道去哪办）。这是一个**合规且有用**的设计，比强行抓取高明。

### 6.3 今日视图 BFF

```jsonc
// GET /v1/today
{
  "date": "2026-12-14",
  "weather": { "text": "多云", "temp": "6~13℃", "aqi": 62, "source": "public_api" },
  "courses": [ /* 今日课程，source: mock_demo, sensitivity: P2 */ ],
  "exams":   [ /* 近期考试，source: mock_demo, sensitivity: P2 */ ],
  "deadlines": [
    // 统一排序的截止事项 —— 产品核心价值
    { "type": "competition", "title": "挑战杯报名截止", "dueIn": "3天", "urgency": "high" },
    { "type": "second_class", "title": "二课学分申报", "dueIn": "12天", "urgency": "mid" }
  ],
  "notices": [ /* 未读公告，按 relevance 排序 */ ],
  "syncedAt": "2026-12-14T08:00:00+08:00",
  "degraded": ["weather"]   // 哪些源当前不可用
}
```

**每次响应带 `sensitivity` 标注**，小程序端对 `mock_demo` 数据加一个"演示数据"角标——这既诚实，又是合规的最佳实践。

---

## 7. 公告 / 通知子系统（对应 `problem.md` + 需求 5）

这是本次架构中**最需要重新设计**的部分，因为需求从"聚合通知"升级成了"**分级 + 检索**"。

### 7.1 采集分层

```
┌─ 采集器（worker）
│   ├── SiteCrawler      官网/新闻网/教务处公开栏目
│   │     ├── 列表页解析（分页、去重 by content_hash）
│   │     └── 详情页抓取 → 清洗 → 摘要（LLM 可选）
│   ├── FeedCrawler      RSS / 微信公众号（若有公开源）
│   └── ManualEntry      管理后台手工录入 P1 标题+链接
│
└─ 归一化
    ├── 标题 / 发布时间 / 来源 / 正文摘要 / 附件链接
    ├── 分类打标（教务 / 学工 / 后勤 / 科研 / 活动）
    └── 权限标注（P0 / P1）
```

**抓取纪律（针对公开站点）：**
- 尊重 `robots.txt`，`User-Agent` 明示用途
- 限速 ≤ 1 req/s，只抓列表页 + 详情页，**不递归**
- 缓存 `ETag` / `Last-Modified`，命中不重复解析
- 站点改版 → 列表页结构校验失败 → **告警而非静默产出空列表**

### 7.2 检索实现

```sql
-- 方案：应用层 jieba 分词写入 tsvector 列（不依赖 PG 扩展）
-- 建表时
ALTER TABLE notice ADD COLUMN search_vec tsvector;
CREATE INDEX idx_notice_search ON notice USING GIN(search_vec);
CREATE INDEX idx_notice_trgm   ON notice USING GIN(title gin_trgm_ops);

-- 查询：tsquery 排序 + trgm 兜底（错字/简写）
WITH q AS (SELECT websearch_to_tsquery('simple', $1) AS ts)
SELECT n.*,
       ts_rank(n.search_vec, q.ts) AS rank,
       ts_headline('simple', n.summary, q.ts,
         'StartSel=<mark>,StopSel=</mark>,MaxWords=40') AS highlight
FROM notice n, q
WHERE n.visibility = 'P0'
  AND (n.search_vec @@ q.ts OR n.title % $1)
ORDER BY rank DESC, n.published_at DESC
LIMIT 20;
```

**要点：**
- `visibility = 'P0'` 硬编码在查询里——**P2/P1 数据根本不进检索索引**，从数据层杜绝越权。
- `ts_headline` 返回高亮，前端不处理文本。
- 搜索建议 / 热搜词：从 `search_log` 聚合，成本极低但体验提升明显。

### 7.3 小程序端检索体验

- 搜索框 + 结果列表（标题高亮、来源、时间、"3 天前"相对时间）
- 筛选：按来源（教务处/学工部/后勤）、按时间、按分类
- **空结果时**给"去官网搜索"的兜底外链，而不是干巴巴的"无结果"

---

## 8. 培养计划知识图谱（v2）

### 8.1 数据来源（关键变化）

v1 说"人工整理 + LLM 抽 PDF"。v2 要补充一条：**培养方案本身是公开信息**（教育部要求高校公开），所以不存在权限问题。真正需要 Mock 的是**成绩**。

```
培养计划（公开）→ 人工/LLM 结构化 → plan 表（静态资产）
成绩（私密）    → MockProvider 提供 → grade 表（演示数据）
两者 JOIN      → 图谱着色
```

**这个拆分很优雅**：计划是真实的，成绩是模拟的，组合出来的图谱效果是真的。评审时可以说"培养计划数据真实、成绩按规范使用模拟数据"。

### 8.2 建模：DAG + 学期坐标

```
节点 = 课程；大小 = 学分
边   = PREREQ（先修）/ BELONGS_TO（模块）/ ALTERNATIVE（二选一）
x 轴 = 学期（1~8）      ← 决定布局，不用力导向
y 轴 = 模块（通识 / 学科基础 / 专业核心 / 专业选修 / 实践）
```

### 8.3 着色（接成绩）

| 状态 | 颜色 | 判定 |
|---|---|---|
| 未修 | `#E5E7EB` 浅灰 | 无 grade 记录 |
| 在修 | `#3B82F6` 蓝 | 当前学期有 enrollment |
| 优秀 | `#059669` 深绿 | gpa ≥ 3.5 |
| 良好 | `#10B981` 中绿 | 2.5 ≤ gpa < 3.5 |
| 及格 | `#84CC16` 黄绿 | 1.0 ≤ gpa < 2.5 |
| 挂科 | `#EF4444` 红 | < 1.0 且未重修通过 |
| 计划外 | 灰虚线 | 不在当前 plan |

**同时给学分完成度进度条**：通识 32/40、专业核心 18/24……
学生第一次打开时，进度条比图谱有用；图谱是"深入探索"。

### 8.4 渲染

| 场景 | 方案 |
|---|---|
| 小程序内 | `web-view` 内嵌 H5（**需备案域名 + 小程序业务域名配置**） |
| H5 图谱 | AntV G6 v5（分层布局 + 自定义节点 + 缩放拖拽） |
| 降级 | `web-view` 失败 → "学期 × 模块"表格视图（纯 WXML，必可用） |

**注意**：`web-view` 要求域名已备案，这在小程序上线流程中是个**前置卡点**，M1 就要开始办。

### 8.5 先做一个专业

**先做计算机科学与技术一个专业，跑通闭环，再扩。** 不要一开始"支持所有专业选择"——这是最常见的范围失控。

---

## 9. 需求 3：zstu.wiki 集成（轻量方案）

我方只能看到 zstu.wiki 是个 SPA（`zstu.wiki` → 302 → `zstu.littleqiu.cn`，前端渲染），拿不到结构化数据。因此按**最保守也最稳**的方式设计：

| 层级 | 做法 | 工作量 |
|---|---|---|
| **L1 外链跳转**（必做） | 课程详情页给"去 zstu.wiki 查看"按钮，带 `course_code` 参数 | 0.5 天 |
| **L2 元数据索引**（推荐） | 后台维护 `course_code → wiki_url` 映射表，支持按课程名反查 | 1 天 |
| **L3 内容嵌入**（可选） | 若对方有公开 API 或授权，拉取摘要入库 | 视情况 |

**不要做**：镜像爬取整站内容（既慢又有版权风险，且 SPA 结构一变就废）。

### 9.1 落地形态

- 课程图谱节点点击 → 弹层显示"课程名 + 学分 + 老师 + [学习资料 →]"
- `[学习资料]` 跳 `wiki_ref.wiki_url`（小程序内 `web-view` 或复制链接外部打开）
- 降级：查不到映射时，跳 zstu.wiki 站内搜索

---

## 10. 工程结构（v2）

```
javiss/
├── apps/
│   ├── miniprogram/              # 微信原生小程序（唯一端）
│   │   ├── pages/
│   │   │   ├── index/            # 今日聚合
│   │   │   ├── notice/           # 公告列表 + 检索
│   │   │   ├── activity/         # 重要活动 / 倒计时
│   │   │   ├── plan/             # 培养计划 + 图谱入口
│   │   │   └── profile/          # 我的 / 演示身份切换
│   │   ├── components/
│   │   ├── services/             # request 封装 + DTO
│   │   └── app.config.ts
│   ├── web/                      # 图谱 H5（Vite + React + G6）
│   ├── api/                      # NestJS
│   │   └── src/modules/{today,notice,activity,plan,wiki,demo}
│   └── worker/                   # 采集（仅公开数据）
├── packages/
│   ├── shared/                   # DTO、Zod schema、类型（小程序 + web + api 共享）
│   └── providers/                # ★ 数据提供层
│       ├── public/               # 公告/活动/天气
│       ├── plan/                 # 培养计划静态资产
│       └── mock/                 # ★ P2 演示数据
├── infra/
│   ├── docker-compose.yml
│   ├── migrations/
│   └── seed/
│       ├── plan/                 # 培养方案结构化数据（CSV/JSON）
│       └── mock/                 # 演示课表 / 成绩
├── docs/
│   ├── proposal.md
│   ├── problem.md
│   ├── architecture.md           # 本文件
│   └── adr/
└── pnpm-workspace.yaml
```

**注意**：`packages/shared` 要能被**原生小程序**消费。做法是编译成 CommonJS + 类型声明，小程序端只引类型和常量，不引运行时依赖（避免小程序包体积膨胀）。

---

## 11. 部署

单台 2C4G 轻量云 + Docker Compose，成本 ¥60~100/月：

```yaml
services:
  caddy:     # 自动 TLS，反代 api 和 web（web-view 必须 HTTPS）
  api:       # NestJS，2 副本
  worker:    # 采集，1 副本，memory limit 1G
  postgres:  # 16-alpine + pg_trgm，每日 pg_dump
  redis:     # 7-alpine，AOF
```

**新增的上线前置项**（v2 特有）：
- 小程序 AppID + 类目审核（"教育"类目可能需要资质）
- `web-view` 业务域名备案（**周期最长，M1 第一天就启动**）
- 隐私协议 + 用户协议

### 可观测性
- Sentry（小程序 + 后端）
- 适配器健康看板：每个源的 `成功率 / 延迟 / 连续失败数`
- 采集告警：结构校验失败立即通知（站点改版的早期信号）

---

## 12. 里程碑（v2 重排）

| 阶段 | 周期 | 交付 | 验收 |
|---|---|---|---|
| **M0 合规与数据摸底** | 3 天 | 权限矩阵定稿；公开站点清单；培养方案获取 | 能画出每个字段的数据来源与权限级别 |
| **M1 骨架 + 今日视图** | 2 周 | 小程序框架、登录（微信）、首页聚合、天气、Mock 课表 | 首页能跑通，Mock 数据跑通全链路 |
| **M2 通知 + 检索** | 2 周 | 公开通知采集、列表、详情、**关键词检索**、P1 提示+外链 | 检索 20 条结果准确，高亮正常 |
| **M3 重要活动** | 1.5 周 | 二课/竞赛/体测/考证、截止倒计时、分类 | 截止提醒正确 |
| **M4 知识图谱** | 2.5 周 | 单专业培养计划、图谱 H5、成绩着色、学分进度 | 300 节点流畅，配色正确 |
| **M5 打磨** | 1 周 | 演示身份切换、降级、空态、性能 | 5 人真实使用 3 天无阻断问题 |

**总计约 9~10 周。** 比 v1 短，因为砍掉了整个凭证/登录/反爬体系。

> **M0 只花 3 天而不是 v1 的 1 周**：v1 的 M0 是"能不能抓通教务"这个 Go/No-Go 风险点；v2 不抓教务了，风险转移到了"公开站点结构是否稳定"和"web-view 域名备案周期"，后者的唯一解法是**尽早启动**。

---

## 13. 风险登记（v2）

| 风险 | 影响 | 应对 |
|---|---|---|
| 公开站点结构改版 | 通知抓取失效 | 适配器 + schema 校验 + 失败告警；保留手工录入兜底 |
| `web-view` 域名未备案 | 图谱无法在小程序内展示 | **M1 就备案**；降级为表格视图 + H5 外链 |
| 培养方案 PDF 难结构化 | 图谱数据缺失 | 先做 1 个专业；LLM 抽 + 人工校对；用课程代码前缀推导先修 |
| 小程序类目审核 | 上线延迟 | 提前确认"教育"类目是否需要办学资质 |
| Mock 被误解为造假 | 评审印象 | **主动标注**"演示数据"角标 + 文档说明 + 代码无登录逻辑 |
| 检索中文分词效果差 | 用户体验差 | 先用 `pg_trgm` 兜底，观察后决定是否上 Meilisearch |

---

## 14. 需要拍板的决策（v2）

| # | 决策 | 建议 |
|---|---|---|
| 1 | 前端框架 | **微信原生 + TS**（既然只有一个端，不要 Taro） |
| 2 | 后端语言 | TS(NestJS) / Java(Spring)，架构不变，看团队能力 |
| 3 | 检索方案 | **PG `tsvector` + `pg_trgm` 起步**，不够再上 Meilisearch |
| 4 | 图谱专业范围 | **单专业先行**（建议计算机科学与技术） |
| 5 | 演示身份设计 | 做 2~3 个典型身份（新生 / 大三 / 学业预警），**这是 Demo 加分项** |

---

## 15. 与 v1 的差异总结

| 维度 | v1 | v2 | 原因 |
|---|---|---|---|
| 端 | 小程序 + App（Taro 多端） | **仅小程序（原生）** | 需求删掉 App |
| 凭证 | Credential Vault + KMS + 加密表 | **完全移除** | 数据要求禁止 |
| P2 数据 | 真实抓取 | **MockProvider** | 数据要求明确要求模拟数据 |
| 模块划分 | 按数据源 | **按信息域 + 权限级别** | 新增模块化分类 |
| 检索 | 无 | **PG FTS + trgm** | 需求 5 |
| 权限 | 隐式 | **DataAccessGuard 强制** | `problem.md` |
| 工期 | 13 周 | **9~10 周** | 复杂度大幅下降 |

**结论：这次改版让架构变简单了，但要求变严格了。** 简单是因为不用再和登录/反爬搏斗；严格是因为每一条数据都要能说清"从哪来、几级权限、为什么可以用"。架构的价值就在于把这些约束变成**代码结构**，而不是文档里的承诺。

---

## 16. 一句话总结

**v2 的架构主线是「用类型和接口把合规变成结构，用模块化把信息域变成产品」。**
公开数据（天气/通知/竞赛/培养计划）走采集管道，私密数据（课表/成绩）走 MockProvider，两者在今日视图和知识图谱里汇合；`DataAccessGuard` 是唯一的出关口，`visibility` 字段是 `problem.md` 的直接答案，全文检索是需求 5 的落地。技术上收敛到**微信原生 + NestJS + PostgreSQL**，把省下来的时间投入到"信息聚合的产品体验"上——这才是这个项目真正该赢的地方。
