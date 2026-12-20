/**
 * OpenAPI / Swagger 解析：把接口定义变成**接口清单**（ApiEndpoint[]）。
 *
 * 支持 OpenAPI 3.x（components/schemas）与 Swagger 2.0（definitions），
 * 只做本地 $ref 解析——测试工作台面对的是自家仓库里的定义，不需要远程解析。
 */
import type { ApiEndpoint, ApiParameter, HttpMethod, JsonSchema } from './types.js';

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 解析本地 $ref（#/components/schemas/X、#/definitions/X） */
export function resolveRef(doc: unknown, node: unknown): unknown {
  let current = node;
  let guard = 0;
  while (isRecord(current) && typeof current['$ref'] === 'string' && guard < 16) {
    const ref = current['$ref'] as string;
    const parts = ref.replace(/^#\//, '').split('/');
    let cursor: unknown = doc;
    for (const part of parts) {
      cursor = isRecord(cursor) ? cursor[part] : undefined;
      if (cursor === undefined) return undefined;
    }
    current = cursor;
    guard += 1;
  }
  return current;
}

function toSchema(doc: unknown, raw: unknown): JsonSchema | undefined {
  const node = resolveRef(doc, raw);
  if (!isRecord(node)) return undefined;
  const schema: JsonSchema = {};
  const type = node['type'];
  if (typeof type === 'string') schema.type = type;
  const format = node['format'];
  if (typeof format === 'string') schema.format = format;
  const props = node['properties'];
  if (isRecord(props)) {
    schema.properties = {};
    for (const [key, value] of Object.entries(props)) {
      const child = toSchema(doc, value);
      if (child) schema.properties[key] = child;
    }
  }
  const required = node['required'];
  if (Array.isArray(required)) {
    schema.required = required.filter((r): r is string => typeof r === 'string');
  }
  const items = node['items'];
  if (items !== undefined) {
    const child = toSchema(doc, items);
    if (child) schema.items = child;
  }
  const en = node['enum'];
  if (Array.isArray(en)) schema.enum = en;
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength'] as const) {
    const v = node[key];
    if (typeof v === 'number') schema[key] = v;
  }
  if ('example' in node) schema.example = node['example'];
  if ('default' in node) schema.default = node['default'];
  if (typeof node['nullable'] === 'boolean') schema.nullable = node['nullable'];
  return schema;
}

function toParameters(doc: unknown, raw: unknown): ApiParameter[] {
  if (!Array.isArray(raw)) return [];
  const out: ApiParameter[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const name = item['name'];
    const location = item['in'];
    if (typeof name !== 'string') continue;
    if (location !== 'path' && location !== 'query' && location !== 'header' && location !== 'cookie') {
      continue;
    }
    const schema = toSchema(doc, item['schema']) ?? {};
    out.push({
      name,
      in: location,
      required: item['required'] === true || location === 'path',
      schema,
    });
  }
  return out;
}

/** 主成功状态码（没有就取第一个 2xx） */
export function primarySuccessCode(responses: Record<string, JsonSchema>): number {
  const codes = Object.keys(responses)
    .map((c) => Number(c))
    .filter((c) => Number.isFinite(c));
  const twoXX = codes.filter((c) => c >= 200 && c < 300).sort((a, b) => a - b);
  if (twoXX.length > 0) return twoXX[0];
  return 200;
}

/** 解析接口定义 → 接口清单 */
export function parseOpenApi(doc: unknown): ApiEndpoint[] {
  if (!isRecord(doc)) return [];
  const paths = doc['paths'];
  if (!isRecord(paths)) return [];

  const globalParams = toParameters(doc, doc['parameters']);
  const out: ApiEndpoint[] = [];

  for (const [path, pathItem] of Object.entries(paths)) {
    if (!isRecord(pathItem)) continue;
    const pathParams = toParameters(doc, pathItem['parameters']);
    const shared = [...globalParams, ...pathParams];

    for (const [method, operation] of Object.entries(pathItem)) {
      if (!METHODS.includes(method.toUpperCase() as HttpMethod)) continue;
      if (!isRecord(operation)) continue;
      const op = method.toUpperCase() as HttpMethod;

      const parameters = [...shared, ...toParameters(doc, operation['parameters'])];

      // 请求体：3.x 的 requestBody，或 2.0 的 body 参数
      let requestBody: JsonSchema | undefined;
      const rb = operation['requestBody'];
      if (isRecord(rb)) {
        const content = rb['content'];
        if (isRecord(content)) {
          const json = content['application/json'] ?? content[Object.keys(content)[0] ?? ''];
          if (isRecord(json)) requestBody = toSchema(doc, json['schema']);
        }
      } else {
        const bodyParam = parameters.find((p) => p.in === ('body' as unknown as ApiParameter['in']));
        if (bodyParam) requestBody = bodyParam.schema;
      }

      // 响应
      const responses: Record<string, JsonSchema> = {};
      const rawResponses = operation['responses'];
      if (isRecord(rawResponses)) {
        for (const [code, resp] of Object.entries(rawResponses)) {
          if (!isRecord(resp)) continue;
          const content = resp['content'];
          if (isRecord(content)) {
            const json = content['application/json'];
            if (isRecord(json)) {
              const schema = toSchema(doc, json['schema']);
              if (schema) responses[code] = schema;
              continue;
            }
          }
          const schema2 = toSchema(doc, resp['schema']);
          if (schema2) responses[code] = schema2;
        }
      }

      const tags = Array.isArray(operation['tags'])
        ? operation['tags'].filter((t): t is string => typeof t === 'string')
        : [];

      // 鉴权：security 非空，或声明了 Authorization 头
      const security = operation['security'];
      const hasSecurity = Array.isArray(security) ? security.length > 0 : false;
      const hasAuthHeader = parameters.some(
        (p) => p.in === 'header' && p.name.toLowerCase() === 'authorization',
      );

      out.push({
        id: `${op} ${path}`,
        method: op,
        path,
        summary: typeof operation['summary'] === 'string' ? operation['summary'] : undefined,
        description:
          typeof operation['description'] === 'string' ? operation['description'] : undefined,
        operationId:
          typeof operation['operationId'] === 'string' ? operation['operationId'] : undefined,
        tags,
        parameters: parameters.filter((p) => p.in !== ('body' as unknown as ApiParameter['in'])),
        requestBody,
        responses,
        secured: hasSecurity || hasAuthHeader,
        idempotent: op === 'GET' || op === 'HEAD' || op === 'PUT' || op === 'DELETE' || op === 'OPTIONS',
      });
    }
  }

  return out;
}