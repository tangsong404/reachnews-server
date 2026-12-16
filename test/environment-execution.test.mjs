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
import { saveUserConnectorCredential, clearUserConnectorCredential } from '../src/user-connector-credentials.mjs';
import { collectorTools } from '../src/collector-tools.mjs';
import { createCollectorWorkspace, destroyCollectorWorkspace } from '../src/collector-shell.mjs';
import { createRecorder } from '../src/trace.mjs';

test('only the user credential reaches the script; central env is ignored and revocation blocks the next shell', async () => {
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
  const centralValue = 'private-environment-fixture-987654';
  saveEnvironmentVariable(db, { key: 'NEWS_TOKEN', value: centralValue, secret: 'fixture-key' });
  setEnvironmentGrants(db, 'NEWS_TOKEN', [id]);
  const user = createUser(db, { name: 'owner' });
  const channel = createChannel(db, user.id, { name: 'environment test', collectorSkillIds: [id] });
  const runId = createRun(db, channel);
  const cap = collectorCapability(db, id), workspace = createCollectorWorkspace(cap), recorder = createRecorder(db, runId);
  const traceId = recorder.startTrace({ role: 'collector', label: 'environment test' }), saved = [];
  const oldRoot = process.env.ITEM_ROOT; process.env.ITEM_ROOT = join(root, 'items');
  try {
    // 管理员集中变量已不再注入采集：没有个人凭据就直接失败。
    assert.throws(() => collectorTools({ db, runId, cap, workspace, recorder, traceId, saved, secret: 'fixture-key', userId: user.id }),
      { code: 'credential_required' });

    const userValue = 'private-user-fixture-246810';
    saveUserConnectorCredential(db, user.id, id, 'NEWS_TOKEN', userValue, { secret: 'fixture-key' });
    const scope = collectorTools({ db, runId, cap, workspace, recorder, traceId, saved, secret: 'fixture-key', userId: user.id });
    const read = await scope.tools[0].execute('read', {});
    assert.equal(read.isError, false);
    assert.equal(JSON.parse(read.content[0].text).entrypointCommand, 'sh');
    assert.match(JSON.stringify(read), /NEWS_TOKEN/); assert.doesNotMatch(JSON.stringify(read), /private-user/);
    const shell = await scope.tools[1].execute('shell', { command: 'sh', args: ['scripts/fetch.sh'] });
    assert.equal(shell.isError, false, JSON.stringify(shell));
    assert.match(JSON.stringify(shell), /REDACTED/); assert.doesNotMatch(JSON.stringify(shell), /private-user|private-environment/);
    const submit = await scope.tools[2].execute('submit', { path: 'result.json' });
    assert.equal(submit.isError, false, JSON.stringify(submit));
    assert.equal(scope.complete().status, 'success');
    assert.doesNotMatch(JSON.stringify(saved), /private-user|private-environment/);
    const item = db.prepare('SELECT * FROM items WHERE run_id=?').get(runId);
    const stored = readFileSync(item.content_path, 'utf8');
    assert.match(stored, /REDACTED/);
    assert.doesNotMatch(stored, /private-user|private-environment/);
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM agent_tool_calls').all()), /private-user|private-environment/);
    // 用户在客户端解绑后，这个运行里下一次 Shell 立即失败，不会继续用旧凭据。
    clearUserConnectorCredential(db, user.id, id, 'NEWS_TOKEN');
    const revoked = await scope.tools[1].execute('revoked', { command: 'sh', args: ['scripts/fetch.sh'] });
    assert.equal(revoked.isError, true);
    assert.match(revoked.content[0].text, /尚未连接.*NEWS_TOKEN/);
  } finally {
    if (oldRoot === undefined) delete process.env.ITEM_ROOT; else process.env.ITEM_ROOT = oldRoot;
    destroyCollectorWorkspace(workspace); db.close();
  }
});
