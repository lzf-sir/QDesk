import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Modal } from './Modal'
import './FunctionalStudio.css'

type StudioSection =
  | 'workbench'
  | 'execution'
  | 'exploration'
  | 'defects'
  | 'library'
  | 'reports'

type MainTab = 'cases' | 'criteria' | 'points' | 'source' | 'run'
type ResultStatus = 'not_run' | 'passed' | 'failed' | 'blocked'
type Priority = 'P0' | 'P1' | 'P2'
type Dimension = '正向' | '反向' | '边界' | '权限' | '并发'

interface RequirementSummary {
  id: string
  code: string
  title: string
  module: string
  version: string
  source: string
  owner: string
  updatedAt: string
  coverage: number
  risk: '高' | '中' | '低'
  criteria: number
  points: number
  cases: number
  summary: string
}

interface Criterion {
  id: string
  code: string
  title: string
  text: string
  priority: Priority
  pointCount: number
  caseCount: number
  covered: boolean
  irreversible?: boolean
}

interface TestPoint {
  id: string
  code: string
  criterionCode: string
  title: string
  dimension: Dimension
  rule: string
  priority: Priority
  caseCount: number
  covered: boolean
  evidence: string
  irreversible?: boolean
}

interface TestStep {
  id: string
  action: string
  expected: string
}

interface TestCase {
  id: string
  code: string
  pointCode: string
  criterionCode: string
  title: string
  priority: Priority
  dimension: Dimension
  preconditions: string[]
  steps: TestStep[]
  expected: string
  result: ResultStatus
  actual?: string
  note?: string
  owner: string
  updatedAt: string
  automated: boolean
  dirty?: boolean
}

interface AssetItem {
  id: string
  title: string
  meta: string
  status: string
  tone: 'good' | 'warn' | 'bad' | 'neutral'
  detail: string
  owner?: string
}

interface AiAction {
  id: string
  label: string
}

interface AiMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  actions?: AiAction[]
}

type ModalState =
  | { kind: 'none' }
  | { kind: 'generate' }
  | { kind: 'result'; caseId: string }
  | { kind: 'defect'; caseId: string }
  | { kind: 'submit-defect' }
  | { kind: 'asset'; section: StudioSection; item: AssetItem }
  | { kind: 'clarify'; title: string; question: string }
  | { kind: 'command' }

const REQUIREMENTS: RequirementSummary[] = [
  {
    id: 'req-coupon',
    code: 'REQ-1842',
    title: '优惠券与订单金额结算',
    module: '结算与支付',
    version: 'v1.8',
    source: 'PRD / 结算改版 / 2026-12-18',
    owner: '林产品',
    updatedAt: '12 分钟前',
    coverage: 86,
    risk: '高',
    criteria: 5,
    points: 8,
    cases: 12,
    summary: '覆盖优惠券命中、叠加限制、金额舍入、过期回收与取消退款后的券回退。',
  },
  {
    id: 'req-payment',
    code: 'REQ-1786',
    title: '支付结果回查与幂等',
    module: '结算与支付',
    version: 'v2.1',
    source: 'PRD / 支付回查 / 2026-12-12',
    owner: '周产品',
    updatedAt: '昨天',
    coverage: 100,
    risk: '中',
    criteria: 4,
    points: 7,
    cases: 10,
    summary: '支付回调重复、乱序、超时后的订单状态与资金记录一致性。',
  },
  {
    id: 'req-cancel',
    code: 'REQ-1811',
    title: '订单取消与库存回滚',
    module: '订单履约',
    version: 'v1.4',
    source: '用户故事 / 取消订单 / 2026-12-10',
    owner: '陈产品',
    updatedAt: '2 天前',
    coverage: 72,
    risk: '高',
    criteria: 6,
    points: 11,
    cases: 18,
    summary: '覆盖待支付、待发货、已发货三类状态下的取消、库存与优惠回滚。',
  },
  {
    id: 'req-role',
    code: 'REQ-1768',
    title: '企业成员角色与审批权限',
    module: '账户与权限',
    version: 'v1.2',
    source: 'PRD / 组织权限 / 2026-12-08',
    owner: '高产品',
    updatedAt: '3 天前',
    coverage: 91,
    risk: '中',
    criteria: 5,
    points: 9,
    cases: 14,
    summary: '管理员、财务、只读成员对额度、成员与审批流的可见性和操作边界。',
  },
]

const CRITERIA: Criterion[] = [
  {
    id: 'c-01',
    code: 'AC-01',
    title: '满减券按门槛生效',
    text: '当订单商品金额达到券面门槛时，系统应自动计算并展示正确优惠金额。',
    priority: 'P0',
    pointCount: 2,
    caseCount: 3,
    covered: true,
  },
  {
    id: 'c-02',
    code: 'AC-02',
    title: '互斥券不可叠加',
    text: '同一订单仅允许使用一张互斥券；选择第二张时，应保留用户当前选择并给出明确原因。',
    priority: 'P0',
    pointCount: 2,
    caseCount: 3,
    covered: true,
  },
  {
    id: 'c-03',
    code: 'AC-03',
    title: '金额精度与舍入',
    text: '优惠金额按分结算；当均摊产生小数时，多出的 1 分应落在商品行最后一项。',
    priority: 'P1',
    pointCount: 2,
    caseCount: 2,
    covered: true,
  },
  {
    id: 'c-04',
    code: 'AC-04',
    title: '过期券不可使用',
    text: '券到期后不可领取、不可选择、不可下单；已经锁定但未支付的订单应在支付时重新校验。',
    priority: 'P1',
    pointCount: 1,
    caseCount: 2,
    covered: false,
  },
  {
    id: 'c-05',
    code: 'AC-05',
    title: '取消后券退回',
    text: '订单取消或整单退款后，未使用券应退回账户；已部分使用的券按业务规则作废。',
    priority: 'P0',
    pointCount: 1,
    caseCount: 2,
    covered: true,
    irreversible: true,
  },
]

const POINTS: TestPoint[] = [
  {
    id: 'p-01',
    code: 'TP-01',
    criterionCode: 'AC-01',
    title: '门槛内 / 门槛上 / 门槛下三段命中',
    dimension: '边界',
    rule: 'boundary-value',
    priority: 'P0',
    caseCount: 3,
    covered: true,
    evidence: '当订单商品金额达到券面门槛时…',
  },
  {
    id: 'p-02',
    code: 'TP-02',
    criterionCode: 'AC-01',
    title: '多商品订单按商品金额合计判断门槛',
    dimension: '正向',
    rule: 'equivalence-partition',
    priority: 'P0',
    caseCount: 1,
    covered: true,
    evidence: '订单商品金额达到门槛',
  },
  {
    id: 'p-03',
    code: 'TP-03',
    criterionCode: 'AC-02',
    title: '已选互斥券后再次选择同组券',
    dimension: '反向',
    rule: 'decision-table',
    priority: 'P0',
    caseCount: 2,
    covered: true,
    evidence: '同一订单仅允许使用一张互斥券',
  },
  {
    id: 'p-04',
    code: 'TP-04',
    criterionCode: 'AC-02',
    title: '互斥券与可叠加券混合选择',
    dimension: '正向',
    rule: 'pairwise',
    priority: 'P1',
    caseCount: 1,
    covered: true,
    evidence: '选择第二张时…给出明确原因',
  },
  {
    id: 'p-05',
    code: 'TP-05',
    criterionCode: 'AC-03',
    title: '三件商品均摊产生 0.01 元余数',
    dimension: '边界',
    rule: 'boundary-value',
    priority: 'P1',
    caseCount: 1,
    covered: true,
    evidence: '多出的 1 分应落在商品行最后一项',
  },
  {
    id: 'p-06',
    code: 'TP-06',
    criterionCode: 'AC-03',
    title: '优惠金额为负数与超商品金额',
    dimension: '反向',
    rule: 'invalid-partition',
    priority: 'P1',
    caseCount: 1,
    covered: true,
    evidence: '优惠金额按分结算',
  },
  {
    id: 'p-07',
    code: 'TP-07',
    criterionCode: 'AC-04',
    title: '支付前一刻券刚好过期',
    dimension: '边界',
    rule: 'state-transition',
    priority: 'P1',
    caseCount: 1,
    covered: false,
    evidence: '支付时重新校验',
  },
  {
    id: 'p-08',
    code: 'TP-08',
    criterionCode: 'AC-05',
    title: '取消后退回未使用券并保留使用记录',
    dimension: '正向',
    rule: 'scenario-path',
    priority: 'P0',
    caseCount: 1,
    covered: true,
    evidence: '订单取消或整单退款后…退回账户',
    irreversible: true,
  },
]
const INITIAL_CASES: TestCase[] = [
  {
    id: 'tc-001',
    code: 'TC-CPN-001',
    pointCode: 'TP-01',
    criterionCode: 'AC-01',
    title: '商品金额达到满 100 减 20 门槛',
    priority: 'P0',
    dimension: '边界',
    preconditions: ['用户已登录且账户内有「满 100 减 20」券', '购物车含 1 件商品，金额为 100.00 元'],
    steps: [
      { id: 's-1', action: '进入购物车结算页', expected: '展示商品小计 100.00 元' },
      { id: 's-2', action: '选择「满 100 减 20」券', expected: '优惠金额显示 20.00 元，应付金额为 80.00 元' },
    ],
    expected: '订单提交成功后，订单快照保留优惠券、优惠金额与应付金额。',
    result: 'passed',
    actual: '优惠金额 20.00 元，应付金额 80.00 元，订单快照字段完整。',
    owner: '王测试',
    updatedAt: '今天 14:32',
    automated: true,
  },
  {
    id: 'tc-002',
    code: 'TC-CPN-002',
    pointCode: 'TP-01',
    criterionCode: 'AC-01',
    title: '商品金额低于满减门槛 0.01 元',
    priority: 'P0',
    dimension: '边界',
    preconditions: ['账户内有「满 100 减 20」券', '购物车商品金额为 99.99 元'],
    steps: [
      { id: 's-1', action: '进入购物车结算页', expected: '券列表中的「满 100 减 20」不可选' },
      { id: 's-2', action: '尝试通过键盘选择该券', expected: '焦点不进入券项，并提示「还差 0.01 元可用」' },
    ],
    expected: '不允许使用未达门槛的券，且提示中的差额与实际差额一致。',
    result: 'failed',
    actual: '券项仍可点击；提交订单后后端返回 422，前端未阻止用户操作。',
    note: 'staging · Chrome 120 · 复现 2/2',
    owner: '王测试',
    updatedAt: '今天 14:18',
    automated: false,
  },
  {
    id: 'tc-003',
    code: 'TC-CPN-003',
    pointCode: 'TP-01',
    criterionCode: 'AC-01',
    title: '商品金额高于门槛且包含运费',
    priority: 'P1',
    dimension: '正向',
    preconditions: ['商品金额 128.00 元，运费 12.00 元'],
    steps: [{ id: 's-1', action: '选择满 100 减 20 券并提交', expected: '门槛按商品金额判断，运费不计入' }],
    expected: '优惠金额 20.00 元，运费照常收取。',
    result: 'not_run',
    owner: '赵测试',
    updatedAt: '昨天 18:12',
    automated: true,
  },
  {
    id: 'tc-004',
    code: 'TC-CPN-004',
    pointCode: 'TP-03',
    criterionCode: 'AC-02',
    title: '连续选择两张互斥券',
    priority: 'P0',
    dimension: '反向',
    preconditions: ['账户内有 A、B 两张同组互斥券', '订单金额同时满足两张券'],
    steps: [
      { id: 's-1', action: '先选择 A 券', expected: 'A 券选中，优惠金额正确' },
      { id: 's-2', action: '再点击 B 券', expected: 'B 券不选中，并提示与 A 券互斥' },
    ],
    expected: 'A 券保持选中，B 券不可选；订单优惠金额不重复计算。',
    result: 'passed',
    actual: 'A 券保持选中，B 券出现互斥提示。',
    owner: '王测试',
    updatedAt: '今天 13:50',
    automated: true,
  },
  {
    id: 'tc-005',
    code: 'TC-CPN-005',
    pointCode: 'TP-05',
    criterionCode: 'AC-03',
    title: '三件商品均摊 20 元优惠',
    priority: 'P1',
    dimension: '边界',
    preconditions: ['购物车含 3 件商品', '使用 20.00 元无门槛券'],
    steps: [{ id: 's-1', action: '进入结算页查看商品行优惠', expected: '前两行各优惠 6.66 元，最后一行优惠 6.68 元' }],
    expected: '各行优惠合计必须为 20.00 元，差额 1 分落在最后一项。',
    result: 'blocked',
    actual: 'staging 的优惠计算服务返回 503，无法观察页面结果。',
    note: '环境问题，已通知支付服务值班。',
    owner: '赵测试',
    updatedAt: '今天 12:40',
    automated: false,
  },
  {
    id: 'tc-006',
    code: 'TC-CPN-006',
    pointCode: 'TP-07',
    criterionCode: 'AC-04',
    title: '提交订单前券刚好过期',
    priority: 'P1',
    dimension: '边界',
    preconditions: ['券将在 10 秒后到期', '订单已进入确认页'],
    steps: [
      { id: 's-1', action: '等待券过期后点击提交订单', expected: '支付前重新校验券状态' },
      { id: 's-2', action: '观察页面提示', expected: '提示券已过期，并刷新应付金额' },
    ],
    expected: '过期券不能进入支付；用户确认后订单按无券金额创建。',
    result: 'not_run',
    owner: '王测试',
    updatedAt: '昨天 16:22',
    automated: true,
  },
  {
    id: 'tc-007',
    code: 'TC-CPN-007',
    pointCode: 'TP-08',
    criterionCode: 'AC-05',
    title: '取消待支付订单后券退回',
    priority: 'P0',
    dimension: '正向',
    preconditions: ['订单使用一张未核销券', '订单状态为待支付'],
    steps: [
      { id: 's-1', action: '取消订单', expected: '订单状态变为已取消' },
      { id: 's-2', action: '打开我的优惠券', expected: '券恢复为可用，使用记录标注订单号' },
    ],
    expected: '券退回账户且不重复发放，订单与券使用记录双向可追溯。',
    result: 'not_run',
    owner: '赵测试',
    updatedAt: '昨天 15:08',
    automated: true,
  },
  {
    id: 'tc-008',
    code: 'TC-CPN-008',
    pointCode: 'TP-08',
    criterionCode: 'AC-05',
    title: '整单退款后部分使用券作废',
    priority: 'P0',
    dimension: '反向',
    preconditions: ['订单已支付并部分使用组合券', '触发整单退款'],
    steps: [{ id: 's-1', action: '完成整单退款', expected: '未使用券退回；已使用券作废且原因可见' }],
    expected: '退款后券状态符合业务规则，资金、券与订单状态一致。',
    result: 'not_run',
    owner: '王测试',
    updatedAt: '昨天 15:20',
    automated: true,
    note: '涉及退款，执行前需要人工确认。',
  },
]

const SECTION_META: Record<Exclude<StudioSection, 'workbench'>, { title: string; eyebrow: string; hint: string }> = {
  execution: {
    title: '执行看板',
    eyebrow: 'FUNCTION STUDIO / RUNS',
    hint: '把用例执行、人工回填与回归范围放在同一张看板上；未执行不会被算作通过。',
  },
  exploration: {
    title: '探索式测试',
    eyebrow: 'FUNCTION STUDIO / CHARTERS',
    hint: '用章程约束探索范围，把观察、疑问和缺陷候选留在同一条证据链上。',
  },
  defects: {
    title: '缺陷草稿',
    eyebrow: 'FUNCTION STUDIO / DEFECTS',
    hint: '失败先归因，只有产品问题才开单；草稿包含复现步骤、期望与实际。',
  },
  library: {
    title: '用例库',
    eyebrow: 'FUNCTION STUDIO / LIBRARY',
    hint: '按项目与模块沉淀可复用用例，支持基线、版本与回归集挑选。',
  },
  reports: {
    title: '测试报告',
    eyebrow: 'FUNCTION STUDIO / REPORTS',
    hint: '一次执行保留需求、测试点、用例、证据与缺陷草稿之间的引用。',
  },
}

const INITIAL_ASSETS: Record<Exclude<StudioSection, 'workbench'>, AssetItem[]> = {
  execution: [
    { id: 'run-1', title: '结算改版 P0 冒烟', meta: '18 条用例 · staging', status: '进行中', tone: 'warn', detail: '12 通过 · 1 失败 · 5 未执行', owner: '王测试' },
    { id: 'run-2', title: '订单取消回归集', meta: '26 条用例 · staging', status: '待评审', tone: 'neutral', detail: '影响面：库存、优惠券、支付状态', owner: '赵测试' },
    { id: 'run-3', title: '支付幂等回归 #238', meta: '31 条用例 · staging', status: '通过 94%', tone: 'good', detail: '2 条 blocked，均因依赖服务抖动', owner: '周测试' },
    { id: 'run-4', title: '角色权限矩阵', meta: '22 条用例 · dev', status: '未开始', tone: 'neutral', detail: '等待组织权限服务发布 v1.2', owner: '高测试' },
  ],
  exploration: [
    { id: 'exp-1', title: '券过期边界探索', meta: '章程 EXP-18 · 45 分钟', status: '进行中', tone: 'warn', detail: '观察 6 条 · 疑问 2 条 · 缺陷候选 1 条', owner: '王测试' },
    { id: 'exp-2', title: '重复提交与并发领券', meta: '章程 EXP-17 · 60 分钟', status: '待复盘', tone: 'neutral', detail: '发现：提交按钮缺少幂等键展示', owner: '赵测试' },
    { id: 'exp-3', title: '退款后金额一致性', meta: '章程 EXP-16 · 90 分钟', status: '已完成', tone: 'good', detail: '沉淀 4 条回归用例，未发现产品缺陷', owner: '周测试' },
    { id: 'exp-4', title: '弱网下的优惠计算', meta: '章程 EXP-15 · 30 分钟', status: '证据不足', tone: 'bad', detail: '需要支付服务日志才能归因', owner: '王测试' },
  ],
  defects: [
    { id: 'def-1', title: '未达门槛券仍可点击', meta: 'TC-CPN-002 · 严重级 Major', status: '草稿', tone: 'warn', detail: '归因：产品实现与 AC-01 不符', owner: '王测试' },
    { id: 'def-2', title: '提交按钮重复点击创建两单', meta: 'EXP-17 · 严重级 Critical', status: '待补证据', tone: 'bad', detail: '缺少 request id，暂不开单', owner: '赵测试' },
    { id: 'def-3', title: '券退回提示未说明有效期', meta: 'TC-CPN-007 · 严重级 Minor', status: '待评审', tone: 'neutral', detail: '文案问题，建议进入文案缺陷队列', owner: '周测试' },
    { id: 'def-4', title: 'staging 优惠服务 503', meta: 'TC-CPN-005 · 环境问题', status: '不生成缺陷', tone: 'good', detail: 'blocked 不等于产品缺陷', owner: '赵测试' },
  ],
  library: [
    { id: 'lib-1', title: '结算主链路基线', meta: '42 条用例 · v3.4', status: '已发布', tone: 'good', detail: 'P0 16 条 · P1 18 条 · P2 8 条', owner: '测试架构组' },
    { id: 'lib-2', title: '优惠券边界集', meta: '18 条用例 · v1.7', status: '评审中', tone: 'warn', detail: '新增券过期边界 2 条，待产品确认', owner: '王测试' },
    { id: 'lib-3', title: '取消与退款回归', meta: '31 条用例 · v2.3', status: '已发布', tone: 'good', detail: '可按订单状态挑选子集', owner: '赵测试' },
    { id: 'lib-4', title: '企业权限矩阵', meta: '22 条用例 · v1.2', status: '草稿', tone: 'neutral', detail: '等待权限模型最终版', owner: '高测试' },
  ],
  reports: [
    { id: 'rep-1', title: '结算改版测试报告', meta: '2026-12-21 · 42 条', status: '待签发', tone: 'warn', detail: '覆盖率 86% · 2 条澄清问题待关闭', owner: '王测试' },
    { id: 'rep-2', title: '支付回查回归 #238', meta: '2026-12-20 · 31 条', status: '已签发', tone: 'good', detail: '通过率 94% · 1 条产品缺陷已建单', owner: '周测试' },
    { id: 'rep-3', title: '订单取消回归 #117', meta: '2026-12-18 · 26 条', status: '已归档', tone: 'good', detail: '基线 v2.3 · 证据 46 项', owner: '赵测试' },
    { id: 'rep-4', title: '权限矩阵差异报告', meta: '2026-12-16 · 22 条', status: '需补证据', tone: 'bad', detail: '缺少 3 条角色组合的实际结果', owner: '高测试' },
  ],
}
const RESULT_LABEL: Record<ResultStatus, string> = {
  not_run: '未执行',
  passed: '通过',
  failed: '失败',
  blocked: '阻塞',
}

function toneClass(tone: AssetItem['tone']) {
  return `qfs-tone-${tone}`
}

function statusClass(status: ResultStatus) {
  return `qfs-result qfs-result-${status}`
}

export interface FunctionalStudioProps {
  onExit?: () => void
  embedded?: boolean
  headerContext?: ReactNode
  headerControls?: ReactNode
}

/**
 * 功能测试工作台：把「验收标准 → 测试点 → 用例 → 执行证据 → 缺陷草稿」
 * 串成一条可审计证据链。与 API Studio 同规模，但中心对象是给人执行的用例，
 * 因此不会伪造执行结果，也不会把 blocked 自动升级为缺陷。
 */
export function FunctionalStudio({ onExit, embedded = false, headerContext, headerControls }: FunctionalStudioProps) {
  const [section, setSection] = useState<StudioSection>('workbench')
  const [mainTab, setMainTab] = useState<MainTab>('cases')
  const [activeReqId, setActiveReqId] = useState('req-coupon')
  const [activeCaseId, setActiveCaseId] = useState('tc-002')
  const [cases, setCases] = useState<TestCase[]>(INITIAL_CASES)
  const [search, setSearch] = useState('')
  const [caseFilter, setCaseFilter] = useState<'all' | ResultStatus | Priority>('all')
  const [inspectorOpen, setInspectorOpen] = useState(true)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiInput, setAiInput] = useState('')
  const [aiThinking, setAiThinking] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [modal, setModal] = useState<ModalState>({ kind: 'none' })
  const [aiMessages, setAiMessages] = useState<AiMessage[]>([
    {
      id: 'ai-hello',
      role: 'assistant',
      text: '我已读入 PRD、验收标准与最近一轮执行证据。可以帮你找覆盖缺口、设计边界值用例，或解释失败原因。',
      actions: [
        { id: 'ai-gap', label: '找覆盖缺口' },
        { id: 'ai-boundary', label: '生成边界值用例' },
        { id: 'ai-attribute', label: '解释 TC-CPN-002 失败' },
      ],
    },
  ])

  const activeReq = REQUIREMENTS.find((item) => item.id === activeReqId) ?? REQUIREMENTS[0]
  const activeCase = cases.find((item) => item.id === activeCaseId) ?? cases[0]

  const filteredCases = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return cases.filter((item) => {
      const hitSearch =
        !keyword ||
        [item.code, item.title, item.pointCode, item.criterionCode, item.owner]
          .join(' ')
          .toLowerCase()
          .includes(keyword)
      const hitFilter =
        caseFilter === 'all' ||
        (caseFilter === 'P0' || caseFilter === 'P1' || caseFilter === 'P2'
          ? item.priority === caseFilter
          : item.result === caseFilter)
      return hitSearch && hitFilter
    })
  }, [cases, caseFilter, search])

  const resultCount = useMemo(() => {
    const next = { passed: 0, failed: 0, blocked: 0, not_run: 0 }
    cases.forEach((item) => {
      next[item.result] += 1
    })
    return next
  }, [cases])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 2400)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setModal({ kind: 'command' })
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        setToast('当前版本已保存')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const patchCase = (caseId: string, patch: Partial<TestCase>) => {
    setCases((prev) => prev.map((item) => (item.id === caseId ? { ...item, ...patch, dirty: true } : item)))
  }

  const runAi = (prompt: string) => {
    const text = prompt.trim()
    if (!text || aiThinking) return
    setAiMessages((prev) => [...prev, { id: `ai-user-${Date.now()}`, role: 'user', text }])
    setAiInput('')
    setAiThinking(true)
    window.setTimeout(() => {
      const lower = text.toLowerCase()
      let answer = '我建议先把当前缺口补齐，再扩大回归范围。信息不足的地方会保持为澄清问题，不会补写不存在的结果。'
      let actions: AiAction[] = [
        { id: 'ai-gap', label: '看覆盖缺口' },
        { id: 'ai-case', label: '生成候选用例' },
      ]
      if (lower.includes('失败') || text.includes('TC-CPN-002')) {
        answer = 'TC-CPN-002 的证据更像产品实现问题：AC-01 明确要求门槛外不可使用，但页面仍允许点击，且提交后才由后端 422 拦截。建议按 Major 生成缺陷草稿，把“前端未阻止 + 后端最终拒绝”写入复现证据。'
        actions = [
          { id: 'ai-defect', label: '生成缺陷草稿' },
          { id: 'ai-evidence', label: '补全证据' },
        ]
      } else if (text.includes('边界') || lower.includes('boundary')) {
        answer = '优先补三条边界：门槛 -0.01 / 门槛 / 门槛 +0.01；均摊 20.00 元给 3 件商品时的最后一分；券在支付前一刻过期。第三条目前没有可执行用例，应先向产品确认过期时间的判定口径。'
        actions = [
          { id: 'ai-case', label: '插入 3 条候选用例' },
          { id: 'ai-question', label: '生成澄清问题' },
        ]
      } else if (text.includes('缺口') || text.includes('覆盖')) {
        answer = '当前需求覆盖率 86%。主要缺口在 AC-04：支付前重校验的时机没有形成可执行用例；另外 AC-05 涉及退款，执行前仍需要一次性人工确认。'
        actions = [
          { id: 'ai-question', label: '生成澄清问题' },
          { id: 'ai-regression', label: '推荐回归范围' },
        ]
      }
      setAiMessages((prev) => [...prev, { id: `ai-assistant-${Date.now()}`, role: 'assistant', text: answer, actions }])
      setAiThinking(false)
    }, 850)
  }

  const handleAiAction = (id: string) => {
    const map: Record<string, string> = {
      'ai-gap': '找覆盖缺口',
      'ai-boundary': '生成边界值用例',
      'ai-attribute': '解释 TC-CPN-002 失败',
      'ai-case': '生成候选用例',
      'ai-evidence': '补全证据',
      'ai-defect': '生成缺陷草稿',
      'ai-question': '生成澄清问题',
      'ai-regression': '推荐回归范围',
    }
    if (id === 'ai-defect') {
      setModal({ kind: 'defect', caseId: activeCaseId })
      setAiOpen(false)
      return
    }
    runAi(map[id] ?? '继续分析')
  }

  const generatePoints = () => {
    setGenerating(true)
    setModal({ kind: 'none' })
    setToast('正在按确定性规则生成测试点…')
    window.setTimeout(() => {
      setGenerating(false)
      setMainTab('points')
      setToast('已生成 8 个测试点，规则与来源已记录')
    }, 850)
  }

  const saveResult = (caseId: string, result: ResultStatus, actual: string, note: string) => {
    patchCase(caseId, { result, actual, note })
    setModal({ kind: 'none' })
    setToast(`已回填执行结果：${RESULT_LABEL[result]}`)
    if (result === 'failed') {
      window.setTimeout(() => setModal({ kind: 'defect', caseId }), 120)
    }
  }

  const openResultModal = (caseId: string) => setModal({ kind: 'result', caseId })

  const renderTopbar = () => (
    <header className={embedded ? 'qfs-topbar qfs-topbar-merged' : 'qfs-topbar'}>
      <div className="qfs-brand">
        <span className="qfs-brand-mark">QF</span>
        <span className="qfs-brand-name">Function Studio</span>
        <span className="qfs-brand-workspace">QDesk 默认空间</span>
      </div>
      {headerContext && <div className="qfs-merged-context">{headerContext}</div>}
      <nav className="qfs-topnav" aria-label="功能测试分区">
        {[
          ['workbench', '◈', '工作台'],
          ['execution', '◷', '执行'],
          ['exploration', '✦', '探索'],
          ['defects', '!', '缺陷'],
          ['library', '▦', '用例库'],
          ['reports', '▤', '报告'],
        ].map(([id, icon, label]) => (
          <button
            key={id}
            type="button"
            className={section === id ? 'qfs-topnav-item is-active' : 'qfs-topnav-item'}
            onClick={() => setSection(id as StudioSection)}
          >
            <span className="qfs-nav-icon">{icon}</span>
            {label}
          </button>
        ))}
      </nav>
      <div className="qfs-top-actions">
        <span className="qfs-agent-state"><i />证据链在线</span>
        <button type="button" className="qfs-top-icon" onClick={() => setModal({ kind: 'command' })} aria-label="打开命令面板">⌘K</button>
        <button type="button" className="qfs-ai-trigger" onClick={() => setAiOpen(true)}>✦ AI 助手</button>
        {headerControls && <div className="qfs-merged-controls">{headerControls}</div>}
        {onExit && <button type="button" className="qfs-exit-btn" onClick={onExit}>退出</button>}
      </div>
    </header>
  )

  const renderSidebar = () => (
    <aside className="qfs-sidebar">
      <div className="qfs-side-head">
        <span>需求范围</span>
        <button type="button" className="qfs-mini-btn" onClick={() => setToast('已创建空白需求草稿')}>＋ 新建</button>
      </div>
      <div className="qfs-project-picker">
        <span>项目</span>
        <strong>电商核心链路</strong>
        <em>本迭代 · 2026-W51</em>
      </div>
      <div className="qfs-search">
        <span>⌕</span>
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索需求、用例、负责人" aria-label="搜索需求或用例" />
      </div>
      <div className="qfs-side-scroll">
        <div className="qfs-side-label">模块</div>
        {['结算与支付', '订单履约', '账户与权限'].map((module) => (
          <div className="qfs-module-group" key={module}>
            <div className="qfs-module-name"><span>▾</span>{module}<em>{REQUIREMENTS.filter((item) => item.module === module).length}</em></div>
            {REQUIREMENTS.filter((item) => item.module === module).map((item) => (
              <button
                key={item.id}
                type="button"
                className={item.id === activeReqId ? 'qfs-req-item is-active' : 'qfs-req-item'}
                onClick={() => setActiveReqId(item.id)}
              >
                <span className="qfs-req-code">{item.code}</span>
                <span className="qfs-req-title">{item.title}</span>
                <span className="qfs-req-progress">{item.coverage}%</span>
              </button>
            ))}
          </div>
        ))}
        <div className="qfs-side-label">我的视图</div>
        <button type="button" className="qfs-view-item" onClick={() => setCaseFilter('failed')}><span className="qfs-view-dot qfs-tone-bad" />待归因失败 <em>{resultCount.failed}</em></button>
        <button type="button" className="qfs-view-item" onClick={() => setCaseFilter('P0')}><span className="qfs-view-dot qfs-tone-warn" />P0 必测集 <em>{cases.filter((item) => item.priority === 'P0').length}</em></button>
        <button type="button" className="qfs-view-item" onClick={() => setToast('已切换到「本周评审」视图')}><span className="qfs-view-dot qfs-tone-good" />本周评审 <em>4</em></button>
      </div>
      <div className="qfs-side-foot">
        <span>版本基线</span>
        <strong>结算改版 / v1.8</strong>
        <button type="button" onClick={() => setToast('已打开版本差异')}>查看差异</button>
      </div>
    </aside>
  )

  const renderEvidenceSpine = () => (
    <div className="qfs-evidence-spine" aria-label="需求到缺陷的证据链">
      <div className="qfs-spine-head">
        <div>
          <span className="qfs-eyebrow">EVIDENCE CHAIN / 当前需求</span>
          <strong>{activeReq.code} · {activeReq.title}</strong>
        </div>
        <div className="qfs-spine-meta">
          <span>覆盖率 <strong>{activeReq.coverage}%</strong></span>
          <span>最近更新 {activeReq.updatedAt}</span>
          <button type="button" onClick={() => setToast('证据链导出已开始')}>导出证据链</button>
        </div>
      </div>
      <div className="qfs-spine-track">
        {[
          { code: '01', label: '验收标准', value: `${activeReq.criteria} 条`, tone: 'good', note: '来源已锁定' },
          { code: '02', label: '测试点', value: `${activeReq.points} 个`, tone: 'good', note: '规则可追溯' },
          { code: '03', label: '执行用例', value: `${activeReq.cases} 条`, tone: 'warn', note: '2 条待回填' },
          { code: '04', label: '执行证据', value: '36 项', tone: 'good', note: '截图 / 日志已关联' },
          { code: '05', label: '缺陷草稿', value: '1 条', tone: 'warn', note: '失败先归因' },
        ].map((node, index) => (
          <div className={`qfs-spine-node ${node.tone === 'good' ? 'is-good' : 'is-warn'}`} key={node.code}>
            <div className="qfs-spine-code">{node.code}</div>
            <div className="qfs-spine-line">{index < 4 ? <i /> : null}</div>
            <div className="qfs-spine-body">
              <span>{node.label}</span>
              <strong>{node.value}</strong>
              <small>{node.note}</small>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
  const renderCaseTable = () => (
    <div className="qfs-case-panel">
      <div className="qfs-panel-head">
        <div>
          <span className="qfs-eyebrow">CASE MATRIX / 可执行清单</span>
          <strong>用例矩阵</strong>
          <small>点击任意行编辑前置条件、步骤与预期；执行结果只接受人工或执行器回填。</small>
        </div>
        <div className="qfs-panel-actions">
          <button type="button" onClick={() => setModal({ kind: 'generate' })} disabled={generating}>{generating ? '生成中…' : '生成测试点'}</button>
          <button type="button" onClick={() => setToast('用例已保存为草稿')}>保存草稿</button>
        </div>
      </div>
      <div className="qfs-case-toolbar">
        <div className="qfs-filter-group" role="tablist" aria-label="用例筛选">
          {[
            ['all', '全部', cases.length],
            ['P0', 'P0', cases.filter((item) => item.priority === 'P0').length],
            ['P1', 'P1', cases.filter((item) => item.priority === 'P1').length],
            ['failed', '失败', resultCount.failed],
            ['not_run', '未执行', resultCount.not_run],
          ].map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className={caseFilter === id ? 'qfs-filter-chip is-active' : 'qfs-filter-chip'}
              onClick={() => setCaseFilter(id as typeof caseFilter)}
            >
              {label}<em>{count}</em>
            </button>
          ))}
        </div>
        <div className="qfs-case-summary">
          <span className="qfs-result qfs-result-passed">通过 {resultCount.passed}</span>
          <span className="qfs-result qfs-result-failed">失败 {resultCount.failed}</span>
          <span className="qfs-result qfs-result-blocked">阻塞 {resultCount.blocked}</span>
        </div>
      </div>
      <div className="qfs-table-wrap">
        <table className="qfs-table">
          <thead>
            <tr>
              <th>用例</th>
              <th>测试点 / 标准</th>
              <th>维度</th>
              <th>优先级</th>
              <th>负责人</th>
              <th>结果</th>
              <th>更新</th>
            </tr>
          </thead>
          <tbody>
            {filteredCases.map((item) => (
              <tr
                key={item.id}
                className={item.id === activeCase.id ? 'is-active' : ''}
                onClick={() => setActiveCaseId(item.id)}
              >
                <td>
                  <div className="qfs-case-title">
                    <span className="qfs-case-code">{item.code}</span>
                    <strong>{item.title}</strong>
                    {item.dirty && <i>未保存</i>}
                  </div>
                </td>
                <td><span className="qfs-link-code">{item.pointCode}</span><small>{item.criterionCode}</small></td>
                <td><span className="qfs-dimension">{item.dimension}</span></td>
                <td><span className={`qfs-priority qfs-priority-${item.priority}`}>{item.priority}</span></td>
                <td>{item.owner}</td>
                <td><span className={statusClass(item.result)}>{RESULT_LABEL[item.result]}</span></td>
                <td><small>{item.updatedAt}</small></td>
              </tr>
            ))}
            {filteredCases.length === 0 && (
              <tr><td colSpan={7}><div className="qfs-table-empty">没有匹配的用例。换一个筛选条件，或点击「生成测试点」补齐覆盖。</div></td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )

  const renderCaseDetail = () => {
    const item = activeCase
    return (
      <div className="qfs-case-detail">
        <div className="qfs-detail-head">
          <div>
            <span className="qfs-eyebrow">CASE DETAIL / {item.code}</span>
            <strong>{item.title}</strong>
            <small>来源 {item.criterionCode} · {item.pointCode} · {item.dimension} · {item.owner}</small>
          </div>
          <div className="qfs-detail-actions">
            <button type="button" onClick={() => openResultModal(item.id)}>回填结果</button>
            <button type="button" onClick={() => setModal({ kind: 'defect', caseId: item.id })}>创建缺陷草稿</button>
          </div>
        </div>
        <div className="qfs-detail-body">
          <div className="qfs-detail-column">
            <div className="qfs-field-label">前置条件</div>
            <ol className="qfs-condition-list">{item.preconditions.map((line) => <li key={line}>{line}</li>)}</ol>
            <div className="qfs-field-label">执行步骤</div>
            <ol className="qfs-step-list">
              {item.steps.map((step) => (
                <li key={step.id}>
                  <span>{step.action}</span>
                  <small>期望：{step.expected}</small>
                </li>
              ))}
            </ol>
          </div>
          <div className="qfs-detail-column">
            <div className="qfs-field-label">预期结果</div>
            <div className="qfs-expected-box">{item.expected}</div>
            <div className="qfs-field-label">最近一次回填</div>
            <div className={item.result === 'failed' ? 'qfs-result-box is-failed' : item.result === 'blocked' ? 'qfs-result-box is-blocked' : 'qfs-result-box'}>
              <div className="qfs-result-box-head">
                <span className={statusClass(item.result)}>{RESULT_LABEL[item.result]}</span>
                <small>{item.updatedAt} · {item.owner}</small>
              </div>
              <p>{item.actual ?? '尚未回填实际结果；当前状态只能是「未执行」。'}</p>
              {item.note && <small>备注：{item.note}</small>}
            </div>
          </div>
        </div>
      </div>
    )
  }

  const renderCoverageMatrix = () => (
    <div className="qfs-matrix-panel">
      <div className="qfs-panel-head">
        <div>
          <span className="qfs-eyebrow">TRACEABILITY / 覆盖矩阵</span>
          <strong>验收标准 → 测试点 → 用例</strong>
          <small>每条测试点都保留生成规则，评审时可以看到它从哪里来。</small>
        </div>
        <button type="button" onClick={() => setToast('矩阵已导出为 CSV')}>导出矩阵</button>
      </div>
      <div className="qfs-matrix-wrap">
        <table className="qfs-matrix-table">
          <thead>
            <tr><th>验收标准</th><th>测试点</th><th>规则</th><th>维度</th><th>用例</th><th>覆盖</th></tr>
          </thead>
          <tbody>
            {POINTS.map((point) => (
              <tr key={point.id}>
                <td><span className="qfs-link-code">{point.criterionCode}</span></td>
                <td><strong>{point.code}</strong><small>{point.title}</small></td>
                <td><code>{point.rule}</code></td>
                <td><span className="qfs-dimension">{point.dimension}</span></td>
                <td>{point.caseCount}</td>
                <td><span className={point.covered ? 'qfs-covered is-covered' : 'qfs-covered'}>{point.covered ? '已覆盖' : '待补'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )

  const renderCriteria = () => (
    <div className="qfs-criteria-panel">
      <div className="qfs-panel-head">
        <div>
          <span className="qfs-eyebrow">ACCEPTANCE / 验收标准</span>
          <strong>从需求原文提取的验收标准</strong>
          <small>信息不足时先提问，不把假设写成用例。</small>
        </div>
        <button type="button" onClick={() => setToast('已复制验收标准清单')}>复制清单</button>
      </div>
      <div className="qfs-criteria-list">
        {CRITERIA.map((item) => (
          <article key={item.id} className={item.covered ? 'qfs-criterion-card is-covered' : 'qfs-criterion-card'}>
            <div className="qfs-criterion-top">
              <span className="qfs-link-code">{item.code}</span>
              <span className={`qfs-priority qfs-priority-${item.priority}`}>{item.priority}</span>
              <span className={item.covered ? 'qfs-covered is-covered' : 'qfs-covered'}>{item.covered ? '已覆盖' : '待补用例'}</span>
            </div>
            <strong>{item.title}</strong>
            <p>{item.text}</p>
            <div className="qfs-criterion-foot">
              <span>{item.pointCount} 个测试点</span>
              <span>{item.caseCount} 条用例</span>
              {item.irreversible && <em>涉及不可逆动作</em>}
            </div>
          </article>
        ))}
      </div>
    </div>
  )

  const renderSource = () => (
    <div className="qfs-source-panel">
      <div className="qfs-panel-head">
        <div>
          <span className="qfs-eyebrow">SOURCE / 需求原文</span>
          <strong>{activeReq.source}</strong>
          <small>只读快照；新增澄清问题不会改写原始需求。</small>
        </div>
        <div className="qfs-panel-actions"><button type="button" onClick={() => setToast('已复制需求链接')}>复制链接</button></div>
      </div>
      <div className="qfs-source-layout">
        <div className="qfs-source-doc">
          <div className="qfs-doc-title">{activeReq.code} · {activeReq.title}</div>
          <p>本需求调整结算页优惠计算与展示方式，重点保证用户能理解优惠来源、系统能稳定复算金额。</p>
          <h3>业务目标</h3>
          <p>降低优惠金额误解导致的客服咨询，确保下单、取消、退款三个状态下的金额可解释、可追溯。</p>
          <h3>验收标准</h3>
          {CRITERIA.map((item) => <p key={item.id} className="qfs-doc-criterion"><strong>{item.code}</strong> {item.text}</p>)}
          <h3>开放问题</h3>
          <p className="qfs-doc-question">Q-03 券过期时间按服务端时间还是用户本地时间判定？</p>
        </div>
        <aside className="qfs-source-aside">
          <div className="qfs-inspector-card">
            <div className="qfs-card-label">需求质量</div>
            <div className="qfs-quality-row"><span>验收标准可测性</span><strong data-tone="good">良好</strong></div>
            <div className="qfs-quality-row"><span>开放问题</span><strong data-tone="warn">2 个</strong></div>
            <div className="qfs-quality-row"><span>来源版本</span><strong>v1.8</strong></div>
          </div>
          <div className="qfs-callout">
            <strong>不编造用例</strong>
            <p>没有澄清的口径会进入问题清单，不会被当成确定需求生成执行步骤。</p>
          </div>
        </aside>
      </div>
    </div>
  )

  const renderRun = () => (
    <div className="qfs-run-panel">
      <div className="qfs-panel-head">
        <div>
          <span className="qfs-eyebrow">RUN / 执行报告</span>
          <strong>结算改版 P0 冒烟 · 2026-12-21</strong>
          <small>执行者是人；这里记录回填、证据与归因，不代替执行者下结论。</small>
        </div>
        <button type="button" onClick={() => setToast('报告已导出')}>导出报告</button>
      </div>
      <div className="qfs-run-metrics">
        <div><span>用例总数</span><strong>18</strong><small>P0 8 · P1 7 · P2 3</small></div>
        <div><span>已执行</span><strong>13</strong><small>回填率 72%</small></div>
        <div><span>通过</span><strong className="qfs-number-good">11</strong><small>通过率 84.6%</small></div>
        <div><span>失败 / 阻塞</span><strong className="qfs-number-bad">2 / 1</strong><small>失败已归因</small></div>
      </div>
      <div className="qfs-run-timeline">
        {[
          ['14:32', 'TC-CPN-001', '通过', '订单快照与金额一致', 'good'],
          ['14:18', 'TC-CPN-002', '失败', '前端未阻止未达门槛券，已生成缺陷草稿', 'bad'],
          ['12:40', 'TC-CPN-005', '阻塞', 'staging 优惠计算服务 503，不生成缺陷', 'warn'],
          ['11:56', 'TC-CPN-004', '通过', '互斥券保持当前选择，提示可理解', 'good'],
        ].map(([time, code, result, detail, tone]) => (
          <div className="qfs-run-row" key={code}>
            <time>{time}</time>
            <strong>{code}</strong>
            <span className={`qfs-run-result ${toneClass(tone as AssetItem['tone'])}`}>{result}</span>
            <p>{detail}</p>
          </div>
        ))}
      </div>
    </div>
  )
  const renderMainWorkspace = () => (
    <>
      <div className="qfs-context-bar">
        <div className="qfs-breadcrumb">
          <span>电商核心链路</span><i>/</i><span>{activeReq.module}</span><i>/</i><strong>{activeReq.code}</strong>
        </div>
        <div className="qfs-context-actions">
          <span className="qfs-version-chip">{activeReq.version}</span>
          <button type="button" onClick={() => setToast('已打开评审意见')}>评审 3</button>
          <button type="button" onClick={() => setToast('已保存当前版本')}>保存版本</button>
          <button type="button" className="qfs-icon-only" onClick={() => setInspectorOpen((value) => !value)} aria-label="切换检查器">{inspectorOpen ? '⟩' : '⟨'}</button>
        </div>
      </div>
      {renderEvidenceSpine()}
      <div className="qfs-main-tabs" role="tablist" aria-label="需求工作区">
        {[
          ['cases', '用例清单'],
          ['criteria', '验收标准'],
          ['points', '测试点矩阵'],
          ['source', '需求原文'],
          ['run', '执行报告'],
        ].map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mainTab === id}
            className={mainTab === id ? 'qfs-main-tab is-active' : 'qfs-main-tab'}
            onClick={() => setMainTab(id as MainTab)}
          >
            {label}
            {id === 'cases' && <em>{cases.length}</em>}
            {id === 'criteria' && <em>{CRITERIA.length}</em>}
          </button>
        ))}
      </div>
      <div className="qfs-workspace-scroll">
        {mainTab === 'cases' && (
          <div className="qfs-case-layout">
            {renderCaseTable()}
            {renderCaseDetail()}
            {renderCoverageMatrix()}
          </div>
        )}
        {mainTab === 'criteria' && renderCriteria()}
        {mainTab === 'points' && renderCoverageMatrix()}
        {mainTab === 'source' && renderSource()}
        {mainTab === 'run' && renderRun()}
      </div>
    </>
  )

  const renderInspector = () => (
    <aside className={inspectorOpen ? 'qfs-inspector' : 'qfs-inspector is-closed'}>
      <div className="qfs-inspector-head">
        <div>
          <span className="qfs-live-pill">● 实时</span>
          <strong>需求检查器</strong>
          <small>{activeReq.code} · {activeReq.version}</small>
        </div>
        <button type="button" onClick={() => setInspectorOpen(false)} aria-label="收起检查器">✕</button>
      </div>
      <div className="qfs-inspector-scroll">
        <section className="qfs-inspector-card">
          <div className="qfs-card-label">质量门禁</div>
          <div className="qfs-score"><strong>{activeReq.coverage}%</strong><span>需求覆盖率</span><i style={{ width: `${activeReq.coverage}%` }} /></div>
          <div className="qfs-quality-row"><span>P0 标准覆盖</span><strong data-tone="good">100%</strong></div>
          <div className="qfs-quality-row"><span>待澄清问题</span><strong data-tone="warn">2 个</strong></div>
          <div className="qfs-quality-row"><span>未回填结果</span><strong data-tone="warn">{resultCount.not_run} 条</strong></div>
        </section>
        <section className="qfs-inspector-card">
          <div className="qfs-card-label">待澄清</div>
          <button type="button" className="qfs-question" onClick={() => setModal({ kind: 'clarify', title: '券过期判定口径', question: '券过期时间按服务端时间还是用户本地时间判定？' })}>
            <span>Q-03</span><p>券过期时间按哪个时区判定？</p><em>查看</em>
          </button>
          <button type="button" className="qfs-question" onClick={() => setModal({ kind: 'clarify', title: '部分使用券的退款规则', question: '部分使用券在整单退款后是作废还是按剩余面额退回？' })}>
            <span>Q-04</span><p>部分使用券的退款规则是什么？</p><em>查看</em>
          </button>
        </section>
        <section className="qfs-inspector-card">
          <div className="qfs-card-label">风险雷达</div>
          <div className="qfs-risk"><span>金额一致性</span><i><b style={{ width: '78%' }} /></i><strong>高</strong></div>
          <div className="qfs-risk"><span>券状态回滚</span><i><b style={{ width: '54%' }} /></i><strong>中</strong></div>
          <div className="qfs-risk"><span>并发重复提交</span><i><b style={{ width: '32%' }} /></i><strong>低</strong></div>
        </section>
        <section className="qfs-inspector-card">
          <div className="qfs-card-label">证据健康</div>
          <div className="qfs-evidence-health">
            <span className="qfs-health-dot is-good" />截图 18 项
            <span className="qfs-health-dot is-good" />日志 11 项
            <span className="qfs-health-dot is-warn" />待补 3 项
          </div>
          <button type="button" className="qfs-link-btn" onClick={() => setToast('已打开证据清单')}>查看证据清单 →</button>
        </section>
        <section className="qfs-ai-card">
          <div className="qfs-ai-badge">✦ AI 建议</div>
          <p>AC-04 还没有可执行用例。建议先确认过期判定口径，再补「支付前一刻过期」的边界场景。</p>
          <button type="button" onClick={() => { setAiOpen(true); runAi('找覆盖缺口') }}>让 AI 分析缺口</button>
        </section>
      </div>
    </aside>
  )

  const renderAssetGrid = (sectionId: Exclude<StudioSection, 'workbench'>) => {
    const meta = SECTION_META[sectionId]
    const items = INITIAL_ASSETS[sectionId]
    return (
      <div className="qfs-section-view">
        <div className="qfs-section-head">
          <div>
            <span className="qfs-eyebrow">{meta.eyebrow}</span>
            <h2>{meta.title}</h2>
            <p>{meta.hint}</p>
          </div>
          <button type="button" onClick={() => setSection('workbench')}>回到工作台</button>
        </div>
        <div className="qfs-section-metrics">
          <div><span>本周产出</span><strong>42</strong><small>条可追溯产物</small></div>
          <div><span>待人工确认</span><strong className="qfs-number-warn">3</strong><small>需要拍板后继续</small></div>
          <div><span>证据完整度</span><strong className="qfs-number-good">86%</strong><small>截图 / 日志 / 记录</small></div>
          <div><span>最近更新</span><strong>12 min</strong><small>王测试 · 结算改版</small></div>
        </div>
        <div className="qfs-card-grid">
          {items.map((item) => (
            <button type="button" key={item.id} className="qfs-asset-card" onClick={() => setModal({ kind: 'asset', section: sectionId, item })}>
              <div className="qfs-asset-top">
                <strong>{item.title}</strong>
                <span className={toneClass(item.tone)}>{item.status}</span>
              </div>
              <div className="qfs-asset-meta">{item.meta}</div>
              <p>{item.detail}</p>
              <div className="qfs-asset-foot"><span>{item.owner ?? 'QDesk'}</span><em>打开详情 →</em></div>
            </button>
          ))}
        </div>
      </div>
    )
  }
  const renderModal = () => {
    if (modal.kind === 'generate') {
      return (
        <Modal
          open
          title="从验收标准生成测试点"
          onClose={() => setModal({ kind: 'none' })}
          width={520}
          footer={<><button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>取消</button><button type="button" className="qd-btn qd-btn-ok" onClick={generatePoints}>生成测试点</button></>}
        >
          <div className="qfs-modal-form">
            <p>将按确定性规则扫描 <strong>{activeReq.code}</strong> 的 {CRITERIA.length} 条验收标准。生成结果会保留规则名与证据原文，便于评审复现。</p>
            <label><span>测试设计方法</span><select defaultValue="balanced"><option value="balanced">平衡：等价类 + 边界值 + 场景法</option><option value="risk">风险优先：P0 与不可逆动作</option><option value="regression">回归优先：复用已有用例</option></select></label>
            <label><span>覆盖范围</span><select defaultValue="all"><option value="all">全部验收标准</option><option value="p0">仅 P0 标准</option><option value="missing">仅未覆盖标准</option></select></label>
            <div className="qfs-callout"><strong>不会伪造结果</strong><p>生成的是用例草稿；执行后仍需人工或执行器回填真实结果。</p></div>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'result') {
      const item = cases.find((entry) => entry.id === modal.caseId)
      if (!item) return null
      return <ResultModal item={item} onClose={() => setModal({ kind: 'none' })} onSave={saveResult} />
    }

    if (modal.kind === 'defect') {
      const item = cases.find((entry) => entry.id === modal.caseId)
      if (!item) return null
      return (
        <Modal
          open
          title="生成缺陷草稿"
          onClose={() => setModal({ kind: 'none' })}
          width={600}
          footer={<><button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>暂不保存</button><button type="button" className="qd-btn qd-btn-ok" onClick={() => setModal({ kind: 'submit-defect' })}>保存草稿并提交评审</button></>}
        >
          <div className="qfs-modal-form">
            <div className="qfs-defect-head"><span>{item.code}</span><strong>未达门槛券仍可点击</strong><em>建议严重级 Major</em></div>
            <label><span>缺陷标题</span><input defaultValue="未达门槛券仍可点击，提交后才由后端拦截" /></label>
            <label><span>复现步骤</span><textarea rows={5} defaultValue={`${item.preconditions.join('\n')}\n1. ${item.steps.map((step) => step.action).join('\n2. ')}`} /></label>
            <div className="qfs-two-col">
              <label><span>期望结果</span><textarea rows={4} defaultValue={item.expected} /></label>
              <label><span>实际结果</span><textarea rows={4} defaultValue={item.actual ?? ''} /></label>
            </div>
            <div className="qfs-callout"><strong>归因：产品实现</strong><p>失败证据与 AC-01 的验收标准直接冲突，建议进入产品缺陷队列。blocked 不会被自动生成缺陷。</p></div>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'submit-defect') {
      return (
        <Modal
          open
          title="提交缺陷到外部系统"
          onClose={() => setModal({ kind: 'none' })}
          width={520}
          footer={<><button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>取消</button><button type="button" className="qd-btn qd-btn-ok" onClick={() => { setModal({ kind: 'none' }); setToast('已批准一次外部提交；草稿已写入审计日志') }}>确认提交一次</button></>}
        >
          <div className="qfs-modal-form">
            <div className="qfs-risk-banner">不可逆动作</div>
            <p>将向 <strong className="qfs-mono">Jira / QDESK-BUG</strong> 创建 1 条缺陷，并关联 {activeCase.code}、{activeCase.pointCode} 与 {activeCase.criterionCode}。</p>
            <p>批准只放行本次提交，不会形成长期通行证；提交内容与回执会写入审计日志。</p>
            <label className="qfs-confirm-check"><input type="checkbox" defaultChecked readOnly />我已确认标题、复现步骤与期望/实际结果</label>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'clarify') {
      return (
        <Modal open title={modal.title} onClose={() => setModal({ kind: 'none' })} width={520} footer={<button type="button" className="qd-btn qd-btn-ok" onClick={() => { setModal({ kind: 'none' }); setToast('澄清问题已加入评审清单') }}>加入评审清单</button>}>
          <div className="qfs-modal-form">
            <div className="qfs-question-detail"><span>CLARIFICATION</span><strong>{modal.question}</strong></div>
            <p>为什么需要这个信息：当前验收标准没有给出可复现的时间判定口径；如果不澄清，只能生成待确认用例，不能当作确定需求。</p>
            <div className="qfs-callout"><strong>问题不会被静默补全</strong><p>没有答案时，工作台会保持缺口可见。</p></div>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'asset') {
      return (
        <Modal open title={modal.item.title} onClose={() => setModal({ kind: 'none' })} width={560} footer={<button type="button" className="qd-btn qd-btn-ok" onClick={() => { setModal({ kind: 'none' }); setToast('已打开资产详情') }}>打开完整详情</button>}>
          <div className="qfs-modal-form">
            <div className="qfs-asset-detail-head"><span>{modal.item.meta}</span><strong className={toneClass(modal.item.tone)}>{modal.item.status}</strong></div>
            <p>{modal.item.detail}</p>
            <div className="qfs-detail-grid">
              <div><span>关联需求</span><strong>{activeReq.code}</strong></div>
              <div><span>负责人</span><strong>{modal.item.owner ?? 'QDesk'}</strong></div>
              <div><span>证据完整度</span><strong>86%</strong></div>
              <div><span>更新时间</span><strong>{activeReq.updatedAt}</strong></div>
            </div>
            <div className="qfs-callout"><strong>保留证据引用</strong><p>打开详情会看到需求、测试点、用例、执行记录与缺陷草稿之间的跳转关系。</p></div>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'command') {
      return (
        <Modal open title="命令面板" onClose={() => setModal({ kind: 'none' })} width={520}>
          <div className="qfs-command-list">
            {[
              ['生成测试点', '按当前验收标准补齐覆盖'],
              ['回填执行结果', '打开当前用例的结果表单'],
              ['创建缺陷草稿', '把失败证据整理成草稿'],
              ['打开 AI 助手', '分析覆盖缺口与失败归因'],
              ['导出证据链', '输出需求到缺陷的追溯关系'],
            ].map(([label, detail], index) => (
              <button type="button" key={label} onClick={() => { setModal({ kind: 'none' }); setToast(`已执行：${label}`) }}>
                <kbd>{index + 1}</kbd><span><strong>{label}</strong><small>{detail}</small></span><em>↵</em>
              </button>
            ))}
          </div>
        </Modal>
      )
    }

    return null
  }

  return (
    <div className={embedded ? 'qfs-root qfs-embedded' : 'qfs-root'}>
      {renderTopbar()}
      <div className={inspectorOpen ? "qfs-frame" : "qfs-frame qfs-frame-inspector-closed"}>
        {renderSidebar()}
        <main className="qfs-main">
          {section === 'workbench' ? renderMainWorkspace() : renderAssetGrid(section as Exclude<StudioSection, 'workbench'>)}
        </main>
        {renderInspector()}
      </div>

      {aiOpen && (
        <aside className="qfs-ai-drawer" aria-label="AI 功能测试助手">
          <div className="qfs-ai-drawer-head">
            <div><span className="qfs-ai-drawer-title">✦ AI 功能测试助手</span><span className="qfs-ai-drawer-sub">上下文：需求原文 · 验收标准 · 用例 · 执行证据</span></div>
            <button type="button" onClick={() => setAiOpen(false)} aria-label="关闭 AI 助手">✕</button>
          </div>
          <div className="qfs-ai-context"><span>当前需求</span><span>覆盖矩阵</span><span>最近失败</span><span>开放问题</span></div>
          <div className="qfs-ai-messages">
            {aiMessages.map((message) => (
              <div key={message.id} className={message.role === 'user' ? 'qfs-ai-msg is-user' : 'qfs-ai-msg'}>
                <span className="qfs-ai-msg-role">{message.role === 'user' ? '你' : 'AI'}</span>
                <p>{message.text}</p>
                {message.actions && <div className="qfs-ai-msg-actions">{message.actions.map((action) => <button key={action.id} type="button" onClick={() => handleAiAction(action.id)}>{action.label}</button>)}</div>}
              </div>
            ))}
            {aiThinking && <div className="qfs-ai-msg is-thinking"><span className="qfs-ai-msg-role">AI</span><p><i /><i /><i /> 正在结合证据链分析…</p></div>}
          </div>
          <div className="qfs-ai-suggestions">
            <button type="button" onClick={() => runAi('找覆盖缺口')}>找覆盖缺口</button>
            <button type="button" onClick={() => runAi('生成边界值用例')}>边界值用例</button>
            <button type="button" onClick={() => runAi('解释 TC-CPN-002 失败')}>解释失败</button>
          </div>
          <form className="qfs-ai-input" onSubmit={(event) => { event.preventDefault(); runAi(aiInput) }}>
            <textarea rows={2} value={aiInput} onChange={(event) => setAiInput(event.target.value)} placeholder="问问 AI：哪里缺覆盖？为什么失败？…" aria-label="AI 输入框" />
            <button type="submit" disabled={aiThinking || !aiInput.trim()}>发送</button>
          </form>
          <div className="qfs-ai-footnote">AI 只提供候选建议；真实结果必须回填，外部缺陷提交仍需人工确认。</div>
        </aside>
      )}

      {toast && <div className="qfs-toast" role="status">{toast}</div>}
      {renderModal()}
    </div>
  )
}

function ResultModal({ item, onClose, onSave }: { item: TestCase; onClose: () => void; onSave: (caseId: string, result: ResultStatus, actual: string, note: string) => void }) {
  const [result, setResult] = useState<ResultStatus>(item.result === 'not_run' ? 'passed' : item.result)
  const [actual, setActual] = useState(item.actual ?? '')
  const [note, setNote] = useState(item.note ?? '')
  return (
    <Modal
      open
      title={`回填结果 · ${item.code}`}
      onClose={onClose}
      width={560}
      footer={<><button type="button" className="qd-btn" onClick={onClose}>取消</button><button type="button" className="qd-btn qd-btn-ok" onClick={() => onSave(item.id, result, actual, note)}>保存结果</button></>}
    >
      <div className="qfs-modal-form">
        <div className="qfs-result-options">
          {(['passed', 'failed', 'blocked', 'not_run'] as ResultStatus[]).map((value) => (
            <button key={value} type="button" className={result === value ? `qfs-result-option is-active qfs-result-${value}` : `qfs-result-option qfs-result-${value}`} onClick={() => setResult(value)}>
              {RESULT_LABEL[value]}
            </button>
          ))}
        </div>
        <label><span>实际结果 {result === 'failed' && <em>失败必填</em>}</span><textarea rows={4} value={actual} onChange={(event) => setActual(event.target.value)} placeholder="记录用户看到的行为、数据与证据编号" /></label>
        <label><span>执行备注</span><textarea rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder="环境、版本、复现次数、执行者…" /></label>
        {result === 'failed' && <div className="qfs-callout"><strong>失败会进入归因</strong><p>只有归因为产品问题的失败才会生成缺陷草稿；环境问题会保留为 blocked 或失败说明。</p></div>}
        {result === 'blocked' && <div className="qfs-callout"><strong>阻塞不会自动开缺陷</strong><p>请补充环境或依赖服务证据，方便后续复跑。</p></div>}
      </div>
    </Modal>
  )
}
