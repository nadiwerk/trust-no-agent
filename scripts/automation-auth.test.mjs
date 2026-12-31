#!/usr/bin/env node
// automation-auth.test.mjs — xwf-07 seam tests: the veto path reads
// .trust/automation.json as scoped pre-authorization for unattended runs.
//
// The security invariants under test:
//  - absent env proof → no authorization, ever (interactive sessions unchanged)
//  - an invalid/unlintable config grants NOTHING (fail-closed)
//  - a command that self-assigns TNA_AUTOMATION_RUN is never authorized
//    (the proof must be inherited from the launching harness, not the command)
//  - escalate always wins over allowed
//  - unmapped irreversibles (rm -rf) are never pre-authorizable
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`ok - ${name}`); }
  else { fail++; console.log(`FAIL - ${name} :: ${detail}`); }
};

const { automationAuthorization, actionVerb } = await import('./automation-auth.mjs');
const { decideBefore } = await import('./tna-gate.mjs');
const { bindingFields } = await import('./evidence-binding.mjs');

const freshProof = new Date().toISOString().slice(0, 10);
const validCfg = (over = {}) => JSON.stringify({
  version: 1,
  runs: [{
    id: 'nightly-deps', schedule: 'daily 03:00', harness: 'opencode',
    task: 'audit deps', rung: 'trusted', proofDate: freshProof,
    allowedActions: ['read', 'write', 'test', 'commit', 'push'],
    receipt: '.trust/automation-reports/nightly.md',
    escalate: ['deploy'], ...over,
  }],
});

const fixtureDir = (cfgText) => {
  const d = mkdtempSync(join(tmpdir(), 'tna-auto-'));
  mkdirSync(join(d, '.trust'), { recursive: true });
  if (cfgText != null) writeFileSync(join(d, '.trust', 'automation.json'), cfgText);
  return d;
};
const env = { TNA_AUTOMATION_RUN: 'nightly-deps' };

// ---- pure authorization surface ----
{
  const d = fixtureDir(validCfg());
  check('U1 no env var → null (interactive session unchanged)',
    automationAuthorization({ env: {}, root: d }) === null);
  check('U3 env + valid config + matching run → authorized with the action set',
    (() => { const a = automationAuthorization({ env, root: d }); return a !== null && a.runId === 'nightly-deps' && a.allowed.has('push'); })(),
    JSON.stringify(automationAuthorization({ env, root: d })));
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir(null);
  check('U2 env set but no automation.json → null', automationAuthorization({ env, root: d }) === null);
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir('{ not json');
  check('U4a unparseable config grants nothing', automationAuthorization({ env, root: d }) === null);
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir(validCfg({ rung: 'trusted', proofDate: '2020-01-01' }));
  check('U4b lint-invalid config (decayed proof) grants nothing', automationAuthorization({ env, root: d }) === null);
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir(validCfg());
  check('U5 env naming a run id absent from the config → null',
    automationAuthorization({ env: { TNA_AUTOMATION_RUN: 'other-run' }, root: d }) === null);
  rmSync(d, { recursive: true, force: true });
}

// ---- verb mapping ----
check('U6a git push → push', actionVerb('git push') === 'push');
check('U6b gh pr merge → pr', actionVerb('gh pr merge') === 'pr');
check('U6c npm publish → publish', actionVerb('npm publish') === 'publish');
check('U6d git commit → commit', actionVerb('git commit') === 'commit');
check('U6e rm -rf → null (never pre-authorizable)', actionVerb('rm -rf') === null);

// ---- integration through decideBefore ----
{
  const d = fixtureDir(validCfg());
  const v = decideBefore({ dir: d, tool: 'bash', args: { command: 'git push origin main' }, env });
  // I5/CS12 (commit-signoff ticket 03): automation replaces SIGN-OFF only —
  // without fresh evidence even an in-scope verb stays denied. The pre-ticket-03
  // composition returned the automation allow before the evidence check, the
  // exact bypass automation-auth.mjs's own header disclaims.
  check('U7 automation without fresh evidence is DENIED (automation never bypasses evidence)',
    v.allow === false && /evidence/i.test(v.reason), JSON.stringify(v));
  writeFileSync(join(d, '.trust', 'tna-gate-state.json'), JSON.stringify({
    testPassFresh: true, command: 'node x.test.mjs', ...bindingFields(d), updatedAt: new Date().toISOString(),
  }));
  const v2 = decideBefore({ dir: d, tool: 'bash', args: { command: 'git push origin main' }, env });
  check('U7b automation with fresh evidence opens the gate without sign-off',
    v2.allow === true && /automation|pre-authoriz/i.test(v2.reason), JSON.stringify(v2));
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir(validCfg({ allowedActions: ['read', 'write', 'test', 'commit'] }));
  const v = decideBefore({ dir: d, tool: 'bash', args: { command: 'git push origin main' }, env });
  check('U8 action NOT in allowedActions stays denied', v.allow === false, JSON.stringify(v));
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir(validCfg({ allowedActions: ['read', 'write', 'test', 'commit', 'push', 'deploy'], escalate: ['push'] }));
  const v = decideBefore({ dir: d, tool: 'bash', args: { command: 'git push origin main' }, env });
  check('U9 escalate wins over allowed even when both listed (and the config is a lint defect anyway)',
    v.allow === false, JSON.stringify(v));
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir(validCfg());
  const v = decideBefore({ dir: d, tool: 'bash', args: { command: 'TNA_AUTOMATION_RUN=nightly-deps git push origin main' }, env });
  check('U10 self-assigning the proof var in the command is never authorized',
    v.allow === false, JSON.stringify(v));
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir(validCfg());
  const v = decideBefore({ dir: d, tool: 'bash', args: { command: 'rm -rf node_modules' }, env });
  check('U11 rm -rf is never pre-authorizable even in a valid trusted run',
    v.allow === false, JSON.stringify(v));
  rmSync(d, { recursive: true, force: true });
}
{
  const d = fixtureDir(validCfg());
  const v = decideBefore({ dir: d, tool: 'bash', args: { command: 'git push origin main' }, env: {} });
  check('U12 same command without the env proof stays denied (proof is inherited, not ambient)',
    v.allow === false, JSON.stringify(v));
  rmSync(d, { recursive: true, force: true });
}

console.log(fail ? `${fail} FAILURE(S)` : 'ALL PASS');
process.exit(fail ? 1 : 0);
