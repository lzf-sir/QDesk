import type { ToolDef } from './types.js';

/** 示例工具：回显 text（low risk），供 demo 与测试驱动最小工具循环 */
export const echoTool: ToolDef = {
  name: 'echo',
  description: '回显传入的 text，用于演示最小工具循环',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要回显的文本' },
    },
    required: ['text'],
  },
  risk: 'low',
  handler: async (args) => {
    const text = (args as { text?: unknown }).text;
    return typeof text === 'string' ? text : JSON.stringify(args);
  },
};
