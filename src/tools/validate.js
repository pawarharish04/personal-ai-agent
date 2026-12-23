// Minimal JSON-schema validation for tool params (no extra dependency).
// Validates required fields and primitive types; rejects unknown types loudly
// so the model can retry instead of executing with garbage params.

function typeOf(v) {
  if (Array.isArray(v)) return 'array';
  if (v === null) return 'null';
  return typeof v; // string | number | boolean | object | undefined
}

function validateParams(schema, params) {
  const errors = [];
  const input = schema && schema.input_schema ? schema.input_schema : {};
  const props = input.properties || {};
  const required = input.required || [];
  const p = params && typeof params === 'object' ? params : {};

  for (const key of required) {
    if (p[key] === undefined || p[key] === null || p[key] === '') {
      errors.push(`missing required parameter '${key}'`);
    }
  }
  for (const [key, spec] of Object.entries(props)) {
    if (p[key] === undefined || p[key] === null) continue;
    const expected = spec.type;
    if (!expected) continue;
    const actual = typeOf(p[key]);
    if (expected === 'number' && actual !== 'number') errors.push(`'${key}' must be a number`);
    else if (expected === 'integer' && !(actual === 'number' && Number.isInteger(p[key]))) errors.push(`'${key}' must be an integer`);
    else if (expected === 'string' && actual !== 'string') errors.push(`'${key}' must be a string`);
    else if (expected === 'boolean' && actual !== 'boolean') errors.push(`'${key}' must be a boolean`);
    else if (expected === 'array' && actual !== 'array') errors.push(`'${key}' must be an array`);
    else if (expected === 'object' && actual !== 'object') errors.push(`'${key}' must be an object`);
  }
  return { valid: errors.length === 0, errors };
}

module.exports = { validateParams };
