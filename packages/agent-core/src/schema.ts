/**
 * 极简 JSON Schema 校验器（draft-07 常用子集）。
 *
 * 支持关键字：
 *   type（string 或数组）、enum、const、
 *   properties、required、additionalProperties（boolean 或 schema）、
 *   items、minItems、maxItems、
 *   minimum、maximum、minLength、maxLength、pattern、
 *   anyOf、oneOf、allOf
 *
 * 不支持的关键字（$ref、patternProperties 等）按“忽略”处理——
 * 这是 M1 的最小实现，不引入运行时依赖；需要完整规范时再换 ajv。
 */

export interface SchemaError {
  /** 出错路径，如 $.a.b[0] */
  path: string;
  message: string;
}

type Schema = Record<string, unknown>;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v; // object | string | boolean
}

function matchType(expected: string, v: unknown): boolean {
  const actual = typeOf(v);
  if (expected === "number") return actual === "number" || actual === "integer";
  if (expected === "integer") return actual === "integer";
  if (expected === "object") return actual === "object";
  if (expected === "array") return actual === "array";
  if (expected === "null") return actual === "null";
  return actual === expected;
}

function validateNode(schema: Schema, value: unknown, path: string, errors: SchemaError[]): void {
  // type
  const t = schema.type;
  if (t !== undefined) {
    const types: string[] = Array.isArray(t) ? (t as string[]) : [t as string];
    if (!types.some((ty) => matchType(ty, value))) {
      errors.push({ path, message: `expected type ${types.join("|")}, got ${typeOf(value)}` });
      return; // 类型都不对，后续关键字没有意义
    }
  }

  // enum / const
  if (Array.isArray(schema.enum)) {
    const ok = (schema.enum as unknown[]).some((e) => e === value);
    if (!ok) errors.push({ path, message: `value not in enum` });
  }
  if ("const" in schema && schema.const !== value) {
    errors.push({ path, message: `value must equal const` });
  }

  // string
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push({ path, message: `length ${value.length} < minLength ${schema.minLength}` });
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push({ path, message: `length ${value.length} > maxLength ${schema.maxLength}` });
    }
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) {
      errors.push({ path, message: `does not match pattern ${schema.pattern}` });
    }
  }

  // number
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push({ path, message: `${value} < minimum ${schema.minimum}` });
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push({ path, message: `${value} > maximum ${schema.maximum}` });
    }
  }

  // array
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push({ path, message: `${value.length} items < minItems ${schema.minItems}` });
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push({ path, message: `${value.length} items > maxItems ${schema.maxItems}` });
    }
    if (isPlainObject(schema.items)) {
      value.forEach((item, i) => validateNode(schema.items as Schema, item, `${path}[${i}]`, errors));
    }
  }

  // object
  if (isPlainObject(value)) {
    const props = isPlainObject(schema.properties) ? (schema.properties as Record<string, Schema>) : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required as string[]) {
        if (!(key in value)) {
          errors.push({ path, message: `missing required property "${key}"` });
        }
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (key in value && isPlainObject(propSchema)) {
        validateNode(propSchema, value[key], `${path}.${key}`, errors);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) {
          errors.push({ path, message: `unexpected property "${key}"` });
        }
      }
    } else if (isPlainObject(schema.additionalProperties)) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) {
          validateNode(schema.additionalProperties as Schema, value[key], `${path}.${key}`, errors);
        }
      }
    }
  }

  // 组合关键字
  if (Array.isArray(schema.allOf)) {
    for (const s of schema.allOf as Schema[]) {
      if (isPlainObject(s)) validateNode(s, value, path, errors);
    }
  }
  if (Array.isArray(schema.anyOf)) {
    const subs = (schema.anyOf as Schema[]).filter(isPlainObject);
    if (subs.length > 0 && !subs.some((s) => isValid(s, value))) {
      errors.push({ path, message: `does not match anyOf` });
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const subs = (schema.oneOf as Schema[]).filter(isPlainObject);
    const passCount = subs.filter((s) => isValid(s, value)).length;
    if (subs.length > 0 && passCount !== 1) {
      errors.push({ path, message: `matches ${passCount} oneOf subschemas, expected exactly 1` });
    }
  }
}

function isValid(schema: Schema, value: unknown): boolean {
  const errors: SchemaError[] = [];
  validateNode(schema, value, "$", errors);
  return errors.length === 0;
}

/** 校验一个值是否符合 schema；返回错误列表（空数组 = 通过）。 */
export function validateSchema(schema: Record<string, unknown>, value: unknown): SchemaError[] {
  const errors: SchemaError[] = [];
  if (!isPlainObject(schema)) {
    return [{ path: "$", message: "invalid schema: must be an object" }];
  }
  validateNode(schema, value, "$", errors);
  return errors;
}
