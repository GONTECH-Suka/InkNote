import { realpathSync, statSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

export const workspaceIdentityFile = '.inknote-workspace.json';

function stamp(info: { dev: bigint; ino: bigint; birthtimeNs: bigint }) {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

export function workspaceStamp(root: string) {
  try {
    if (relative(root, realpathSync(root))) return;
    const info = statSync(root, { bigint: true });
    if (info.isDirectory()) return stamp(info);
  } catch { /* A removed or inaccessible directory cannot authorize a reset. */ }
}

export async function clearedWorkspaceStamp(root: string): Promise<string | undefined> {
  if (relative(root, await realpath(root))) return;
  const info = await stat(root, { bigint: true });
  if (!info.isDirectory()) return;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name !== 'notes' && entry.name !== 'assets') return;
    if ((await readdir(join(root, entry.name))).length > 0) return;
  }
  const current = stamp(info);
  return current === workspaceStamp(root) ? current : undefined;
}

export async function isClearedWorkspacePath(root: string): Promise<boolean> {
  return Boolean(await clearedWorkspaceStamp(root));
}
