import { graphNeedsRepo } from '../workflows.mjs';

export function testTargetOf(graph, registry) {
  return { testable: true, reason: null, needsProject: graphNeedsRepo(graph, registry) };
}

export function exampleReadiness({ needsProject, example, state }) {
  if (!example || !example.project) return needsProject ? { ready: false, reason: 'pick-project' } : { ready: true, reason: null };
  return state === 'ok' ? { ready: true, reason: null } : { ready: false, reason: state || 'not-registered' };
}

export function tryTitle(example, tryNo) {
  return `Test: ${example.name} · try ${tryNo}`;
}

export function tryRunBody(example, files, { workflowId, tryNo, mock = false, quick = false, project = null }) {
  return {
    ...(project ? { projectDir: project.copyDir, sourceBranch: project.startCommit } : { noProject: true }),
    workflowId,
    prompt: example.request,
    title: quick ? `Quick check: ${example.name}` : tryTitle(example, tryNo),
    extras: (files || []).map((f) => ({ name: f.name, dataBase64: Buffer.from(f.data).toString('base64') })),
    ...(mock || quick ? { mock: true } : {}),
  };
}
