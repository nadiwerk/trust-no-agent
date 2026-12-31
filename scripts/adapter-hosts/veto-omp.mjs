const __vetoCore = createVetoCore(
  __E,
  { fs: __node_fs, path: __node_path, crypto: __node_crypto, cp: __node_child_process, os: __node_os },
  {
    harness: 'omp',
    namespaceActions: true,
    codeTools: ['eval', 'codemode', 'run_code'],
    delegationTools: ['task', 'subagent', 'workflow', 'ralph'],
    writeTools: ['write', 'edit', 'str_replace_editor', 'apply_patch'],
  },
);

const __ompCodeTools = new Set(['eval', 'codemode', 'run_code']);

export function recordedTestRun(command) {
  return __vetoCore.recordedTestRun(command);
}

export function evidenceDirFor(dir, command) {
  return __vetoCore.evidenceDirFor(dir, command);
}

export function classifyCommand(command, depth = 0, cwd = '') {
  return __vetoCore.classifyCommand(command, depth, cwd);
}

function __ompRunPassed(event) {
  if (event?.isError === true) return false;
  return __E.passFromOutput(event);
}

export default function (pi) {
  pi.on('tool_call', (event, ctx) => {
    const cwd = event?.cwd ?? ctx?.cwd ?? process.cwd();
    const verdict = __vetoCore.evaluatePre(event?.toolName ?? event?.tool ?? '', event?.input ?? event?.args ?? {}, cwd);
    if (verdict.allow) return undefined;
    __vetoCore.logDeny(cwd, verdict);
    return { block: true, reason: verdict.reason };
  });

  pi.on('tool_result', (event, ctx) => {
    const cwd = event?.cwd ?? ctx?.cwd ?? process.cwd();
    const toolName = String(event?.toolName ?? event?.tool ?? '').toLowerCase();
    const args = event?.input ?? event?.args ?? {};
    let commands = [];
    if (__E.SHELL_TOOLS.has(toolName) && typeof args.command === 'string') commands = [args.command];
    else if (__ompCodeTools.has(toolName)) {
      commands = [...__vetoCore.commandsInCode(__vetoCore.payloadText(args)), ...__vetoCore.namespaceActionsIn(__vetoCore.payloadText(args))];
    }
    for (const command of commands) {
      if (!__vetoCore.recordedTestRun(command)) continue;
      const pass = __ompRunPassed(event);
      if (pass === null) continue;
      const dir = __vetoCore.evidenceDirFor(cwd, command);
      if (!dir) continue;
      __vetoCore.recordOutcome(cwd, command, pass);
    }
    try {
      const sessionId = String(ctx?.sessionId ?? event?.sessionId ?? ctx?.sessionManager?.getSessionId?.() ?? '');
      const trimmed = __vetoCore.trimToolResultContent(toolName, event?.content, { cwd, sessionId });
      if (trimmed) return { content: trimmed };
    } catch { /* compression must never break tool output */ }
  });
}
