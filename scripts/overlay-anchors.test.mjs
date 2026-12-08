#!/usr/bin/env node
// overlay-anchors.test.mjs — xwf-05 seam tests.
// The audit measured every live overlay as explicit-only; the registry's
// anchor grammar yielded an EMPTY catalog for the canonical skills, so no
// overlay could ever anchor. These checks pin: a real catalog, onboarding
// proposals anchored for workflow-known skills, anchored frontmatter written.
import { deriveAnchorCatalog } from './overlay-registry.mjs';
import { writeFileSync, mkdirSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`ok - ${name}`); }
  else { fail++; console.log(`FAIL - ${name} :: ${detail}`); }
};

const SKILLS = join(process.cwd(), 'plugin', '.agents', 'skills');

// A1 the canonical skills expose a non-empty anchor catalog
const catalog = deriveAnchorCatalog(SKILLS);
check('A1 the derived catalog is non-empty for the canonical skills', catalog.size > 0, `size=${catalog.size}`);
check('A2 a stable receipts anchor exists (the gate section)',
  [...catalog].some((a) => a.startsWith('receipts/')), [...catalog].filter((a) => a.startsWith('receipts/')).slice(0, 4).join(',') || '(none)');
check('A3 the Phase-N grammar still derives when present',
  (() => {
    const d = mkdtempSync(join(tmpdir(), 'tna-anchors-'));
    mkdirSync(join(d, 'toy'), { recursive: true });
    writeFileSync(join(d, 'toy', 'SKILL.md'), '# Toy\n\n### Phase 1 — do things\n');
    const c = deriveAnchorCatalog(d);
    rmSync(d, { recursive: true, force: true });
    return c.has('toy/Phase-1');
  })());

// A4/A5 onboarding proposals anchor workflow-known skills when the catalog carries the anchor
const { planOnboarding } = await import('./onboarding.mjs');
const catalog2 = deriveAnchorCatalog(SKILLS);
const plan = planOnboarding({
  anchorCatalog: catalog2,
  discovered: [{ name: 'verification-before-completion', path: '/x/skills/verification-before-completion' }],
  canonicalNames: new Set(),
  existingOverlays: new Set(),
});
const prop = (plan.proposals ?? plan.proposed ?? []).find((p) => p.name === 'verification-before-completion');
check('A4 a workflow-known skill is proposed with an anchor + role',
  !!prop && typeof prop.extends === 'string' && prop.extends.length > 0 && typeof prop.role === 'string' && prop.role.length > 0,
  JSON.stringify(prop ?? null)?.slice(0, 200));
check('A5 an unknown skill stays anchorless (first-class shape, never a guessed anchor)',
  (() => {
    const p2 = planOnboarding({ discovered: [{ name: 'some-obscure-skill', path: '/x' }], canonicalNames: new Set(), existingOverlays: new Set(), anchorCatalog: catalog2 });
    const q = (p2.proposals ?? p2.proposed ?? []).find((p) => p.name === 'some-obscure-skill');
    return !!q && !q.extends;
  })());

console.log(fail ? `${fail} FAILURE(S)` : 'ALL PASS');
process.exit(fail ? 1 : 0);
