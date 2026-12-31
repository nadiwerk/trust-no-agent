const __discCore = createDisciplineCore(__E, __node, {
  harness: 'pi',
  traceBeforeParts: true,
  settle: true,
  arming: false,
  fallbackRoots: [
    '~/.pi/agent/skills/setup-tna/references',
    '~/.agents/skills/setup-tna/references',
    '~/.claude/skills/setup-tna/references',
  ],
  noticeIntro: 'MANDATORY DOMAIN DETECTED — trust-no-agent mandatory-gate flagged this request (keyword signal — verify, it is not proof of a violation):',
  evidenceTools: ['bash', 'powershell', 'pwsh', 'shell', 'exec_command', 'read', 'grep', 'glob', 'eval'],
  settlementMode: 'block',
});

export const stripHostInstructions = __discCore.stripHostInstructions;
export const classifyPrompt = __discCore.classifyPrompt;
export const buildPromptNotice = __discCore.buildPromptNotice;
export const settlementMessages = __discCore.settlementMessages;
export const extractFloor = __discCore.extractFloor;
export const resolveFloor = __discCore.resolveFloor;

export default function factory(pi) {
  __discCore.installPi(pi);
}
