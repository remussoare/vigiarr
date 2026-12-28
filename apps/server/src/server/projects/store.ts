import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { eq, or } from 'drizzle-orm';
import type { Db } from '../../db/index.js';
import { projects, projectDeploys, projectDeployRuns } from '../../db/schema.js';

export interface ProjectRecord {
  id: string;
  name: string;
  displayName: string;
  path: string;
  composeProjectName: string | null;
  composeFile: string | null;
  createdAt: number;
  updatedAt: number;
}

export function findProjectByIdOrName(db: Db, idOrName: string): ProjectRecord | null {
  const byId = db.select().from(projects).where(eq(projects.id, idOrName)).get();
  if (byId) return byId as ProjectRecord;
  const byName = db.select().from(projects).where(eq(projects.name, idOrName)).get();
  return (byName as ProjectRecord) ?? null;
}

export function listProjects(db: Db): ProjectRecord[] {
  return db.select().from(projects).all() as ProjectRecord[];
}

export function syncDiscoveredProject(
  db: Db,
  stacksDir: string,
  name: string,
  composeFile: string | null,
  composeProjectName: string | null = null,
  now: number = Date.now(),
): ProjectRecord {
  const projectPath = join(stacksDir, name);
  const existing = db.select().from(projects).where(eq(projects.name, name)).get() as ProjectRecord | undefined;
  if (existing) {
    let changed = false;
    const patch: Partial<ProjectRecord> = {};
    if (existing.path !== projectPath) {
      patch.path = projectPath;
      changed = true;
    }
    if (composeFile !== null && composeFile !== existing.composeFile) {
      patch.composeFile = composeFile;
      changed = true;
    }
    if (composeProjectName !== null && composeProjectName !== existing.composeProjectName) {
      patch.composeProjectName = composeProjectName;
      changed = true;
    }
    if (changed) {
      patch.updatedAt = now;
      db.update(projects).set(patch).where(eq(projects.id, existing.id)).run();
      return { ...existing, ...patch };
    }
    return existing;
  }

  const id = randomUUID();
  const newRecord: ProjectRecord = {
    id,
    name,
    displayName: name,
    path: projectPath,
    composeFile,
    composeProjectName,
    createdAt: now,
    updatedAt: now,
  };

  db.insert(projects).values(newRecord).run();
  return newRecord;
}

export function setProjectDisplayName(
  db: Db,
  idOrName: string,
  rawDisplayName: string,
  now: number = Date.now(),
): ProjectRecord {
  const target = findProjectByIdOrName(db, idOrName);
  if (!target) {
    throw new Error('project_not_found');
  }

  const displayName = typeof rawDisplayName === 'string' ? rawDisplayName.trim() : '';
  if (!displayName || displayName.length > 128) {
    throw new Error('invalid_display_name');
  }

  db.update(projects)
    .set({ displayName, updatedAt: now })
    .where(eq(projects.id, target.id))
    .run();

  return { ...target, displayName, updatedAt: now };
}

export function deleteProjectRecord(db: Db, idOrName: string): void {
  const target = findProjectByIdOrName(db, idOrName);
  if (target) {
    db.delete(projectDeployRuns).where(eq(projectDeployRuns.projectId, target.id)).run();
    db.delete(projectDeploys).where(eq(projectDeploys.projectId, target.id)).run();
    db.delete(projects).where(eq(projects.id, target.id)).run();
  }
}
