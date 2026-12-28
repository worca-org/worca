import { resolveAnswerSchema } from '../../../src/shared/forms/schema.mjs';
import { fileRefs } from '../../../src/shared/forms/answer.mjs';

export function previewAskFromDef(id, def) {
  const d = def && typeof def === 'object' && !Array.isArray(def) ? def : {};
  const data = d.example && typeof d.example === 'object' ? d.example : {};
  return {
    id: `preview:${id}`,
    askId: `preview:${id}`,
    kind: 'form',
    agent: null,
    nodeId: null,
    executionId: null,
    form: id,
    version: Number.isInteger(d.version) && d.version > 0 ? d.version : 1,
    title: (typeof d.title === 'string' && d.title.trim()) ? d.title : id,
    surface: d.surface === 'web' ? 'web' : 'any',
    data,
    layout: Array.isArray(d.layout) ? d.layout : [],
    answerSchema: resolveAnswerSchema(d.answer || {}, data),
    fileRefs: fileRefs(d.data || {}, data).map(({ path, rel }) => ({ path, rel })),
    files: [],
  };
}

export function previewFileUrl() {
  return null;
}
