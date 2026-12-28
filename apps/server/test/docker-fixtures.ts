import { FakeDocker } from '../src/server/docker/fake.js';

const compose = (project: string, service: string) => ({ 'com.docker.compose.project': project, 'com.docker.compose.service': service });

export function demoDocker() {
  return new FakeDocker([
    { id: 'aaa111aaa111', name: 'sonarr', image: 'linuxserver/sonarr:latest', labels: compose('media', 'sonarr'), ports: [{ private: 8989, public: 8989 }] },
    { id: 'bbb222bbb222', name: 'radarr', image: 'linuxserver/radarr', labels: compose('media', 'radarr'), ports: [{ private: 7878, public: 7878 }] },
    { id: 'ccc333ccc333', name: 'foo_bar_1', image: 'foo', ports: [] },
    { id: 'ddd444ddd444', name: 'vigiarr', image: 'ghcr.io/vigiarr/vigiarr:latest', labels: compose('vigiarr', 'vigiarr') },
  ]);
}

