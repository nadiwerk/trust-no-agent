/**
 * prompt-gate — per-prompt MANDATORY routing for the OpenCode V2 plugin.
 *
 * Port of the Claude gate-hook's `UserPromptSubmit` half (gate-hook.mjs:
 * DOMAIN_INSTRUCTION + classifyTask). Self-trigger for the three MANDATORY
 * skills is proven unreliable (0/3 fresh agents), so Claude injects a named
 * instruction for every keyword-flagged domain. OpenCode previously ran
 * `classifyTask` only inside the delegation gate — the agent's OWN prompt
 * arrived ungated. V2 exposes `ctx.session.hook("prompt")`, which receives a
 * mutable text draft before model/skill resolution; this module produces the
 * text to append. The marker makes the decoration retry-safe: prompt hooks
 * can run more than once for the same admission (official V2 docs).
 *
 * Pure module, no I/O — tests attach at promptGateVerdict/decoratePrompt.
 */
import { classifyPrompt, DOMAIN_INSTRUCTION, DOMAIN_ORDER } from './mandatory-gate.mjs';

export { DOMAIN_INSTRUCTION };

const MARKER = '<tna-mandatory';

/** @returns {{domains: string[], instruction: string|null}} */
export function promptGateVerdict(text) {
  const value = String(text ?? '');
  if (!value) return { domains: [], instruction: null };
  let verdict;
  try {
    verdict = classifyPrompt(value);
  } catch {
    return { domains: [], instruction: null }; // classifier failure -> no injection, never break admission
  }
  // Every flagged domain is injected — one prompt often touches several
  // disciplines, and hiding all but one leaves the others unguarded. pr-flow
  // is RECOMMENDED, not an Iron-Law gate, but it shares the same list/order.
  const domains = DOMAIN_ORDER.filter((domain) => verdict?.[domain]);
  const instruction = domains.length
    ? domains.map((domain) => `- **${domain}** — ${DOMAIN_INSTRUCTION[domain]}`).join('\n')
    : null;
  return { domains, instruction };
}

/** Append the flagged instructions once; leave an already-tagged prompt alone. */
export function decoratePrompt(text) {
  const value = String(text ?? '');
  if (value.includes(MARKER)) return value;
  const { domains, instruction } = promptGateVerdict(value);
  if (!domains.length) return value;
  return `${value}\n\n${MARKER} domains="${domains.join(' ')}">\ntrust-no-agent mandatory-gate flagged this request (keyword signal — verify, not proof):\n${instruction}\nLoad each flagged skill before the work it governs; if the flag does not apply, say so and proceed.\n</tna-mandatory>`;
}
