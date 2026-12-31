// Thin payload translator shared by the pi/omp/dsh veto adapters.
// Every classification, evidence and receipt decision comes from the embedded
// canonical engine (__E = generated from scripts/*.mjs).

function createVetoCore(__E, __node, __cfg) {
  const { readFileSync } = __node.fs;
  const { join, resolve, relative } = __node.path;
  const { spawnSync } = __node.cp;
  const HARNESS = String(__cfg.harness);
  const HOST_TERMINAL = new Set(__cfg.terminalTools ?? []);
  const WRITE_TOOLS = new Set(__cfg.writeTools ?? ['write', 'edit', 'str_replace_editor', 'apply_patch']);
  const CODE_TOOLS = new Set(__cfg.codeTools ?? ['eval', 'codemode', 'run_code']);
  const DELEGATION_TOOLS = new Set(__cfg.delegationTools ?? ['task', 'subagent', 'workflow', 'ralph']);
  const NAMESPACE_ACTIONS = Boolean(__cfg.namespaceActions);
  const COMMIT_SHAPE = /\bgit\b[^&|;]*?\bcommit\b/;
  const RECEIPT_SHAPE = 'the receipt shape is a "#### Receipt" heading then **Verdict** / **Evidence** / **Open** / **Next**, each on its own line';
  const UNRESOLVED_REASON = "cannot resolve this session's working directory, so recorded test evidence cannot be attributed to a project — refusing rather than reading another project's state (fail-closed)";

  function payloadText(input) {
    const out = [];
    for (const key of ['code', 'script', 'objective', 'prompt', 'task', 'instructions', 'context']) {
      if (typeof input?.[key] === 'string') out.push(input[key]);
    }
    if (Array.isArray(input?.tasks)) {
      for (const item of input.tasks) out.push(payloadText(item));
    }
    return out.filter(Boolean).join('\n');
  }

  function commandsInCode(code) {
    const text = String(code ?? '');
    const out = [];
    for (const m of text.matchAll(/`([^`\n]+)`/g)) out.push(m[1]);
    for (const m of text.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)) out.push(m[1] ?? m[2]);
    for (const m of text.matchAll(/\[((?:\s*(?:"[^"]*"|'[^']*')\s*,?)+)\]/g)) {
      out.push(m[1].replace(/["',]/g, ' ').replace(/\s+/g, ' ').trim());
    }
    return out;
  }

  function namespaceActionsIn(code) {
    const text = String(code ?? '');
    const out = [];
    for (const m of text.matchAll(/\bcomputer\s*\.\s*(click|control|takeover|run)\s*\(/g)) {
      const candidate = `computer ${m[1]}`;
      if (!out.includes(candidate)) out.push(candidate);
    }
    for (const m of text.matchAll(/\bbrowser\s*\.\s*(click|dblclick|fill|press|eval|selectSelector)\s*\(/g)) {
      const candidate = `browser ${m[1]}`;
      if (!out.includes(candidate)) out.push(candidate);
    }
    const bridged = /__omp_prelude__\s*\(\s*["'`]commit["'`]/.test(text);
    const methodCall = /\.\s*commit\s*\(\s*[^\s)]/.test(text);
    const bareCorroborated = /\.\s*commit\s*\(\s*\)/.test(text) && /\bdraft\b/.test(text);
    if (!(bridged || methodCall || bareCorroborated)) return out;
    const subject = /\.\s*commit\s*\(\s*("([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`)/.exec(text);
    const message = subject ? (subject[2] ?? subject[3] ?? subject[4] ?? '') : null;
    out.push(message !== null ? `git commit -m ${JSON.stringify(message)}` : 'git commit -m ""');
    return out;
  }

  function candidatesInCode(code) {
    return NAMESPACE_ACTIONS
      ? [...commandsInCode(code), ...namespaceActionsIn(code)]
      : commandsInCode(code);
  }

  function writtenPath(args) {
    return args?.path ?? args?.filePath ?? args?.file_path ?? '';
  }

  function recordedTestRun(command) {
    return __E.recordedTestRun(command);
  }

  function looksLikeTestRun(command) {
    return __E.commandInvokesTestRunner(command);
  }

  function classifyCommand(command, depth = 0, cwd = '') {
    const pattern = __E.matchesAnyCommand(String(command ?? ''), cwd);
    return { irreversible: pattern !== null, pattern };
  }

  function readLedgerText(cwd) {
    for (const candidate of ['.trust/progress.txt', 'progress.txt']) {
      try { return readFileSync(resolve(cwd, candidate), 'utf8'); } catch { /* try next */ }
    }
    return '';
  }

  function receiptRefusal(ledgerText) {
    const entry = __E.newestEntry(ledgerText);
    if (!entry) return null;
    const body = entry.text ?? '';
    const missing = [];
    if (!/^#### Receipt$/m.test(body)) missing.push('#### Receipt');
    for (const block of __E.RECEIPT_BLOCKS) {
      if (!new RegExp(`^\\*\\*${block}\\*\\*`, 'm').test(body)) missing.push(`**${block}**`);
    }
    if (!missing.length) return null;
    return `tna-gate veto: "git commit" is irreversible — the newest ledger entry (${entry.date}) has no valid receipt: missing ${missing.map((m) => `"${m}"`).join(', ')} — ${RECEIPT_SHAPE}`;
  }

  function recordOutcome(cwd, command, pass) {
    if (!cwd || typeof pass !== 'boolean') return null;
    return __E.observeAfter(cwd, { tool: 'bash', args: { command } }, { exitCode: pass ? 0 : 1 });
  }

  function evaluatePre(rawTool, rawArgs, cwd) {
    const toolName = String(rawTool ?? '').toLowerCase();
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const isShell = __E.SHELL_TOOLS.has(toolName) || HOST_TERMINAL.has(toolName);
    const command = typeof args.command === 'string'
      ? args.command
      : (isShell && typeof args.text === 'string' ? args.text : '');
    const normArgs = isShell && typeof args.command !== 'string' && command ? { ...args, command } : args;
    const logCommand = isShell ? command : (typeof args.command === 'string' ? args.command : String(writtenPath(args) || ''));

    // Receipt shape on commit-shaped shell calls is evidence-independent and
    // runs before the sign-off dimension (canonical parity).
    if (isShell && command && COMMIT_SHAPE.test(command)) {
      if (!cwd) return { allow: false, reason: UNRESOLVED_REASON, tool: toolName, command: logCommand };
      const hitDir = typeof __E.targetDirFor === 'function' ? __E.targetDirFor({ command }, cwd) || cwd : cwd;
      const refusal = receiptRefusal(readLedgerText(hitDir));
      if (refusal) return { allow: false, reason: refusal, tool: toolName, command: logCommand };
    }

    if (!cwd) {
      const probe = __E.classifyAction({
        tool: isShell && !__E.SHELL_TOOLS.has(toolName) ? 'bash' : toolName,
        args: normArgs,
        evidence: { testPassFresh: false },
        cwd: '',
      });
      if (!probe.gated) return { allow: true, reason: '', tool: toolName, command: logCommand };
      return { allow: false, reason: UNRESOLVED_REASON, tool: toolName, command: logCommand };
    }

    const dir = isShell && typeof __E.targetDirFor === 'function'
      ? (__E.targetDirFor({ command }, cwd) || cwd) : cwd;

    if (isShell) {
      const append = __E.ledgerAppendVerdict({ tool_input: normArgs, cwd: dir });
      if (append && append.allow === false) {
        return { allow: false, reason: `tna-gate veto: ${append.reason}`, tool: toolName, command: logCommand };
      }
    }

    const classifyTool = isShell && !__E.SHELL_TOOLS.has(toolName) ? 'bash' : toolName;
    const cls = __E.classifyAction({ tool: classifyTool, args: normArgs, evidence: { testPassFresh: false }, cwd: dir });
    if (cls.gated) {
      if (!/without fresh test evidence/.test(cls.reason)) {
        return { allow: false, reason: `tna-gate veto: ${cls.reason}`, tool: toolName, command: logCommand };
      }
      const verdict = __E.decideBefore({ dir, tool: classifyTool, args: normArgs, consumeOnAllow: true });
      if (verdict.allow) return { allow: true, reason: '', tool: toolName, command: logCommand };
      return { allow: false, reason: `tna-gate veto: ${verdict.reason}`, tool: toolName, command: logCommand };
    }

    if (isShell) return { allow: true, reason: '', tool: toolName, command: logCommand };

    if (CODE_TOOLS.has(classifyTool)) {
      const payload = payloadText(args);
      const candidate = candidatesInCode(payload).find((c) => __E.matchesAnyCommand(c, cwd) !== null);
      if (!candidate) return { allow: true, reason: '', tool: toolName, command: logCommand };
      const hit = __E.matchesAnyCommand(candidate, cwd);
      const verdict = __E.decideClassified({ dir: cwd, tool: toolName, args: normArgs, hit, key: candidate, consumeOnAllow: true });
      if (verdict.allow) return { allow: true, reason: '', tool: toolName, command: logCommand };
      return { allow: false, reason: `tna-gate veto: a ${toolName} payload runs "${hit}" — ${verdict.reason}`, tool: toolName, command: payload };
    }

    if (DELEGATION_TOOLS.has(classifyTool)) {
      const payload = payloadText(args);
      const instruction = __E.classifyInstruction(payload);
      if (!instruction.gated) return { allow: true, reason: '', tool: toolName, command: logCommand };
      const verdict = __E.decideClassified({ dir: cwd, tool: toolName, args: normArgs, hit: instruction.hit, key: payload, consumeOnAllow: true });
      if (verdict.allow) return { allow: true, reason: '', tool: toolName, command: logCommand };
      return { allow: false, reason: `tna-gate veto: a ${toolName} payload instructs "${instruction.hit}" — ${verdict.reason}`, tool: toolName, command: payload };
    }

    return { allow: true, reason: '', tool: toolName, command: logCommand };
  }

  function trimToolResultContent(rawTool, blocks, opts = {}) {
    try {
      if (!Array.isArray(blocks) || typeof __E.trimText !== 'function') return null;
      const tool = String(rawTool ?? '');
      if (!__E.toolAllowed || !__E.toolAllowed(tool)) return null;
      let changed = false;
      const next = blocks.map((block) => {
        if (!block || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') return block;
        const trimmed = __E.trimText(tool, block.text, opts);
        if (typeof trimmed !== 'string' || trimmed.length >= block.text.length) return block;
        changed = true;
        return { ...block, text: trimmed };
      });
      return changed ? next : null;
    } catch { return null; }
  }

  function logDeny(cwd, verdict) {
    try {
      if (cwd) __E.logVeto(cwd, { harness: HARNESS, tool: verdict.tool, command: verdict.command, reason: verdict.reason });
    } catch { /* logging must never break the veto */ }
  }

  return {
    HARNESS,
    payloadText,
    commandsInCode,
    namespaceActionsIn,
    candidatesInCode,
    writtenPath,
    recordedTestRun,
    looksLikeTestRun,
    classifyCommand,
    evidenceDirFor: (dir, command) => __E.evidenceDirFor(dir, command),
    recordOutcome,
    trimToolResultContent,
    evaluatePre,
    logDeny,
    logVeto: (dir, entry) => __E.logVeto(dir, { harness: HARNESS, ...entry }),
    resolveCwdSimple: (event, ctx) => event?.cwd || ctx?.cwd || process.cwd(),
    resolveCwdAsyncDsh: async (ctx, exec) => {
      const directories = ctx?.get?.('workingDirectory');
      const agent = exec?.agent;
      if (directories !== undefined && agent !== undefined) {
        try {
          const cwd = await directories.ensure(agent, exec.signal);
          if (typeof cwd === 'string' && cwd.length > 0) return cwd;
        } catch { /* fall through */ }
        try {
          const cwd = directories.get?.(agent.session);
          if (typeof cwd === 'string' && cwd.length > 0) return cwd;
        } catch { /* fall through */ }
      }
      return null;
    },
    commandOf: (exec) => {
      const args = exec?.arguments ?? exec?.args;
      if (typeof args?.command === 'string') return args.command;
      if (typeof args?.text === 'string') return args.text;
      return '';
    },
    writtenPathOf: (exec) => {
      const args = exec?.arguments ?? exec?.args;
      return args?.path ?? args?.filePath ?? args?.file_path ?? '';
    },
    payloadOf: (exec) => payloadText(exec?.arguments ?? exec?.args ?? {}),
    argsOf: (exec) => (exec?.arguments ?? exec?.args ?? {}),
  };
}
