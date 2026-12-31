/**
 * receipt-contract — ONE schema, parser, validator and generator for the
 * receipt shape shared by chat settlement, ledger append validation,
 * receipt-enforcement, and the receipt skeleton tool (P0.3/K4).
 *
 * The enforced shape is the four blocks (Verdict / Evidence / Open / Next)
 * plus five boolean evidence lines and allowlisted gate citations. Chat uses
 * the same parser; legacy compact chat receipts (blocks without the five
 * boolean lines) and the documented short/fast forms remain accepted as
 * migration shapes.
 *
 * Zero dependencies beyond the shared runner table.
 */
import { RUNNER_PROGRAMS } from './test-runners.mjs';

export const RECEIPT_BLOCKS = ['Verdict', 'Evidence', 'Open', 'Next'];
export const RECEIPT_BOOLEANS = [
  'constraints satisfied',
  'evidence fresh',
  'scope held',
  'subject verified',
  'fail-first proven',
];

const GATE_RUNNER = new RegExp(`^(?:${RUNNER_PROGRAMS})\\b`);
const RESULT_ARROW = '(?:→|->|=>|\\s—\\s|\\s–\\s)';
const CMD_WORDS = /^(rm|del|curl|wget|bash|sh|powershell|cmd|sudo|chmod|mv|cp|rmdir|npm|npx|git|kill|dd|mkfs)\b/i;

// The one-line short form is a privilege of a clean read-only pass. Any
// behavior/risk change must use the full four-block receipt.
const FAST_ELIGIBLE = /\b(?:read[- ]only|audit|inspection|verification only|no (?:code )?changes?|clean pass|docs?[- ]only|documentation only)\b/i;
const FAST_FORBIDDEN = /\b(?:fix(?:ed|es|ing)?|bug|repair(?:ed)?|implement(?:ed)?|chang(?:ed|es|ing)|modif(?:ied|ies|y|ying)?|wrote|written|edit(?:ed|s)?|add(?:ed|s|ing)?|remov(?:ed|es|ing)?|delet(?:ed|es|ing)?|migrat(?:ed|es|ing)?|release(?:d|s)?|committ(?:ed|ing)?|push(?:ed|ing)?|deploy(?:ed|ing)?|perbaiki|diperbaiki|ubah|diubah|menambah|menghapus|rilis|risiko|risk)\b/i;

export function fastReceiptEligible(text) {
  const src = String(text ?? '');
  if (FAST_FORBIDDEN.test(src)) {
    return { eligible: false, reason: 'behavior/risk change requires the full four-block receipt; the short form is only for a clean read-only pass' };
  }
  if (!FAST_ELIGIBLE.test(src)) {
    return { eligible: false, reason: 'short form needs an explicit clean read-only marker (read-only, audit, inspection, no code changes)' };
  }
  return { eligible: true, reason: 'clean read-only pass' };
}

export const REPAIR_ENTRY = /(?:task_type\s*=\s*repair|\broot cause\b|\bfixed the bug\b|\bbug fixed\b|\bfixed by\b|\btest failure\b|\bfailing tests?\b|\bperbaikan\b|\bdiperbaiki\b|\bcommitted the fix\b)/i;

export function isRepairEntry(text) {
  return REPAIR_ENTRY.test(String(text ?? ''));
}

/** The single ledger index line derived from the same receipt entry text. */
export function ledgerIndexLine(text) {
  const src = String(text ?? '');
  const date = /^##\s+(\d{4}-\d{2}-\d{2})/m.exec(src)?.[1];
  const title = /^###\s+(.+)$/m.exec(src)?.[1]?.trim();
  if (!date || !title) return null;
  const verdict = /\*\*Verdict\*\*\s*(?:—|-|:)\s*(.+)$/m.exec(src)?.[1]?.trim() || title;
  const next = /^\s*-\s+Next:\s*(.+)$/m.exec(src)?.[1]?.trim() || 'none';
  return `- ${date} — ${title} — ${verdict} — Next: ${next}`;
}

function plainCitations(src) {
  const re = new RegExp(`(?:^|[\\s—–\`])((?:${RUNNER_PROGRAMS})[^\\n→—–,;]+?)\\s*${RESULT_ARROW}`, 'gim');
  const out = new Set();
  for (const m of String(src).matchAll(re)) {
    const cmd = m[1].replace(/[`"'.)\]]+$/, '').trim();
    if (cmd) out.add(cmd);
  }
  return out;
}

/** Every gate-shaped citation in a receipt text, backticked, plain, or short form. */
export function extractReceiptCommands(src, allow) {
  const cited = new Set();
  const text = String(src ?? '');
  for (const span of text.matchAll(/`([^`]+)`/g)) {
    const cmd = span[1].trim();
    if (allow.has(cmd) || GATE_RUNNER.test(cmd)) cited.add(cmd);
  }
  for (const c of plainCitations(text)) cited.add(c);
  for (const line of text.split('\n')) {
    const shortForm = /—\s*([^:—*]+):/.exec(line);
    if (shortForm && allow.has(shortForm[1].trim())) cited.add(shortForm[1].trim());
  }
  return [...cited].filter((c) => c);
}

function blockPresence(src) {
  return {
    verdict: /^\s*\*\*(?:Verdict\b|✅|❌|<✅|<❌)/im.test(src),
    evidence: /^\s*\*\*Evidence:?\s*\*\*/im.test(src),
    open: /^\s*\*\*Open:?\s*\*\*/im.test(src),
    next: /^\s*\*\*Next:?\s*\*\*/im.test(src),
  };
}

/**
 * Parse a receipt text into the one normalized shape. Pure: citations are
 * checked against the supplied allowlist set.
 */
export function parseReceipt(text, { gates = new Set() } = {}) {
  const src = String(text ?? '');
  const allow = gates instanceof Set ? gates : new Set(gates ?? []);
  const blocks = blockPresence(src);
  const missing = Object.entries(blocks).filter(([, present]) => !present).map(([name]) => name);
  const booleans = [];
  for (const name of RECEIPT_BOOLEANS) {
    const m = new RegExp(`${name.replace(/ /g, '\\s+')}\\s*[—–-]\\s*(.+)`).exec(src);
    if (m) booleans.push({ name, evidence: m[1].trim() });
  }
  const commands = extractReceiptCommands(src, allow);
  const fastMatch = /^fast:?\s*.+?\s[—–-]\s(.+?)\s[—–→>]+\s*\S.*$/m.exec(src);
  const isFast = !RECEIPT_BLOCKS.some((b) => blocks[b.toLowerCase()]) && /^fast:?/m.test(src);
  const shape = isFast ? 'fast' : 'full';
  return { blocks, missing, booleans, commands, shape, fastMatch, isFast };
}

/**
 * Validate a receipt against the contract. `surface` is 'enforced' (ledger /
 * receipt-enforcement: five boolean evidence lines required) or 'chat'
 * (settlement: legacy compact receipts still accepted).
 */
export function validateReceiptContract(text, { gates = new Set(), surface = 'enforced' } = {}) {
  const src = String(text ?? '');
  const allow = gates instanceof Set ? gates : new Set(gates ?? []);
  const parsed = parseReceipt(src, { gates: allow });
  const errors = [];
  const blocks = {
    Verdict: parsed.blocks.verdict,
    Evidence: parsed.blocks.evidence,
    Open: parsed.blocks.open,
    Next: parsed.blocks.next,
  };
  for (const b of RECEIPT_BLOCKS) {
    if (!blocks[b]) errors.push(`missing block "**${b}**" — the receipt shape is a "#### Receipt" heading then **Verdict** / **Evidence** / **Open** / **Next**, each on its own line`);
  }

  const booleans = [...parsed.booleans];
  if (surface !== 'chat') {
    const found = new Map(parsed.booleans.map((b) => [b.name, b]));
    for (const name of RECEIPT_BOOLEANS) {
      if (!found.has(name)) {
        errors.push(`boolean "${name}" has no evidence line — write "- ${name} — <what you verified>" (a blanket all-yes is not a verdict)`);
      }
    }
  }

  for (const c of parsed.commands) {
    if (!allow.has(c)) errors.push(`cited command "${c}" is not in the repo-gate allowlist — only the project's declared gates may be evidence; the allowlist comes from AGENTS.md proof-commands or the CI workflow's run: steps`);
  }
  for (const span of src.matchAll(/`([^`]+)`/g)) {
    const cmd = span[1].trim();
    if (CMD_WORDS.test(cmd) || /\s/.test(cmd)) {
      if (!allow.has(cmd)) errors.push(`backtick-cited command \`${cmd}\` is not in the repo-gate allowlist — only the project's declared gates may be evidence; the allowlist comes from AGENTS.md proof-commands or the CI workflow's run: steps`);
    }
  }

  if (parsed.isFast) {
    // The one-line form has no four-block shape or boolean lines, so those
    // errors do not apply; citation errors still do.
    const citationErrors = errors.filter((e) => /^(?:cited|backtick-cited) command /.test(e));
    errors.length = 0;
    errors.push(...citationErrors);
    const cited = parsed.fastMatch ? parsed.fastMatch[1].trim().replace(/^`|`$/g, '') : '';
    if (!cited || !allow.has(cited)) errors.push('a fast receipt needs claim + an allowlisted command + a result on one line');
    else {
      const eligibility = fastReceiptEligible(src);
      if (!eligibility.eligible) errors.push(eligibility.reason);
      else booleans.push({ name: 'fast receipt', evidence: parsed.fastMatch[0].trim() });
    }
  }

  return {
    blocks,
    booleans,
    commands: parsed.commands,
    errors,
    shape: parsed.shape,
    missing: parsed.missing,
  };
}

/** Render the canonical receipt text. One generator for every surface. */
export function renderReceipt({
  verdict, evidence, open, next, booleans = {}, gates, root, heading = true,
} = {}) {
  const lines = [];
  if (heading) lines.push('#### Receipt');
  lines.push(`**Verdict** — ${String(verdict ?? '').trim()}`);
  for (const name of RECEIPT_BOOLEANS) {
    lines.push(`- ${name} — ${String(booleans[name] ?? '').trim()}`);
  }
  lines.push(`**Evidence** — ${String(evidence ?? '').trim()}`);
  lines.push(`**Open** — ${String(open ?? 'none').trim() || 'none'}`);
  lines.push(`**Next** — ${String(next ?? 'none').trim() || 'none'}`);
  const text = `${lines.join('\n')}\n`;
  if (gates || root) {
    const allow = gates instanceof Set ? gates : new Set(gates ?? []);
    const v = validateReceiptContract(text, { gates: allow, surface: 'enforced' });
    if (v.errors.length) throw new Error(`renderReceipt produced an invalid receipt: ${v.errors[0]}`);
  }
  return text;
}

/** Render the documented compressed clean-pass form. */
export function renderFastReceipt({ claim, command, result }) {
  return `fast: ${String(claim ?? '').trim()} — ${String(command ?? '').trim()} — ${String(result ?? '').trim()}`;
}
