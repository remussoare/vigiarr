import { describe, it, expect, afterEach } from 'vitest';
import { extractPortConflict, explainPortConflict } from '../src/server/docker/port-conflict.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { setLanguage } from '../src/i18n/index.js';

afterEach(() => {
  setLanguage('en');
});

describe('extractPortConflict', () => {
  it.each([
    [
      'Error response from daemon: failed to set up container networking: driver failed programming external connectivity: failed to bind host port for 127.0.0.1:8080:172.16.16.4:8085/tcp: address already in use',
      { hostPort: 8080, proto: 'tcp' },
    ],
    [
      'port for 127.0.0.1:8080:172.16.16.4:8085/tcp: address already in use',
      { hostPort: 8080, proto: 'tcp' },
    ],
    [
      'Bind for 0.0.0.0:3000 failed: port is already allocated',
      { hostPort: 3000, proto: 'tcp' },
    ],
    [
      'Bind for [::]:443 failed: port is already allocated',
      { hostPort: 443, proto: 'tcp' },
    ],
    [
      'listen udp 0.0.0.0:53: bind: address already in use',
      { hostPort: 53, proto: 'udp' },
    ],
    [
      'failed to bind host port 0.0.0.0:9090/tcp: address already in use',
      { hostPort: 9090, proto: 'tcp' },
    ],
  ])('parses %s', (raw, expected) => {
    expect(extractPortConflict(raw)).toEqual(expected);
  });

  it('returns null for unrelated errors', () => {
    expect(extractPortConflict('no space left on device')).toBeNull();
    expect(extractPortConflict('Container is already running')).toBeNull();
  });
});

describe('explainPortConflict', () => {
  it('identifies the occupying Docker container and its compose project in Spanish', async () => {
    setLanguage('es');
    const docker = new FakeDocker([
      {
        id: 'aaaaaaaaaaaa',
        name: 'poolflow-backend',
        image: 'node:22',
        labels: { 'com.docker.compose.project': 'poolflow' },
        ports: [{ public: 8080, private: 8085, type: 'tcp' }],
      },
    ]);

    const msg = await explainPortConflict(
      docker,
      'port for 127.0.0.1:8080:172.16.16.4:8085/tcp: address already in use',
    );
    expect(msg).toBe('El puerto 8080/tcp ya está en uso por el contenedor «poolflow-backend» (proyecto: poolflow)');
  });

  it('identifies the occupying container in English', async () => {
    setLanguage('en');
    const docker = new FakeDocker([
      {
        id: 'bbbbbbbbbbbb',
        name: 'nginx',
        image: 'nginx:latest',
        ports: [{ public: 8080, private: 80, type: 'tcp' }],
      },
    ]);

    const msg = await explainPortConflict(
      docker,
      'Bind for 0.0.0.0:8080 failed: port is already allocated',
    );
    expect(msg).toBe('Port 8080/tcp is already in use by container "nginx"');
  });

  it('reports host process when no Docker container publishes that port', async () => {
    setLanguage('es');
    const docker = new FakeDocker([
      {
        id: 'cccccccccccc',
        name: 'other',
        image: 'alpine',
        ports: [{ public: 9999, private: 80, type: 'tcp' }],
      },
    ]);

    const msg = await explainPortConflict(
      docker,
      'port for 127.0.0.1:8080:172.16.16.4:8085/tcp: address already in use',
    );
    expect(msg).toBe('El puerto 8080/tcp ya está en uso por otro proceso del servidor (fuera de Docker)');
  });
});
