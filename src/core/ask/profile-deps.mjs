import { readProjectProfile } from '../project-profile.mjs';
import { listProjects } from '../projects.mjs';

export function defaultProfileDeps() {
  return {
    profile: {
      known: async (key) => { try { return (await listProjects()).some((p) => p.key === key); } catch { return false; } },
      read: (key) => { try { return readProjectProfile(key); } catch { return null; } },
    },
  };
}
