import type { Event } from '../src/types.js';

export const baseBudget = {
  maxSteps: 10,
  stepTimeoutMs: 1000,
  totalTimeoutMs: 5000,
  maxTokens: 10000,
};

export async function collect(run: AsyncIterable<Event>): Promise<Event[]> {
  const out: Event[] = [];
  for await (const e of run) out.push(e);
  return out;
}

export function types(events: Event[]): string[] {
  return events.map((e) => e.type);
}

export function payloadOf(events: Event[], type: string): Record<string, unknown>[] {
  return events.filter((e) => e.type === type).map((e) => e.payload);
}
