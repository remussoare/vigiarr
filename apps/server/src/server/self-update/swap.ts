import type { DockerPort } from '../docker/port.js';

/**
 * Swap of Vigiarr itself, run by the helper container (not by the panel,
 * which dies when it stops itself). The old one is kept stopped; the next update deletes it
 * at start (the image backup is still valid for rolling back).
 */

export interface SwapSpec {
  oldId: string;
  oldName: string;
  oldSuffix: string;
  /** Ref of the new image (for the container being created). */
  image: string;
  /** Full create body (with name) computed by the panel with cloneOptions. */
  create: Record<string, unknown>;
  extraNetworks: [string, Record<string, unknown>][];
  /** The helper deletes itself on successful completion (by name: it does not exist yet when the spec is created). */
  helperName: string;
  healthTimeoutMs: number;
}

export type SwapLog = (msg: string) => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const codeOf = (e: unknown) => (e as { statusCode?: number }).statusCode;

/** Waits for the new one to be running and healthy (without a healthcheck, running is enough). */
async function waitHealthy(docker: DockerPort, id: string, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  for (;;) {
    const ins = await docker.inspectContainer(id).catch(() => null);
    const st = ins?.State;
    if (st?.Running) {
      const h = st.Health?.Status;
      if (!h || h === 'healthy') return true;
    } else if (st && st.FinishedAt && Date.parse(st.FinishedAt) > t0 && (st.ExitCode ?? 0) !== 0) {
      return false; // // died on startup: nothing to wait for
    }
    if (Date.now() - t0 > timeoutMs) return false;
    await sleep(3000);
  }
}

/** Restart policy the original had (the create copy keeps it). */
const policyOf = (spec: SwapSpec) => (spec.create.HostConfig as { RestartPolicy?: { Name?: string } } | undefined)?.RestartPolicy?.Name;

/**
 * Replaces the panel with the new one. Whatever happens, the helper deletes itself when done: if it fails,
 * too (otherwise it would stay stopped forever).
 */
export async function runSwapSteps(docker: DockerPort, spec: SwapSpec, log: SwapLog = () => undefined): Promise<void> {
  try {
    await swap(docker, spec, log);
  } catch (e) {
    await docker.removeContainer(spec.helperName, { force: true }).catch(() => undefined);
    throw e;
  }
}

async function swap(docker: DockerPort, spec: SwapSpec, log: SwapLog): Promise<void> {
  const oldName = `${spec.oldName}${spec.oldSuffix}`;
  const policy = policyOf(spec);
  let renamed = false;
  let newId: string | undefined;
  try {
    log(`Parar ${spec.oldName}`);
    try {
      await docker.stop(spec.oldId);
    } catch (e) {
      if (codeOf(e) !== 304) throw e; // // 304 = already stopped
    }
    log('Renombrar el viejo');
    await docker.renameContainer(spec.oldId, oldName);
    renamed = true;
    // The old one stays stopped: with its restart policy it could start by itself when the server reboots and clash on ports.
    await docker.updateRestartPolicy(spec.oldId, 'no').catch(() => undefined);
    log('Crear el contenedor nuevo');
    newId = await docker.createContainer(spec.create);
    if (spec.extraNetworks.length) {
      log('Conectar las redes');
      for (const [net, cfg] of spec.extraNetworks) await docker.connectNetwork(net, newId, cfg);
    }
    log('Arrancar');
    await docker.start(newId);
    log('Esperando a que arranque bien');
    if (!(await waitHealthy(docker, newId, spec.healthTimeoutMs))) throw new Error('el nuevo contenedor no arranca bien');
    log('Listo');
    await docker.removeContainer(spec.helperName, { force: true }).catch(() => undefined);
  } catch (e) {
    // Automatic rollback: remove the half-created new one, give the name and policy back to the old one and start it.
    log('Algo falló: volviendo atrás solo');
    if (newId) await docker.removeContainer(newId, { force: true }).catch(() => undefined);
    if (renamed) {
      await docker.renameContainer(spec.oldId, spec.oldName).catch(() => undefined);
      if (policy) await docker.updateRestartPolicy(spec.oldId, policy).catch(() => undefined);
    }
    await docker.start(spec.oldId).catch(() => undefined);
    throw e;
  }
}
