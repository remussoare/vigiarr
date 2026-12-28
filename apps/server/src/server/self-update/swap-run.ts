import { DockerodePort } from '../docker/dockerode.js';
import { runSwapSteps, type SwapSpec } from './swap.js';

/**
 * Helper container entry point: `node apps/server/dist/server/self-update/swap-run.js`
 * with VIGIARR_SWAP_SPEC in the environment. Talks to the daemon through the mounted socket.
 * Exit code 0 = swap done; 1 = failed (and it rolled back by itself).
 */
const raw = process.env.VIGIARR_SWAP_SPEC;
if (!raw) {
  console.error('falta VIGIARR_SWAP_SPEC');
  process.exit(2);
}
const spec = JSON.parse(raw) as SwapSpec;
try {
  await runSwapSteps(new DockerodePort(), spec, (m) => console.log(m));
  process.exit(0);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
