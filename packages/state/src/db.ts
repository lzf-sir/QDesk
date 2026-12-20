/**
 * SQLite 底层：打开、建表、JSON 编解码。
 *
 * 用 Node 内置的 node:sqlite，不引第三方依赖——
 * 状态层是「计算↔状态分离」的那一半，越轻越好换。
 */
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

const SCHEMA = `
CREATE TABLE IF NOT EXISTS triggers (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  at TEXT NOT NULL,
  labels TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  trigger_ids TEXT NOT NULL DEFAULT '[]',
  ticket_ids TEXT NOT NULL DEFAULT '[]',
  subscriber_worker_ids TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  mandate_id TEXT NOT NULL,
  assignee TEXT,
  trigger_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  suspended_reason TEXT,
  outcome TEXT,
  summary TEXT,
  needs_human INTEGER NOT NULL DEFAULT 0,
  question TEXT
);

CREATE TABLE IF NOT EXISTS mandates (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT '[]',
  intensity TEXT NOT NULL,
  policy_version TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  thread_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  PRIMARY KEY (thread_id, worker_id)
);

CREATE TABLE IF NOT EXISTS idempotency (
  key TEXT PRIMARY KEY,
  seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runner_tasks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  spec TEXT NOT NULL,
  env TEXT NOT NULL DEFAULT '{}',
  timeout_ms INTEGER NOT NULL,
  ticket_id TEXT,
  thread_id TEXT,
  state TEXT NOT NULL,
  runner_id TEXT,
  lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  result TEXT
);

CREATE TABLE IF NOT EXISTS runners (
  id TEXT PRIMARY KEY,
  capabilities TEXT NOT NULL DEFAULT '[]',
  capacity INTEGER NOT NULL DEFAULT 1,
  labels TEXT NOT NULL DEFAULT '{}',
  last_seen_at TEXT NOT NULL,
  online INTEGER NOT NULL DEFAULT 1
);
`

/** 打开数据库；file 路径时开 WAL（并发读写更稳），':memory:' 用于测试 */
export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');
  }
  db.exec(SCHEMA);
  return db
}

export function encode(value: unknown): string {
  return JSON.stringify(value ?? null)
}

export function decode<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback
  try {
    const parsed = JSON.parse(raw) as T
    return parsed ?? fallback
  } catch {
    return fallback
  }
}