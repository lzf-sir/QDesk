/**
 * 服务入口：node dist/index.js（或 pnpm dev）。
 * 端口 PORT（默认 3000）、监听地址 HOST（默认 127.0.0.1）。
 * 日志不输出任何 API key（key 只在 provider 内部使用）。
 */
import { buildServer } from "./server.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";

const app = buildServer({ logger: true });

app
  .listen({ port, host })
  .then((addr) => {
    app.log.info(`QDesk API listening on ${addr}`);
  })
  .catch((err: unknown) => {
    app.log.error(err);
    process.exit(1);
  });
