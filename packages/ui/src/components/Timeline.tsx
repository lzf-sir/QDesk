import type { Session, TimelineItem } from '../types'
import {
  ApprovalCard,
  DiffCard,
  PlanCard,
  ReflectionCard,
  ReportCard,
  ToolCallCard,
  UserCard,
} from './cards'
import { EmptyState } from './states'

interface Props {
  session: Session
  onApproval?: (itemId: string, decision: 'approved' | 'rejected') => void
}

function render(item: TimelineItem, onApproval?: Props['onApproval']) {
  switch (item.kind) {
    case 'user':
      return <UserCard item={item} />
    case 'plan':
      return <PlanCard item={item} />
    case 'tool':
      return <ToolCallCard item={item} />
    case 'reflection':
      return <ReflectionCard item={item} />
    case 'report':
      return <ReportCard item={item} />
    case 'approval':
      return <ApprovalCard item={item} onDecide={onApproval} />
    case 'diff':
      return <DiffCard item={item} />
  }
}

/**
 * 对话时间线：用户指令 / 计划 / 工具调用 / 反思 / 最终报告（+ 审批、变更审查）。
 * 空会话渲染空态引导。
 */
export function Timeline({ session, onApproval }: Props) {
  if (session.timeline.length === 0) {
    return (
      <EmptyState
        title="还没有消息"
        hint="在下方输入测试任务开始；输入 / 可呼出命令提示（示例）。"
      />
    )
  }

  return (
    <div className="qd-timeline" aria-label="对话时间线">
      {session.timeline.map((item) => (
        <div key={item.id}>{render(item, onApproval)}</div>
      ))}
    </div>
  )
}
