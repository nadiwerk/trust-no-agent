import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { prepareApproval } from '../action-approval.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitSpawn } from './hermetic-git.mjs';
import { validateApproval } from '../action-approval.mjs';

export function checkShortReplies({ gitSeed, runPrompt, check }) {
  {
    const root = mkdtempSync(join(tmpdir(), 'tna-session-'));
    const target = join(root, 'linked worktree');
    const foreign = mkdtempSync(join(tmpdir(), 'tna-foreign-'));
    gitSeed(root);
    gitSeed(foreign);
    const bare = join(root, 'session.git');
    const clone = gitSpawn(['clone', '--bare', '--local', root, bare], { cwd: root });
    check('bare session created', clone.status === 0, clone.stderr);
    const add = gitSpawn(['worktree', 'add', '--detach', target, 'HEAD'], { cwd: bare });
    check('linked fixture created', add.status === 0, add.stderr);
    const action = { hit: 'git commit', command: 'git commit -m "docs"', target };
    const prepared = prepareApproval(action);
    const path = join(root, 'session.jsonl');
    const ask = (cwd, reply, proposal = prepared.proposal) => {
      writeFileSync(path, JSON.stringify({ message: { role: 'assistant', content: proposal } }));
      return runPrompt(cwd, reply, path).out.includes('approval recorded:');
    };
    check('foreign session cannot approve a linked target', !ask(foreign, 'approve'));
    check('wrong verb refused across worktrees', !ask(bare, 'oke push'));
    check('changed command refused across worktrees', !ask(bare, 'approve', prepared.proposal.replace('docs', 'other')));
    check('oke commit routes to registered sibling', ask(bare, 'oke commit') && validateApproval(action).valid);
    check('session root did not receive approval', !validateApproval({ ...action, target: bare }).valid);
    check('linked approval not replayable', !ask(bare, 'approve'));
    const old = prepareApproval({ ...action, now: new Date(Date.now() - 660000) });
    check('expired offer cannot authorize a linked commit', !ask(bare, 'approve', old.proposal));
    const fresh = prepareApproval(action);
    const other = prepareApproval({ ...action, command: 'git commit -m "two"' });
    check('two live linked requests cannot use generic approval', other.ok && !ask(bare, 'approve', fresh.proposal));
    rmSync(root, { recursive: true, force: true });
    rmSync(foreign, { recursive: true, force: true });
  }
  for (const [command, reply] of [['git commit -m docs', 'approve'], ['git push', 'oke lakukan'], ['git commit -m fix', 'ya, lanjutkan commit'], ['git commit -m test', 'commit']]) {
    const repo = mkdtempSync(join(tmpdir(), 'tna-natural-'));
    gitSeed(repo);
    const path = join(repo, 'chat.jsonl');
    const cli = fileURLToPath(new URL('../would-deny.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, '--prepare-approval', command], { cwd: repo, encoding: 'utf8' });
    const manual = spawnSync(process.execPath, [cli, '--prepare-approval', command], { cwd: repo, encoding: 'utf8', env: { ...process.env, TNA_APPROVAL_FORMAT: 'legacy' } });
    check('legacy terminal workflow stays available', manual.status === 0 && /reply exactly: TNA-APPROVE [a-f0-9]{24}/.test(manual.stdout));
    const current = spawnSync(process.execPath, [cli, '--prepare-approval', command], { cwd: repo, encoding: 'utf8' });
    const proposal = current.stdout.trim().split('\n').at(-1);
    check(`natural preview ${reply}`, result.status === 0 && proposal.includes(command) && proposal.includes(repo) &&
      !/TNA-|[a-f0-9]{24}|fingerprint/.test(result.stdout), result.stderr);
    const ask = (content, prompt) => {
      writeFileSync(path, JSON.stringify({ message: { role: 'assistant', content } }));
      return runPrompt(repo, prompt, path).out;
    };
    for (const bad of ['jangan lakukan', 'approve?', 'commit dan push', command === 'git push' ? 'commit' : 'push'])
      check(`reject ${bad}`, !ask(proposal, bad).includes('approval recorded:'));
    for (const bad of [proposal.replace(command, 'git push other'), proposal.replace(repo, '/other'), proposal + '\n' + proposal])
      check('reject altered or multiple proposals', !ask(bad, reply).includes('approval recorded:'));
    const note = ask(proposal, reply);
    check(`natural approval ${reply}`, note.includes('approval recorded:') && !/[a-f0-9]{24}/.test(note));
    check('natural approval is single use', !ask(proposal, reply).includes('approval recorded:'));
    rmSync(repo, { recursive: true, force: true });
  }
  {
    const repo = mkdtempSync(join(tmpdir(), 'tna-short-approval-'));
    gitSeed(repo);
    const path = join(repo, 'chat.jsonl');
    const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
    const line = `TNA-NEXT commit ${prep.fingerprint} ${prep.expiresAt}`;
    const assistant = content => JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: content }] } });
    writeFileSync(path, assistant(line));
    for (const reply of ['push', 'jangan commit', 'commit dan push', 'commit?', 'yes']) {
      check(`short approval refuses ${reply}`, !runPrompt(repo, reply, path).out.includes('approval recorded:'));
    }
    check('short approval requires transcript', !runPrompt(repo, 'commit').out.includes('approval recorded:'));
    writeFileSync(path, [assistant(line), assistant('Another topic')].join('\n'));
    check('short approval ignores earlier offers', !runPrompt(repo, 'commit', path).out.includes('approval recorded:'));
    const user = content => ({ type: 'message', message: { role: 'user', content } });
    const answer = { ...JSON.parse(assistant(line)), id: 'answer' };
    const outcome = { type: 'agent_turn_outcome', reason: 'completed', resultKind: 'text', answerMessageId: answer.id };
    const show = (...rows) => writeFileSync(path, [answer, user([]), ...rows, user([]), user('Commit')].map(row => JSON.stringify(row)).join('\n'));
    show({ ...outcome, answerMessageId: 'other' });
    check('Droid requires matching answer', !runPrompt(repo, 'Commit', path).out.includes('approval recorded:'));
    show(outcome, user('stop'));
    check('Droid cannot cross a user message', !runPrompt(repo, 'Commit', path).out.includes('approval recorded:'));
    show(outcome);
    check('short commit approves the displayed request', runPrompt(repo, 'Commit', path).out.includes('approval recorded:'));
    check('short approval cannot repeat', !runPrompt(repo, 'commit', path).out.includes('approval recorded:'));
    const prepOffer = prepareApproval({ hit: 'git commit', command: 'git commit -m "no answer id"', target: repo, displayCommand: 'git commit -m "no answer id"' });
    const offerMsg = { type: 'message', id: 'offer-no-id', message: { role: 'assistant', content: [{ type: 'text', text: prepOffer.proposal }] } };
    const noIdOutcome = { type: 'agent_turn_outcome', reason: 'completed', resultKind: 'text' };
    writeFileSync(path, [offerMsg, user([]), noIdOutcome, user([]), user('commit')].map(row => JSON.stringify(row)).join('\n'));
    check('Droid outcome without an answer id still binds a Setujui proposal', prepOffer.ok && runPrompt(repo, 'commit', path).out.includes('approval recorded:'));
    const live = (rows, reply) => writeFileSync(path, [...rows, user([{ type: 'text', text: reply }])].map(row => JSON.stringify(row)).join('\n'));
    const prep2 = prepareApproval({ hit: 'git commit', command: 'git commit -m "live"', target: repo });
    const answer2 = { ...JSON.parse(assistant(`TNA-NEXT commit ${prep2.fingerprint} ${prep2.expiresAt}`)), id: 'answer2' };
    const ack = { type: 'message', id: 'ack', message: { role: 'assistant', content: [{ type: 'text', text: 'Menunggu balasan.' }] } };
    const outcomeOf = id => ({ type: 'agent_turn_outcome', reason: 'completed', resultKind: 'text', answerMessageId: id });
    const chrome = text => user([{ type: 'text', text }]);
    live([answer2, outcomeOf(answer2.id), chrome('<system-reminder>turn reminder</system-reminder>'), ack, outcomeOf('ack'), chrome('trust-no-agent mandatory-gate flagged this request'), chrome('<system-reminder>files modified</system-reminder>')], 'commit');
    check('live Droid chrome does not block the reply', prep2.ok && runPrompt(repo, 'commit', path).out.includes('approval recorded:'));
    const ackless = { ...ack, id: 'unbound' };
    const prep3 = prepareApproval({ hit: 'git commit', command: 'git commit -m "live2"', target: repo });
    const answer3 = { ...JSON.parse(assistant(`TNA-NEXT commit ${prep3.fingerprint} ${prep3.expiresAt}`)), id: 'answer3' };
    live([answer3, outcomeOf(answer3.id), ackless, chrome('<system-reminder>x</system-reminder>')], 'commit');
    check('live Droid unbound acknowledgement still refuses', !runPrompt(repo, 'commit', path).out.includes('approval recorded:'));
    check('explicit token clears the stale pending', runPrompt(repo, `TNA-APPROVE ${prep3.fingerprint}`).out.includes('approval recorded:'));
    const prep4 = prepareApproval({ hit: 'git commit', command: 'git commit -m "mach"', target: repo });
    const offer4 = { type: 'message', id: 'offer4', message: { role: 'assistant', content: [{ type: 'text', text: `proposal\nTNA-NEXT commit ${prep4.fingerprint} ${prep4.expiresAt}` }] } };
    const tooling = { type: 'message', id: 'tool1', message: { role: 'assistant', content: [{ type: 'thinking', text: 'h' }, { type: 'tool_use', id: 't', name: 'Bash' }] } };
    live([offer4, outcomeOf(offer4.id), tooling, user([{ type: 'tool_result', tool_use_id: 't' }]), chrome('<system-reminder>x</system-reminder>'), { ...JSON.parse(JSON.stringify(offer4)), id: 'final4', message: { role: 'assistant', content: [{ type: 'text', text: 'Menunggu.' }] } }, outcomeOf('final4'), user([{ type: 'text', text: 'commit' }]), chrome('<system-reminder>y</system-reminder>')], 'commit');
    check('live Droid machinery rows and repeated verbs do not block the reply', prep4.ok && runPrompt(repo, 'commit', path).out.includes('approval recorded:'));
    const prep5 = prepareApproval({ hit: 'git commit', command: 'git commit -m "mixed"', target: repo });
    const mixed = { type: 'message', id: 'offer5', message: { role: 'assistant', content: [{ type: 'thinking', text: 'h' }, { type: 'text', text: `TNA-NEXT commit ${prep5.fingerprint} ${prep5.expiresAt}` }] } };
    const hookErr = text => user([{ type: 'text', text }]);
    live([mixed, outcomeOf(mixed.id), hookErr('PostToolUse hook error: node:internal/modules/cjs/loader:121'), chrome('<system-reminder>z</system-reminder>')], 'commit');
    check('live Droid thinking-plus-text offers and hook-error rows do not block the reply', prep5.ok && runPrompt(repo, 'commit', path).out.includes('approval recorded:'));
    rmSync(repo, { recursive: true, force: true });
  }
  for (const [hit, verb] of [['git push','push'], ['gh pr merge','merge'], ['npm publish','publish'], ['git commit','lanjutkan']]) {
    const repo = mkdtempSync(join(tmpdir(), 'tna-short-'));
    gitSeed(repo);
    const path = join(repo, 'chat.jsonl');
    const command = hit === 'git commit' ? 'git commit -m "next"' : hit;
    const prep = prepareApproval({ hit, command, target: repo });
    const line = `TNA-NEXT ${hit.split(' ').at(-1)} ${prep.fingerprint} ${prep.expiresAt}`;
    const show = content => writeFileSync(path, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content } }));
    show(`${line}\n${line}`);
    check('multiple offers refused', !runPrompt(repo, verb, path).out.includes('approval recorded:'));
    show(line);
    if (verb === 'push') {
      const other = prepareApproval({ hit: 'git commit', command: 'git commit -m "other"', target: repo });
      check('two pending actions block a short reply', other.ok && runPrompt(repo, verb, path).out.includes('approval NOT recorded'));
      check('explicit fingerprint remains available', runPrompt(repo, `TNA-APPROVE ${other.fingerprint}`).out.includes('approval recorded:'));
    }
    show(`${line}0`);
    check('changed offer expiry rejected', !runPrompt(repo, verb, path).out.includes('approval recorded:'));
    show(line);
    check(`short ${verb} binds ${hit}`, prep.ok && runPrompt(repo, verb, path).out.includes('approval recorded:'), prep.reason);
    rmSync(repo, { recursive: true, force: true });
  }
}
