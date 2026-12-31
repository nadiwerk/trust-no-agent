const __discCore = createDisciplineCore(__E, __node, {
  harness: 'omp',
  traceBeforeParts: false,
  settle: false,
  arming: true,
  armMarker: 'Trust No Agent — delegated-execution contract',
  skillRootText: 'MANDATORY skill files: ~/.agents/skills/<name>/SKILL.md and ~/.omp/agent/skills/<name>/SKILL.md. An unloaded skill is a dead skill — if one was not injected into your context, open its SKILL.md directly and say it was loaded from the file.',
  fallbackRoots: [
    '~/.agents/skills/setup-tna/references',
    '~/.omp/agent/skills/setup-tna/references',
    '~/.pi/agent/skills/setup-tna/references',
    '~/.claude/skills/setup-tna/references',
  ],
  noticeIntro: 'trust-no-agent mandatory-gate flagged this request against the MANDATORY domains (keyword signal — verify, it is not proof of a violation):',
  settlementMode: 'block',
});

export const stripHostInstructions = __discCore.stripHostInstructions;
export const classifyPrompt = __discCore.classifyPrompt;
export const buildPromptNotice = __discCore.buildPromptNotice;
export const settlementMessages = __discCore.settlementMessages;
export const extractFloor = __discCore.extractFloor;
export const resolveFloor = __discCore.resolveFloor;
export const routeMandatorySkills = __discCore.routeMandatorySkills;

export default function factory(pi) {
  __discCore.installPi(pi);
}
