import { describe, expect, it } from 'vitest';
import { Watchdog, defaultWatchdogChecks, noProgressCheck, repetitiveCallsCheck, eventStormCheck } from '../src/index.js';

const NOW = '2026-12-20T12:00:00.000Z';

describe('Watchdog', () => {
  it('检测到长时间无进展的 Worker', () => {
    const findings = noProgressCheck().run({
      now: NOW,
      workers: [
        { workerId: 'wk-a1', startedAt: NOW, lastProgressAt: '2026-12-20T11:00:00.000Z' },
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].check).toBe('no-progress');
    expect(findings[0].action).toBeTruthy();
  });

  it('检测原地打转：反复调用同一工具', () => {
    const findings = repetitiveCallsCheck().run({
      now: NOW,
      workers: [
        {
          workerId: 'wk-a1',
          startedAt: NOW,
          lastProgressAt: NOW,
          recentCalls: ['http_get:/api/a', 'http_get:/api/a', 'http_get:/api/a'],
        },
      ],
    });
    expect(findings[0].check).toBe('repetitive-calls');
  });

  it('检测事件风暴', () => {
    const findings = eventStormCheck().run({
      now: NOW,
      workers: [],
      triggerRatePerMinute: 60,
      baselineTriggerRate: 5,
    });
    expect(findings[0].check).toBe('event-storm');
  });

  it('一切正常时不报问题', async () => {
    const wd = new Watchdog(defaultWatchdogChecks());
    const findings = await wd.sweep({
      now: NOW,
      workers: [{ workerId: 'wk-a1', startedAt: NOW, lastProgressAt: NOW }],
      triggerRatePerMinute: 1,
      baselineTriggerRate: 5,
    });
    expect(findings).toEqual([]);
  });
});