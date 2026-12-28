import { realpathSync } from 'node:fs';
import type { DockerPort } from '../docker/port.js';

export interface LinkCandidate {
  name: string;
  state: string;
  project: string | null;
  workingDir: string | null;
}

export interface LinkedContainer {
  id: string;
  name: string;
  state: string;
  status: string;
  service: string | null;
}

export interface LinkedInfo {
  total: number;
  running: number;
  stopped: number;
  drift: boolean;
  verified: number;
  candidates: LinkCandidate[];
  containers: LinkedContainer[];
}

export interface LinkageOptions {
  composeProjectName?: string | null;
}

export interface LinkageDeps {
  docker?: DockerPort;
}

/**
 * Linking by real evidence (Compose labels and ID), never by guessing names.
 * - Verified: `working_dir` resolves to the project's real directory.
 * - Unverified / mismatch candidate: the `com.docker.compose.project` label matches
 *   the project name or its `composeProjectName`, but the working_dir differs or is missing.
 *   Shown as "unverified" for explicit review without modifying the resource.
 */
export async function linkage(
  deps: LinkageDeps,
  stacksDir: string,
  project: string,
  composeMtime: number | null,
  options?: LinkageOptions,
): Promise<LinkedInfo> {
  const info: LinkedInfo = { total: 0, running: 0, stopped: 0, drift: false, verified: 0, candidates: [], containers: [] };
  if (!deps.docker) return info;
  let raws;
  try {
    raws = await deps.docker.listContainers();
  } catch {
    return info;
  }
  let projectReal: string | null = null;
  try {
    projectReal = realpathSync(`${stacksDir}/${project}`);
  } catch {
    /* noop */
  }
  const effectiveComposeName = options?.composeProjectName?.trim() || null;
  for (const c of raws) {
    const labels = (c.Labels ?? {}) as Record<string, string>;
    const composeProject = labels['com.docker.compose.project'] ?? null;
    const workingDir = labels['com.docker.compose.project.working_dir'] ?? null;
    let verified = false;
    if (workingDir && projectReal) {
      try {
        verified = realpathSync(workingDir) === projectReal;
      } catch {
        verified = false;
      }
    }
    if (verified) {
      info.total++;
      info.verified++;
      if (c.State === 'running') info.running++;
      else info.stopped++;
      const service = labels['com.docker.compose.service'] ?? null;
      const name = (c.Names?.[0] ?? c.Id).replace(/^\//, '');
      info.containers.push({ id: c.Id, name, state: c.State, status: c.Status ?? '', service });
      // Approximate drift: the compose changed after the container was created.
      if (composeMtime !== null && typeof c.Created === 'number' && c.Created * 1000 < composeMtime) info.drift = true;
    } else if (
      composeProject &&
      (composeProject === project || (effectiveComposeName !== null && composeProject === effectiveComposeName))
    ) {
      info.candidates.push({ name: (c.Names?.[0] ?? c.Id).replace(/^\//, ''), state: c.State, project: composeProject, workingDir });
    }
  }
  return info;
}

