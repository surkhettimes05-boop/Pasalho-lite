import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDirectory = fileURLToPath(new URL('.', import.meta.url));
const repositoryDirectory = resolve(desktopDirectory, '..');

function git(...args) {
  return execFileSync('git', args, { cwd: repositoryDirectory, encoding: 'utf8' }).trim();
}

const branch = process.env.GITHUB_HEAD_REF
  || process.env.GITHUB_REF?.replace(/^refs\/heads\//, '')
  || git('rev-parse', '--abbrev-ref', 'HEAD');
const pullRequestBuild = process.env.GITHUB_ACTIONS === 'true'
  && process.env.GITHUB_EVENT_NAME === 'pull_request'
  && branch === 'draft/ird-bill-series-review'
  && process.env.GITHUB_HEAD_REF === branch;
if (branch !== 'feature/standalone-supermarket-pos' && !pullRequestBuild) {
  throw new Error(`Refusing pilot packaging from branch ${branch}.`);
}

const desktopChanges = git('status', '--porcelain', '--', 'desktop');
if (desktopChanges) {
  throw new Error('Refusing pilot packaging while desktop source has uncommitted changes.');
}

const buildInfoPath = resolve(desktopDirectory, 'build-info.json');
writeFileSync(buildInfoPath, `${JSON.stringify({
  sourceCommit: git('rev-parse', 'HEAD'),
  sourceBranch: branch,
  sourceTree: git('rev-parse', 'HEAD^{tree}'),
  packagedAt: new Date().toISOString(),
}, null, 2)}\n`, { mode: 0o600 });

const forgeCli = resolve(desktopDirectory, 'node_modules/@electron-forge/cli/dist/electron-forge.js');
const result = spawnSync(process.execPath, [forgeCli, 'make', '--platform', 'win32', '--arch', 'x64'], {
  cwd: desktopDirectory,
  env: process.env,
  stdio: 'inherit',
});

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
