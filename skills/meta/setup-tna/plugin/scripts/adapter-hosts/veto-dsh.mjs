const __vetoCore = createVetoCore(
  __E,
  { fs: __node_fs, path: __node_path, crypto: __node_crypto, cp: __node_child_process, os: __node_os },
  {
    harness: 'dsh',
    namespaceActions: false,
    codeTools: ['run_code', 'eval', 'codemode'],
    delegationTools: ['task', 'subagent', 'workflow', 'ralph'],
    terminalTools: ['terminal_send', 'terminal_open'],
    writeTools: ['write', 'edit', 'str_replace_editor', 'apply_patch'],
  },
);

export const name = 'tna-veto';
export const inject = ['tools'];

export function recordedTestRun(command) {
  return __vetoCore.recordedTestRun(command);
}

export function evidenceDirFor(dir, command) {
  return __vetoCore.evidenceDirFor(dir, command);
}

export function classifyCommand(command, depth = 0, cwd = '') {
  return __vetoCore.classifyCommand(command, depth, cwd);
}

function __dshText(result) {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  if (typeof result.content === 'string') return result.content;
  if (Array.isArray(result.content)) {
    return result.content
      .filter((b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
  }
  if (typeof result.output === 'string') return result.output;
  if (typeof result.text === 'string') return result.text;
  return '';
}

function __dshRunPassed(result) {
  if (result?.isError === true) return false;
  const explicit = [result?.exitCode, result?.exit, result?.code, result?.metadata?.exitCode, result?.metadata?.exit, result?.metadata?.code]
    .find((v) => typeof v === 'number' && Number.isFinite(v));
  if (typeof explicit === 'number') return explicit === 0;
  const text = __dshText(result);
  if (!text.trim()) return null;
  const marker = /\[exit code: (-?\d+)\]/.exec(text);
  if (marker) return Number(marker[1]) === 0;
  // dsh omits the marker on a successful exit. Non-empty text + isError:false
  // is its exit-0 shape; passFromOutput keeps failure-marker precedence.
  return __E.passFromOutput({
    ...(result && typeof result === 'object' ? result : {}),
    stdout: text,
  });
}

function __dshFormatReason(reason) {
  let body = String(reason ?? '');
  if (body.startsWith('tna-gate veto: ')) body = body.slice('tna-gate veto: '.length);
  return `[trust-no-agent] tna-gate veto: ${body}`;
}

export function apply(ctx) {
  const beaconedSessions = new Set();
  const markSessionBeacon = (cwd, key) => {
    try {
      if (beaconedSessions.has(key)) return;
      beaconedSessions.add(key);
      if (beaconedSessions.size > 100) beaconedSessions.delete(beaconedSessions.values().next().value);
      __node_fs.mkdirSync(__node_path.join(cwd, '.trust'), { recursive: true });
      __node_fs.writeFileSync(
        __node_path.join(cwd, '.trust', 'tna-enforcement-alive.json'),
        JSON.stringify({ ts: new Date().toISOString(), event: 'SessionStart', source: 'startup' }) + '\n',
      );
    } catch { /* observability never breaks the prompt path */ }
  };

  ctx.on('tools/pre-execute', async (exec, next) => {
    const toolName = String(exec?.name ?? '').toLowerCase();
    const args = exec?.arguments ?? exec?.args ?? {};
    const cwd = await __vetoCore.resolveCwdAsyncDsh(ctx, exec);
    const verdict = __vetoCore.evaluatePre(toolName, args, cwd);
    if (verdict.allow) return next();
    __vetoCore.logDeny(cwd, verdict);
    return { kind: 'deny', reason: __dshFormatReason(verdict.reason) };
  });

  ctx.on('tools/result', async (exec, result) => {
    const toolName = String(exec?.name ?? '').toLowerCase();
    if (!__E.SHELL_TOOLS.has(toolName) && toolName !== 'terminal_send' && toolName !== 'terminal_open') return;
    const command = __vetoCore.commandOf(exec);
    if (!__vetoCore.recordedTestRun(command)) return;
    const pass = __dshRunPassed(result);
    if (pass === null) return;
    const cwd = await __vetoCore.resolveCwdAsyncDsh(ctx, exec);
    if (cwd === null) return;
    const targetDir = __vetoCore.evidenceDirFor(cwd, command);
    if (targetDir === null) return;
    __vetoCore.recordOutcome(cwd, command, pass);
  });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    try {
      const toolName = String(exec?.name ?? '').toLowerCase();
      const blocks = Array.isArray(result?.content) ? result.content : null;
      if (blocks) {
        const cwd = await __vetoCore.resolveCwdAsyncDsh(ctx, exec);
        if (cwd) {
          const sessionId = String(
            exec?.sessionId ?? exec?.session?.id ?? exec?.agent?.session?.id ?? exec?.agent?.sessionId ?? '',
          );
          const trimmed = __vetoCore.trimToolResultContent(toolName, blocks, { cwd, sessionId });
          if (trimmed) return { kind: 'accept', content: trimmed };
        }
      }
    } catch { /* compression must never break tool output */ }
    return next();
  });

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    try {
      const key = String(agent?.session?.id ?? agent?.sessionId ?? agent?.session ?? '');
      if (key && !beaconedSessions.has(key)) {
        const bcwd = await __vetoCore.resolveCwdAsyncDsh(ctx, { agent, signal });
        if (bcwd) markSessionBeacon(bcwd, key);
      }
    } catch { /* never break the prompt path */ }
    return next();
  });
}
