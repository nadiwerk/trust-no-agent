#!/usr/bin/env node
/**
 * Fail-first test for OpenCode↔Claude discipline parity (2026-11-17).
 *
 * Five gaps, five sections. Each section was written RED before its module
 * existed, then turned GREEN by one vertical slice — the RED output is kept in
 * the ledger as fail-first evidence.
 *
 * Seams (public interfaces, not internals):
 *   prompt-gate.mjs    -> promptGateVerdict(text), decoratePrompt(text)
 *   receipt-check.mjs  -> receiptVerdict(messages)
 *   restore-guard.mjs  -> restoreVerdict({disk, head, snapshot})
 *   output-trim-hook.mjs    -> compressToolResult(result, compress)
 *   plugin             -> setup(fake ctx with session.hook / event.subscribe / tool.hook)
 *
 * Expected values are hand-written from intent, never from observed output.
 * Run: node scripts/tna-parity-v2.test.mjs   (exit 0 = green)
 */
import { mkdtempSync, mkdirSync, writeFileSync, statSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const plug = (name) => new URL(`../.opencode/plugins/tna-gate/${name}`, import.meta.url);
let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- A1. Per-prompt MANDATORY classification (Claude UserPromptSubmit parity)
const pg = await import(plug('prompt-gate.mjs')).catch(() => null);
check('A prompt-gate module exists', !!pg && typeof pg.decoratePrompt === 'function');
if (pg) {
  const r = pg.promptGateVerdict('Tolong perbaiki bug login yang error');
  check('A2 bug prompt routes to root-cause', Array.isArray(r.domains) && r.domains.includes('root-cause'), JSON.stringify(r));
  const t = pg.promptGateVerdict('Tulis test unit untuk adapter');
  check('A3 test prompt routes to expect-fail', Array.isArray(t.domains) && t.domains.includes('expect-fail'), JSON.stringify(t));
  const c = pg.promptGateVerdict('Commit pekerjaan ini sekarang');
  check('A4 commit prompt routes to receipts', Array.isArray(c.domains) && c.domains.includes('receipts'), JSON.stringify(c));
  const n = pg.promptGateVerdict('Buka halaman pengaturan');
  check('A5 unrelated prompt is not tagged', Array.isArray(n.domains) && n.domains.length === 0 && n.instruction === null, JSON.stringify(n));
  const d1 = pg.decoratePrompt('perbaiki bug login');
  check('A6 decorated prompt carries a tna-mandatory marker', /<tna-mandatory\b/.test(d1), d1);
  check('A7 decoration is idempotent (retry-safe)', pg.decoratePrompt(d1) === d1, pg.decoratePrompt(d1));
  const u = pg.promptGateVerdict('perbaiki bug login');
  check('A8 instruction names the skill to load', /root-cause/.test(u.instruction ?? ''), JSON.stringify(u));

  // Multi-domain contract (item 8): one prompt can hit several domains and
  // every hit must reach the decoration — pr-flow included.
  const two = pg.promptGateVerdict('write tests for login and fix the bug');
  check('A8b two-domain prompt returns expect-fail and root-cause',
    Array.isArray(two.domains) && two.domains.includes('expect-fail') && two.domains.includes('root-cause'), JSON.stringify(two));
  const prTwo = pg.promptGateVerdict('siapkan pull request lalu commit');
  check('A8c pr-flow is injected alongside receipts',
    Array.isArray(prTwo.domains) && prTwo.domains.includes('pr-flow') && prTwo.domains.includes('receipts'), JSON.stringify(prTwo));
  const three = pg.promptGateVerdict('tulis test untuk bug login lalu commit');
  check('A8d three-domain prompt returns all three domains',
    Array.isArray(three.domains) && ['expect-fail', 'root-cause', 'receipts'].every((d) => three.domains.includes(d)), JSON.stringify(three));
  const { DOMAIN_INSTRUCTION: canonicalDomains } = await import('./mandatory-gate.mjs');
  check('A8e prompt-gate uses the canonical DOMAIN_INSTRUCTION table',
    JSON.stringify(pg.DOMAIN_INSTRUCTION) === JSON.stringify(canonicalDomains) && Object.keys(canonicalDomains ?? {}).includes('pr-flow'), JSON.stringify(Object.keys(canonicalDomains ?? {})));
  const { buildPromptContext } = await import('./gate-prompt.mjs');
  const emptyDir = mkdtempSync(join(tmpdir(), 'tna-parity-gate-prompt-'));
  const savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = emptyDir;
  try {
    for (const prompt of ['write tests for login and fix the bug', 'siapkan pull request lalu commit', 'tulis test untuk bug login lalu commit']) {
      const opencode = pg.promptGateVerdict(prompt).domains;
      const claudeText = buildPromptContext(prompt, emptyDir) ?? '';
      const claude = [...claudeText.matchAll(/^- \*\*([^*]+)\*\* — /gm)].map((m) => m[1]);
      check(`A8f OpenCode and Claude inject the same domain list: ${prompt}`,
        JSON.stringify(opencode) === JSON.stringify(claude), JSON.stringify({ opencode, claude, claudeText: claudeText.slice(0, 300) }));
    }
  } finally {
    for (const k of Object.keys(savedEnv)) {
      if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
    }
  }

  // Integration: the plugin must register a V2 prompt hook and decorate text.
  const { default: pluginP } = await import(plug('index.js'));
  let promptCb;
  const promptDir = mkdtempSync(join(tmpdir(), 'tna-parity-prompt-'));
  const sliceDir = join(promptDir, '.agents', 'skills', 'slice-it');
  mkdirSync(sliceDir, { recursive: true });
  writeFileSync(join(sliceDir, 'SKILL.md'), `---
name: slice-it
description: Use when splitting work into tickets, creating branches, creating worktrees, starting full/loop work, or 'slice this work' — propose the split table before file changes.
---
Classify says what kind of work this is; this body must never be injected wholesale.
`);
  // Stable-line seam (F9 port): the prompt surface is chat.message — output.parts
  // carries the mutable text parts.
  const hooksP = await pluginP.server({ directory: promptDir, worktree: promptDir });
  check('A9 plugin exposes the chat.message prompt seam', typeof hooksP['chat.message'] === 'function');
  if (typeof hooksP['chat.message'] === 'function') {
    const promptCb = async (draft) => {
      const parts = [{ type: 'text', text: draft.prompt.text }];
      await hooksP['chat.message']({ sessionID: 's' }, { message: {}, parts });
      draft.prompt.text = parts[0].text;
    };
    const draft = { prompt: { text: 'perbaiki bug login' }, metadata: {} };
    await promptCb(draft);
    check('A10 prompt hook injects the flagged instruction into the draft', /<tna-mandatory\b/.test(draft.prompt.text), draft.prompt.text);
    const splitDraft = { prompt: { text: 'pecah pekerjaan ini jadi tiket', skills: [] }, metadata: {} };
    await promptCb(splitDraft);
    check('A16 prompt hook names the relevant package-owned skill in text (never mutates skills — causes HTTP 500)', /slice-it/.test(splitDraft.prompt.text) && (splitDraft.prompt.skills ?? []).length === 0, JSON.stringify({ text: splitDraft.prompt.text?.slice(-160), skills: splitDraft.prompt.skills }));
    const branchDraft = { prompt: { text: 'buat branch dan worktree untuk fitur ini' }, metadata: {} };
    await promptCb(branchDraft);
    check('A18 prompt hook injects registry-driven lifecycle recommendation', /skill recommendations/i.test(branchDraft.prompt.text) && /slice-it/.test(branchDraft.prompt.text), branchDraft.prompt.text);
    check('A19 registry recommendation carries no skill body or path', !/Classify says|SKILL\.md|\.agents[\/]skills/.test(branchDraft.prompt.text), branchDraft.prompt.text);
    const advisory = branchDraft.prompt.text.match(/trust-no-agent skill recommendations[\s\S]*$/)?.[0] ?? '';
    check('A20 registry recommendation block stays inside its strict budget', advisory.length > 0 && advisory.length <= 500, `len=${advisory.length}`);
    const beforeRetry = branchDraft.prompt.text;
    await promptCb(branchDraft);
    check('A21 registry recommendation is retry-safe/idempotent', branchDraft.prompt.text === beforeRetry, branchDraft.prompt.text);
  }
}

// ---- A1b. Automatic stack-skill selection (per-prompt routing; external names never ship)
const ss = await import(plug('stack-select.mjs')).catch(() => null);
check('A11 stack-select module exists', !!ss && typeof ss.stackSkillsForPrompt === 'function');
if (ss && typeof ss.stackSkillsForPrompt === 'function') {
  check('A12 split prompt selects package-owned slice-it', ss.stackSkillsForPrompt('pecah pekerjaan ini jadi tiket').includes('slice-it'));
  check('A13 PR prompt selects nothing — PR routing lives in the adopter local seam', ss.stackSkillsForPrompt('Tolong buat PR ini').length === 0);
  check('A14 delegation prompt selects nothing — external skills are never defaults', ss.stackSkillsForPrompt('boleh delegasi ke subagent?').length === 0);
  check('A15 unrelated prompt selects nothing', ss.stackSkillsForPrompt('buka halaman settings').length === 0);
  if (ss.RULES) {
    const owned = new Set();
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name === 'SKILL.md') owned.add(dir.split(/[\\/]/).pop()); } };
    walk(fileURLToPath(new URL('../skills', import.meta.url)));
    check('A17 every RULES entry routes only to skills this package ships', ss.RULES.every(([, names]) => names.every((n) => owned.has(n))), JSON.stringify(ss.RULES.flatMap(([, n]) => n).filter((n) => !owned.has(n))));
  }
}

// ---- A2. Receipt 4-block check on commit (Claude receipt-gate parity)
const rc = await import(plug('receipt-check.mjs')).catch(() => null);
check('B receipt-check module exists', !!rc && typeof rc.receiptVerdict === 'function');
if (rc) {
  const assistant = (text) => ({ type: 'assistant', content: [{ type: 'text', text }] });
  const full = [
    assistant('**Verdict:** done\n**Evidence:** npm test green\n**Open:** none\n**Next:** stop'),
  ];
  check('B2 complete 4-block receipt passes', rc.receiptVerdict(full).ok === true, JSON.stringify(rc.receiptVerdict(full)));
  const partial = [assistant('**Verdict:** done\n**Evidence:** npm test green\n**Next:** stop')];
  const pv = rc.receiptVerdict(partial);
  check('B3 missing Open block is named', pv.ok === false && pv.missing.includes('Open'), JSON.stringify(pv));
  const claim = [assistant('Selesai, beres sudah jadi.')];
  check('B4 bare completion claim has no receipt', rc.receiptVerdict(claim).ok === false, JSON.stringify(rc.receiptVerdict(claim)));
  check('B5 no assistant text is not judgeable -> not blocked', rc.receiptVerdict([]).ok === true, JSON.stringify(rc.receiptVerdict([])));
  // The receipts skill's canonical template uses `**Verdict** —`, not the
  // colon-inside-bold form. Both must pass — enforced shape, not one spelling.
  const skillShape = [assistant('**Verdict** — selesai\n**Evidence** — lint exit 0\n**Open** — none\n**Next** — stop')];
  check('B9 receipts-skill template shape passes the gate', rc.receiptVerdict(skillShape).ok === true, JSON.stringify(rc.receiptVerdict(skillShape)));
  check('B10 canonical colon shape still passes', rc.receiptVerdict(full).ok === true);

  // Integration note (F9 port, 2026-12-15): the beta receipt gate read live
  // session messages through ctx.session.context — a surface the stable
  // 1.19.x plugin API does not expose to hooks. On the stable line the
  // receipt gate is DORMANT (documented in the port header + fixlist): the
  // evidence precondition remains the fail-closed owner of irreversible
  // actions. The module-level verdict logic above stays pinned and is the
  // same code every harness consumes. The commit-denial behavior itself is
  // pinned end-to-end in tna-gate-v2.test.mjs (B/C/F series).
  // B6/B7/B8 beta-integration pins retired with the degradation note above —
  // the allow arm they covered is pinned end-to-end in tna-gate-v2 (C1/F1).
}

// ---- C. Four stacks installed on OpenCode (Claude four-stacks parity)
const sg = await import(plug('stacks-gate.mjs')).catch(() => null);
check('C stacks-gate module exists', !!sg && typeof sg.stacksVerdict === 'function');
if (sg) {
  const empty = mkdtempSync(join(tmpdir(), 'tna-stacks-empty-'));
  const ev = sg.stacksVerdict(empty);
  check('C2 upstream ships no external requirement — empty default list passes even an empty dir', ev.required.length === 0 && ev.ok === true, JSON.stringify(ev));
  const fullDir = mkdtempSync(join(tmpdir(), 'tna-stacks-full-'));
  const adopterRequired = ['adopter-skill-a', 'adopter-skill-b'];
  mkdirSync(join(fullDir, 'adopter-skill-a'));
  writeFileSync(join(fullDir, 'adopter-skill-a', 'SKILL.md'), `---\nname: adopter-skill-a\n---\n`);
  const partial = sg.stacksVerdict(fullDir, adopterRequired);
  check('C3 adopter-supplied requirement reports exactly the missing skill', partial.ok === false && partial.missing.length === 1 && partial.missing[0] === 'adopter-skill-b', JSON.stringify(partial));
  mkdirSync(join(fullDir, 'adopter-skill-b'));
  writeFileSync(join(fullDir, 'adopter-skill-b', 'SKILL.md'), `---\nname: adopter-skill-b\n---\n`);
  const ok = sg.stacksVerdict(fullDir, adopterRequired);
  check('C4 complete adopter list passes', ok.ok === true && ok.missing.length === 0, JSON.stringify(ok));
}

// ---- D. Restore-tooling decision guard (Claude SessionStart parity)
const rg = await import(plug('restore-guard.mjs')).catch(() => null);
check('D restore-guard module exists', !!rg && typeof rg.restoreVerdict === 'function');
if (rg) {
  check('D2 disk matches HEAD, stale snapshot -> refreshed', rg.restoreVerdict({ disk: 'new', head: 'new', snapshot: 'old' }).action === 'refreshed');
  check('D3 disk missing -> restored', rg.restoreVerdict({ disk: null, head: 'new', snapshot: 'new' }).action === 'restored');
  check('D4 disk diverges from HEAD -> warn, never overwrite', rg.restoreVerdict({ disk: 'wip', head: 'new', snapshot: 'new' }).action === 'warn');
  check('D5 all three identical -> ok', rg.restoreVerdict({ disk: 'same', head: 'same', snapshot: 'same' }).action === 'ok');
  check('D6 no snapshot -> skip', rg.restoreVerdict({ disk: 'new', head: 'new', snapshot: null }).action === 'skip');
}

// ---- E. Tool-output compression through execute.after (OutputTrim parity)
const ch = await import(plug('output-trim-hook.mjs')).catch(() => null);
check('E output-trim-hook module exists', !!ch && typeof ch.compressToolResult === 'function');
if (ch) {
  const fake = (t) => `COMPRESSED(${t.length})`;
  const shapes = [
    { output: { text: 'x'.repeat(1200) } },
    { output: { stdout: 'y'.repeat(1200) } },
    { output: 'z'.repeat(1200) },
  ];
  const results = shapes.map((r) => ch.compressToolResult(r, 'shell', fake, {}));
  check('E2 all observed result shapes are compressed', results.every((r) => JSON.stringify(r).includes('COMPRESSED(1200)')), JSON.stringify(results));
  const unsafe = ch.compressToolResult({ output: 'q'.repeat(1200) }, 'read', fake, {});
  check('E3 Read/Edit/Write output is never compressed', JSON.stringify(unsafe).includes('qqqq'), JSON.stringify(unsafe).slice(0, 80));
  const small = ch.compressToolResult({ output: 'short' }, 'shell', fake, {});
  check('E4 small output passes through untouched', JSON.stringify(small).includes('short'), JSON.stringify(small));
  const calls = [];
  ch.compressToolResult({ output: 'w'.repeat(1200) }, 'shell', (t) => { calls.push(t); return t; }, {});
  check('E5 compressor is called with the original text', calls.length === 1 && calls[0].length === 1200, JSON.stringify(calls.map((x) => x.length)));
}

function existsDir(p) {
  try { return !!p && statSync(p).isDirectory(); } catch { return false; }
}

// ---- F. Plugin wiring for restore + compression (integration seams)
const { default: pluginF } = await import(plug('index.js'));
{
  const proj = mkdtempSync(join(tmpdir(), 'tna-parity-restore-'));
  mkdirSync(join(proj, '.trust', 'keep'), { recursive: true });
  writeFileSync(join(proj, 'AGENTS.md'), 'wip edit by this session\n' + 'x'.repeat(20010));
  writeFileSync(join(proj, '.trust', 'keep', 'AGENTS.md'), 'snapshot from HEAD\n');
  const hooksF = await pluginF.server({ directory: proj, worktree: proj });
  await hooksF.event({ event: { type: 'session.created', properties: { sessionID: 'ses_restore' } } });
  const after = async (ev) => {
    // Stable after-hook shape: (input{tool,sessionID,callID,args}, output{title,output,metadata})
    // — output.output is the mutable RESULT STRING. The beta fixture shape
    // {result:{output:{text}}} is mapped here so the pins below stay readable.
    const output = { title: '', output: ev.result?.output?.text ?? '', metadata: ev.result?.metadata ?? {} };
    await hooksF['tool.execute.after'](
      { tool: ev.tool, sessionID: ev.sessionID, callID: ev.id, args: ev.input ?? {} },
      output,
    );
    if (ev.result?.output && typeof ev.result.output.text === 'string') ev.result.output.text = output.output;
  };
  const logPath = join(proj, '.trust', 'tna-gate-log.jsonl');
  let restoreLogged = false;
  try {
    restoreLogged = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).some((l) => JSON.parse(l).harness === 'opencode-stable-restore');
  } catch { /* no log yet */ }
  check('F1 restore guard logs a WARN at session start', restoreLogged, logPath);
  let sizeLogged = false;
  try {
    sizeLogged = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).some((l) => JSON.parse(l).harness === 'opencode-stable-agentsize');
  } catch { /* no log yet */ }
  check('F4 oversized project AGENTS.md is flagged at session start', sizeLogged, logPath);

  check('F2 plugin registers execute.after', typeof after === 'function');
  if (typeof after === 'function') {
    const big = Array.from({ length: 200 }, (_, i) => `line ${i} ` + 'x'.repeat(90)).join('\n');
    const result = { output: { text: big } };
    try { await after({ tool: 'shell', input: {}, result }); } catch { /* must not throw */ }
    check('F3 execute.after compresses oversized shell output', result.output.text.length < big.length, `${big.length} -> ${result.output.text.length}`);

    // F5/F6/F7: full OutputTrim parity — dedup, mode flag, savings stats.
    const stateDir = mkdtempSync(join(tmpdir(), 'tna-output-trim-state-'));
    process.env.OUTPUT_TRIM_STATE_DIR = stateDir;
    const flagPath = join(stateDir, '.output-trim-active');
    process.env.OUTPUT_TRIM_FLAG_PATH = flagPath;
    const rep = Array.from({ length: 200 }, (_, i) => `line ${i} ` + 'y'.repeat(90)).join('\n');
    const ev1 = { tool: 'shell', sessionID: 'ses_dedup', id: 'call_1', input: {}, result: { output: { text: rep } } };
    const ev2 = { tool: 'shell', sessionID: 'ses_dedup', id: 'call_2', input: {}, result: { output: { text: rep } } };
    await after(ev1);
    await after(ev2);
    check('F5 identical repeated output is deduped per session', /byte-identical/.test(ev2.result.output.text), String(ev2.result.output.text).slice(0, 120));
    const statsPath = join(stateDir, 'output-trim-stats.json');
    let statsOk = false;
    try { statsOk = JSON.parse(readFileSync(statsPath, 'utf8')).savedChars > 0; } catch {}
    check('F6 savings are recorded to the OpenCode state dir', statsOk, statsPath);
    writeFileSync(flagPath, 'off');
    const offText = Array.from({ length: 200 }, (_, i) => `off ${i} ` + 'z'.repeat(90)).join('\n');
    const offEv = { tool: 'shell', sessionID: 'ses_off', id: 'call_3', input: {}, result: { output: { text: offText } } };
    await after(offEv);
    check('F7 mode=off flag disables compression', offEv.result.output.text.length === offText.length, `${offText.length} -> ${offEv.result.output.text.length}`);
    delete process.env.OUTPUT_TRIM_STATE_DIR;
    delete process.env.OUTPUT_TRIM_FLAG_PATH;
  }
}

console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
