const __discCore = createDisciplineCore(__E, __node, {
  harness: 'dsh',
  traceBeforeParts: true,
  settle: false,
  arming: false,
  fallbackRoots: [
    '~/.dsh/skills/setup-tna/references',
    '~/.claude/skills/setup-tna/references',
    '~/.agents/skills/setup-tna/references',
  ],
  noticeIntro: 'MANDATORY DOMAIN DETECTED — trust-no-agent mandatory-gate flagged this request (keyword signal — verify, it is not proof of a violation):',
  evidenceTools: ['bash', 'pwsh', 'powershell', 'shell', 'exec_command', 'read', 'grep', 'glob', 'eval', 'terminal_send', 'terminal_open', 'str_replace_editor', 'edit', 'write'],
  settlementMode: 'warn',
});

export const name = 'tna-discipline';
export const inject = ['tools'];
export const stripHostInstructions = __discCore.stripHostInstructions;
export const classifyPrompt = __discCore.classifyPrompt;
export const buildPromptNotice = __discCore.buildPromptNotice;

const __dshHome = __discCore.home;
const __dshPluginDir = __node_path.dirname(__node_url.fileURLToPath(import.meta.url));
const __dshToolBlockTypes = new Set(['tool-call', 'tool_use', 'toolCall']);
const __dshEvidence = new Set(['bash', 'pwsh', 'powershell', 'shell', 'exec_command', 'read', 'grep', 'glob', 'eval', 'terminal_send', 'terminal_open', 'str_replace_editor', 'edit', 'write']);

function __dshCanonicalFloorText(cwd) {
  try {
    const candidates = [
      __node_path.join(__dshPluginDir, '..', '..', 'scripts', 'reinject.mjs'),
      __node_path.join(__dshHome, '.dsh', 'skills', 'setup-tna', 'scripts', 'reinject.mjs'),
      __node_path.join(__dshHome, '.dsh', 'skills', 'setup-tna', 'plugin', 'scripts', 'reinject.mjs'),
      __node_path.join(__dshHome, '.claude', 'skills', 'setup-tna', 'scripts', 'reinject.mjs'),
      __node_path.join(__dshHome, '.agents', 'skills', 'setup-tna', 'scripts', 'reinject.mjs'),
      __node_path.join(__dshHome, '.tna', 'plugin', 'scripts', 'reinject.mjs'),
    ];
    const sources = ['WORKFLOW.md', 'AGENTS.md']
      .map((file) => __node_path.join(String(cwd || process.cwd()), file))
      .filter((p) => __node_fs.existsSync(p));
    for (const cli of candidates) {
      if (!__node_fs.existsSync(cli)) continue;
      const r = __node.cp.spawnSync(process.execPath, sources.length ? [cli, ...sources] : [cli], {
        cwd: String(cwd || process.cwd()),
        encoding: 'utf8',
        timeout: 8000,
      });
      const text = String(r.stdout || '').trim();
      if (!text || /NOT FOUND in the text handed|NOT FOUND in the router text passed/.test(text)) continue;
      if (!text.includes('## Iron Laws') || !text.includes('## MANDATORY discipline skills')) continue;
      return text;
    }
    return '';
  } catch {
    return '';
  }
}

function __dshEnforcementMode() {
  return String(process.env.DONE_GATE_ENFORCE || 'warn').trim().toLowerCase();
}

function __dshAgentMessages(agent) {
  try {
    const session = agent?.session;
    if (session && typeof session.deriveMessages === 'function') {
      const messages = session.deriveMessages();
      if (Array.isArray(messages)) return messages;
    }
  } catch { /* fail-open */ }
  return [];
}

function __dshMessageText(message) {
  if (!message || typeof message !== 'object') return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

function __dshLastUserText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || typeof message !== 'object' || message.role !== 'user') continue;
    const text = __dshMessageText(message);
    if (text.trim() !== '') return text;
  }
  return '';
}

function __dshLastAssistantText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || typeof message !== 'object' || message.role !== 'assistant') continue;
    const text = __dshMessageText(message);
    if (text.trim() !== '') return text;
  }
  return '';
}

function __dshTurnStart(messages) {
  let start = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (!message || typeof message !== 'object' || message.role !== 'user') continue;
    if (__dshMessageText(message).trim() !== '') start = i + 1;
  }
  return start;
}

function __dshToolNamesIn(messages) {
  const names = new Set();
  if (!Array.isArray(messages)) return names;
  for (const message of messages.slice(__dshTurnStart(messages))) {
    if (!message || typeof message !== 'object' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block && typeof block.name === 'string' && __dshToolBlockTypes.has(block.type)) names.add(block.name.toLowerCase());
    }
  }
  return names;
}

async function __dshResolveCwd(ctx, agent) {
  const directories = ctx?.get?.('workingDirectory');
  if (directories !== undefined && agent !== undefined) {
    try {
      const cwd = await directories.ensure(agent);
      if (typeof cwd === 'string' && cwd.length > 0) return cwd;
    } catch { /* fall through */ }
  }
  return process.cwd();
}

function __dshCreateUserMessage(text) {
  return {
    id: __node_crypto.randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'tna-discipline', form: 'snapshot' },
  };
}

function __dshCompletionNotice(claimText, messages, cwd) {
  const settlement = __discCore.settlementFromEngine(claimText, messages, cwd);
  const claim = settlement?.claim ?? __E.findClaim(claimText);
  const evidenced = [...__dshToolNamesIn(messages)].some((toolName) => __dshEvidence.has(toolName));
  const shouldFlag = settlement ? settlement.allow === false : !evidenced;
  if (!claim || !shouldFlag) return null;
  const mode = __dshEnforcementMode();
  if (mode === 'off' || mode === 'false' || mode === '0') return null;
  const text = settlement && evidenced
    ? ['## settlement — the completion claim is not settled', '', settlement.reason ?? ''].join('\n')
    : [
        '## receipts gate — completion claim with no verification in this turn',
        '',
        `The closing text asserts completion (matched: "${claim}"), but no tool call ran in`,
        'this turn that could be its evidence. The `receipts` skill is explicit: the',
        'verification command must run in THIS message — a run from an earlier message',
        'proves nothing about the current state.',
        '',
        'Either run the proof command now and cite its output, or state plainly which part',
        'is unverified and why the claim still holds.',
      ].join('\n');
  return { claim, mode, text };
}

export function apply(ctx) {
  const floorSeen = new WeakSet();
  const heldTurns = new WeakMap();

  ctx.on('agent/pre-step', async ({ agent, messages, step, signal }, next) => {
    let decision;
    try {
      decision = await next();
    } catch {
      return undefined;
    }
    try {
      if (signal?.aborted) return decision;
      if (!decision || typeof decision !== 'object' || decision.kind === 'reject') return decision;
      const parts = [];
      const cwd = await __dshResolveCwd(ctx, agent);
      if (agent && typeof agent === 'object' && !floorSeen.has(agent)) {
        const floor = __dshCanonicalFloorText(cwd);
        if (floor) {
          parts.push(floor);
          floorSeen.add(agent);
        }
      }
      if (step === 1) {
        const prompt = __dshLastUserText(messages);
        const notice = __discCore.buildPromptNotice(prompt);
        if (notice !== null) parts.push(notice);
        const recommendation = __discCore.skillRecommendationText(prompt, cwd, __discCore.mandatoryHits(prompt));
        if (recommendation) parts.push(recommendation);
      }
      const claimText = __dshLastAssistantText(messages);
      if (claimText !== '') {
        const notice = __dshCompletionNotice(claimText, messages, cwd);
        if (notice) parts.push(notice.text);
      }
      if (parts.length === 0) return decision;
      return {
        ...decision,
        messages: [
          ...(Array.isArray(decision.messages) ? decision.messages : []),
          ...parts.map((text) => __dshCreateUserMessage(text)),
        ],
      };
    } catch {
      return decision;
    }
  });

  ctx.on('agent/turn-stopping', async (payload = {}) => {
    try {
      const { agent, turn, signal } = payload;
      if (!agent || typeof agent !== 'object' || signal?.aborted) return;
      if (__dshEnforcementMode() !== 'block') return;
      if (typeof agent.steer !== 'function') return;
      const messages = __dshAgentMessages(agent);
      const claimText = __dshLastAssistantText(messages);
      if (!claimText) return;
      const cwd = await __dshResolveCwd(ctx, agent);
      const notice = __dshCompletionNotice(claimText, messages, cwd);
      if (!notice || notice.mode !== 'block') return;
      const held = heldTurns.get(agent) ?? new Set();
      if (held.has(turn)) return;
      held.add(turn);
      heldTurns.set(agent, held);
      agent.steer(__dshCreateUserMessage(notice.text));
    } catch { /* fail-open */ }
  });
}
