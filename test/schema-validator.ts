/**
 * Minimal dependency-free JSON Schema subset validator for repo-local contracts
 * (draft 2020-12 features used by docs/*.schema.json). Test-only.
 */
export interface JsonSchemaShape {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, JsonSchemaShape>;
  additionalProperties?: boolean;
  items?: JsonSchemaShape;
  minimum?: number;
  minLength?: number;
  pattern?: string;
}

export function schemaTypeMatches(value: unknown, type: string): boolean {
  if (type === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'null') return value === null;
  return typeof value === type;
}

export function validateAgainstSchema(value: unknown, schema: JsonSchemaShape, at = '$'): string[] {
  const errors: string[] = [];
  if (schema.const !== undefined && value !== schema.const) errors.push(`${at}: expected const ${JSON.stringify(schema.const)}`);
  if (schema.enum !== undefined && !schema.enum.some((allowed) => JSON.stringify(allowed) === JSON.stringify(value))) {
    errors.push(`${at}: expected one of ${schema.enum.map((allowed) => JSON.stringify(allowed)).join(', ')}`);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => schemaTypeMatches(value, type))) {
      errors.push(`${at}: expected type ${types.join('|')}`);
      return errors;
    }
  }
  if (typeof value === 'string' && schema.minLength !== undefined && value.length < schema.minLength) {
    errors.push(`${at}: string shorter than minLength ${schema.minLength}`);
  }
  if (typeof value === 'string' && schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
    errors.push(`${at}: string does not match pattern ${schema.pattern}`);
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) {
    errors.push(`${at}: number below minimum ${schema.minimum}`);
  }
  if (Array.isArray(value) && schema.items) {
    for (const [index, item] of value.entries()) errors.push(...validateAgainstSchema(item, schema.items, `${at}[${index}]`));
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) errors.push(`${at}: missing required ${key}`);
    }
    for (const [key, child] of Object.entries(record)) {
      const childSchema = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
      if (childSchema) errors.push(...validateAgainstSchema(child, childSchema, `${at}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${at}: unexpected property ${key}`);
    }
  }
  return errors;
}
