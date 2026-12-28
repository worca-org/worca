import { describeExecEnvs } from '../../../src/core/exec-env/index.mjs';

export function register(app, ctx) {
app.get('/api/exec-envs', (_req, res) => { res.json({ execEnvs: describeExecEnvs() }); });
}
