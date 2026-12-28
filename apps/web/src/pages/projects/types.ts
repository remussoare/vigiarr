export type ProjectStatus = 'running' | 'stopped' | 'partial' | 'unknown' | 'unlinked';

export interface ProjectDeploySummary {
  strategy: string;
  pollMode: string;
  webhookEnabled: boolean;
  lastStatus: string | null;
  lastDeployedAt: number | null;
  lastCommit: string | null;
}

export interface ProjectListItem {
  id?: string;
  name: string;
  displayName?: string;
  path?: string;
  composeProjectName?: string | null;
  composeFile: string | null;
  ambiguousCompose: string[];
  hasDockerfile: boolean;
  hasEnv: boolean;
  fileCount: number;
  mtime: number | null;
  createdAt: number | null;
  containers: { total: number; running: number; stopped: number };
  drift: boolean;
  status: ProjectStatus;
  unverified: number;
  deploy?: ProjectDeploySummary | null;
}

export interface LinkCandidate {
  name: string;
  state: string;
  project: string | null;
  workingDir: string | null;
}

export interface ProjectFileEntry {
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
}

export type FileEntry = ProjectFileEntry;

export interface ComposeService {
  name: string;
  image: string | null;
  build: boolean;
}

export interface LinkedContainer {
  id: string;
  name: string;
  state: string;
  status: string;
  service: string | null;
}

export interface ProjectDetail extends ProjectListItem {
  tree: ProjectFileEntry[];
  truncated: boolean;
  services: ComposeService[];
  valid: boolean | null;
  errors: string[];
  candidates: LinkCandidate[];
  linkedContainers?: LinkedContainer[];
}

export interface FileContent {
  content: string;
  mtime: number;
  size: number;
}

export interface EnvVar {
  key: string;
  state: 'set' | 'empty';
  masked: string;
  line: number;
}
