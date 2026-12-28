import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './http-json.js';
import { ID_PATTERN, stripBom } from './common.js';
import { writeFileAtomic } from './settings.js';

export interface Project {
  readonly id: string;
  readonly path: string;
}

// Sent when a project is added: registering it is the consent to run builds in it (ADR-0009).
export const TRUST_NOTE =
  "Runs the worker starts in this project, planning runs too, run its hooks and MCP servers, without Claude Code's question whether you trust the folder. " +
  'Adding a project also lets the worker run the harness scripts in its .claude folder at once, without a press.';

function projectsFile(home: string): string {
  return path.join(home, 'projects.json');
}

function save(home: string, projects: readonly Project[]): readonly Project[] {
  writeFileAtomic(projectsFile(home), JSON.stringify({ projects }, null, 2));
  return projects;
}

export function readProjects(home: string): readonly Project[] {
  const file = projectsFile(home);
  let text: string;
  try {
    text = stripBom(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new HttpError(500, `${file} cannot be read: ${(error as Error).message}`);
  }
  let parsed: { projects?: unknown } | null;
  try {
    parsed = JSON.parse(text) as { projects?: unknown } | null;
  } catch {
    throw new HttpError(500, `${file} is not valid JSON`);
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.projects)) {
    throw new HttpError(500, `${file} must hold {"projects": [...]}`);
  }
  return parsed.projects
    .filter((p): p is Project => typeof p?.id === 'string' && typeof p?.path === 'string')
    .map((p) => ({ id: p.id, path: p.path }));
}

function slug(folderName: string): string {
  const cleaned = folderName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '');
  return ID_PATTERN.test(cleaned) ? cleaned : 'project';
}

export function addProject(home: string, folder: string): readonly Project[] {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) {
    throw new HttpError(400, 'path must be an absolute folder path');
  }
  let real: string;
  try {
    real = fs.realpathSync.native(folder);
  } catch {
    throw new HttpError(400, `folder does not exist: ${folder}`);
  }
  if (!fs.statSync(real).isDirectory()) throw new HttpError(400, `path is not a folder: ${folder}`);
  const current = readProjects(home);
  if (current.some((p) => p.path === real)) throw new HttpError(409, `project already listed: ${real}`);
  const base = slug(path.basename(real));
  const taken = new Set(current.map((p) => p.id));
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return save(home, [...current, { id, path: real }]);
}

export function removeProject(home: string, id: string): readonly Project[] {
  const current = readProjects(home);
  if (!current.some((p) => p.id === id)) throw new HttpError(404, `unknown project: ${id}`);
  return save(home, current.filter((p) => p.id !== id));
}
