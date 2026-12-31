const __receiptsHome = process.env.USERPROFILE || process.env.HOME || __node_os.homedir();
const __receiptsTracePath = __node_path.join(__receiptsHome, '.omp', 'agent', 'hooks', 'tna-trace.log');
const __receiptsEvidence = new Set([
  'bash', 'powershell', 'pwsh', 'shell', 'exec_command', 'eval', 'codemode',
  'grep', 'glob', 'find', 'ls', 'lsp',
]);
const __receiptsToolBlockTypes = new Set(['tool-call', 'tool_use', 'toolCall']);

export function pickSettlementRuntime({
  execPath = process.execPath,
  env = process.env,
  hasCommand = (cmd) => __node.cp.spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 5000 }).status === 0,
} = {}) {
  if (env.TNA_SETTLEMENT_RUNTIME) return env.TNA_SETTLEMENT_RUNTIME;
  const exe = __node_path.basename(execPath).toLowerCase();
  if (!/^omp(?:\.exe)?$/.test(exe)) return execPath;
  if (hasCommand('node')) return 'node';
  if (hasCommand('bun')) return 'bun';
  return null;
}

function settlementFromEngine(text, messages, cwd) {
  const candidates = [
    __node_path.join(cwd, '.omp', 'agent', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
    __node_path.join(cwd, 'plugin', 'scripts', 'settlement-cli.mjs'),
    __node_path.join(__receiptsHome, '.omp', 'agent', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
    __node_path.join(__receiptsHome, '.claude', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
  ];
  const runtime = pickSettlementRuntime();
  if (!runtime) return null;
  for (const cli of candidates) {
    if (!__node_fs.existsSync(cli)) continue;
    const r = __node.cp.spawnSync(runtime, [cli], {
      input: JSON.stringify({ text, messages, cwd, mode: 'block' }),
      encoding: 'utf8',
      timeout: 8000,
    });
    if (r.status === 0 && r.stdout) {
      try { return JSON.parse(r.stdout); } catch { /* try next */ }
    }
  }
  return null;
}

function __receiptsTrace(detail) {
  if (process.env.TNA_HOOK_TRACE !== '1') return;
  try {
    __node_fs.mkdirSync(__node_path.join(__receiptsHome, '.omp', 'agent', 'hooks'), { recursive: true });
    __node_fs.appendFileSync(
      __receiptsTracePath,
      JSON.stringify({ ts: new Date().toISOString(), gate: 'tna-receipts', ...detail }) + '\n',
    );
  } catch { /* tracing never fails a session */ }
}

function __receiptsLastAssistantText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== 'object' || msg.role !== 'assistant' || !Array.isArray(msg.content)) continue;
    const text = msg.content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('');
    if (text.trim()) return text;
  }
  return '';
}

function __receiptsToolNamesThisTurn(messages) {
  const used = new Set();
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg && typeof msg === 'object' && msg.role === 'user') break;
    if (!msg || typeof msg !== 'object' || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (part && __receiptsToolBlockTypes.has(part.type) && typeof part.name === 'string') {
        used.add(part.name.toLowerCase());
      }
    }
  }
  return used;
}

export default function factory(pi) {
  pi.on('session_stop', (event, ctx) => {
    try {
      if (event?.stop_hook_active) return undefined;
      if (!Array.isArray(event?.messages)) return undefined;
      const messages = event.messages;
      const text = __receiptsLastAssistantText(messages);
      if (!text) return undefined;
      const settlement = settlementFromEngine(text, messages, event.cwd ?? ctx?.cwd ?? process.cwd());
      const claim = settlement?.claim ?? __E.findClaim(text);
      const evidence = [...__receiptsToolNamesThisTurn(messages)].filter((toolName) => __receiptsEvidence.has(toolName));
      const mode = String(process.env.DONE_GATE_ENFORCE || 'block').trim().toLowerCase();
      __receiptsTrace({ event: 'session_stop', claim, evidenced: evidence.length > 0, mode });
      if (!claim) return undefined;
      if (settlement?.allow) return undefined;
      if (mode === 'off' || mode === 'false' || mode === '0') return undefined;
      const notice = settlement
        ? [
            '## receipts gate — the completion claim is not settled',
            '',
            settlement.reason ?? 'the closing turn lacks a valid receipt and a fresh allowlisted gate run.',
            '',
            'Close with the 4-block receipt (Verdict / Evidence / Open / Next) and cite the',
            'allowlisted gate that ran green in THIS turn.',
          ].join('\n')
        : [
            '## receipts gate — completion claim with no verification in this turn',
            '',
            `This turn's closing text asserts completion (matched: "${claim}"), but no tool call ran in`,
            'this turn that could be its evidence. The `receipts` skill is explicit: the verification',
            'command must run in THIS message — "a run from an earlier message proves nothing about the',
            'current state."',
            '',
            'Either:',
            '- run the proof command now and cite its output, or',
            '- state plainly which part is unverified and why the claim still holds.',
            '',
          ].join('\n');
      if (mode === 'warn') return { additionalContext: notice };
      return { decision: 'block', reason: notice };
    } catch {
      return undefined;
    }
  });
}
