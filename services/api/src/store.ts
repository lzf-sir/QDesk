/**
 * 会话存储。
 *
 * M1 只有内存实现 InMemorySessionStore；路由只依赖 SessionStore 接口，
 * 后续换 SQLite/外部存储时实现同一接口即可，路由与测试不用改。
 * 接口方法返回 Promise，为异步存储实现预留。
 */
import { randomUUID } from "node:crypto";
import type { Event } from "agent-core";
import type { WorkbenchId } from "./types.js";

/** 会话内一条消息。assistant 消息携带该次 createAgent().run() 收集到的事件流。 */
export interface SessionMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** ISO 时间戳。 */
  at: string;
  /** assistant 消息：本轮完整事件流（seq 从 1 单调递增，契约见 m1-event-contract.md）。 */
  events?: Event[];
}

export interface Session {
  id: string;
  workbench: WorkbenchId;
  title: string;
  /** ISO 时间戳。 */
  createdAt: string;
  /** ISO 时间戳；有新消息时更新。 */
  updatedAt: string;
  messages: SessionMessage[];
}

export interface CreateSessionInput {
  workbench: WorkbenchId;
  title: string;
}

export interface AppendMessageInput {
  role: SessionMessage["role"];
  content: string;
  events?: Event[];
}

export interface SessionStore {
  create(input: CreateSessionInput): Promise<Session>;
  /** 按工作台列出会话（每台独立列表），最新更新在前。 */
  list(workbench: WorkbenchId): Promise<Session[]>;
  get(id: string): Promise<Session | undefined>;
  appendMessage(sessionId: string, input: AppendMessageInput): Promise<SessionMessage>;
}

function now(): string {
  return new Date().toISOString();
}

function cloneSession(s: Session): Session {
  return { ...s, messages: [...s.messages] };
}

/** 内存实现：进程内 Map，重启即失（M1 预期行为）。 */
export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, Session>();

  async create(input: CreateSessionInput): Promise<Session> {
    const ts = now();
    const session: Session = {
      id: randomUUID(),
      workbench: input.workbench,
      title: input.title,
      createdAt: ts,
      updatedAt: ts,
      messages: [],
    };
    this.sessions.set(session.id, session);
    return cloneSession(session);
  }

  async list(workbench: WorkbenchId): Promise<Session[]> {
    return [...this.sessions.values()]
      .filter((s) => s.workbench === workbench)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(cloneSession);
  }

  async get(id: string): Promise<Session | undefined> {
    const s = this.sessions.get(id);
    return s ? cloneSession(s) : undefined;
  }

  async appendMessage(sessionId: string, input: AppendMessageInput): Promise<SessionMessage> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`session not found: ${sessionId}`);
    const message: SessionMessage = {
      id: randomUUID(),
      role: input.role,
      content: input.content,
      at: now(),
      ...(input.events ? { events: input.events } : {}),
    };
    s.messages.push(message);
    s.updatedAt = message.at;
    return { ...message };
  }
}
