import { randomBytes } from 'node:crypto';
import { buildApp, type AppDeps } from '../src/app.js';
import { openDb } from '../src/db/index.js';
import { DockerodePort } from '../src/server/docker/dockerode.js';

/** No network in tests: any icon download fails silently. */
export const noNetworkFetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;

export async function makeApp(over: Partial<AppDeps> = {}) {
  const deps: AppDeps = {
    version: '0.0.0-test',
    config: { secretKey: randomBytes(32), dataDir: '/tmp', port: 0, trustedProxies: [], lanCidrs: [], stacksDir: '/tmp/vigiarr-stacks-missing' },
    db: openDb(':memory:'),
    iconFetch: noNetworkFetch,
    // Tests must never talk to the host's Docker (CI runners have one): by default there is no daemon.
    docker: new DockerodePort('/nonexistent/vigiarr-test-no-docker.sock'),
    onvifMotionBackground: false,
    ...over,
  };
  const app = await buildApp(deps);
  return { app, deps };
}
