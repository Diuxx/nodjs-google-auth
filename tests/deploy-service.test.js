import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
const bash = process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'bash';

test('Deployment prompts validate admin emails against the allowlist', t => {
  const available = spawnSync(bash, ['--version'], { encoding: 'utf8' });
  if (available.error?.code === 'ENOENT') {
    t.skip('Bash is required to exercise the deployment prompts');
    return;
  }
  assert.equal(available.status, 0, available.stderr);
  const source = readFileSync(new URL('../ops/deploy-service.sh', import.meta.url), 'utf8');
  const start = source.indexOf('prompt_admin_emails() {');
  const end = source.indexOf('\n# Replace only managed keys', start);
  assert.ok(start !== -1 && end > start);
  const prompt = (current, allowed, input) => spawnSync(bash, ['-c', `
set -euo pipefail
warn() { printf '[WARN] %s\\n' "$*"; }
fail() { printf '[ERROR] %s\\n' "$*" >&2; exit 1; }
${source.slice(start, end)}
prompt_admin_emails "$1" "$2"
printf 'RESULT=%s\\n' "$REPLY"
`, 'bash', current, allowed], { encoding: 'utf8', input: `${input}\n` });

  assert.match(prompt('', '', 'a@example.org, b@example.org').stdout, /^RESULT=a@example\.org,b@example\.org$/m);
  assert.match(prompt('a@example.org', 'A@example.org, c@example.org', '').stdout, /^RESULT=a@example\.org$/m);
  assert.match(prompt('', '', '').stdout, /\[WARN\].*\nRESULT=$/m);
  assert.notEqual(prompt('', '', 'not-an-email').status, 0);
  assert.notEqual(prompt('', 'c@example.org', 'a@example.org').status, 0);
});
