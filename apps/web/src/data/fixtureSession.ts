/**
 * 消费 docs/contracts/fixtures/m1-demo-events.json（M1 事件契约），
 * 转成界面 Session 形状渲染。
 *
 * 事件 → 视图的映射已抽到 eventsToTimeline.ts（与真实后端会话共用）；
 * 本文件只负责喂 fixture 数据，以及 fixture 自己的状态/预览口径——
 * 它是契约演示，输出不随后端演进而变。
 */
import type { Session } from '@qdesk/ui'
import fixture from '../../../../docs/contracts/fixtures/m1-demo-events.json'
import { buildSessionFromEvents, type ContractEvent } from './eventsToTimeline'

interface FixtureData {
  session: {
    id: string
    workbench: string
    title: string
    createdAt: string
    status: string
  }
  events: ContractEvent[]
}

const data = fixture as unknown as FixtureData

/** 把契约事件流折叠成界面 Session（工具 call/result 合并为一张卡） */
export function buildSessionFromFixture(): Session {
  const statusMap: Record<string, Session['status']> = {
    done: 'done',
    running: 'running',
    idle: 'draft',
    error: 'attention',
    awaiting_approval: 'attention',
  }

  return buildSessionFromEvents(
    {
      id: data.session.id,
      workbench: data.session.workbench,
      title: data.session.title,
      createdAt: data.session.createdAt,
      status: statusMap[data.session.status] ?? 'done',
      previewFallback: '契约 fixture 事件流',
    },
    data.events,
  )
}
