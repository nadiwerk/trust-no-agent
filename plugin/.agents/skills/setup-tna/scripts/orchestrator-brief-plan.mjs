/**
 * orchestrator-brief-plan.mjs — the PLAN lane.
 *
 * Extracted from orchestrator-brief.mjs in the lane-splitting refactor
 * (whale paydown, same F29 pattern as the gate-hook lanes): everything that
 * validates a WHOLE orchestration plan — the graph checks, the wave/parallel
 * accounting, the scope-overlap warning — plus the input normalization and
 * extraction helpers that turn harness spellings into the validator's shape.
 * Pure logic only; single-brief validation is imported from
 * orchestrator-brief-core.mjs. Every line below is verbatim from the
 * pre-split orchestrator-brief.mjs.
 */
import { BRIEF_CODES, MAX_ASSIGNMENTS, MAX_PARALLEL, validateBrief, finding } from './orchestrator-brief-core.mjs';

/** Ids must be ASCII, unique, short-ish; referenced deps must exist. */
function validateGraph(assignments, findings) {
  const ids = assignments.map((a) => String(a?.id ?? ''));
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) findings.push(finding(BRIEF_CODES.PLAN_DUPLICATE_ID, 'error', `duplicate id: ${id}`));
    seen.add(id);
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(id)) {
      findings.push(finding(BRIEF_CODES.PLAN_ID_INVALID, 'error', `id "${id}" must be unique ASCII (1-24 chars)`));
    }
  }
  const edges = new Map(assignments.map((a) => [
    String(a?.id ?? ''), Array.isArray(a?.dependsOn) ? a.dependsOn.map(String) : [],
  ]));
  for (const [id, deps] of edges) {
    for (const d of deps) {
      if (!seen.has(d)) findings.push(finding(BRIEF_CODES.PLAN_UNKNOWN_DEP, 'error', `${id} depends_on ${d} which does not exist`));
    }
  }
  const state = new Map();
  let cycleId = null;
  const visit = (id) => {
    if (state.get(id) === 'grey') { cycleId = id; return; }
    if (state.get(id) === 'black') return;
    state.set(id, 'grey');
    for (const d of edges.get(id) ?? []) if (edges.has(d)) visit(d);
    state.set(id, 'black');
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  if (cycleId) findings.push(finding(BRIEF_CODES.PLAN_CYCLE, 'error', `dependency cycle through ${cycleId}`));
}

const overlaps = (a, b) => {
  const rel = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  const pa = rel(a), pb = rel(b);
  return pa === pb || pa.startsWith(pb + '/') || pb.startsWith(pa + '/');
};

/** Validate a whole orchestration plan ({assignments:[...]}). */
export function validatePlan(plan) {
  const findings = [];
  const normalized = normalizePlan(plan);
  const assignments = Array.isArray(normalized?.assignments) ? normalized.assignments : [];
  if (!assignments.length) findings.push(finding(BRIEF_CODES.PLAN_EMPTY, 'error', 'plan has no assignments'));
  if (assignments.length > MAX_ASSIGNMENTS) {
    findings.push(finding(BRIEF_CODES.PLAN_TOO_MANY, 'error', `${assignments.length} assignments > cap ${MAX_ASSIGNMENTS}`));
  }
  validateGraph(assignments, findings);

  assignments.map(validateBrief).forEach((r, i) => {
    for (const f of r.findings) {
      findings.push({ ...f, detail: `[${assignments[i]?.id ?? i}] ${f.detail}` });
    }
  });

  // Topological wave counting for the parallel cap.
  const deps = new Map(assignments.map((a) => [String(a?.id ?? ''), (a?.dependsOn ?? []).map(String)]));
  const wave = new Map();
  const waveOf = (id, stack = new Set()) => {
    if (wave.has(id)) return wave.get(id);
    if (stack.has(id)) return 0;
    stack.add(id);
    const ds = (deps.get(id) ?? []).filter((d) => deps.has(d));
    const w = ds.length === 0 ? 0 : 1 + Math.max(...ds.map((d) => waveOf(d, stack)));
    stack.delete(id);
    wave.set(id, w);
    return w;
  };
  for (const id of deps.keys()) waveOf(id);
  const byWave = new Map();
  for (const w of wave.values()) byWave.set(w, (byWave.get(w) ?? 0) + 1);
  const widest = Math.max(0, ...byWave.values());
  if (widest > MAX_PARALLEL) {
    findings.push(finding(BRIEF_CODES.PLAN_CAP, 'warn',
      `widest wave ${widest} > ${MAX_PARALLEL} concurrent delegates — split the orchestration`));
  }

  // Overlapping scopes without a dependency order = silent serialisation.
  for (let i = 0; i < assignments.length; i++) {
    for (let j = i + 1; j < assignments.length; j++) {
      const A = assignments[i], B = assignments[j];
      const sa = (Array.isArray(A?.scope) ? A.scope : [A?.scope]).filter(Boolean);
      const sb = (Array.isArray(B?.scope) ? B.scope : [B?.scope]).filter(Boolean);
      if (!sa.some((p) => sb.some((q) => overlaps(p, q)))) continue;
      const ordered = (deps.get(String(B?.id ?? '')) ?? []).includes(String(A?.id ?? ''))
        || (deps.get(String(A?.id ?? '')) ?? []).includes(String(B?.id ?? ''));
      if (!ordered) {
        findings.push(finding(BRIEF_CODES.PLAN_OVERLAP, 'warn',
          `scopes of ${A?.id} and ${B?.id} overlap without depends_on — will run serially`));
      }
    }
  }
  return { ok: findings.every((f) => f.severity !== 'error'), findings };
}

/**
 * Normalize a plan into the validator's shape. Harness orchestrators spell
 * the fields differently — accept both, prefer tasks|assignments:
 *   tasks|assignments -> assignments; files|scope -> scope;
 *   depends_on|dependsOn -> dependsOn
 */
export function normalizePlan(plan) {
  if (!plan || typeof plan !== 'object') return null;
  const list = Array.isArray(plan.tasks) ? plan.tasks
    : Array.isArray(plan.assignments) ? plan.assignments : null;
  if (!list) return null;
  return {
    ...plan,
    assignments: list.map((t) => {
      if (!t || typeof t !== 'object') return t;
      const out = { ...t, scope: t.scope ?? t.files };
      const d = t.dependsOn ?? t.depends_on;
      if (d !== undefined) out.dependsOn = Array.isArray(d) ? d : [d];
      return out;
    }),
  };
}

/** Pull a <tna_orchestration>{...}</tna_orchestration> plan out of text. */
export function extractBriefs(text) {
  const m = String(text ?? '').match(/<tna_orchestration>([\s\S]*?)<\/tna_orchestration>/i);
  if (!m) return null;
  try { return normalizePlan(JSON.parse(m[1].trim())); } catch { return null; }
}

/** Validate whatever the caller has: a wrapped plan, a bare plan, or a single brief. */
export function validateAny(text) {
  const plan = extractBriefs(text);
  if (plan) return { kind: 'plan', ...validatePlan(plan) };
  let parsed = null;
  try { parsed = JSON.parse(String(text ?? '').trim()); } catch { /* not JSON */ }
  const bare = normalizePlan(parsed);
  if (bare && Array.isArray(bare.assignments)) return { kind: 'plan', ...validatePlan(bare) };
  if (parsed && (parsed.prompt || parsed.scope || parsed.files)) {
    return { kind: 'brief', ...validateBrief(parsed) };
  }
  return { kind: 'brief', ...validateBrief({ prompt: String(text ?? '') }) };
}
