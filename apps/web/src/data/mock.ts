/**
 * M1 示例数据（mock）——三个工作台各一组贴近测试场景的示例会话。
 * 全部为虚构示例：后端不可用时的回落数据源（接真实 API 后由其整组替换）。
 */
import type { PlanStep, Session, Workbench } from '@qdesk/ui'

export const WORKBENCHS: Workbench[] = [
  {
    id: 'functional',
    name: '功能测试',
    badge: 'FT',
    description: '需求 → 用例 → 缺陷',
  },
  {
    id: 'api',
    name: '接口测试',
    badge: 'API',
    description: '定义 → 用例 → 断言',
  },
  {
    id: 'ui-auto',
    name: 'UI 自动化',
    badge: 'UI',
    description: '页面流 → Playwright',
  },
]

/** 模型选择占位列表（示例） */
export const MODELS = [
  { id: 'gpt-5-codex', label: 'gpt-5-codex（示例）' },
  { id: 'claude-sonnet', label: 'claude-sonnet（示例）' },
  { id: 'mock-local', label: '本地 mock 模型' },
]

/* ================= 接口测试 ================= */

const apiOrdersPlan: PlanStep[] = [
  { id: 'ao-p1', title: '导入 orders OpenAPI 定义', status: 'done' },
  { id: 'ao-p2', title: '生成正常 / 异常用例', status: 'done' },
  { id: 'ao-p3', title: '执行 staging 回归（24 条用例）', status: 'done' },
  {
    id: 'ao-p4',
    title: '失败断言归因与有界重试',
    status: 'running',
    note: '2 条 401 待刷新令牌后重跑',
  },
  { id: 'ao-p5', title: '生成执行报告', status: 'done' },
]

const apiOrders: Session = {
  id: 'api-orders',
  workbenchId: 'api',
  title: '订单服务回归：下单→支付链路',
  updatedAt: '3 分钟前',
  status: 'attention',
  preview: '28 断言 26 通过，401 待归因',
  plan: apiOrdersPlan,
  timeline: [
    {
      id: 'ao-u1',
      kind: 'user',
      at: '14:01',
      text: '用已导入的 orders OpenAPI 跑一遍 staging 回归，重点验证下单→支付链路；超过 500ms 的响应标出来。',
    },
    {
      id: 'ao-plan',
      kind: 'plan',
      at: '14:01',
      goal: 'staging 回归：链路优先，断言与响应时间并重',
      steps: apiOrdersPlan,
    },
    {
      id: 'ao-t1',
      kind: 'tool',
      at: '14:02',
      name: 'http_request',
      status: 'success',
      summary: 'GET /v1/orders/10086 → 200 OK',
      duration: '132 ms',
      params: [
        { label: '方法', value: 'GET' },
        { label: 'URL', value: 'https://staging-api.qdesk.dev/v1/orders/10086' },
        { label: '环境', value: 'staging（TOKEN 走环境变量，不入库）' },
        { label: '超时', value: '5000 ms' },
      ],
      assertions: [
        { expression: 'status == 200', expected: '200', actual: '200', passed: true },
        { expression: '$.data.status', expected: 'PAID', actual: 'PAID', passed: true },
        { expression: '$.data.items.length', expected: '≥ 1', actual: '3', passed: true },
        { expression: 'respTime < 500ms', expected: '< 500 ms', actual: '132 ms', passed: true },
      ],
      resultLabel: '响应',
      result: `HTTP/1.1 200 OK
content-type: application/json; charset=utf-8
x-trace-id: 7c1f9a2e4b08

{"id":10086,"status":"PAID","amount":12990,"items":3,"paidAt":"2026-12-18T13:58:11Z"}`,
    },
    {
      id: 'ao-t2',
      kind: 'tool',
      at: '14:02',
      name: 'http_request',
      status: 'error',
      summary: 'POST /v1/orders → 401，2 项断言失败',
      duration: '89 ms',
      params: [
        { label: '方法', value: 'POST' },
        { label: 'URL', value: 'https://staging-api.qdesk.dev/v1/orders' },
        { label: '认证', value: 'Bearer ${STAGING_TOKEN}（已过期）' },
        { label: '请求体', value: '{"sku":"SKU-233","qty":1}' },
      ],
      assertions: [
        { expression: 'status == 201', expected: '201', actual: '401', passed: false },
        {
          expression: '$.error.code',
          expected: '（无 error）',
          actual: 'AUTH_REQUIRED',
          passed: false,
        },
        { expression: 'respTime < 500ms', expected: '< 500 ms', actual: '89 ms', passed: true },
      ],
      resultLabel: '响应',
      result: `HTTP/1.1 401 Unauthorized
content-type: application/json

{"error":{"code":"AUTH_REQUIRED","message":"token expired","traceId":"b12e77f0aa31"}}`,
    },
    {
      id: 'ao-r1',
      kind: 'reflection',
      at: '14:03',
      text: '失败与产品逻辑无关：staging 的 STAGING_TOKEN 已过期，属环境问题。断言引擎已把「网络/鉴权失败」与「业务断言失败」分开归因。',
      points: [
        '刷新 STAGING_TOKEN 后有界重试 1 次，预期 2 条失败用例即转通过',
        '支付回调 P95 420 ms，逼近 500 ms 阈值，列入观察项',
        '下单→支付链路 8/8 用例通过，链路本身健康',
      ],
    },
    {
      id: 'ao-a1',
      kind: 'approval',
      at: '14:04',
      title: '向生产环境发起只读查询 GET /v1/orders/10086',
      reason: '生产红线：任何发往 prod 的请求都需人工确认；本请求只读，不改数据。',
      risk: 'high',
      target: 'https://api.qdesk.dev/v1/orders/10086',
      status: 'approved',
    },
    {
      id: 'ao-rep',
      kind: 'report',
      at: '14:05',
      title: '订单服务回归执行报告 · 2026-12-18',
      metrics: [
        { label: '断言通过率', value: '92.9%', tone: 'good' },
        { label: '通过 / 总数', value: '26/28', tone: 'neutral' },
        { label: '失败', value: '2', tone: 'bad' },
        { label: '总耗时', value: '42 s', tone: 'neutral' },
        { label: 'P95 响应', value: '420 ms', tone: 'warn' },
      ],
      highlights: [
        '失败 2 条均为 STAGING_TOKEN 过期（环境问题，非产品缺陷），刷新后重跑即可',
        '总耗时 42 s，在 60 s 预算内；flaky 0 条',
        '建议：重跑失败用例转绿后关闭本轮回归',
      ],
      artifacts: ['orders-regression-20261218.html', 'failures-2.csv'],
    },
  ],
  artifacts: [
    {
      id: 'ao-art1',
      label: '用例执行明细',
      kind: 'table',
      columns: ['用例', '接口', '断言', '结果'],
      rows: [
        ['TC-01 查询订单', 'GET /v1/orders/{id}', '4', '✓ 通过'],
        ['TC-07 下单成功', 'POST /v1/orders', '5', '✗ 失败（401）'],
        ['TC-08 参数缺失', 'POST /v1/orders', '3', '✓ 通过'],
        ['TC-12 幂等重放', 'POST /v1/orders', '4', '✓ 通过'],
        ['TC-15 支付回调', 'POST /v1/payments/callback', '6', '✓ 通过'],
      ],
    },
    {
      id: 'ao-art2',
      label: '失败响应样本 · 401',
      kind: 'json',
      body: `{
  "error": {
    "code": "AUTH_REQUIRED",
    "message": "token expired",
    "traceId": "b12e77f0aa31"
  }
}`,
    },
  ],
}

const apiOpenapiPlan: PlanStep[] = [
  { id: 'ap-p1', title: '解析 OpenAPI 定义（petstore.v3.yaml）', status: 'done' },
  { id: 'ap-p2', title: '提取接口清单与风险标注', status: 'done' },
  { id: 'ap-p3', title: '生成参数组合用例（不执行）', status: 'done' },
  { id: 'ap-p4', title: '人工评审用例清单', status: 'pending' },
]

const apiOpenapi: Session = {
  id: 'api-openapi',
  workbenchId: 'api',
  title: 'petstore OpenAPI 导入与用例生成',
  updatedAt: '2 小时前',
  status: 'running',
  preview: '14 接口 → 42 条用例待评审',
  plan: apiOpenapiPlan,
  timeline: [
    {
      id: 'ap-u1',
      kind: 'user',
      at: '11:40',
      text: '把 petstore.v3.yaml 导入，先只生成用例清单给我评审，不要执行任何请求。',
    },
    {
      id: 'ap-plan',
      kind: 'plan',
      at: '11:40',
      goal: '契约先行：解析定义 → 用例清单，人工评审通过后再执行',
      steps: apiOpenapiPlan,
    },
    {
      id: 'ap-t1',
      kind: 'tool',
      at: '11:41',
      name: 'openapi_import',
      status: 'success',
      summary: '解析 14 接口 / 38 schema / 3 种鉴权',
      duration: '1.2 s',
      params: [
        { label: '文件', value: 'petstore.v3.yaml' },
        { label: '版本', value: 'OpenAPI 3.0.3' },
        { label: '校验', value: '通过（0 error / 2 warning）' },
      ],
      resultLabel: '解析摘要',
      result: `GET    /pet/{petId}          200 · 400 · 404
POST   /pet                  200 · 422
PUT    /pet/{petId}          200 · 400 · 404
DELETE /pet/{petId}          200 · 400 · 404
GET    /store/order/{orderId} 200 · 400 · 404
POST   /store/order          200 · 422
… 共 14 个接口，38 个 schema，3 种鉴权（api_key / petstore_auth / jwt）

warning: POST /store/order 未声明幂等语义 → 已列入澄清清单`,
    },
    {
      id: 'ap-t2',
      kind: 'tool',
      at: '11:41',
      name: 'case_generate',
      status: 'success',
      summary: '生成 42 条用例：正常 18 / 边界 12 / 异常 12',
      duration: '3.4 s',
      params: [
        { label: '策略', value: '等价类 + 边界值 + 异常注入' },
        { label: '数据驱动', value: '无（评审后再加 CSV）' },
        { label: '鉴权覆盖', value: '是（含过期 / 越权）' },
      ],
      resultLabel: '用例分布',
      result: `正常流   18 条 —— 参数组合、分页边界、合法鉴权
边界值   12 条 —— qty 0/1/最大值、价格 0、分页 size=0
异常     12 条 —— 422 参数校验、401 过期、403 越权、404 不存在

高风险优先评审：POST /store/order（幂等未声明）、DELETE /pet/{petId}（软删？）`,
    },
    {
      id: 'ap-r1',
      kind: 'reflection',
      at: '11:42',
      text: '定义导入环节信息充分，用例覆盖完整；两处定义缺口按失败兜底处理——列入澄清清单，不编造用例。',
      points: [
        '422 类接口的必填/类型/范围边界已全覆盖',
        'POST /store/order 幂等语义未声明 → 澄清后再补重放用例',
        '评审建议优先看 4 条鉴权失败用例（401/403 各 2）',
      ],
    },
    {
      id: 'ap-rep',
      kind: 'report',
      at: '11:43',
      title: '用例生成报告 · petstore',
      metrics: [
        { label: '接口覆盖', value: '14/14', tone: 'good' },
        { label: '用例总数', value: '42', tone: 'neutral' },
        { label: '待澄清', value: '1', tone: 'warn' },
        { label: '评审状态', value: '待确认', tone: 'neutral' },
      ],
      highlights: [
        '契约解析0 error，2 条 warning 已转澄清清单',
        '本报告仅生成用例，未发出任何请求（按指令）',
        '评审通过后可一键进入执行阶段（M2 接入）',
      ],
      artifacts: ['petstore-cases.json'],
    },
  ],
  artifacts: [
    {
      id: 'ap-art1',
      label: '接口清单',
      kind: 'table',
      columns: ['方法', '路径', '用例数', '风险'],
      rows: [
        ['GET', '/pet/{petId}', '4', '低'],
        ['POST', '/pet', '5', '中'],
        ['DELETE', '/pet/{petId}', '4', '中'],
        ['POST', '/store/order', '8', '高'],
        ['GET', '/store/order/{orderId}', '4', '低'],
        ['POST', '/user/{username}', '5', '中'],
      ],
    },
    {
      id: 'ap-art2',
      label: '用例片段 · JSON',
      kind: 'json',
      body: `{
  "id": "TC-ORD-07",
  "type": "boundary",
  "request": { "method": "POST", "path": "/store/order",
               "body": { "qty": 0 } },
  "expect": { "status": 422,
              "error.field": "qty" }
}`,
    },
  ],
}

/* ================= 功能测试 ================= */

const funcLoginPlan: PlanStep[] = [
  { id: 'fl-p1', title: '读取 PRD（登录 v2）', status: 'done' },
  { id: 'fl-p2', title: '提取测试点并标注覆盖', status: 'done' },
  { id: 'fl-p3', title: '设计用例（等价类 / 边界值 / 场景）', status: 'done' },
  { id: 'fl-p4', title: '澄清问题评审（2 项）', status: 'pending' },
  { id: 'fl-p5', title: '缺陷单草稿提交', status: 'pending' },
]

const funcLogin: Session = {
  id: 'func-login',
  workbenchId: 'functional',
  title: '登录模块：PRD → 测试点与用例',
  updatedAt: '25 分钟前',
  status: 'running',
  preview: '16 用例已生成，2 项待澄清',
  plan: funcLoginPlan,
  timeline: [
    {
      id: 'fl-u1',
      kind: 'user',
      at: '13:30',
      text: '这是登录页 PRD v2（已粘贴）：提取测试点并设计用例，优先等价类和边界值；信息不足就列澄清问题，别编造用例。',
    },
    {
      id: 'fl-plan',
      kind: 'plan',
      at: '13:30',
      goal: '需求 → 测试点 → 用例；缺口进澄清清单，不臆造',
      steps: funcLoginPlan,
    },
    {
      id: 'fl-t1',
      kind: 'tool',
      at: '13:31',
      name: 'doc_read',
      status: 'success',
      summary: '读取 3.2k 字，提取 8 个需求条目',
      duration: '0.6 s',
      params: [
        { label: '来源', value: 'PRD-登录-v2.md（粘贴内容）' },
        { label: '模式', value: '只读解析' },
      ],
      resultLabel: '提取结果',
      result: `需求条目 8：
F1 邮箱 / 手机号双通道登录
F2 密码长度 8-20 位
F3 连续失败 5 次锁定 30 分钟
F4 验证码 60s 有效、5 次发送上限
F5 记住我 7 天免登
F6 登录态 JWT 2h 过期滑动续期
F7 多端登录互踢策略
F8 登录成功跳转来源页

存疑 2：F3 锁定解除方式未定义；F5「记住我」持久化时长与设备绑定未定义`,
    },
    {
      id: 'fl-t2',
      kind: 'tool',
      at: '13:32',
      name: 'case_generate',
      status: 'success',
      summary: '生成 16 条用例：等价类 7 / 边界值 5 / 场景 4',
      duration: '2.1 s',
      params: [
        { label: '方法', value: '等价类 · 边界值 · 场景法' },
        { label: '覆盖', value: '需求条目 8/8（2 项存疑不生成）' },
      ],
      resultLabel: '用例分布',
      result: `等价类  7 —— 邮箱/手机号合法与非法格式、密码长度内/外、通道互斥
边界值  5 —— 密码 7/8/20/21 位、失败次数 4/5/6 次
场景法  4 —— 正常登录 → 失败锁定 → 30min 恢复；记住我续期；多端互踢

边界重点：F3 失败次数 5 次临界（4 连败不锁、5 连败锁、6 连败仍锁）`,
    },
    {
      id: 'fl-r1',
      kind: 'reflection',
      at: '13:33',
      text: 'PRD 存在两处定义缺口，按失败兜底输出澄清问题清单，对应用例暂缓生成（不编造）。',
      points: [
        '澄清 1：F3 锁定后是自助解锁、人工解锁还是到期自动解除？',
        '澄清 2：F5「记住我」的持久化时长与换设备是否需要二次验证？',
        '其余 6 条需求信息充分，16 条用例可直接进入评审',
      ],
    },
    {
      id: 'fl-a1',
      kind: 'approval',
      at: '13:34',
      title: '提交缺陷单 QD-114 到 Jira（外部系统写入）',
      reason: '向外部缺陷系统写入属不可逆动作，需确认后提交；草稿内容已在右侧预览。',
      risk: 'medium',
      target: 'jira.qdesk.dev → QD-114「登录：锁定解除方式缺失导致文案不一致」',
      status: 'pending',
    },
    {
      id: 'fl-rep',
      kind: 'report',
      at: '13:35',
      title: '登录模块用例设计报告',
      metrics: [
        { label: '测试点覆盖', value: '8/8', tone: 'good' },
        { label: '用例总数', value: '16', tone: 'neutral' },
        { label: '待澄清', value: '2', tone: 'warn' },
        { label: '评审通过率', value: '—', tone: 'neutral' },
      ],
      highlights: [
        '等价类 + 边界值为主，F3 失败次数临界已覆盖 4/5/6 三档',
        '2 项澄清未决前，对应用例暂缓（不编造）',
        '缺陷单 QD-114 草稿已就绪，待审批提交',
      ],
      artifacts: ['login-cases.md', 'clarifications.md'],
    },
  ],
  artifacts: [
    {
      id: 'fl-art1',
      label: '测试点清单',
      kind: 'table',
      columns: ['条目', '测试点', '覆盖状态'],
      rows: [
        ['F1', '邮箱/手机号格式与互斥', '已覆盖'],
        ['F2', '密码 8-20 位', '已覆盖'],
        ['F3', '5 次失败锁定 30 分钟', '已覆盖（解锁方式待澄清）'],
        ['F5', '记住我 7 天免登', '部分覆盖（待澄清）'],
        ['F6', 'JWT 滑动续期', '已覆盖'],
      ],
    },
    {
      id: 'fl-art2',
      label: '用例集（节选）',
      kind: 'table',
      columns: ['ID', '类型', '前置', '预期'],
      rows: [
        ['TC-L-03', '等价类', '新用户', '邮箱通道登录成功'],
        ['TC-L-08', '边界值', '密码 7 位', '提示 8-20 位，不发请求'],
        ['TC-L-11', '边界值', '连败 5 次', '锁定 30 分钟并提示'],
        ['TC-L-14', '场景', '锁定中', '到期后可正常登录'],
      ],
    },
  ],
}

const funcCartPlan: PlanStep[] = [
  { id: 'fc-p1', title: '准备环境与测试数据', status: 'done' },
  { id: 'fc-p2', title: '按章程 CH-07 执行探索', status: 'done' },
  { id: 'fc-p3', title: '记录缺陷候选', status: 'done' },
  { id: 'fc-p4', title: '沉淀章程笔记与会话回放', status: 'pending' },
]

const funcCart: Session = {
  id: 'func-cart',
  workbenchId: 'functional',
  title: '探索式测试：购物车章程 CH-07',
  updatedAt: '昨天 18:40',
  status: 'done',
  preview: '3 条缺陷候选，章程 3/3 覆盖',
  plan: funcCartPlan,
  timeline: [
    {
      id: 'fc-u1',
      kind: 'user',
      at: '17:55',
      text: '按章程 CH-07 探索购物车：优惠券叠加、库存扣减、未登录态三块，发现问题记缺陷候选先别提交。',
    },
    {
      id: 'fc-plan',
      kind: 'plan',
      at: '17:55',
      goal: '基于风险的探索会话：三章程 × 观察记录 → 缺陷候选',
      steps: funcCartPlan,
    },
    {
      id: 'fc-t1',
      kind: 'tool',
      at: '18:37',
      name: 'exploratory_session',
      status: 'success',
      summary: '会话 42 分钟，覆盖章程 3/3，3 条缺陷候选',
      duration: '42 min',
      params: [
        { label: '章程', value: 'CH-07 购物车（优惠叠加 / 库存 / 未登录）' },
        { label: '策略', value: '基于风险 · 批量数据扰动' },
        { label: '环境', value: 'staging（只读操作为主）' },
      ],
      resultLabel: '会话观察',
      result: `章程1 优惠券叠加 —— 发现：满减券 + 品类券可叠加，但提示文案仍显示「不可与其它优惠同享」（文案与行为不一致）
章程2 库存扣减   —— 发现：并发 2 人抢最后 1 件，双方均进入下单页（超卖风险）
章程3 未登录态   —— 发现：未登录加入购物车，登录后购物车合并成功；但合并后数量角标未刷新

会话笔记 14 条，截图 6 张，回放 trace 已保存`,
    },
    {
      id: 'fc-t2',
      kind: 'tool',
      at: '18:39',
      name: 'defect_draft',
      status: 'success',
      summary: '生成 3 条缺陷草稿（未提交，待审批）',
      duration: '0.9 s',
      params: [
        { label: '目标', value: 'Jira 草稿箱（未写入外部系统）' },
        { label: '严重级建议', value: 'S2 / S2 / S3' },
      ],
      resultLabel: '缺陷候选',
      result: `DEF-01 [S2] 优惠叠加提示文案与实际行为不一致
DEF-02 [S2] 最后 1 件库存并发下单可超卖
DEF-03 [S3] 登录合并购物车后角标未刷新

均含复现步骤 / 期望 / 实际 / 截图引用；提交需审批`,
    },
    {
      id: 'fc-r1',
      kind: 'reflection',
      at: '18:40',
      text: '三章程均执行完毕；DEF-02 涉及资损风险建议优先复现，DEF-03 为体验问题可合并处理。',
      points: [
        'DEF-02 需在受控环境并发复现一次再升级严重级（当前为候选）',
        '未登录态章程无阻塞问题，合并逻辑符合预期',
        '会话 trace 可回放，供评审时逐帧核对',
      ],
    },
    {
      id: 'fc-rep',
      kind: 'report',
      at: '18:41',
      title: '探索式测试报告 · CH-07',
      metrics: [
        { label: '章程覆盖', value: '3/3', tone: 'good' },
        { label: '缺陷候选', value: '3', tone: 'warn' },
        { label: '阻塞', value: '0', tone: 'good' },
        { label: '会话时长', value: '42 min', tone: 'neutral' },
      ],
      highlights: [
        'S2 候选 2 条（文案不一致、并发超卖），S3 候选 1 条',
        '会话笔记与截图已沉淀，trace 可回放',
        '缺陷提交待审批，本轮未写入 Jira',
      ],
      artifacts: ['CH-07-session.md', 'defects-draft.csv'],
    },
  ],
  artifacts: [
    {
      id: 'fc-art1',
      label: '缺陷候选',
      kind: 'table',
      columns: ['编号', '标题', '严重级', '状态'],
      rows: [
        ['DEF-01', '优惠提示文案与行为不一致', 'S2', '草稿'],
        ['DEF-02', '最后 1 件并发可超卖', 'S2', '草稿（待复现）'],
        ['DEF-03', '合并购物车角标未刷新', 'S3', '草稿'],
      ],
    },
    {
      id: 'fc-art2',
      label: '会话笔记（节选）',
      kind: 'trace',
      body: `[18:02] 章程1：叠加满减+品类券 → 结算价正确，文案冲突
[18:11] 章程1：三张券同选 → 第三张被正确拒绝，行为合理
[18:19] 章程2：并发抢最后 1 件 ×2 → 双双进入下单页 ⚠
[18:26] 章程3：未登录加购 → 登录合并成功，角标未刷新 ⚠
… 共 14 条观察`,
    },
  ],
}

/* ================= UI 自动化 ================= */

const uiCheckoutPlan: PlanStep[] = [
  { id: 'uc-p1', title: '获取 /checkout 页面快照', status: 'done' },
  { id: 'uc-p2', title: '生成 Playwright 脚本', status: 'done' },
  { id: 'uc-p3', title: 'chromium 执行（6 断言）', status: 'done' },
  {
    id: 'uc-p4',
    title: '失败归因与选择器自愈',
    status: 'running',
    note: 'diff 待确认',
  },
  { id: 'uc-p5', title: '固化 Page Object', status: 'pending' },
]

const uiCheckout: Session = {
  id: 'ui-checkout',
  workbenchId: 'ui-auto',
  title: '结算流程：NL → Playwright 生成与执行',
  updatedAt: '12 分钟前',
  status: 'attention',
  preview: '6 断言 5 通过，选择器待自愈',
  plan: uiCheckoutPlan,
  timeline: [
    {
      id: 'uc-u1',
      kind: 'user',
      at: '14:20',
      text: '自然语言转脚本：打开 /checkout，填收货地址、选满减券、提交订单，断言「优惠后总价 = 商品价 − 优惠额」。',
    },
    {
      id: 'uc-plan',
      kind: 'plan',
      at: '14:20',
      goal: 'NL → 快照 → 脚本 → 执行 → 失败归因 → 固化',
      steps: uiCheckoutPlan,
    },
    {
      id: 'uc-t1',
      kind: 'tool',
      at: '14:21',
      name: 'page_snapshot',
      status: 'success',
      summary: '快照 214 节点，关键控件 12 个',
      duration: '0.8 s',
      params: [
        { label: 'URL', value: 'https://staging.qdesk.dev/checkout' },
        { label: '模式', value: '可访问性树' },
        { label: '视口', value: '1280×720' },
      ],
      resultLabel: '关键控件',
      result: `[textbox] 收货地址        role=textbox
[button] 使用满减券      role=button name="满减 −200"
[button] 提交订单        #pay-btn → [data-testid="pay-btn"]（id 已漂移）
[heading] 应付总额        role=heading level=2
… 共 12 个交互控件，选择器策略：role + accessible name 优先`,
    },
    {
      id: 'uc-t2',
      kind: 'tool',
      at: '14:21',
      name: 'playwright_run',
      status: 'warning',
      summary: 'chromium 执行 6 断言：5 通过 1 失败',
      duration: '6.3 s',
      params: [
        { label: '文件', value: 'tests/checkout.spec.ts' },
        { label: '浏览器', value: 'chromium 131 · 1280×720' },
        { label: '重试', value: '0（flaky 判定关闭）' },
      ],
      assertions: [
        { expression: 'total == 8900', expected: '8900', actual: '8900', passed: true },
        { expression: 'discount applied', expected: 'true', actual: 'true', passed: true },
        {
          expression: "locator('#pay-btn') visible",
          expected: 'visible',
          actual: 'timeout 5000ms',
          passed: false,
        },
        { expression: 'order hint shown', expected: 'true', actual: 'true', passed: true },
        { expression: 'order id format', expected: '/^QD-\\d{6}$/', actual: 'QD-204881', passed: true },
        { expression: 'address persisted', expected: 'true', actual: 'true', passed: true },
      ],
      resultLabel: '执行输出',
      result: `✓ 收货地址已填写
✓ 满减券已选中（−200）
✓ 优惠后总价 = 10900 − 200 = 8900
✗ locator('#pay-btn') 5000ms timeout — element is not stable
✓ 订单提交成功提示出现
✓ 订单号格式 QD-204881 校验通过`,
    },
    {
      id: 'uc-r1',
      kind: 'reflection',
      at: '14:22',
      text: '失败归因为脚本问题（选择器漂移），非产品缺陷：#pay-btn 已改为 data-testid="pay-btn"。基于页面结构重定位成功，展示 diff 待确认后固化。',
      points: [
        '断言失败与选择器失败分开统计：业务断言 5/5 通过',
        '自愈候选：#pay-btn → [data-testid="pay-btn"]（role=button 仍可用）',
        '确认 diff 后固化进 Page Object，后续回归不再漂移',
      ],
    },
    {
      id: 'uc-d1',
      kind: 'diff',
      at: '14:22',
      title: '选择器自愈变更（确认后固化）',
      files: [
        {
          path: 'tests/checkout.spec.ts',
          additions: 3,
          deletions: 2,
          lines: [
            { type: 'ctx', text: "test('结算流程：优惠后总价正确', async ({ page }) => {" },
            { type: 'ctx', text: "  await page.goto('/checkout')" },
            { type: 'del', text: "  const payBtn = page.locator('#pay-btn')" },
            { type: 'add', text: "  // 自愈：id 漂移，改用测试专用属性" },
            { type: 'add', text: "  const payBtn = page.locator('[data-testid=\"pay-btn\"]')" },
            { type: 'del', text: "  await payBtn.click({ timeout: 5000 })" },
            { type: 'add', text: "  await expect(payBtn).toBeVisible()" },
            { type: 'ctx', text: '  await payBtn.click()' },
          ],
        },
      ],
    },
    {
      id: 'uc-a1',
      kind: 'approval',
      at: '14:23',
      title: '向被测环境创建测试订单 POST /api/orders（写入数据）',
      reason: '写入被测环境数据属需确认动作；将使用 QA 专用账号与标记数据，便于清理。',
      risk: 'medium',
      target: 'https://staging.qdesk.dev/api/orders（测试数据标记 QA-ORDER-DEMO）',
      status: 'pending',
    },
    {
      id: 'uc-rep',
      kind: 'report',
      at: '14:24',
      title: '结算流程执行报告 · chromium',
      metrics: [
        { label: '断言通过率', value: '83.3%', tone: 'warn' },
        { label: '业务断言', value: '5/5', tone: 'good' },
        { label: '选择器失败', value: '1', tone: 'bad' },
        { label: '耗时', value: '6.3 s', tone: 'neutral' },
      ],
      highlights: [
        '业务断言全通过；唯一失败为选择器漂移（脚本问题，非产品 bug）',
        '自愈 diff 待确认，确认后纳入 Page Object',
        '建议固化后加入每日回归（M2 接入定时执行）',
      ],
      artifacts: ['checkout.spec.ts', 'checkout.trace.zip'],
    },
  ],
  artifacts: [
    {
      id: 'uc-art1',
      label: 'playwright trace · chromium',
      kind: 'trace',
      body: `checkout-20261218-1421.trace
  0.0s  goto /checkout            200
  0.4s  fill 收货地址              ok
  1.1s  click 使用满减券            ok
  2.3s  assert total == 8900      pass
  4.9s  click #pay-btn            FAIL timeout 5000ms
  6.1s  assert 订单提示             pass
失败帧截图 1 张、video 6.3s 已归档`,
    },
    {
      id: 'uc-art2',
      label: '选择器自愈 diff',
      kind: 'diff',
      body: `--- tests/checkout.spec.ts
+++ tests/checkout.spec.ts
@@ -12,5 +12,6 @@
-  const payBtn = page.locator('#pay-btn')
+  // 自愈：id 漂移，改用测试专用属性
+  const payBtn = page.locator('[data-testid="pay-btn"]')
-  await payBtn.click({ timeout: 5000 })
+  await expect(payBtn).toBeVisible()
`,
    },
  ],
}

const uiRegressionPlan: PlanStep[] = [
  { id: 'ur-p1', title: '准备矩阵（3 浏览器 × 2 视口）', status: 'done' },
  { id: 'ur-p2', title: '执行 18 次运行', status: 'done' },
  { id: 'ur-p3', title: '失败归因（脚本 vs 产品）', status: 'done' },
  { id: 'ur-p4', title: 'flaky 标记与趋势入库', status: 'pending' },
]

const uiRegression: Session = {
  id: 'ui-regression',
  workbenchId: 'ui-auto',
  title: '三浏览器矩阵回归：结算用例',
  updatedAt: '昨天 10:15',
  status: 'done',
  preview: '18 次执行：16 通过 / 1 flaky / 1 失败',
  plan: uiRegressionPlan,
  timeline: [
    {
      id: 'ur-u1',
      kind: 'user',
      at: '10:10',
      text: '把结算用例跑一遍 Chromium/Firefox/WebKit × 1280×720 与 390×844 矩阵，flaky 的标出来。',
    },
    {
      id: 'ur-plan',
      kind: 'plan',
      at: '10:10',
      goal: '矩阵回归：并行执行 → 失败归因 → flaky 判定',
      steps: uiRegressionPlan,
    },
    {
      id: 'ur-t1',
      kind: 'tool',
      at: '10:14',
      name: 'playwright_matrix',
      status: 'success',
      summary: '18 次执行：16 通过 / 1 flaky / 1 失败',
      duration: '4 min 12 s',
      params: [
        { label: '矩阵', value: 'chromium · firefox · webkit × 1280×720 · 390×844' },
        { label: '并行度', value: '3' },
        { label: '重试', value: '1（第 2 次通过 → flaky 判定）' },
      ],
      resultLabel: '矩阵结果',
      result: `chromium 1280×720   ✓ 1.9s    chromium 390×844   ✓ 2.2s
firefox  1280×720   ✓ 2.6s    firefox  390×844   ✓ 2.8s
webkit   1280×720   ✓ 3.1s    webkit   390×844   ✗ 5.4s（断言失败）

flaky：chromium 390×844 第 1 次失败、第 2 次通过（1.2s → 0.9s 波动）
合计 18 次：16 ✓ / 1 ⚠ flaky / 1 ✗`,
    },
    {
      id: 'ur-t2',
      kind: 'tool',
      at: '10:15',
      name: 'trace_viewer',
      status: 'success',
      summary: '失败用例 trace 回放完成，归因：时序问题',
      duration: '18 s',
      params: [
        { label: 'trace', value: 'checkout-webkit-390x844.trace' },
        { label: '工具', value: 'trace viewer（逐帧回放）' },
      ],
      resultLabel: '归因结论',
      result: `失败点：#coupon-input 在 WebKit 下 focus 事件晚到 ~120ms
断言 toBeFocused 立即判定 → 超时

归因：脚本时序问题（非产品缺陷）
建议：改用 expect.poll 或 auto-wait 断言；该用例标记 flaky 观察`,
    },
    {
      id: 'ur-r1',
      kind: 'reflection',
      at: '10:15',
      text: '矩阵整体健康：业务断言全通过；1 个失败与 1 个 flaky 均归因脚本时序，建议统一改 auto-wait 后复跑。',
      points: [
        'WebKit 390×844：focus 时序 → 断言改 expect.poll，预计即转绿',
        'chromium 390×844 flaky：冷启动波动，连续 2 轮未复现',
        '产品侧无新增缺陷；趋势数据待 M5 入库',
      ],
    },
    {
      id: 'ur-rep',
      kind: 'report',
      at: '10:16',
      title: '矩阵回归报告 · 结算用例',
      metrics: [
        { label: '通过率', value: '88.9%', tone: 'warn' },
        { label: '执行次数', value: '18', tone: 'neutral' },
        { label: 'flaky', value: '1', tone: 'warn' },
        { label: '失败', value: '1', tone: 'bad' },
        { label: '归因准确', value: '2/2', tone: 'good' },
      ],
      highlights: [
        '失败与 flaky 均为脚本时序问题，产品侧无缺陷',
        '修复断言等待方式后复跑，预期 18/18 通过',
        '本轮总耗时 4 分 12 秒（并行度 3）',
      ],
      artifacts: ['matrix-report.html', 'flaky-list.csv'],
    },
  ],
  artifacts: [
    {
      id: 'ur-art1',
      label: '矩阵执行结果',
      kind: 'table',
      columns: ['浏览器', '视口', '结果', '耗时'],
      rows: [
        ['chromium', '1280×720', '✓ 通过', '1.9 s'],
        ['chromium', '390×844', '⚠ flaky', '2.2 s'],
        ['firefox', '1280×720', '✓ 通过', '2.6 s'],
        ['webkit', '1280×720', '✓ 通过', '3.1 s'],
        ['webkit', '390×844', '✗ 失败', '5.4 s'],
      ],
    },
    {
      id: 'ur-art2',
      label: '失败 trace 回放（占位）',
      kind: 'trace',
      body: `checkout-webkit-390x844.trace
  focus #coupon-input      +120ms 延迟
  assert toBeFocused       超时 5000ms ✗
  截图 / video / DOM 快照已归档，可逐帧回放`,
    },
  ],
}

export const SESSIONS: Session[] = [
  apiOrders,
  apiOpenapi,
  funcLogin,
  funcCart,
  uiCheckout,
  uiRegression,
]
