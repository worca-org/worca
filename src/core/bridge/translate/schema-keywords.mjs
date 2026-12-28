const UNSUPPORTED_KEYWORD_RE = /unsupported (?:json )?schema keyword[:\s]+["'`]?([A-Za-z$][\w$-]*)/i;
export function unsupportedSchemaKeyword(message) {
  const m = UNSUPPORTED_KEYWORD_RE.exec(String(message ?? ''));
  return m ? m[1] : null;
}

const SCHEMA_MAPS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'];
const SCHEMA_ONE = ['items', 'additionalProperties', 'additionalItems', 'contains', 'not', 'if', 'then', 'else', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems'];
const SCHEMA_LIST = ['anyOf', 'oneOf', 'allOf', 'prefixItems'];

export function dropSchemaKeywords(schema, drop) {
  if (Array.isArray(schema)) return schema.map((s) => dropSchemaKeywords(s, drop));
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (drop.has(k)) continue;
    if (SCHEMA_MAPS.includes(k) && v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = Object.fromEntries(Object.entries(v).map(([name, s]) => [name, dropSchemaKeywords(s, drop)]));
    } else if (SCHEMA_ONE.includes(k) || SCHEMA_LIST.includes(k)) {
      out[k] = dropSchemaKeywords(v, drop);
    } else {
      out[k] = v;
    }
  }
  return out;
}

const REFUSED_TOOL_RE = /\btool ["'`]([^"'`]+)["'`] parameter schema\b/i;
export function refusedToolName(message) {
  const m = REFUSED_TOOL_RE.exec(String(message ?? ''));
  return m ? m[1] : null;
}

export function withoutTools(body, names) {
  if (!body || !Array.isArray(body.tools) || !names || !names.size) return body;
  const toolName = (t) => (t && t.function ? t.function.name : t && t.name);
  return { ...body, tools: body.tools.filter((t) => !names.has(toolName(t))) };
}

export function withToolSchemaKeywordsDropped(body, drop) {
  if (!body || !Array.isArray(body.tools) || !drop || !drop.size) return body;
  const tools = body.tools.map((t) => {
    if (t && t.function && t.function.parameters) {
      return { ...t, function: { ...t.function, parameters: dropSchemaKeywords(t.function.parameters, drop) } };
    }
    if (t && t.parameters) return { ...t, parameters: dropSchemaKeywords(t.parameters, drop) };
    return t;
  });
  return { ...body, tools };
}
