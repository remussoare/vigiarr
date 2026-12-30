export type BackupKind = 'local' | 'webdav' | 's3';

export interface LocalBackupConfig {
  path: string;
  backupPassword?: string;
}

export interface WebDavBackupConfig {
  url: string;
  username?: string;
  password?: string;
  backupPassword?: string;
}

export interface S3BackupConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix?: string;
  backupPassword?: string;
}

export type BackupTargetConfig = LocalBackupConfig | WebDavBackupConfig | S3BackupConfig;

export interface BackupTargetConfigPublic {
  path?: string;
  url?: string;
  username?: string;
  hasPassword?: boolean;
  endpoint?: string;
  bucket?: string;
  region?: string;
  accessKeyId?: string;
  hasSecretAccessKey?: boolean;
  prefix?: string;
  hasBackupPassword?: boolean;
}

export interface BackupTargetView {
  id: string;
  name: string;
  kind: BackupKind;
  config: BackupTargetConfigPublic;
  includeDb: boolean;
  includeStacks: boolean;
  volumes: string[];
  encryptArchive: boolean;
  scheduleHours: number | null;
  retentionCount: number;
  enabled: boolean;
  lastRunAt: number | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  createdAt: number;
}

export interface BackupTargetWithSecrets extends Omit<BackupTargetView, 'config'> {
  config: BackupTargetConfig;
}

export interface BackupRunView {
  id: number;
  targetId: string;
  targetName: string;
  status: 'running' | 'passed' | 'failed';
  filename: string | null;
  sizeBytes: number | null;
  encrypted: boolean;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
}

export interface BackupManifest {
  version: number;
  vigiarrVersion: string;
  createdAt: string;
  includes: {
    db: boolean;
    stacks: boolean;
    volumes: string[];
  };
  volumes: string[];
  filesCount: number;
}
