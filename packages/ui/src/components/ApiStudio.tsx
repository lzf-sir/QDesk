import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Modal } from './Modal'

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
type StudioSection = 'debug' | 'collections' | 'automation' | 'data' | 'mock' | 'reports'
type RequestTab = 'params' | 'headers' | 'body' | 'auth' | 'tests' | 'scripts'
type ResponseTab = 'body' | 'headers' | 'tests' | 'timeline'

interface ParamRow {
  id: string
  name: string
  value: string
  enabled: boolean
  note?: string
}

interface HeaderRow {
  id: string
  name: string
  value: string
  enabled: boolean
  source: string
}

interface AssertionRow {
  id: string
  expression: string
  expected: string
  passed?: boolean
  actual?: string
}

interface StudioRequest {
  id: string
  name: string
  method: Method
  path: string
  description: string
  params: ParamRow[]
  headers: HeaderRow[]
  body: string
  auth: string
  tests: AssertionRow[]
  scripts: string
  saved: boolean
}

interface StudioResponse {
  status: number
  statusText: string
  duration: number
  size: string
  body: string
  headers: [string, string][]
  traceId: string
  assertions: AssertionRow[]
  timeline: { label: string; ms: number }[]
}

interface StudioEnvironment {
  id: string
  name: string
  baseUrl: string
  tone: 'dev' | 'staging' | 'prod'
  approval: boolean
}

interface CollectionGroup {
  id: string
  name: string
  description: string
  requestIds: string[]
}

interface SectionCard {
  title: string
  meta: string
  status: string
  tone: 'good' | 'warn' | 'bad' | 'neutral'
  detail: string
}

interface AssetItem extends SectionCard {
  id: string
}

type AiRole = 'user' | 'assistant'

interface AiAction {
  id: string
  label: string
}

interface AiMessage {
  id: string
  role: AiRole
  text: string
  actions?: AiAction[]
}

interface EnvVar {
  id: string
  name: string
  value: string
  secret: boolean
}

type StudioModal =
  | { kind: 'none' }
  | { kind: 'collection'; item?: CollectionGroup }
  | { kind: 'environment'; item?: StudioEnvironment }
  | { kind: 'variable'; envId: string; item?: EnvVar }
  | { kind: 'asset'; section: Exclude<StudioSection, 'debug'>; item?: AssetItem }
  | { kind: 'asset-detail'; section: Exclude<StudioSection, 'debug'>; item: AssetItem }
  | { kind: 'import' }
  | { kind: 'export' }
  | { kind: 'command' }
  | { kind: 'settings' }
  | { kind: 'confirm'; title: string; message: string; confirmLabel?: string; onConfirm: () => void }

const ENVIRONMENTS: StudioEnvironment[] = [
  { id: 'dev', name: '开发环境', baseUrl: 'https://dev-api.qdesk.local', tone: 'dev', approval: false },
  { id: 'staging', name: '测试环境', baseUrl: 'https://staging-api.qdesk.dev', tone: 'staging', approval: false },
  { id: 'prod', name: '生产环境', baseUrl: 'https://api.qdesk.dev', tone: 'prod', approval: true },
]

const INITIAL_COLLECTIONS: CollectionGroup[] = [
  { id: 'orders', name: '订单中心', description: '订单查询、创建、取消主链路', requestIds: ['order-detail', 'order-create', 'order-cancel'] },
  { id: 'auth', name: '认证与用户', description: '登录、Token 与权限验证', requestIds: ['login'] },
  { id: 'contract', name: '契约冒烟', description: 'OpenAPI 结构与兼容性检查', requestIds: ['contract-smoke'] },
]

const INITIAL_ENV_VARS: Record<string, EnvVar[]> = {
  dev: [
    { id: 'var-dev-1', name: 'BASE_URL', value: 'https://dev-api.qdesk.local', secret: false },
    { id: 'var-dev-2', name: 'DEV_TOKEN', value: '••••••••••', secret: true },
  ],
  staging: [
    { id: 'var-stg-1', name: 'BASE_URL', value: 'https://staging-api.qdesk.dev', secret: false },
    { id: 'var-stg-2', name: 'STAGING_TOKEN', value: '••••••••••', secret: true },
    { id: 'var-stg-3', name: 'TEST_USER', value: 'qa_user_01', secret: false },
    { id: 'var-stg-4', name: 'TIMEOUT', value: '5000 ms', secret: false },
  ],
  prod: [
    { id: 'var-prod-1', name: 'BASE_URL', value: 'https://api.qdesk.dev', secret: false },
    { id: 'var-prod-2', name: 'PROD_TOKEN', value: '••••••••••', secret: true },
  ],
}

const SECTION_HINTS: Record<Exclude<StudioSection, 'debug'>, string> = {
  collections: '把可复用的请求、断言与数据准备沉淀成团队资产。',
  automation: '把单次调试沉淀为可定时、可进流水线的回归任务。',
  data: '数据池按环境隔离，任务结束后自动回收，敏感值只存引用。',
  mock: '依赖未就绪时先按契约模拟，支持异常、延迟与条件响应。',
  reports: '一次执行保留请求、响应、断言与 Trace，失败原因可以回看。',
}

const INITIAL_ASSETS: Record<Exclude<StudioSection, 'debug'>, AssetItem[]> = {
  collections: [
    { id: 'asset-col-1', title: '订单中心回归', meta: '18 个请求 · 42 条断言', status: '已发布', tone: 'good', detail: '负责人：张测试 · 最近运行 12 分钟前' },
    { id: 'asset-col-2', title: '登录与权限', meta: '9 个请求 · 21 条断言', status: '评审中', tone: 'warn', detail: '负责人：李开发 · 2 条用例待确认' },
    { id: 'asset-col-3', title: '契约冒烟集', meta: '12 个请求 · 36 条断言', status: '已发布', tone: 'good', detail: '由 OpenAPI v1.8.2 自动生成' },
    { id: 'asset-col-4', title: '支付链路异常', meta: '7 个请求 · 16 条断言', status: '草稿', tone: 'neutral', detail: '覆盖超时、重复回调、幂等重放' },
  ],
  automation: [
    { id: 'asset-auto-1', title: '夜间订单回归', meta: '42 条用例 · staging', status: '通过 96%', tone: 'good', detail: '最近执行 02:00 · 耗时 38.4s' },
    { id: 'asset-auto-2', title: 'PR #128 影响面回归', meta: '18 条用例 · dev', status: '失败 2', tone: 'bad', detail: 'CI 触发 · 2 条 401 待归因' },
    { id: 'asset-auto-3', title: '契约兼容性检查', meta: '12 条用例 · staging', status: '通过 100%', tone: 'good', detail: 'OpenAPI 变化 0 · 每次发布前执行' },
    { id: 'asset-auto-4', title: '支付幂等重放', meta: '8 条用例 · staging', status: '待执行', tone: 'neutral', detail: '定时任务 · 下次 18:00' },
  ],
  data: [
    { id: 'asset-data-1', title: '待支付订单池', meta: '128 条可用 · staging', status: '健康', tone: 'good', detail: '今日领用 34 · 自动回收 30' },
    { id: 'asset-data-2', title: '测试账号池', meta: '42 个账号 · dev', status: '健康', tone: 'good', detail: 'Token 自动续期 · 明文不入库' },
    { id: 'asset-data-3', title: '异常金额数据', meta: '16 条 · staging', status: '待补充', tone: 'warn', detail: '缺少超长小数与负数样本' },
    { id: 'asset-data-4', title: '生产只读快照', meta: '脱敏数据 · prod', status: '需审批', tone: 'bad', detail: '只允许指定执行器读取' },
  ],
  mock: [
    { id: 'asset-mock-1', title: '支付回调 Mock', meta: '6 条规则 · staging', status: '在线', tone: 'good', detail: '命中率 84% · 平均延迟 12ms' },
    { id: 'asset-mock-2', title: '库存服务 Mock', meta: '4 条规则 · dev', status: '在线', tone: 'good', detail: '支持缺货、超卖、延迟 2s' },
    { id: 'asset-mock-3', title: '风控超时场景', meta: '2 条规则 · staging', status: '离线', tone: 'bad', detail: '连接超时 · 点击重新启动' },
    { id: 'asset-mock-4', title: 'OpenAPI 自动生成', meta: 'orders v1.8.2', status: '可同步', tone: 'neutral', detail: '检测到 3 个响应示例可更新' },
  ],
  reports: [
    { id: 'asset-report-1', title: '订单回归 #238', meta: '42 条 · staging', status: '96% 通过', tone: 'good', detail: '2 条 401 · 已归因为环境问题' },
    { id: 'asset-report-2', title: '契约冒烟 #119', meta: '36 条 · staging', status: '100% 通过', tone: 'good', detail: '耗时 18.2s · 无契约变化' },
    { id: 'asset-report-3', title: 'PR #128 影响面', meta: '18 条 · dev', status: '89% 通过', tone: 'warn', detail: '2 条失败 · 待补 CI 日志' },
    { id: 'asset-report-4', title: '夜间回归 #237', meta: '42 条 · staging', status: '93% 通过', tone: 'warn', detail: '1 条超时 · P95 612ms' },
  ],
}

function row(id: string, name: string, value: string, note?: string): ParamRow {
  return { id, name, value, enabled: true, note }
}

function header(id: string, name: string, value: string, source: string): HeaderRow {
  return { id, name, value, enabled: true, source }
}
const INITIAL_REQUESTS: StudioRequest[] = [
  {
    id: 'order-detail',
    name: '查询订单详情',
    method: 'GET',
    path: '/v1/orders/10086',
    description: '按订单号查询订单详情，验证状态与金额字段。',
    params: [row('p-status', 'expand', 'items,payment', '展开关联对象'), row('p-lang', 'lang', 'zh-CN')],
    headers: [
      header('h-ct', 'Accept', 'application/json', '手动'),
      header('h-trace', 'X-Trace-Source', 'qdesk-studio', '平台注入'),
    ],
    body: '',
    auth: 'Bearer ${STAGING_TOKEN}',
    tests: [
      { id: 't-1', expression: '状态码', expected: '200' },
      { id: 't-2', expression: '$.data.status', expected: 'PAID' },
      { id: 't-3', expression: '$.data.amount', expected: '> 0' },
      { id: 't-4', expression: '响应时间', expected: '< 500ms' },
    ],
    scripts: '// 请求前：从环境变量注入追踪上下文\nqdesk.env.set("traceSource", "api-studio");\n\n// 响应后：把订单号保存为变量\nconst data = qdesk.response.json();\nqdesk.env.set("orderId", data.data.id);',
    saved: true,
  },
  {
    id: 'order-create',
    name: '创建订单',
    method: 'POST',
    path: '/v1/orders',
    description: '使用测试商品创建订单，校验 201 与订单状态。',
    params: [row('p-idem', 'idempotencyKey', 'demo-order-1001')],
    headers: [
      header('h-ct', 'Content-Type', 'application/json', '手动'),
      header('h-auth', 'Authorization', 'Bearer ••••••••', '凭证中心'),
    ],
    body: '{\n  "sku": "SKU-233",\n  "quantity": 1,\n  "amount": 12990,\n  "currency": "CNY"\n}',
    auth: 'Bearer ${STAGING_TOKEN}',
    tests: [
      { id: 't-5', expression: '状态码', expected: '201' },
      { id: 't-6', expression: '$.data.status', expected: 'PENDING_PAYMENT' },
      { id: 't-7', expression: '$.data.id', expected: '存在' },
      { id: 't-8', expression: '响应时间', expected: '< 800ms' },
    ],
    scripts: '// 创建订单前领用一条测试商品数据\nconst product = qdesk.data.take("product-pool");\nqdesk.request.body.set("sku", product.sku);',
    saved: true,
  },
  {
    id: 'login',
    name: '登录获取 Token',
    method: 'POST',
    path: '/v1/auth/login',
    description: '测试账号登录，成功后把 token 写入环境变量。',
    params: [],
    headers: [header('h-ct', 'Content-Type', 'application/json', '手动')],
    body: '{\n  "username": "${TEST_USER}",\n  "password": "${TEST_PASSWORD}"\n}',
    auth: 'No Auth',
    tests: [
      { id: 't-9', expression: '状态码', expected: '200' },
      { id: 't-10', expression: '$.data.accessToken', expected: '存在' },
      { id: 't-11', expression: '$.data.expiresIn', expected: '> 0' },
    ],
    scripts: 'const data = qdesk.response.json();\nqdesk.env.set("STAGING_TOKEN", data.data.accessToken);',
    saved: true,
  },
  {
    id: 'order-cancel',
    name: '取消订单',
    method: 'POST',
    path: '/v1/orders/10086/cancel',
    description: '取消待支付订单，验证状态流转。',
    params: [],
    headers: [header('h-ct', 'Content-Type', 'application/json', '手动')],
    body: '{\n  "reason": "user_cancelled"\n}',
    auth: 'Bearer ${STAGING_TOKEN}',
    tests: [
      { id: 't-12', expression: '状态码', expected: '200' },
      { id: 't-13', expression: '$.data.status', expected: 'CANCELLED' },
    ],
    scripts: '',
    saved: false,
  },
  {
    id: 'contract-smoke',
    name: '契约冒烟：订单接口',
    method: 'GET',
    path: '/v1/orders/10086',
    description: '按 OpenAPI Schema 校验响应结构。',
    params: [],
    headers: [header('h-ct', 'Accept', 'application/json', '手动')],
    body: '',
    auth: 'Bearer ${STAGING_TOKEN}',
    tests: [
      { id: 't-14', expression: '状态码', expected: '200' },
      { id: 't-15', expression: 'JSON Schema', expected: 'OrderDetail' },
    ],
    scripts: '',
    saved: true,
  },
]

function buildResponse(req: StudioRequest, env: StudioEnvironment): StudioResponse {
  const lower = `${req.path} ${req.body}`.toLowerCase()
  const isMissing = lower.includes('missing') || lower.includes('9999')
  const isUnauthorized = lower.includes('expired') || req.path.includes('forbidden')
  const status = isMissing ? 404 : isUnauthorized ? 401 : req.method === 'POST' && req.path.endsWith('/orders') ? 201 : 200
  const statusText = status === 201 ? 'Created' : status === 404 ? 'Not Found' : status === 401 ? 'Unauthorized' : 'OK'
  const duration = 96 + (req.path.length % 7) * 11
  const traceId = `7c1f9a2e${(req.path.length * 97 + req.name.length).toString(16)}b08`
  const body =
    status === 401
      ? JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: 'token expired', traceId } }, null, 2)
      : status === 404
        ? JSON.stringify({ error: { code: 'ORDER_NOT_FOUND', message: 'order not found', traceId } }, null, 2)
        : req.method === 'POST' && req.path.endsWith('/orders')
          ? JSON.stringify({ data: { id: 10087, status: 'PENDING_PAYMENT', amount: 12990, createdAt: '2026-12-21T14:22:11Z' } }, null, 2)
          : JSON.stringify({ data: { id: 10086, status: 'PAID', amount: 12990, items: 3, paidAt: '2026-12-18T13:58:11Z', traceId } }, null, 2)
  const assertions: AssertionRow[] = req.tests.map((t, index) => ({
    ...t,
    passed: status < 400 ? true : index === 0 ? false : index === 1 && status === 401 ? false : true,
    actual: status < 400 ? (t.expression === '状态码' ? String(status) : '符合期望') : t.expression === '状态码' ? String(status) : '鉴权失败',
  }))
  return {
    status,
    statusText,
    duration,
    size: `${(body.length / 1024).toFixed(1)} KB`,
    body,
    headers: [
      ['content-type', 'application/json; charset=utf-8'],
      ['x-trace-id', traceId],
      ['x-env', env.id],
      ['cache-control', 'no-store'],
    ],
    traceId,
    assertions,
    timeline: [
      { label: 'DNS', ms: 4 },
      { label: 'TCP', ms: 12 },
      { label: 'TLS', ms: 24 },
      { label: '服务处理', ms: Math.max(20, duration - 52) },
      { label: '下载', ms: 12 },
    ],
  }
}

const NAV_ITEMS: { id: StudioSection; label: string; icon: string }[] = [
  { id: 'debug', label: '调试台', icon: '⌘' },
  { id: 'collections', label: '集合', icon: '▤' },
  { id: 'automation', label: '自动化', icon: '▶' },
  { id: 'data', label: '数据', icon: '▦' },
  { id: 'mock', label: 'Mock', icon: '◈' },
  { id: 'reports', label: '报告', icon: '≡' },
]

interface Props {
  onExit: () => void
  /** 嵌入平台主内容区：保留外层工作台菜单，不使用全屏外壳 */
  embedded?: boolean
  /** 合并顶栏：品牌右侧的平台上下文（如当前会话） */
  headerContext?: ReactNode
  /** 合并顶栏：导航右侧的平台控件（如视图切换） */
  headerControls?: ReactNode
}

/**
 * QDesk API Studio：Postman 式请求调试 + 平台化测试资产。
 *
 * 首屏就是可操作的调试台：集合树、请求编辑、响应与断言、环境与凭证引用、
 * AI 用例建议，以及生产环境审批红线。非调试分区用同一套资产卡片承接。
 */
export function ApiStudio({ onExit, embedded = false, headerContext, headerControls }: Props) {
  const [section, setSection] = useState<StudioSection>('debug')
  const [requests, setRequests] = useState<StudioRequest[]>(INITIAL_REQUESTS)
  const [collections, setCollections] = useState<CollectionGroup[]>(INITIAL_COLLECTIONS)
  const [environments, setEnvironments] = useState<StudioEnvironment[]>(ENVIRONMENTS)
  const [assets, setAssets] = useState(INITIAL_ASSETS)
  const [envVars, setEnvVars] = useState<Record<string, EnvVar[]>>(INITIAL_ENV_VARS)
  const [modal, setModal] = useState<StudioModal>({ kind: 'none' })
  const [assetSearch, setAssetSearch] = useState('')
  const [commandSearch, setCommandSearch] = useState('')
  const [collectionDraft, setCollectionDraft] = useState({ name: '', description: '' })
  const [environmentDraft, setEnvironmentDraft] = useState({ name: '', baseUrl: '', tone: 'staging' as StudioEnvironment['tone'], approval: false })
  const [variableDraft, setVariableDraft] = useState({ name: '', value: '', secret: false })
  const [assetDraft, setAssetDraft] = useState({ title: '', meta: '', status: '', tone: 'neutral' as AssetItem['tone'], detail: '' })
  const [importDraft, setImportDraft] = useState({ type: 'OpenAPI' as 'OpenAPI' | 'Postman' | 'HAR' | 'cURL', content: '' })
  const [studioSettings, setStudioSettings] = useState({ autoAi: true, confirmProd: true, showTimeline: true, persistDrafts: true })
  const [openIds, setOpenIds] = useState<string[]>(['order-detail', 'order-create', 'login'])
  const [activeId, setActiveId] = useState('order-detail')
  const [requestTab, setRequestTab] = useState<RequestTab>('params')
  const [responseTab, setResponseTab] = useState<ResponseTab>('body')
  const [envId, setEnvId] = useState('staging')
  const [search, setSearch] = useState('')
  const [sending, setSending] = useState(false)
  const [response, setResponse] = useState<StudioResponse | null>(() => buildResponse(INITIAL_REQUESTS[0], environments[1]))
  const [toast, setToast] = useState<string | null>(null)
  const [approvalOpen, setApprovalOpen] = useState(false)
  const [prodApproved, setProdApproved] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiInput, setAiInput] = useState('')
  const [aiThinking, setAiThinking] = useState(false)
  const [aiMessages, setAiMessages] = useState<AiMessage[]>([
    {
      id: 'ai-welcome',
      role: 'assistant',
      text: '我已读取当前请求、最近响应、环境变量和接口 Schema。你可以让我生成断言、解释失败、补全参数，或推荐回归范围。',
    },
  ])
  const sendRef = useRef<() => void>(() => undefined)
  const saveRef = useRef<() => void>(() => undefined)
  const commandRef = useRef<() => void>(() => undefined)

  const env = environments.find((e) => e.id === envId) ?? environments[1]
  const active = requests.find((r) => r.id === activeId) ?? requests[0]
  const openRequests = openIds.map((id) => requests.find((r) => r.id === id)).filter((r): r is StudioRequest => Boolean(r))

  const filteredCollections = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    if (!keyword) return collections
    return collections.map((group) => ({
      ...group,
      requestIds: group.requestIds.filter((id) => {
        const req = requests.find((r) => r.id === id)
        if (!req) return false
        return `${req.name} ${req.path} ${req.method}`.toLowerCase().includes(keyword)
      }),
    })).filter((group) => group.requestIds.length > 0)
  }, [collections, requests, search])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 2200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const patchActive = (patch: Partial<StudioRequest>) => {
    setRequests((prev) => prev.map((r) => (r.id === active.id ? { ...r, ...patch, saved: false } : r)))
  }

  const selectRequest = (id: string) => {
    setActiveId(id)
    setOpenIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
    setSection('debug')
  }

  const closeRequest = (id: string) => {
    setOpenIds((prev) => {
      const next = prev.filter((item) => item !== id)
      if (id === activeId && next.length > 0) setActiveId(next[0])
      return next.length > 0 ? next : prev
    })
  }

  const createRequest = (collectionId?: string) => {
    const id = `draft-${Date.now().toString(36)}`
    const created: StudioRequest = {
      id,
      name: '未命名请求',
      method: 'GET',
      path: '/v1/',
      description: '',
      params: [],
      headers: [header('h-accept', 'Accept', 'application/json', '手动')],
      body: '',
      auth: 'No Auth',
      tests: [],
      scripts: '',
      saved: false,
    }
    setRequests((prev) => [created, ...prev])
    if (collectionId) {
      setCollections((prev) => prev.map((c) => (c.id === collectionId ? { ...c, requestIds: [...c.requestIds, id] } : c)))
    }
    setOpenIds((prev) => [id, ...prev])
    setActiveId(id)
    setSection('debug')
    setRequestTab('params')
    setToast('已新建请求')
  }

  const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

  const openCollectionModal = (item?: CollectionGroup) => {
    setCollectionDraft(item ? { name: item.name, description: item.description } : { name: '', description: '' })
    setModal({ kind: 'collection', item })
  }

  const saveCollection = () => {
    const name = collectionDraft.name.trim()
    if (!name) {
      setToast('请输入集合名称')
      return
    }
    if (modal.kind === 'collection' && modal.item) {
      setCollections((prev) => prev.map((c) => (c.id === modal.item!.id ? { ...c, name, description: collectionDraft.description.trim() } : c)))
      setToast('集合已更新')
    } else {
      const created: CollectionGroup = { id: uid('col'), name, description: collectionDraft.description.trim() || '新建集合', requestIds: [] }
      setCollections((prev) => [created, ...prev])
      setToast('集合已创建')
    }
    setModal({ kind: 'none' })
  }

  const deleteCollection = (item: CollectionGroup) => {
    setModal({
      kind: 'confirm',
      title: '删除集合',
      message: `确认删除「${item.name}」？集合中的 ${item.requestIds.length} 个请求也会一并移除。`,
      confirmLabel: '删除集合',
      onConfirm: () => {
        const ids = new Set(item.requestIds)
        setRequests((prev) => prev.filter((r) => !ids.has(r.id)))
        setOpenIds((prev) => prev.filter((id) => !ids.has(id)))
        if (ids.has(activeId)) {
          const next = requests.find((r) => !ids.has(r.id))
          if (next) setActiveId(next.id)
        }
        setCollections((prev) => prev.filter((c) => c.id !== item.id))
        setModal({ kind: 'none' })
        setToast('集合已删除')
      },
    })
  }

  const duplicateRequest = () => {
    const copy: StudioRequest = {
      ...active,
      id: uid('req'),
      name: `${active.name} 副本`,
      saved: false,
      params: active.params.map((p) => ({ ...p, id: uid('p') })),
      headers: active.headers.map((h) => ({ ...h, id: uid('h') })),
      tests: active.tests.map((t) => ({ ...t, id: uid('t') })),
    }
    setRequests((prev) => [copy, ...prev])
    setOpenIds((prev) => [copy.id, ...prev])
    setActiveId(copy.id)
    setToast('请求已复制')
  }

  const deleteRequest = () => {
    if (requests.length <= 1) {
      setToast('至少保留一个请求')
      return
    }
    setModal({
      kind: 'confirm',
      title: '删除请求',
      message: `确认删除「${active.name}」？该操作会同时从集合中移除。`,
      confirmLabel: '删除请求',
      onConfirm: () => {
        const nextOpen = openIds.filter((id) => id !== active.id)
        const nextRequests = requests.filter((r) => r.id !== active.id)
        setRequests(nextRequests)
        setOpenIds(nextOpen.length > 0 ? nextOpen : [nextRequests[0].id])
        if (activeId === active.id) setActiveId(nextOpen[0] ?? nextRequests[0].id)
        setCollections((prev) => prev.map((c) => ({ ...c, requestIds: c.requestIds.filter((id) => id !== active.id) })))
        setModal({ kind: 'none' })
        setToast('请求已删除')
      },
    })
  }

  const openEnvironmentModal = (item?: StudioEnvironment) => {
    setEnvironmentDraft(item ? { name: item.name, baseUrl: item.baseUrl, tone: item.tone, approval: item.approval } : { name: '', baseUrl: 'https://', tone: 'staging', approval: false })
    setModal({ kind: 'environment', item })
  }

  const saveEnvironment = () => {
    const name = environmentDraft.name.trim()
    const baseUrl = environmentDraft.baseUrl.trim()
    if (!name || !baseUrl) {
      setToast('请填写环境名称和基础地址')
      return
    }
    if (modal.kind === 'environment' && modal.item) {
      setEnvironments((prev) => prev.map((e) => (e.id === modal.item!.id ? { ...e, name, baseUrl, tone: environmentDraft.tone, approval: environmentDraft.approval } : e)))
      setToast('环境已更新')
    } else {
      const created: StudioEnvironment = { id: uid('env'), name, baseUrl, tone: environmentDraft.tone, approval: environmentDraft.approval }
      setEnvironments((prev) => [...prev, created])
      setEnvVars((prev) => ({ ...prev, [created.id]: [{ id: uid('var'), name: 'BASE_URL', value: baseUrl, secret: false }] }))
      setToast('环境已创建')
    }
    setModal({ kind: 'none' })
  }

  const deleteEnvironment = (item: StudioEnvironment) => {
    if (environments.length <= 1) {
      setToast('至少保留一个环境')
      return
    }
    setModal({
      kind: 'confirm',
      title: '删除环境',
      message: `确认删除「${item.name}」？该环境下的变量也会被移除。`,
      confirmLabel: '删除环境',
      onConfirm: () => {
        setEnvironments((prev) => prev.filter((e) => e.id !== item.id))
        setEnvVars((prev) => {
          const next = { ...prev }
          delete next[item.id]
          return next
        })
        if (envId === item.id) setEnvId(environments.find((e) => e.id !== item.id)?.id ?? 'staging')
        setModal({ kind: 'none' })
        setToast('环境已删除')
      },
    })
  }

  const openVariableModal = (envId: string, item?: EnvVar) => {
    setVariableDraft(item ? { name: item.name, value: item.secret ? '' : item.value, secret: item.secret } : { name: '', value: '', secret: false })
    setModal({ kind: 'variable', envId, item })
  }

  const saveVariable = () => {
    if (modal.kind !== 'variable') return
    const name = variableDraft.name.trim()
    if (!name) {
      setToast('请输入变量名')
      return
    }
    const targetEnv = modal.envId
    const value = variableDraft.secret ? '••••••••••' : variableDraft.value
    setEnvVars((prev) => {
      const list = prev[targetEnv] ?? []
      if (modal.item) {
        return { ...prev, [targetEnv]: list.map((v) => (v.id === modal.item!.id ? { ...v, name, value, secret: variableDraft.secret } : v)) }
      }
      return { ...prev, [targetEnv]: [...list, { id: uid('var'), name, value, secret: variableDraft.secret }] }
    })
    setModal({ kind: 'none' })
    setToast(modal.item ? '变量已更新' : '变量已创建')
  }

  const deleteVariable = (targetEnv: string, item: EnvVar) => {
    setModal({
      kind: 'confirm',
      title: '删除环境变量',
      message: `确认删除变量「${item.name}」？`,
      confirmLabel: '删除变量',
      onConfirm: () => {
        setEnvVars((prev) => ({ ...prev, [targetEnv]: (prev[targetEnv] ?? []).filter((v) => v.id !== item.id) }))
        setModal({ kind: 'none' })
        setToast('变量已删除')
      },
    })
  }

  const openAssetModal = (target: Exclude<StudioSection, 'debug'>, item?: AssetItem) => {
    setAssetDraft(item ? { title: item.title, meta: item.meta, status: item.status, tone: item.tone, detail: item.detail } : { title: '', meta: '', status: '草稿', tone: 'neutral', detail: '' })
    setModal({ kind: 'asset', section: target, item })
  }

  const saveAsset = () => {
    if (modal.kind !== 'asset') return
    const title = assetDraft.title.trim()
    if (!title) {
      setToast('请输入名称')
      return
    }
    const target = modal.section
    if (modal.item) {
      setAssets((prev) => ({ ...prev, [target]: prev[target].map((a) => (a.id === modal.item!.id ? { ...a, ...assetDraft, title } : a)) }))
      setToast('资产已更新')
    } else {
      const created: AssetItem = { id: uid('asset'), ...assetDraft, title }
      setAssets((prev) => ({ ...prev, [target]: [created, ...prev[target]] }))
      setToast('资产已创建')
    }
    setModal({ kind: 'none' })
  }

  const deleteAsset = (target: Exclude<StudioSection, 'debug'>, item: AssetItem) => {
    setModal({
      kind: 'confirm',
      title: '删除资产',
      message: `确认删除「${item.title}」？删除后无法恢复。`,
      confirmLabel: '删除',
      onConfirm: () => {
        setAssets((prev) => ({ ...prev, [target]: prev[target].filter((a) => a.id !== item.id) }))
        setModal({ kind: 'none' })
        setToast('资产已删除')
      },
    })
  }

  const runAsset = (target: Exclude<StudioSection, 'debug'>, item: AssetItem) => {
    if (target === 'reports') {
      setModal({ kind: 'asset-detail', section: target, item })
      return
    }
    const runningStatus = target === 'automation' ? '运行中' : target === 'mock' ? '重启中' : '处理中'
    setAssets((prev) => ({ ...prev, [target]: prev[target].map((a) => (a.id === item.id ? { ...a, status: runningStatus, tone: 'warn' } : a)) }))
    setToast(`「${item.title}」已触发`)
    window.setTimeout(() => {
      setAssets((prev) => ({
        ...prev,
        [target]: prev[target].map((a) => {
          if (a.id !== item.id) return a
          if (target === 'automation') return { ...a, status: '通过 100%', tone: 'good', detail: `刚刚执行 · ${a.meta}` }
          if (target === 'mock') return { ...a, status: '在线', tone: 'good', detail: '刚刚重启 · 规则已加载' }
          if (target === 'data') return { ...a, status: '已回收', tone: 'good', detail: '任务结束 · 数据已清理' }
          return a
        }),
      }))
    }, 900)
  }

  const parseImport = () => {
    const content = importDraft.content.trim()
    if (!content) {
      setToast('请粘贴导入内容')
      return
    }
    const imported: StudioRequest[] = []
    try {
      if (importDraft.type === 'OpenAPI') {
        const spec = JSON.parse(content)
        const paths = spec?.paths ?? {}
        for (const [path, ops] of Object.entries(paths as Record<string, Record<string, unknown>>)) {
          for (const [method, op] of Object.entries(ops)) {
            if (!['get', 'post', 'put', 'patch', 'delete'].includes(method.toLowerCase())) continue
            const operation = op as { summary?: string; operationId?: string }
            imported.push({
              id: uid('req'),
              name: operation.summary || operation.operationId || `${method.toUpperCase()} ${path}`,
              method: method.toUpperCase() as Method,
              path,
              description: `由 OpenAPI 导入 · ${importDraft.type}`,
              params: [],
              headers: [header('h-ct', 'Accept', 'application/json', '导入')],
              body: method.toLowerCase() === 'get' ? '' : '{}',
              auth: 'No Auth',
              tests: [{ id: uid('t'), expression: '状态码', expected: '2xx' }],
              scripts: '',
              saved: true,
            })
          }
        }
      } else if (importDraft.type === 'Postman') {
        const collection = JSON.parse(content)
        const walk = (items: unknown[]) => {
          for (const item of items as Array<{ name?: string; request?: { method?: string; url?: unknown } }>) {
            if (item.request) {
              const rawUrl = typeof item.request.url === 'string' ? item.request.url : (item.request.url as { raw?: string })?.raw ?? '/v1/'
              const url = new URL(rawUrl, 'https://imported.local')
              imported.push({
                id: uid('req'),
                name: item.name || 'Postman 请求',
                method: (item.request.method || 'GET').toUpperCase() as Method,
                path: `${url.pathname}${url.search}`,
                description: '由 Postman Collection 导入',
                params: [],
                headers: [header('h-ct', 'Accept', 'application/json', '导入')],
                body: '',
                auth: 'No Auth',
                tests: [],
                scripts: '',
                saved: true,
              })
            }
            if (Array.isArray((item as { item?: unknown[] }).item)) walk((item as { item: unknown[] }).item)
          }
        }
        walk(Array.isArray(collection?.item) ? collection.item : [])
      } else if (importDraft.type === 'HAR') {
        const har = JSON.parse(content)
        for (const entry of (har?.log?.entries ?? []) as Array<{ request?: { method?: string; url?: string } }>) {
          if (!entry.request?.url) continue
          const url = new URL(entry.request.url)
          imported.push({
            id: uid('req'),
            name: `${entry.request.method ?? 'GET'} ${url.pathname}`,
            method: (entry.request.method || 'GET').toUpperCase() as Method,
            path: `${url.pathname}${url.search}`,
            description: '由 HAR 抓包导入',
            params: [],
            headers: [header('h-ct', 'Accept', 'application/json', '导入')],
            body: '',
            auth: 'No Auth',
            tests: [],
            scripts: '',
            saved: true,
          })
        }
      } else {
        const methodMatch = content.match(/\b(GET|POST|PUT|PATCH|DELETE)\b/i)
        const urlMatch = content.match(/https?:\/\/[^\s"']+/)
        if (methodMatch && urlMatch) {
          const url = new URL(urlMatch[0])
          imported.push({
            id: uid('req'),
            name: `${methodMatch[1].toUpperCase()} ${url.pathname}`,
            method: methodMatch[1].toUpperCase() as Method,
            path: `${url.pathname}${url.search}`,
            description: '由 cURL 导入',
            params: [],
            headers: [header('h-ct', 'Accept', 'application/json', '导入')],
            body: '',
            auth: 'No Auth',
            tests: [],
            scripts: '',
            saved: true,
          })
        }
      }
    } catch {
      setToast('导入内容格式无法解析')
      return
    }
    if (imported.length === 0) {
      setToast('没有识别到可导入的请求')
      return
    }
    const importCollection: CollectionGroup = { id: uid('col'), name: `导入集合 · ${importDraft.type}`, description: `由 ${importDraft.type} 导入`, requestIds: imported.map((r) => r.id) }
    setCollections((prev) => [importCollection, ...prev])
    setRequests((prev) => [...imported, ...prev])
    setOpenIds((prev) => [...imported.map((r) => r.id), ...prev])
    setActiveId(imported[0].id)
    setSection('debug')
    setModal({ kind: 'none' })
    setImportDraft({ type: 'OpenAPI', content: '' })
    setToast(`已导入 ${imported.length} 个请求`)
  }

  const buildExport = () => JSON.stringify({
    name: active.name,
    method: active.method,
    url: `${env.baseUrl}${active.path}`,
    headers: active.headers.filter((h) => h.enabled).map((h) => [h.name, h.value]),
    body: active.body,
    tests: active.tests,
  }, null, 2)

  const copyExport = async () => {
    try {
      await navigator.clipboard.writeText(buildExport())
      setToast('已复制到剪贴板')
    } catch {
      setToast('复制失败，请手动选择内容')
    }
  }


  const openCommand = () => {
    setCommandSearch('')
    setModal({ kind: 'command' })
  }

  commandRef.current = openCommand

  const runCommand = (command: string) => {
    setModal({ kind: 'none' })
    if (command === 'new-request') createRequest()
    else if (command === 'import') setModal({ kind: 'import' })
    else if (command === 'ai') setAiOpen(true)
    else if (command === 'save') saveRequest()
    else if (command.startsWith('go-')) setSection(command.slice(3) as StudioSection)
    else if (command === 'env') openEnvironmentModal()
    else if (command === 'settings') setModal({ kind: 'settings' })
  }

  const openSettings = () => setModal({ kind: 'settings' })

  const runSend = (force = false) => {
    if (env.approval && !prodApproved && !force) {
      setApprovalOpen(true)
      return
    }
    setSending(true)
    window.setTimeout(() => {
      setResponse(buildResponse(active, env))
      setSending(false)
      setResponseTab('body')
      setToast(`已收到 ${active.method} 响应`)
    }, 620)
  }

  sendRef.current = () => runSend()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault()
        sendRef.current()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveRef.current()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        commandRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const confirmProduction = () => {
    setProdApproved(true)
    setApprovalOpen(false)
    setToast('已批准本次生产请求，仅放行一次')
    window.setTimeout(() => runSend(true), 80)
  }

  const saveRequest = () => {
    setRequests((prev) => prev.map((r) => (r.id === active.id ? { ...r, saved: true } : r)))
    setToast('请求已保存到集合')
  }

  saveRef.current = saveRequest

  const generateTests = () => {
    setAiBusy(true)
    window.setTimeout(() => {
      const generated: AssertionRow[] = [
        { id: `ai-${Date.now()}-1`, expression: '$.data.id', expected: '存在且为数字' },
        { id: `ai-${Date.now()}-2`, expression: '$.data.status', expected: '属于枚举状态' },
        { id: `ai-${Date.now()}-3`, expression: '响应大小', expected: '< 50KB' },
      ]
      setRequests((prev) => prev.map((r) => (r.id === active.id ? { ...r, tests: [...r.tests, ...generated], saved: false } : r)))
      setAiBusy(false)
      setToast('AI 已生成 3 条断言建议')
    }, 700)
  }

  const runAi = (prompt: string) => {
    const question = prompt.trim()
    if (!question || aiThinking) return
    const userId = `ai-user-${Date.now()}`
    setAiOpen(true)
    setAiMessages((prev) => [...prev, { id: userId, role: 'user', text: question }])
    setAiInput('')
    setAiThinking(true)

    window.setTimeout(() => {
      const lower = question.toLowerCase()
      let reply: AiMessage
      if (lower.includes('断言') || lower.includes('用例') || lower.includes('测试')) {
        reply = {
          id: `ai-reply-${Date.now()}`,
          role: 'assistant',
          text: '已根据当前接口的响应结构生成建议：状态码、关键字段存在性、业务状态枚举和响应时间阈值。建议先在测试环境试运行，再保存到集合。',
          actions: [
            { id: 'save-tests', label: '保存 3 条断言' },
            { id: 'run-tests', label: '试运行当前请求' },
          ],
        }
      } else if (lower.includes('失败') || lower.includes('解释') || lower.includes('响应') || lower.includes('归因')) {
        const status = response?.status ?? 200
        reply = {
          id: `ai-reply-${Date.now()}`,
          role: 'assistant',
          text:
            status >= 400
              ? `当前响应为 ${status}。从证据看更像环境或用例问题，而不是产品缺陷：先核对凭证引用、环境地址和请求参数，再决定是否开缺陷单。`
              : `当前响应为 ${status}，关键字段结构完整。建议继续检查业务状态枚举、金额精度和响应时间是否接近阈值。`,
          actions: [
            { id: 'explain-tests', label: '查看断言证据' },
            { id: 'open-report', label: '打开执行报告' },
          ],
        }
      } else if (lower.includes('参数') || lower.includes('body') || lower.includes('请求')) {
        reply = {
          id: `ai-reply-${Date.now()}`,
          role: 'assistant',
          text: '我检查了当前 Params、Headers 和 Body：建议补充追踪字段、分页参数和幂等键，并把敏感值继续留在环境变量中。',
          actions: [
            { id: 'apply-params', label: '应用参数建议' },
            { id: 'format-body', label: '格式化 Body' },
          ],
        }
      } else if (lower.includes('回归') || lower.includes('范围') || lower.includes('影响')) {
        reply = {
          id: `ai-reply-${Date.now()}`,
          role: 'assistant',
          text: '基于当前接口与历史失败，建议回归范围：订单查询、创建、取消三条主链路，外加鉴权失败和幂等重放两个异常场景。',
          actions: [
            { id: 'open-automation', label: '生成回归任务' },
            { id: 'save-tests', label: '沉淀为用例' },
          ],
        }
      } else {
        reply = {
          id: `ai-reply-${Date.now()}`,
          role: 'assistant',
          text: '我可以结合当前请求、响应、OpenAPI Schema、环境变量和历史执行结果继续分析。试着问：这条请求有哪些风险？或者帮我生成边界值用例。',
          actions: [
            { id: 'save-tests', label: '生成断言' },
            { id: 'explain-tests', label: '分析当前响应' },
          ],
        }
      }
      setAiMessages((prev) => [...prev, reply])
      setAiThinking(false)
    }, 760)
  }

  const handleAiAction = (actionId: string) => {
    if (actionId === 'save-tests') {
      generateTests()
      return
    }
    if (actionId === 'run-tests') {
      runSend()
      return
    }
    if (actionId === 'explain-tests') {
      setResponseTab('tests')
      setToast('已定位到断言证据')
      return
    }
    if (actionId === 'open-report') {
      setSection('reports')
      setToast('已打开执行报告')
      return
    }
    if (actionId === 'apply-params') {
      patchActive({
        params: [
          ...active.params,
          row(`ai-trace-${Date.now()}`, 'traceSource', 'api-studio', 'AI 建议'),
          row(`ai-page-${Date.now()}`, 'pageSize', '20', 'AI 建议'),
        ],
      })
      setToast('已应用 2 条参数建议')
      return
    }
    if (actionId === 'format-body') {
      formatBody()
      return
    }
    if (actionId === 'open-automation') {
      setSection('automation')
      setToast('已按 AI 建议创建回归任务草稿')
    }
  }

  const formatBody = () => {
    try {
      patchActive({ body: JSON.stringify(JSON.parse(active.body), null, 2) })
      setToast('Body 已格式化')
    } catch {
      setToast('JSON 格式无效，无法格式化')
    }
  }

  const renderRequestEditor = () => {
    if (requestTab === 'params' || requestTab === 'headers') {
      const isParams = requestTab === 'params'
      const rows = isParams ? active.params : active.headers
      return (
        <div className="qas-table-wrap">
          <div className="qas-table-toolbar">
            <span>{isParams ? 'Query 参数会自动拼接到 URL' : 'Header 来源可追溯到手动、环境或凭证中心'}</span>
            <button
              type="button"
              className="qas-mini-btn"
              onClick={() => {
                if (isParams) patchActive({ params: [...active.params, row(`p-${Date.now()}`, '', '')] })
                else patchActive({ headers: [...active.headers, header(`h-${Date.now()}`, '', '', '手动')] })
              }}
            >
              ＋ 添加
            </button>
          </div>
          <table className="qas-table">
            <thead>
              <tr>
                <th className="qas-check-col">启用</th>
                <th>{isParams ? '参数名' : 'Header'}</th>
                <th>值</th>
                {!isParams && <th>来源</th>}
                <th className="qas-action-col" />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={isParams ? 4 : 5} className="qas-table-empty">还没有{isParams ? '参数' : 'Header'}，点击「添加」开始配置。</td>
                </tr>
              ) : (
                rows.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        aria-label={`启用 ${item.name || '未命名项'}`}
                        onChange={(e) => {
                          const enabled = e.target.checked
                          if (isParams) patchActive({ params: active.params.map((p) => (p.id === item.id ? { ...p, enabled } : p)) })
                          else patchActive({ headers: active.headers.map((h) => (h.id === item.id ? { ...h, enabled } : h)) })
                        }}
                      />
                    </td>
                    <td>
                      <input
                        className="qas-cell-input"
                        value={item.name}
                        placeholder={isParams ? 'parameter' : 'Header-Name'}
                        onChange={(e) => {
                          const name = e.target.value
                          if (isParams) patchActive({ params: active.params.map((p) => (p.id === item.id ? { ...p, name } : p)) })
                          else patchActive({ headers: active.headers.map((h) => (h.id === item.id ? { ...h, name } : h)) })
                        }}
                      />
                    </td>
                    <td>
                      <input
                        className="qas-cell-input qas-mono"
                        value={item.value}
                        placeholder="value"
                        onChange={(e) => {
                          const value = e.target.value
                          if (isParams) patchActive({ params: active.params.map((p) => (p.id === item.id ? { ...p, value } : p)) })
                          else patchActive({ headers: active.headers.map((h) => (h.id === item.id ? { ...h, value } : h)) })
                        }}
                      />
                      {'note' in item && item.note ? <span className="qas-cell-note">{item.note}</span> : null}
                    </td>
                    {!isParams && <td><span className="qas-source-chip">{(item as HeaderRow).source}</span></td>}
                    <td>
                      <button
                        type="button"
                        className="qas-row-remove"
                        aria-label="删除这一行"
                        onClick={() => {
                          if (isParams) patchActive({ params: active.params.filter((p) => p.id !== item.id) })
                          else patchActive({ headers: active.headers.filter((h) => h.id !== item.id) })
                        }}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )
    }

    if (requestTab === 'body') {
      return (
        <div className="qas-editor">
          <div className="qas-editor-head">
            <span>JSON</span>
            <span className="qas-editor-hint">支持 Schema 校验、字段补全与敏感字段识别</span>
            <button type="button" className="qas-mini-btn" onClick={formatBody}>格式化</button>
          </div>
          <textarea
            className="qas-code-area"
            value={active.body}
            spellCheck={false}
            placeholder={'{\n  "key": "value"\n}'}
            onChange={(e) => patchActive({ body: e.target.value })}
          />
        </div>
      )
    }

    if (requestTab === 'auth') {
      return (
        <div className="qas-auth">
          <label className="qas-field">
            <span>认证方式</span>
            <select value={active.auth.startsWith('Bearer') ? 'bearer' : 'none'} onChange={(e) => patchActive({ auth: e.target.value === 'bearer' ? 'Bearer ${STAGING_TOKEN}' : 'No Auth' })}>
              <option value="none">No Auth</option>
              <option value="bearer">Bearer Token</option>
              <option value="apikey">API Key</option>
              <option value="oauth">OAuth 2.0</option>
            </select>
          </label>
          <label className="qas-field">
            <span>凭证引用</span>
            <input className="qas-mono" value={active.auth} onChange={(e) => patchActive({ auth: e.target.value })} />
          </label>
          <div className="qas-callout">
            <strong>凭证中心已接管</strong>
            <p>明文不进入请求历史、报告和 AI 上下文；环境切换时自动解析引用。</p>
          </div>
        </div>
      )
    }

    if (requestTab === 'tests') {
      return (
        <div className="qas-tests">
          <div className="qas-table-toolbar">
            <span>低代码断言 · 与脚本断言共用同一执行引擎</span>
            <button type="button" className="qas-mini-btn" onClick={generateTests} disabled={aiBusy}>
              {aiBusy ? '生成中…' : 'AI 生成断言'}
            </button>
          </div>
          {active.tests.length === 0 ? (
            <div className="qas-inline-empty">还没有断言。点击「AI 生成断言」或手动添加一条。</div>
          ) : (
            <ul className="qas-test-list">
              {active.tests.map((test) => (
                <li key={test.id} className="qas-test-item">
                  <span className="qas-test-mark" data-pass={test.passed === undefined ? 'idle' : test.passed ? 'pass' : 'fail'}>
                    {test.passed === undefined ? '·' : test.passed ? '✓' : '×'}
                  </span>
                  <span className="qas-test-expression">{test.expression}</span>
                  <span className="qas-test-expected">期望 {test.expected}</span>
                  <button type="button" className="qas-row-remove" aria-label="删除断言" onClick={() => patchActive({ tests: active.tests.filter((t) => t.id !== test.id) })}>✕</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )
    }

    return (
      <div className="qas-editor">
        <div className="qas-editor-head">
          <span>JavaScript 沙箱</span>
          <span className="qas-editor-hint">请求前 / 响应后脚本，变量写入受权限约束</span>
        </div>
        <textarea
          className="qas-code-area"
          value={active.scripts}
          spellCheck={false}
          placeholder="// qdesk.request / qdesk.response / qdesk.env / qdesk.data"
          onChange={(e) => patchActive({ scripts: e.target.value })}
        />
      </div>
    )
  }

  const renderResponse = () => {
    if (!response) {
      return (
        <div className="qas-response-empty">
          <span className="qas-response-empty-icon">↗</span>
          <strong>还没有响应</strong>
          <p>配置好请求后点击「发送」，这里会展示状态、耗时、断言与调用链路。</p>
        </div>
      )
    }

    return (
      <>
        <div className="qas-response-head">
          <div className="qas-status-line">
            <span className="qas-status" data-status={response.status}>{response.status} {response.statusText}</span>
            <span className="qas-metric">{response.duration} ms</span>
            <span className="qas-metric">{response.size}</span>
            <span className="qas-trace">Trace {response.traceId}</span>
          </div>
          <div className="qas-response-actions">
            <button type="button" className="qas-inline-ai" onClick={() => runAi('解释当前响应并做失败归因')}>✦ AI 解释</button>
            <button type="button" className="qas-mini-btn" onClick={() => setToast('响应已复制')}>复制</button>
            <button type="button" className="qas-mini-btn" onClick={() => setToast('已保存为 Example')}>保存 Example</button>
          </div>
          </div>
        <div className="qas-subtabs" role="tablist" aria-label="响应视图">
          {([
            ['body', 'Body'],
            ['headers', 'Headers'],
            ['tests', `Test Results ${response.assertions.filter((a) => a.passed).length}/${response.assertions.length}`],
            ['timeline', 'Timeline'],
          ] as [ResponseTab, string][]).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={responseTab === id} className={responseTab === id ? 'qas-subtab is-active' : 'qas-subtab'} onClick={() => setResponseTab(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="qas-response-body">
          {responseTab === 'body' && <pre className="qas-response-pre">{response.body}</pre>}
          {responseTab === 'headers' && (
            <table className="qas-table qas-response-table">
              <tbody>
                {response.headers.map(([name, value]) => (
                  <tr key={name}>
                    <td className="qas-mono qas-response-key">{name}</td>
                    <td className="qas-mono">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {responseTab === 'tests' && (
            <ul className="qas-test-list qas-response-tests">
              {response.assertions.map((test) => (
                <li key={test.id} className="qas-test-item">
                  <span className="qas-test-mark" data-pass={test.passed ? 'pass' : 'fail'}>{test.passed ? '✓' : '×'}</span>
                  <span className="qas-test-expression">{test.expression}</span>
                  <span className="qas-test-expected">期望 {test.expected} · 实际 {test.actual}</span>
                </li>
              ))}
            </ul>
          )}
          {responseTab === 'timeline' && (
            <div className="qas-timeline">
              <div className="qas-timeline-rail">
                {response.timeline.map((item) => (
                  <div key={item.label} className="qas-timeline-node" style={{ '--qd-timeline-width': `${Math.max(12, item.ms)}px` } as React.CSSProperties}>
                    <span className="qas-timeline-dot" />
                    <span className="qas-timeline-label">{item.label}</span>
                    <span className="qas-timeline-ms">{item.ms}ms</span>
                  </div>
                ))}
              </div>
              <p className="qas-timeline-note">链路耗时来自本地执行器采样，生产请求会同时关联平台 Trace。</p>
            </div>
          )}
        </div>
      </>
    )
  }

  const renderDebug = () => (
    <div className="qas-workspace">
      <div className="qas-tabbar">
        <div className="qas-tab-scroll">
          {openRequests.map((req) => (
            <div key={req.id} className={req.id === activeId ? 'qas-req-tab is-active' : 'qas-req-tab'}>
              <button type="button" className="qas-tab-main" onClick={() => selectRequest(req.id)}>
                <span className={`qas-method qas-method-${req.method.toLowerCase()}`}>{req.method}</span>
                <span className="qas-tab-name">{req.name}</span>
                {!req.saved && <span className="qas-dirty" title="有未保存修改">●</span>}
              </button>
              <button type="button" className="qas-tab-close" aria-label={`关闭 ${req.name}`} onClick={() => closeRequest(req.id)}>✕</button>
            </div>
          ))}
          <button type="button" className="qas-tab-add" onClick={() => createRequest()} aria-label="新建请求">＋</button>
        </div>
        <div className="qas-tab-tools">
          <button type="button" className="qas-mini-btn" onClick={() => { setImportDraft({ type: 'OpenAPI', content: '' }); setModal({ kind: 'import' }) }}>导入定义</button>
          <button type="button" className="qas-mini-btn" onClick={() => { setImportDraft({ type: 'cURL', content: '' }); setModal({ kind: 'import' }) }}>cURL</button>
          <button type="button" className="qas-mini-btn" onClick={() => setModal({ kind: 'export' })}>导出</button>
        </div>
      </div>

      <div className="qas-request-bar">
        <select className={`qas-method-select qas-method-${active.method.toLowerCase()}`} value={active.method} onChange={(e) => patchActive({ method: e.target.value as Method })} aria-label="HTTP 方法">
          {(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as Method[]).map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <div className="qas-url-box">
          <span className="qas-url-env" data-tone={env.tone}>{env.name}</span>
          <input className="qas-url-input qas-mono" value={`${env.baseUrl}${active.path}`} onChange={(e) => {
            const value = e.target.value
            const path = value.startsWith(env.baseUrl) ? value.slice(env.baseUrl.length) : value
            patchActive({ path })
          }} aria-label="请求 URL" />
        </div>
        <button type="button" className="qas-send" onClick={() => runSend()} disabled={sending}>
          {sending ? '发送中…' : '发送'}
        </button>
        <button type="button" className="qas-save" onClick={saveRequest}>{active.saved ? '已保存' : '保存'}</button>
      </div>

      <div className="qas-request-panel">
        <div className="qas-request-meta">
          <input className="qas-request-name" value={active.name} onChange={(e) => patchActive({ name: e.target.value })} aria-label="请求名称" />
          <span className="qas-request-desc">{active.description || '补充这条请求要验证的业务含义'}</span>
          <button type="button" className="qas-inline-ai" onClick={() => runAi('补全当前请求的参数与 Body 建议')}>✦ AI 补全</button>
          <button type="button" className="qas-card-mini" onClick={duplicateRequest}>复制</button>
          <button type="button" className="qas-card-mini is-danger" onClick={deleteRequest}>删除</button>
        </div>
        <div className="qas-subtabs" role="tablist" aria-label="请求配置">
          {([
            ['params', `Params ${active.params.filter((p) => p.enabled).length}`],
            ['headers', `Headers ${active.headers.filter((h) => h.enabled).length}`],
            ['body', 'Body'],
            ['auth', 'Auth'],
            ['tests', `Tests ${active.tests.length}`],
            ['scripts', 'Scripts'],
          ] as [RequestTab, string][]).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={requestTab === id} className={requestTab === id ? 'qas-subtab is-active' : 'qas-subtab'} onClick={() => setRequestTab(id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="qas-request-editor">{renderRequestEditor()}</div>
      </div>

      <div className="qas-response-panel">{renderResponse()}</div>
    </div>
  )

  const renderSectionView = () => {
    const target = section as Exclude<StudioSection, 'debug'>
    const hint = SECTION_HINTS[target]
    const keyword = assetSearch.trim().toLowerCase()
    const visibleAssets = assets[target].filter((item) => `${item.title} ${item.meta} ${item.status} ${item.detail}`.toLowerCase().includes(keyword))
    const visibleCollections = collections.filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(keyword))

    return (
      <div className="qas-section-view">
        <div className="qas-section-head">
          <div>
            <span className="qas-eyebrow">API STUDIO / {target === 'collections' ? '集合' : target}</span>
            <h2>{target === 'collections' ? '集合' : NAV_ITEMS.find((n) => n.id === target)?.label}</h2>
            <p>{hint}</p>
          </div>
          <div className="qas-section-actions">
            <label className="qas-section-search">
              <span>⌕</span>
              <input value={assetSearch} onChange={(e) => setAssetSearch(e.target.value)} placeholder="搜索当前页面" aria-label="搜索当前页面" />
            </label>
            <button
              type="button"
              className="qas-primary-btn"
              onClick={() => (target === 'collections' ? openCollectionModal() : openAssetModal(target))}
            >
              ＋ 新建{target === 'collections' ? '集合' : ''}
            </button>
            <button type="button" className="qas-mini-btn" onClick={() => setSection('debug')}>回到调试台</button>
          </div>
        </div>

        {target === 'collections' ? (
          visibleCollections.length === 0 ? (
            <div className="qas-empty-block">
              <strong>没有匹配的集合</strong>
              <p>换个关键词，或新建一个集合开始组织请求。</p>
            </div>
          ) : (
            <div className="qas-section-grid">
              {visibleCollections.map((collection) => (
                <article key={collection.id} className="qas-asset-card">
                  <div className="qas-asset-top">
                    <span className="qas-asset-title">{collection.name}</span>
                    <span className="qas-asset-status" data-tone="good">已保存</span>
                  </div>
                  <span className="qas-asset-meta">{collection.requestIds.length} 个请求</span>
                  <p>{collection.description}</p>
                  <div className="qas-card-actions">
                    <button
                      type="button"
                      className="qas-card-link"
                      onClick={() => {
                        const first = collection.requestIds.find((id) => requests.some((r) => r.id === id))
                        if (first) selectRequest(first)
                        else createRequest(collection.id)
                      }}
                    >
                      {collection.requestIds.length > 0 ? '打开集合 →' : '新建请求 →'}
                    </button>
                    <button type="button" className="qas-card-mini" onClick={() => createRequest(collection.id)}>＋ 请求</button>
                    <button type="button" className="qas-card-mini" onClick={() => openCollectionModal(collection)}>编辑</button>
                    <button type="button" className="qas-card-mini is-danger" onClick={() => deleteCollection(collection)}>删除</button>
                  </div>
                </article>
              ))}
            </div>
          )
        ) : visibleAssets.length === 0 ? (
          <div className="qas-empty-block">
            <strong>没有匹配的资产</strong>
            <p>换个关键词，或新建一项资产。</p>
          </div>
        ) : (
          <div className="qas-section-grid">
            {visibleAssets.map((card) => (
              <article key={card.id} className="qas-asset-card">
                <div className="qas-asset-top">
                  <span className="qas-asset-title">{card.title}</span>
                  <span className="qas-asset-status" data-tone={card.tone}>{card.status}</span>
                </div>
                <span className="qas-asset-meta">{card.meta}</span>
                <p>{card.detail}</p>
                <div className="qas-card-actions">
                  <button type="button" className="qas-card-link" onClick={() => setModal({ kind: 'asset-detail', section: target, item: card })}>查看详情 →</button>
                  <button type="button" className="qas-card-mini" onClick={() => runAsset(target, card)}>
                    {target === 'automation' ? '运行' : target === 'data' ? '回收' : target === 'mock' ? '重启' : '查看'}
                  </button>
                  <button type="button" className="qas-card-mini" onClick={() => openAssetModal(target, card)}>编辑</button>
                  <button type="button" className="qas-card-mini is-danger" onClick={() => deleteAsset(target, card)}>删除</button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    )
  }

  const renderStudioModal = () => {
    if (modal.kind === 'none') return null

    if (modal.kind === 'confirm') {
      return (
        <Modal
          open
          title={modal.title}
          onClose={() => setModal({ kind: 'none' })}
          footer={
            <>
              <button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>取消</button>
              <button type="button" className="qd-btn qd-btn-danger" onClick={modal.onConfirm}>{modal.confirmLabel ?? '确认删除'}</button>
            </>
          }
        >
          <p className="qas-modal-text">{modal.message}</p>
        </Modal>
      )
    }

    if (modal.kind === 'collection') {
      return (
        <Modal
          open
          title={modal.item ? '编辑集合' : '新建集合'}
          onClose={() => setModal({ kind: 'none' })}
          footer={
            <>
              {modal.item && <button type="button" className="qd-btn qd-btn-danger" onClick={() => deleteCollection(modal.item!)}>删除</button>}
              <span className="qas-modal-spacer" />
              <button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>取消</button>
              <button type="button" className="qd-btn qd-btn-ok" onClick={saveCollection}>{modal.item ? '保存修改' : '创建集合'}</button>
            </>
          }
        >
          <div className="qas-form">
            <label>
              <span>集合名称</span>
              <input value={collectionDraft.name} onChange={(e) => setCollectionDraft((p) => ({ ...p, name: e.target.value }))} placeholder="例如：订单中心回归" autoFocus />
            </label>
            <label>
              <span>描述</span>
              <textarea rows={3} value={collectionDraft.description} onChange={(e) => setCollectionDraft((p) => ({ ...p, description: e.target.value }))} placeholder="说明这个集合覆盖的业务范围" />
            </label>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'environment') {
      const targetVars = modal.item ? envVars[modal.item.id] ?? [] : []
      return (
        <Modal
          open
          title={modal.item ? `管理环境 · ${modal.item.name}` : '新建环境'}
          onClose={() => setModal({ kind: 'none' })}
          width={560}
          footer={
            <>
              {modal.item && <button type="button" className="qd-btn qd-btn-danger" onClick={() => deleteEnvironment(modal.item!)}>删除环境</button>}
              <span className="qas-modal-spacer" />
              <button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>取消</button>
              <button type="button" className="qd-btn qd-btn-ok" onClick={saveEnvironment}>{modal.item ? '保存环境' : '创建环境'}</button>
            </>
          }
        >
          <div className="qas-form qas-form-grid">
            <label>
              <span>环境名称</span>
              <input value={environmentDraft.name} onChange={(e) => setEnvironmentDraft((p) => ({ ...p, name: e.target.value }))} placeholder="例如：预发环境" autoFocus />
            </label>
            <label>
              <span>环境类型</span>
              <select value={environmentDraft.tone} onChange={(e) => setEnvironmentDraft((p) => ({ ...p, tone: e.target.value as StudioEnvironment['tone'] }))}>
                <option value="dev">开发</option>
                <option value="staging">测试</option>
                <option value="prod">生产</option>
              </select>
            </label>
            <label className="qas-form-full">
              <span>基础地址</span>
              <input className="qas-mono" value={environmentDraft.baseUrl} onChange={(e) => setEnvironmentDraft((p) => ({ ...p, baseUrl: e.target.value }))} placeholder="https://api.example.com" />
            </label>
            <label className="qas-form-check qas-form-full">
              <input type="checkbox" checked={environmentDraft.approval} onChange={(e) => setEnvironmentDraft((p) => ({ ...p, approval: e.target.checked }))} />
              <span>发送请求前需要人工确认（生产环境保护）</span>
            </label>
          </div>

          {modal.item && (
            <div className="qas-modal-section">
              <div className="qas-modal-section-head">
                <strong>环境变量</strong>
                <button type="button" className="qas-mini-btn" onClick={() => openVariableModal(modal.item!.id)}>＋ 添加变量</button>
              </div>
              {targetVars.length === 0 ? (
                <div className="qas-inline-empty">暂无变量，点击「添加变量」开始配置。</div>
              ) : (
                <ul className="qas-var-manager">
                  {targetVars.map((item) => (
                    <li key={item.id}>
                      <span className="qas-mono">{item.name}</span>
                      <strong>{item.value}</strong>
                      <em>{item.secret ? 'Secret' : '普通'}</em>
                      <button type="button" className="qas-row-remove" onClick={() => openVariableModal(modal.item!.id, item)}>编辑</button>
                      <button type="button" className="qas-row-remove" onClick={() => deleteVariable(modal.item!.id, item)}>删除</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Modal>
      )
    }

    if (modal.kind === 'variable') {
      return (
        <Modal
          open
          title={modal.item ? '编辑环境变量' : '新建环境变量'}
          onClose={() => setModal({ kind: 'none' })}
          footer={
            <>
              <button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>取消</button>
              <button type="button" className="qd-btn qd-btn-ok" onClick={saveVariable}>{modal.item ? '保存变量' : '创建变量'}</button>
            </>
          }
        >
          <div className="qas-form">
            <label>
              <span>变量名</span>
              <input className="qas-mono" value={variableDraft.name} onChange={(e) => setVariableDraft((p) => ({ ...p, name: e.target.value }))} placeholder="例如：STAGING_TOKEN" autoFocus />
            </label>
            <label>
              <span>变量值</span>
              <input className="qas-mono" type={variableDraft.secret ? 'password' : 'text'} value={variableDraft.value} onChange={(e) => setVariableDraft((p) => ({ ...p, value: e.target.value }))} placeholder={variableDraft.secret ? '输入后仅保存引用' : '变量值'} />
            </label>
            <label className="qas-form-check">
              <input type="checkbox" checked={variableDraft.secret} onChange={(e) => setVariableDraft((p) => ({ ...p, secret: e.target.checked, value: e.target.checked ? '' : p.value }))} />
              <span>标记为敏感值（显示为 ••••••••）</span>
            </label>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'asset') {
      const labels: Record<Exclude<StudioSection, 'debug'>, string> = {
        collections: '集合资产',
        automation: '自动化任务',
        data: '数据池',
        mock: 'Mock 服务',
        reports: '报告',
      }
      return (
        <Modal
          open
          title={modal.item ? `编辑${labels[modal.section]}` : `新建${labels[modal.section]}`}
          onClose={() => setModal({ kind: 'none' })}
          width={520}
          footer={
            <>
              <span className="qas-modal-spacer" />
              <button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>取消</button>
              <button type="button" className="qd-btn qd-btn-ok" onClick={saveAsset}>{modal.item ? '保存修改' : '创建'}</button>
            </>
          }
        >
          <div className="qas-form qas-form-grid">
            <label className="qas-form-full">
              <span>名称</span>
              <input value={assetDraft.title} onChange={(e) => setAssetDraft((p) => ({ ...p, title: e.target.value }))} placeholder="输入名称" autoFocus />
            </label>
            <label>
              <span>摘要</span>
              <input value={assetDraft.meta} onChange={(e) => setAssetDraft((p) => ({ ...p, meta: e.target.value }))} placeholder="例如：42 条用例 · staging" />
            </label>
            <label>
              <span>状态</span>
              <input value={assetDraft.status} onChange={(e) => setAssetDraft((p) => ({ ...p, status: e.target.value }))} placeholder="例如：草稿" />
            </label>
            <label>
              <span>状态色</span>
              <select value={assetDraft.tone} onChange={(e) => setAssetDraft((p) => ({ ...p, tone: e.target.value as AssetItem['tone'] }))}>
                <option value="neutral">中性</option>
                <option value="good">正常</option>
                <option value="warn">警告</option>
                <option value="bad">风险</option>
              </select>
            </label>
            <label className="qas-form-full">
              <span>详细说明</span>
              <textarea rows={3} value={assetDraft.detail} onChange={(e) => setAssetDraft((p) => ({ ...p, detail: e.target.value }))} placeholder="补充负责人、执行时间、覆盖范围等信息" />
            </label>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'asset-detail') {
      const item = modal.item
      return (
        <Modal
          open
          title={item.title}
          onClose={() => setModal({ kind: 'none' })}
          width={560}
          footer={
            <>
              <button type="button" className="qd-btn qd-btn-danger" onClick={() => deleteAsset(modal.section, item)}>删除</button>
              <span className="qas-modal-spacer" />
              <button type="button" className="qd-btn" onClick={() => openAssetModal(modal.section, item)}>编辑</button>
              <button type="button" className="qd-btn qd-btn-ok" onClick={() => runAsset(modal.section, item)}>
                {modal.section === 'automation' ? '立即运行' : modal.section === 'data' ? '回收数据' : modal.section === 'mock' ? '重启服务' : '查看报告'}
              </button>
            </>
          }
        >
          <div className="qas-detail">
            <div className="qas-detail-status" data-tone={item.tone}>{item.status}</div>
            <div className="qas-detail-grid">
              <div><span>摘要</span><strong>{item.meta}</strong></div>
              <div><span>所属页面</span><strong>{NAV_ITEMS.find((n) => n.id === modal.section)?.label}</strong></div>
              <div className="qas-detail-full"><span>说明</span><p>{item.detail}</p></div>
            </div>
            <div className="qas-detail-note">资产变更会记录到当前空间的审计日志。</div>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'import') {
      return (
        <Modal
          open
          title="导入接口定义"
          onClose={() => setModal({ kind: 'none' })}
          width={640}
          height={560}
          footer={
            <>
              <button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>取消</button>
              <button type="button" className="qd-btn qd-btn-ok" onClick={parseImport}>解析并导入</button>
            </>
          }
        >
          <div className="qas-import">
            <div className="qas-import-types">
              {(['OpenAPI', 'Postman', 'HAR', 'cURL'] as const).map((type) => (
                <button key={type} type="button" className={importDraft.type === type ? 'is-active' : ''} onClick={() => setImportDraft((p) => ({ ...p, type }))}>
                  {type}
                </button>
              ))}
            </div>
            <div className="qas-import-hint">
              {importDraft.type === 'OpenAPI' && '粘贴 OpenAPI / Swagger JSON，自动识别 paths 与 methods。'}
              {importDraft.type === 'Postman' && '粘贴 Postman Collection JSON，支持嵌套文件夹。'}
              {importDraft.type === 'HAR' && '粘贴 HAR JSON，自动提取请求方法与 URL。'}
              {importDraft.type === 'cURL' && '粘贴一条 cURL 命令，自动识别方法与地址。'}
            </div>
            <textarea
              className="qas-import-textarea"
              value={importDraft.content}
              onChange={(e) => setImportDraft((p) => ({ ...p, content: e.target.value }))}
              placeholder={importDraft.type === 'cURL' ? "curl -X GET 'https://api.example.com/v1/orders'" : '{\n  "openapi": "3.0.0",\n  "paths": {}\n}'}
              spellCheck={false}
            />
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'export') {
      return (
        <Modal
          open
          title="导出当前请求"
          onClose={() => setModal({ kind: 'none' })}
          width={620}
          height={520}
          footer={
            <>
              <button type="button" className="qd-btn" onClick={() => setModal({ kind: 'none' })}>关闭</button>
              <span className="qas-modal-spacer" />
              <button type="button" className="qd-btn qd-btn-ok" onClick={copyExport}>复制 JSON</button>
            </>
          }
        >
          <div className="qas-export">
            <div className="qas-import-hint">导出内容包含请求方法、地址、Headers、Body 与断言，不包含明文凭证。</div>
            <pre className="qas-response-pre">{buildExport()}</pre>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'command') {
      const commands = [
        { id: 'new-request', label: '新建请求', hint: '创建一个空白请求' },
        { id: 'import', label: '导入接口定义', hint: 'OpenAPI / Postman / HAR / cURL' },
        { id: 'ai', label: '打开 AI Copilot', hint: '结合上下文分析当前请求' },
        { id: 'save', label: '保存当前请求', hint: '写入集合' },
        { id: 'env', label: '管理环境', hint: '环境、变量与审批' },
        { id: 'go-collections', label: '前往集合', hint: '集合资产' },
        { id: 'go-automation', label: '前往自动化', hint: '回归任务' },
        { id: 'go-data', label: '前往测试数据', hint: '数据池' },
        { id: 'go-mock', label: '前往 Mock', hint: 'Mock 服务' },
        { id: 'go-reports', label: '前往报告', hint: '执行报告' },
        { id: 'settings', label: '打开设置', hint: '工作台偏好' },
      ]
      const filtered = commands.filter((c) => `${c.label} ${c.hint}`.toLowerCase().includes(commandSearch.toLowerCase()))
      return (
        <Modal open title="命令面板" onClose={() => setModal({ kind: 'none' })} width={520}>
          <div className="qas-command">
            <input className="qas-command-input" value={commandSearch} onChange={(e) => setCommandSearch(e.target.value)} placeholder="搜索命令…" autoFocus />
            <div className="qas-command-list">
              {filtered.map((command) => (
                <button key={command.id} type="button" onClick={() => runCommand(command.id)}>
                  <span><strong>{command.label}</strong><small>{command.hint}</small></span>
                  <em>↵</em>
                </button>
              ))}
              {filtered.length === 0 && <div className="qas-inline-empty">没有匹配的命令。</div>}
            </div>
          </div>
        </Modal>
      )
    }

    if (modal.kind === 'settings') {
      const rows: Array<{ key: keyof typeof studioSettings; label: string; desc: string }> = [
        { key: 'autoAi', label: 'AI 自动建议', desc: '请求发送后自动给出断言与风险建议' },
        { key: 'confirmProd', label: '生产环境二次确认', desc: '向生产发送请求前必须人工批准' },
        { key: 'showTimeline', label: '显示执行轨迹', desc: '响应区默认展示调用链路耗时' },
        { key: 'persistDrafts', label: '保留未保存草稿', desc: '刷新页面后恢复未保存的请求修改' },
      ]
      return (
        <Modal open title="API Studio 设置" onClose={() => setModal({ kind: 'none' })} width={520}>
          <div className="qas-settings-list">
            {rows.map((row) => (
              <label key={row.key} className="qas-settings-row">
                <span><strong>{row.label}</strong><small>{row.desc}</small></span>
                <input type="checkbox" checked={studioSettings[row.key]} onChange={(e) => setStudioSettings((p) => ({ ...p, [row.key]: e.target.checked }))} />
              </label>
            ))}
          </div>
          <div className="qas-settings-foot">设置仅作用于当前 API Studio 工作区。</div>
        </Modal>
      )
    }

    return null
  }

  return (
    <div className={embedded ? 'qas-root qas-embedded' : 'qas-root'}>
      <header className={embedded ? 'qas-topbar qas-topbar-merged' : 'qas-topbar'}>
        <div className="qas-brand">
          <span className="qas-brand-mark">Q</span>
          <span className="qas-brand-name">API Studio</span>
          <span className="qas-brand-workspace">QDesk 默认空间</span>
        </div>
        {headerContext && <div className="qas-merged-context">{headerContext}</div>}
        <nav className="qas-topnav" aria-label="接口测试工作台导航">
          {NAV_ITEMS.map((item) => (
            <button key={item.id} type="button" className={section === item.id ? 'qas-topnav-item is-active' : 'qas-topnav-item'} onClick={() => setSection(item.id)}>
              <span className="qas-nav-icon">{item.icon}</span>
              {item.label}
            </button>
          ))}
        </nav>
        {headerControls && <div className="qas-merged-controls">{headerControls}</div>}
        <div className="qas-top-actions">
          <span className="qas-agent-state"><i /> 执行器在线</span>
          <button
            type="button"
            className={aiOpen ? 'qas-ai-toggle is-active' : 'qas-ai-toggle'}
            onClick={() => setAiOpen((v) => !v)}
            aria-pressed={aiOpen}
          >
            ✦ AI Copilot
          </button>
          <button type="button" className="qas-top-icon" onClick={openCommand}>⌕</button>
          <button type="button" className="qas-exit-btn" onClick={onExit}>返回平台</button>
        </div>
      </header>

      <div className="qas-frame">
        <aside className="qas-rail" aria-label="工作台快捷导航">
          {NAV_ITEMS.map((item) => (
            <button key={item.id} type="button" className={section === item.id ? 'qas-rail-btn is-active' : 'qas-rail-btn'} title={item.label} aria-label={item.label} onClick={() => setSection(item.id)}>
              <span>{item.icon}</span>
            </button>
          ))}
          <span className="qas-rail-spacer" />
          <button type="button" className="qas-rail-btn" title="设置" aria-label="设置" onClick={openSettings}>⚙</button>
        </aside>

        <aside className="qas-sidebar">
          <div className="qas-side-head">
            <span>工作区</span>
            <button type="button" className="qas-mini-btn" onClick={() => createRequest()}>＋ 新建</button>
          </div>
          <label className="qas-search">
            <span>⌕</span>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索请求、集合、接口" aria-label="搜索请求" />
          </label>
          <div className="qas-side-section">
            <div className="qas-side-label">集合 <span>{collections.length}</span></div>
            <div className="qas-collection-tree">
              {filteredCollections.map((group) => (
                <div key={group.id} className="qas-collection-group">
                  <div className="qas-collection-name"><span>▾</span>{group.name}<em>{group.requestIds.length}</em></div>
                  <div className="qas-collection-requests">
                    {group.requestIds.map((id) => {
                      const req = requests.find((r) => r.id === id)
                      if (!req) return null
                      return (
                        <button key={id} type="button" className={id === activeId ? 'qas-tree-item is-active' : 'qas-tree-item'} onClick={() => selectRequest(id)}>
                          <span className={`qas-method qas-method-${req.method.toLowerCase()}`}>{req.method.slice(0, 3)}</span>
                          <span className="qas-tree-name">{req.name}</span>
                          {!req.saved && <span className="qas-dirty">●</span>}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
              {filteredCollections.length === 0 && <div className="qas-inline-empty">没有匹配的请求。</div>}
            </div>
          </div>
          <div className="qas-side-section qas-side-section-bottom">
            <div className="qas-side-label">最近运行</div>
            <button type="button" className="qas-recent-item" onClick={() => setSection('reports')}>
              <span className="qas-recent-dot" data-tone="good" />
              <span><strong>订单回归 #238</strong><small>12 分钟前 · 96% 通过</small></span>
            </button>
            <button type="button" className="qas-recent-item" onClick={() => setSection('reports')}>
              <span className="qas-recent-dot" data-tone="warn" />
              <span><strong>PR #128 影响面</strong><small>1 小时前 · 2 条失败</small></span>
            </button>
          </div>
        </aside>

        <main className="qas-main">{section === 'debug' ? renderDebug() : renderSectionView()}</main>

        <aside className="qas-inspector">
          <div className="qas-inspector-head">
            <span>环境与能力</span>
            <span className="qas-live-pill">LIVE</span>
          </div>
          <section className="qas-inspector-card">
            <div className="qas-card-label">当前环境 <button type="button" className="qas-link-btn" onClick={() => openEnvironmentModal(env)}>管理</button></div>
            <select className="qas-env-select" value={envId} onChange={(e) => { setEnvId(e.target.value); setProdApproved(false); setToast(`已切换到 ${environments.find((x) => x.id === e.target.value)?.name}`) }}>
              {environments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <div className="qas-env-url qas-mono">{env.baseUrl}</div>
            {env.approval ? (
              <div className="qas-warning"><strong>生产环境保护已开启</strong><span>发送前需要人工确认，批准仅放行一次。</span></div>
            ) : (
              <div className="qas-env-note"><span className="qas-env-dot" data-tone={env.tone} />凭证引用将按环境自动解析</div>
            )}
          </section>
          <section className="qas-inspector-card">
            <div className="qas-card-label">环境变量 <button type="button" className="qas-link-btn" onClick={() => openEnvironmentModal(env)}>管理</button></div>
            <ul className="qas-var-list">
              {(envVars[env.id] ?? []).slice(0, 5).map((item) => (
                <li key={item.id}>
                  <span>{item.name}</span>
                  <strong className={item.secret ? '' : 'qas-mono'}>{item.value}</strong>
                </li>
              ))}
              {(envVars[env.id] ?? []).length === 0 && <li><span>暂无变量</span><strong>点击管理添加</strong></li>}
            </ul>
          </section>
          <section className="qas-inspector-card qas-ai-card">
            <div className="qas-card-label"><span>AI API Copilot</span><span className="qas-ai-badge">BETA</span></div>
            <p>结合请求、响应、Schema、环境与历史失败，给出可执行建议。</p>
            <div className="qas-ai-quick">
              <button type="button" onClick={() => runAi('为当前请求生成边界值和异常断言')}>生成断言</button>
              <button type="button" onClick={() => runAi('解释当前响应并做失败归因')}>解释响应</button>
              <button type="button" onClick={() => runAi('补全当前请求的参数与 Body 建议')}>补全参数</button>
              <button type="button" onClick={() => runAi('根据当前接口推荐回归范围')}>推荐回归</button>
            </div>
            <button type="button" className="qas-ai-btn" onClick={() => setAiOpen(true)}>
              打开完整对话
            </button>
            <div className="qas-ai-hint">AI 结果需要人工确认后才会保存</div>
          </section>
          <section className="qas-inspector-card">
            <div className="qas-card-label">平台能力</div>
            <div className="qas-capability-grid">
              <button type="button" onClick={() => setToast('凭证中心已打开')}><span>⌁</span>凭证中心</button>
              <button type="button" onClick={() => setSection('data')}><span>▦</span>数据工厂</button>
              <button type="button" onClick={() => setToast('Trace 链路已打开')}><span>↯</span>链路追踪</button>
              <button type="button" onClick={() => setToast('契约差异已打开')}><span>Δ</span>契约差异</button>
              <button type="button" onClick={() => setSection('automation')}><span>▶</span>流水线</button>
              <button type="button" onClick={() => setToast('审计日志已打开')}><span>≡</span>审计日志</button>
            </div>
          </section>
          <section className="qas-inspector-card qas-health-card">
            <div className="qas-card-label">服务健康</div>
            <div className="qas-health-row"><span>订单服务</span><strong data-tone="good">正常</strong></div>
            <div className="qas-health-row"><span>支付回调</span><strong data-tone="warn">观察</strong></div>
            <div className="qas-health-row"><span>Mock 网关</span><strong data-tone="good">正常</strong></div>
          </section>
        </aside>
      </div>

      {renderStudioModal()}
      {aiOpen && (
        <aside className="qas-ai-drawer" aria-label="AI API Copilot">
          <div className="qas-ai-drawer-head">
            <div>
              <span className="qas-ai-drawer-title">✦ AI API Copilot</span>
              <span className="qas-ai-drawer-sub">上下文：请求 · 响应 · Schema · 历史</span>
            </div>
            <button type="button" className="qas-icon-close" onClick={() => setAiOpen(false)} aria-label="关闭 AI Copilot">✕</button>
          </div>
          <div className="qas-ai-context">
            <span>当前请求</span>
            <span>最近响应</span>
            <span>OpenAPI</span>
            <span>环境变量</span>
            <span>历史失败</span>
          </div>
          <div className="qas-ai-messages">
            {aiMessages.map((message) => (
              <div key={message.id} className={message.role === 'user' ? 'qas-ai-msg is-user' : 'qas-ai-msg'}>
                <span className="qas-ai-msg-role">{message.role === 'user' ? '你' : 'AI'}</span>
                <p>{message.text}</p>
                {message.actions && (
                  <div className="qas-ai-msg-actions">
                    {message.actions.map((action) => (
                      <button key={action.id} type="button" onClick={() => handleAiAction(action.id)}>
                        {action.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {aiThinking && (
              <div className="qas-ai-msg is-thinking">
                <span className="qas-ai-msg-role">AI</span>
                <p><i /><i /><i /> 正在结合当前上下文分析…</p>
              </div>
            )}
          </div>
          <div className="qas-ai-suggestions">
            <button type="button" onClick={() => runAi('这条请求有哪些风险？')}>分析风险</button>
            <button type="button" onClick={() => runAi('帮我生成边界值用例')}>边界值用例</button>
            <button type="button" onClick={() => runAi('根据失败历史推荐回归范围')}>回归范围</button>
          </div>
          <form
            className="qas-ai-input"
            onSubmit={(e) => {
              e.preventDefault()
              runAi(aiInput)
            }}
          >
            <textarea
              rows={2}
              value={aiInput}
              onChange={(e) => setAiInput(e.target.value)}
              placeholder="问问 AI：为什么失败？如何补全参数？…"
              aria-label="AI 输入框"
            />
            <button type="submit" disabled={aiThinking || !aiInput.trim()}>
              发送
            </button>
          </form>
          <div className="qas-ai-footnote">AI 只生成建议；生产请求、资产保存仍需人工确认。</div>
        </aside>
      )}

      {toast && <div className="qas-toast" role="status">{toast}</div>}

      <Modal
        open={approvalOpen}
        title="确认发送生产环境请求"
        onClose={() => setApprovalOpen(false)}
        footer={
          <>
            <button type="button" className="qd-btn" onClick={() => setApprovalOpen(false)}>取消</button>
            <button type="button" className="qd-btn qd-btn-ok" onClick={confirmProduction}>确认发送一次</button>
          </>
        }
      >
        <div className="qas-approval-body">
          <div className="qas-approval-risk">高风险操作</div>
          <p>你即将向 <strong className="qas-mono">{env.baseUrl}{active.path}</strong> 发送一次 <strong>{active.method}</strong> 请求。</p>
          <p>生产环境保护要求人工确认。批准只放行本次执行，不会形成长期通行证；请求与响应会写入审计日志。</p>
          <label className="qas-confirm-check">
            <input type="checkbox" readOnly checked />
            我已确认目标环境、请求路径与数据范围
          </label>
        </div>
      </Modal>
    </div>
  )
}
