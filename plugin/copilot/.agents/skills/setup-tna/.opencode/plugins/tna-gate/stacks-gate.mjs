/**
 * stacks-gate — skill availability checker.
 *
 * Generic seam: given a skill directory and a requirement list, report which
 * required skills are actually installed. The requirement list is always the
 * adopter's own — upstream ships none, because a gate that pins skills the
 * adopter never chose would be an instruction to load nothing.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const REQUIRED_STACK_SKILLS = [
  // Empty by design: this package ships no requirement on skills it does not
  // own. Adopters pass their own required list — stacksVerdict(dir, required)
  // — or wire the same seam their router documents. Upstream never pins
  // another author's skill as a condition of correct operation.
];

/** @returns {{ok:boolean, required:string[], missing:string[]}} */
export function stacksVerdict(skillDir, required = REQUIRED_STACK_SKILLS) {
  required = [...required];
  const missing = skillDir
    ? required.filter((name) => !existsSync(join(String(skillDir), name, 'SKILL.md')))
    : [...required];
  return { ok: missing.length === 0, required, missing };
}
