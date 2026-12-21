/**
 * 事件源适配器：CI 负载 → Trigger。
 *
 * 重点验证三件事：
 *   ① 认得出 GitHub / GitLab / 通用三种形状
 *   ② 幂等键按**运行**聚合（一次 CI 只闭环一次）
 *   ③ 正文携带的是**机器可读**的任务负载（Worker 与会话流共用同一套工具）
 */
import { describe, expect, it } from 'vitest';
import { ciFailureToTrigger, parseCiFailure } from '../src/index.js';

describe('CI 负载适配', () => {
  it('GitHub workflow_run 失败 → 规整的失败事件', () => {
    const f = parseCiFailure({
      action: 'completed',
      workflow_run: {
        id: 998,
        conclusion: 'failure',
        head_branch: 'feat/login',
        name: 'API 回归',
        repository: { full_name: 'org/qdesk' },
      },
    });
    expect(f).not.toBeNull();
    expect(f!.system).toBe('github');
    expect(f!.runId).toBe('998');
    expect(f!.threadKey).toBe('branch:feat-login');
    expect(f!.project).toBe('org/qdesk');
  });

  it('GitHub 成功/跳过不构成失败事件', () => {
    expect(
      parseCiFailure({
        action: 'completed',
        workflow_run: { id: 1, conclusion: 'success', head_branch: 'main' },
      }),
    ).toBeNull();
  });

  it('GitLab pipeline 失败 → 规整的失败事件', () => {
    const f = parseCiFailure({
      object_kind: 'pipeline',
      object_attributes: {
        id: 77,
        status: 'failed',
        ref: 'main',
        project: { path_with_namespace: 'org/qdesk' },
      },
    });
    expect(f!.system).toBe('gitlab');
    expect(f!.runId).toBe('77');
    expect(f!.project).toBe('org/qdesk');
  });

  it('通用负载：缺 runId 不认', () => {
    expect(parseCiFailure({ caseName: 'x' })).toBeNull();
    expect(parseCiFailure('not an object')).toBeNull();
  });

  it('通用负载：顶层字段可覆盖系统字段（中继补齐 spec/baseUrl）', () => {
    const f = parseCiFailure({
      workflow_run: { id: 5, conclusion: 'failure', head_branch: 'main' },
      runId: 'run-5',
      baseUrl: 'http://127.0.0.1:9000',
      env: 'staging',
      specText: '{"openapi":"3.0.0"}',
    });
    expect(f!.runId).toBe('run-5');
    expect(f!.baseUrl).toBe('http://127.0.0.1:9000');
    expect(f!.env).toBe('staging');
    expect(f!.specText).toContain('openapi');
  });
});

describe('失败事件 → Trigger', () => {
  const failure = {
    system: 'generic' as const,
    runId: 'run-42',
    caseName: 'POST /api/login 断言失败',
    threadKey: 'feature:login',
    project: 'qdesk',
    env: 'staging' as const,
    baseUrl: 'http://127.0.0.1:9000',
  };

  it('幂等键按运行聚合：同一运行的多个失败只闭环一次', () => {
    const a = ciFailureToTrigger(failure);
    const b = ciFailureToTrigger({ ...failure, caseName: '另一个用例失败' });
    expect(a.idempotencyKey).toBe('ci:generic:run-42');
    expect(b.idempotencyKey).toBe(a.idempotencyKey);
    // 但两条事件仍可区分（标题、labels、id 不同）
    expect(b.id).not.toBe(a.id);
    expect(b.labels?.caseName).toBe('另一个用例失败');
  });

  it('正文是机器可读的任务负载（Worker 能直接解析）', () => {
    const t = ciFailureToTrigger(failure);
    const payload = JSON.parse(t.body) as Record<string, unknown>;
    expect(payload.baseUrl).toBe('http://127.0.0.1:9000');
    expect(payload.env).toBe('staging');
    expect(payload.caseName).toBe('POST /api/login 断言失败');
    expect(payload.runId).toBe('run-42');
  });

  it('缺 baseUrl 时用兜底地址', () => {
    const t = ciFailureToTrigger({ ...failure, baseUrl: undefined }, { baseUrl: 'http://fallback' });
    expect(JSON.parse(t.body).baseUrl).toBe('http://fallback');
  });

  it('生产环境带 env=prod 标签（Router 据此把授权抬到 external）', () => {
    const t = ciFailureToTrigger({ ...failure, env: 'prod' });
    expect(t.labels?.env).toBe('prod');
  });
});