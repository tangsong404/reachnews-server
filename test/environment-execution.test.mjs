import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.mjs';
import { createUser, createChannel, createRun } from '../src/domain.mjs';
import { seedCollectorSkills, TEST_COLLECTORS } from './helpers/collector-fixture.mjs';
import { replaceSkillFiles, collectorPackage, approveCollectorSkill, collectorCapability } from '../src/collector-skills.mjs';
import { saveEnvironmentVariable, setEnvironmentGrants } from '../src/environment-variables.mjs';
import { collectorTools } from '../src/collector-tools.mjs';
import { createCollectorWorkspace, destroyCollectorWorkspace } from '../src/collector-shell.mjs';
import { createRecorder } from '../src/trace.mjs';

test('central credential reaches approved script, never model tools, traces or persisted items', async () => {
  const root = mkdtempSync(join(tmpdir(), 'environment-exec-'));
  const db = openDatabase(join(root, 'db.sqlite')); seedCollectorSkills(db);
  const id = TEST_COLLECTORS[0].id;
  const script = `set -eu
[ "\${LLM_API_KEY+x}" != x ]
[ "\${REACH_CREDENTIAL_KEY+x}" != x ]
[ ! -e /usr/bin/python3 ]
[ ! -e /usr/bin/node ]
printf '%s\\n' "$NEWS_TOKEN"
printf '[{"title":"credential fixture","url":"https://example.com/test","content":"content %s"}]\\n' "$NEWS_TOKEN" > result.json
`;
  replaceSkillFiles(db, id, [{ path: 'scripts/fetch.sh', content: script }]);
  approveCollectorSkill(db, id, { version: collectorPackage(db, id).version, scripts: ['scripts/fetch.sh'], keys: ['NEWS_TOKEN'] });
  const value = 'private-environment-fixture-987654';
  saveEnvironmentVariable(db, { key: 'NEWS_TOKEN', value, secret: 'fixture-key' });
  setEnvironmentGrants(db, 'NEWS_TOKEN', [id]);
  const user = createUser(db, { name: 'owner' });
  const channel = createChannel(db, user.id, { name: 'environment test', collectorSkillIds: [id] });
  const runId = createRun(db, channel);
  const cap = collectorCapability(db, id), workspace = createCollectorWorkspace(cap), recorder = createRecorder(db, runId);
  const traceId = recorder.startTrace({ role: 'collector', label: 'environment test' }), saved = [];
  const oldRoot = process.env.ITEM_ROOT; process.env.ITEM_ROOT = join(root, 'items');
  try {
    const scope = collectorTools({ db, runId, cap, workspace, recorder, traceId, saved, secret: 'fixture-key' });
    const read = await scope.tools[0].execute('read', {});
    assert.equal(read.isError, false);
    assert.equal(JSON.parse(read.content[0].text).entrypointCommand, 'sh');
    assert.match(JSON.stringify(read), /NEWS_TOKEN/); assert.doesNotMatch(JSON.stringify(read), /private-environment/);
    const shell = await scope.tools[1].execute('shell', { command: 'sh', args: ['scripts/fetch.sh'] });
    assert.equal(shell.isError, false, JSON.stringify(shell));
    assert.match(JSON.stringify(shell), /REDACTED/); assert.doesNotMatch(JSON.stringify(shell), /private-environment/);
    const submit = await scope.tools[2].execute('submit', { path: 'result.json' });
    assert.equal(submit.isError, false, JSON.stringify(submit));
    assert.equal(scope.complete().status, 'success');
    assert.doesNotMatch(JSON.stringify(saved), /private-environment/);
    const item = db.prepare('SELECT * FROM items WHERE run_id=?').get(runId);
    assert.match(readFileSync(item.content_path, 'utf8'), /REDACTED/);
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM agent_tool_calls').all()), /private-environment/);
    // Revocation blocks even a previously constructed tool scope before another command runs.
    setEnvironmentGrants(db, 'NEWS_TOKEN', []);
    await assert.rejects(() => scope.tools[1].execute('revoked', { command: 'sh', args: ['scripts/fetch.sh'] }));
  } finally {
    if (oldRoot === undefined) delete process.env.ITEM_ROOT; else process.env.ITEM_ROOT = oldRoot;
    destroyCollectorWorkspace(workspace); db.close();
  }
});
