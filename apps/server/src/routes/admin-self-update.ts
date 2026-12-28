import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { dockerError } from './server.js';
import { launchSelfUpdate } from '../server/self-update/update.js';
import { DockerBusyError, DockerUnavailableError, NotFoundError, isSelfContainer, nameOf } from '../server/docker/actions.js';
import { NoBackupError } from '../server/docker/update-run.js';
import { markPanelAction } from '../server/docker/watcher.js';
import { logAudit } from '../audit/log.js';
import type { AppDeps } from '../app.js';

/** /api/admin/self-update: update, roll back and restart Vigiarr from the panel (administrator only). */
export async function adminSelfUpdateRoutes(app: FastifyInstance, deps: AppDeps) {
  const apply = (kind: 'update' | 'rollback') => async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await launchSelfUpdate({ ...deps, docker: deps.docker! }, req.user!, kind);
      return reply.code(202).send({ started: true });
    } catch (e) {
      if (e instanceof NoBackupError) return reply.code(409).send({ error: 'no_backup' });
      if (e instanceof DockerBusyError) return reply.code(409).send({ error: 'busy' });
      return dockerError(e, reply);
    }
  };
  // 202 right away: the swap is done by the helper and the panel dies midway.
  // The web polls /api/health until it sees the new startup; the result is recorded in the activity log.
  app.post('/self-update/update', apply('update'));
  app.post('/self-update/rollback', apply('rollback'));

  /** Restarts the Vigiarr container itself: responds 202 first so the browser gets the reply before SIGTERM. */
  app.post('/self-update/restart', async (req, reply) => {
    const docker = deps.docker!;
    try {
      if (!(await docker.ping())) throw new DockerUnavailableError();
      const list = await docker.listContainers();
      const self = list.find((c) => isSelfContainer(c, docker.selfId()));
      if (!self) throw new NotFoundError();
      const name = nameOf(self);
      if (deps.dockerLocks?.has(name)) throw new DockerBusyError();
      markPanelAction(deps, name, 'restart');
      logAudit(deps.db, { userId: req.user!.id, action: 'docker.self_restart', target: `container:${name}` }, deps.clock);
      const timer = setTimeout(() => {
        void docker.restart(self.Id).catch(() => undefined);
      }, 300);
      timer.unref?.();
      return reply.code(202).send({ started: true });
    } catch (e) {
      if (e instanceof DockerBusyError) return reply.code(409).send({ error: 'busy' });
      return dockerError(e, reply);
    }
  });
}
