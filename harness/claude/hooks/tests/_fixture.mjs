// Shared fixture config for the guard tests. Importing this module (before the guard code)
// writes a project-like config to a temp file and points HARNESS_CONFIG at it, so spawned
// guard processes see the same config. Each test file runs in its own process.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const FIXTURE_CONFIG = {
  project: { name: 'my-project' },
  git: { protectedBranches: ['main', 'master', 'release/*'], integrationBranch: 'development' },
  secrets: { extraFiles: [], allowFiles: ['**/.env.example', '**/.env.sample', '**/.env.template'] },
  production: {
    hosts: ['*.example.com'],
    composeFiles: ['docker-compose.production.yml'],
    containers: ['prod-postgres', 'prod-nginx', 'prod-backup', 'prod-backup-sync'],
    networks: ['prod-db', 'prod-edge'],
    serverPaths: ['/opt/example', '/opt/shared-infra'],
    envMarkers: ['NODE_ENV=production', 'APP_ENV=production'],
  },
  docker: { protectSharedContainers: true, sharedContainerPrefixes: ['myproj-'] },
  agents: { reviewerType: 'reviewer' },
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-fixture-cfg-'));
export const FIXTURE_PATH = path.join(dir, 'harness.config.json');
fs.writeFileSync(FIXTURE_PATH, JSON.stringify(FIXTURE_CONFIG, null, 2));
process.env.HARNESS_CONFIG = FIXTURE_PATH;
process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});
