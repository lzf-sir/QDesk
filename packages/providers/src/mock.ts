import type { Provider, ProviderRequest, ProviderResponse } from './types.js';

/**
 * 脚本形式：数组逐轮消费；函数形式每轮调用一次。
 * 函数返回永不落定的 Promise 可模拟挂起（用于超时熔断测试）。
 */
export type MockScript =
  | ProviderResponse[]
  | ((req: ProviderRequest) => ProviderResponse | Promise<ProviderResponse>);

/**
 * 确定性、离线的 Provider：按脚本返回，不发起任何网络请求。
 * 供单元测试与 `pnpm --filter agent-core demo` 使用。
 */
export class MockProvider implements Provider {
  private index = 0;

  constructor(private readonly script: MockScript) {}

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    if (Array.isArray(this.script)) {
      const next = this.script[this.index];
      if (!next) {
        throw new Error(`MockProvider 脚本已耗尽（第 ${this.index + 1} 次调用）`);
      }
      this.index += 1;
      return next;
    }
    return this.script(req);
  }
}
