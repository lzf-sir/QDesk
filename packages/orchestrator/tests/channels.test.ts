import { describe, expect, it } from 'vitest';
import { countWords, notification, trimForChannel } from '../src/index.js';

describe('多信道裁剪', () => {
  it('IM 单次回复不超过 100 词', () => {
    const long = '字'.repeat(200);
    const trimmed = trimForChannel(long, 'im');
    expect(countWords(trimmed)).toBeLessThanOrEqual(101); // 末尾省略号
    expect(trimmed.endsWith('…')).toBe(true);
  });

  it('看板渠道不裁剪', () => {
    const long = '字'.repeat(200);
    expect(trimForChannel(long, 'board')).toBe(long);
  });

  it('中英混排按词计数', () => {
    expect(countWords('登录失败 login failed')).toBe(4 + 2);
  });

  it('通知对象带渠道与词数', () => {
    const note = notification('接口回归 3/58 失败', 'im');
    expect(note.channel).toBe('im');
    expect(note.wordCount).toBeGreaterThan(0);
  });
});