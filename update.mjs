import {
  existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const pluginId = 'paseo-mgwp';
const home = resolve(process.env.PASEO_HOME || join(homedir(), '.paseo'));

// Only replace files owned by the distribution. Never mirror the source tree.
const files = [
  'setup-deps.mjs', 'setup-wizard.mjs', 'setup-chrome.mjs', 'mcp-setup.mjs',
  'access.mjs', 'chrome-control.mjs', 'update.mjs', 'README.md', 'README.en.md', 'GUIDE.md', 'icon.svg', 'setup-ui.mjs', 'CLEAN-INSTALL.md',
  ...[
    'approval', 'bridge', 'browser', 'command', 'config', 'handoff', 'launcher',
    'orchestration-actions', 'orchestrator', 'paseo-client', 'projects',
    'provider', 'reports', 'routes', 'run-store', 'sender', 'state', 'context', 'prompts', 'prompt-usage',
    'team-commands', 'team-history', 'team-policy', 'transport', 'workspace', 'mcp', 'mcp-config', 'quota'
  ].map(name => 'server/' + name + '.mjs'),
  'index.server.ts', 'index.client.tsx', 'shared/commands.mjs', 'paseo-plugin.json', 'package.json', 'MGWP-Install.cmd'
];

function directory(path) {
  if (!lstatSync(path).isDirectory()) throw Error('Expected a directory: ' + path);
  return realpathSync(path);
}

function read(path) {
  if (!lstatSync(path).isFile()) throw Error('Expected a regular file: ' + path);
  return readFileSync(path);
}

const json = path => JSON.parse(read(path).toString('utf8').replace(/^\uFEFF/, ''));
function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

// Recognize legacy split layouts for overlap checks. All writes stay inside the plugin.
function distribution(plugin) {
  if (existsSync(join(plugin, 'MGWP-Install.cmd'))) return plugin;
  const parent = dirname(plugin);
  if (basename(plugin).toLowerCase() !== 'mgwp' ||
      !existsSync(join(parent, 'MGWP-Install.cmd')) ||
      !read(join(parent, 'MGWP-Install.cmd')).toString('utf8').includes('set "MGWP_ROOT=%~dp0mgwp"'))
    throw Error('MGWP-Install.cmd가 있는 설치 폴더를 확인하세요.');
  return parent;
}

function checkOffline() {
  const file = join(home, 'paseo.pid');
  if (!existsSync(file)) return;
  const { pid } = json(file);
  if (!Number.isSafeInteger(pid) || pid < 1) throw Error('Cannot identify the Paseo process.');
  try { process.kill(pid, 0); }
  catch (error) {
    if (error.code === 'ESRCH') return;
    throw Error('Cannot confirm that Paseo stopped.');
  }
  throw Error('작업 표시줄의 트레이에서 Paseo를 종료하세요.');
}

function installation() {
  const config = join(home, 'config.json');
  const plugin = existsSync(config) && json(config).plugins?.[pluginId];
  if (!plugin) throw Error('설치된 MGWP를 찾을 수 없습니다. MGWP-Install.cmd에서 Y를 눌러 먼저 설치하세요.');
  if (plugin?.source !== 'directory' || typeof plugin.path !== 'string' || !isAbsolute(plugin.path))
    throw Error('이 메뉴는 ZIP으로 설치한 MGWP만 업데이트할 수 있습니다.');
  const target = directory(plugin.path);
  const release = directory(source);
  const targetRoot = distribution(target), sourceRoot = distribution(release);
  if (inside(targetRoot, sourceRoot) || inside(sourceRoot, targetRoot))
    throw Error('새 ZIP을 기존 설치 폴더 밖에 풀고 다시 시도하세요.');
  if (inside(join(realpathSync(home), 'plugins'), target))
    throw Error('Use Paseo to update managed plugins.');
  for (const root of [target, release]) {
    directory(join(root, 'server'));
    if (json(join(root, 'paseo-plugin.json')).id !== pluginId || json(join(root, 'package.json')).name !== pluginId)
      throw Error('Expected a MGWP installation at ' + root);
  }
  return {target};
}

function replace(path, before, bytes) {
  const temp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
  try {
    if (before === null) {
      linkSync(temp, path); // Fail if another process just created the destination.
    } else {
      if (!read(path).equals(before)) throw Error('File changed during update: ' + path);
      renameSync(temp, path);
    }
  } finally {
    try { unlinkSync(temp); }
    catch (e) { if (e.code !== 'ENOENT') console.warn('Remove temporary file: ' + temp); }
  }
}

function update() {
  checkOffline();
  const {target} = installation();
  const { version } = json(join(source, 'package.json'));
  const installed = json(join(target, 'package.json')).version;
  if (!['0.10.0', '0.10.1', version].includes(installed))
    throw Error('이 버전은 자동으로 업데이트할 수 없습니다. README.md의 업데이트 안내를 확인하세요.');

  directory(join(source, 'shared'));
  const shared = join(target, 'shared');
  if (!existsSync(shared)) mkdirSync(shared);
  directory(shared);
  const changes = [];
  for (const name of files) {
    const path = join(target, name);
    const bytes = read(join(source, name));
    const before = existsSync(path) ? read(path) : null;
    if (!before?.equals(bytes)) changes.push({ name, path, before, bytes });
  }
  if (!changes.length) return console.log('이미 같은 버전이 설치되어 있습니다.');

  const backup = mkdtempSync(join(home, 'mgwp-backup-'));
  for (const { name, before } of changes) {
    if (before === null) continue;
    const dest = join(backup, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, before, { flag: 'wx', mode: 0o600 });
  }
  console.log('백업 폴더  ' + backup);

  const changed = [];
  try {
    for (const change of changes) {
      checkOffline();
      replace(change.path, change.before, change.bytes);
      changed.push(change);
    }
  } catch (error) {
    const failed = [];
    for (const { name, path, before, bytes } of changed.reverse()) {
      try {
        if (before === null) {
          if (!read(path).equals(bytes)) throw Error('File changed');
          unlinkSync(path);
        } else replace(path, bytes, before);
      } catch { failed.push(name); }
    }
    if (failed.length) throw Error(error.message + ' Restore these files manually: ' + failed.join(', '));
    throw error;
  }
  console.log('업데이트를 마쳤습니다. Paseo를 다시 여세요.');
}

if (resolve(process.argv[1] || '.') === fileURLToPath(import.meta.url)) {
  try { update(); }
  catch (error) {
    console.error('업데이트 중단 · ' + (error instanceof SyntaxError ? '설정 파일을 확인하세요.' : error.message));
    process.exitCode = 1;
  }
}
