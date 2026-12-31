// Thin prompt/floor/done-gate payload translation shared by the discipline adapters.
// Classification, claim detection and domain instructions come from the embedded
// canonical engine (__E). No second keyword or claim table lives here.

function createDisciplineCore(__E, __node, __cfg) {
  const { existsSync, readFileSync, mkdirSync, writeFileSync, appendFileSync } = __node.fs;
  const { join } = __node.path;
  const { spawnSync } = __node.cp;
  const home = process.env.USERPROFILE || process.env.HOME || __node.os.homedir();
  const requireModule = __node.module.createRequire(import.meta.url);
  const TRACE_PATH = __cfg.tracePath ?? join(home, `.${__cfg.harness}`, 'agent', 'hooks', 'tna-trace.log');
  const ROUTER_SOURCE_FILES = ['AGENTS.md', 'WORKFLOW.md'];
  const EVIDENCE = new Set(__cfg.evidenceTools ?? ['bash', 'powershell', 'pwsh', 'shell', 'exec_command', 'read', 'grep', 'glob', 'eval']);
  const TOOL_BLOCK_TYPES = new Set(['tool-call', 'tool_use', 'toolCall']);
  const LAW_SENTINELS = [
    /No acting until/i,
    /No production .+ without [^.]*failing test first/i,
    /No completion claims? without fresh verification/i,
    /expensive, irreversible, or shared-system action/i,
  ];
  const ROUTER_FALLBACK_ROOTS = (__cfg.fallbackRoots ?? ['~/.agents/skills/setup-tna/references']).map((p) => p.replace(/^~/, home));

  function trace(event, detail) {
    if (process.env.TNA_HOOK_TRACE !== '1') return;
    try {
      mkdirSync(join(home, `.${__cfg.harness}`, 'agent', 'hooks'), { recursive: true });
      appendFileSync(TRACE_PATH, JSON.stringify({ ts: new Date().toISOString(), hook: 'tna-discipline', event, detail }) + '\n');
    } catch { /* tracing must never fail a session */ }
  }

  function stripHostInstructions(prompt) {
    const lines = String(prompt ?? '').split(/\r?\n/);
    const ROUTER_HEADING = /^\s*#{1,3}\s*(\d+\.\s*)?(Klasifikasi sebelum|Trigger matrix|Aturan inti|Discipline floor|Trust No Agent)\b/i;
    const ANY_HEADING = /^\s*#{1,3}\s+\S/;
    const kept = [];
    let inside = false;
    let sawBlank = false;
    for (const line of lines) {
      if (/^\s*Instructions from:/i.test(line)) { inside = true; sawBlank = false; continue; }
      if (ROUTER_HEADING.test(line)) { inside = true; sawBlank = false; continue; }
      if (inside) {
        if (ANY_HEADING.test(line) && !ROUTER_HEADING.test(line)) {
          inside = false;
          kept.push(line);
          sawBlank = false;
          continue;
        }
        const structured = /^\s*(#{1,6}\s|\||[-*+]\s|\*\*|`|>\s|\d+\.\s)/.test(line);
        if (line.trim() === '') { sawBlank = true; continue; }
        if (sawBlank && !structured && !ROUTER_HEADING.test(line)) {
          inside = false;
          kept.push(line);
          sawBlank = false;
          continue;
        }
        sawBlank = false;
        continue;
      }
      kept.push(line);
    }
    return kept.join('\n').trim();
  }

  function classifyPrompt(prompt) {
    return __E.classifyTask(stripHostInstructions(prompt));
  }

  function mandatoryHits(prompt) {
    const verdict = classifyPrompt(prompt);
    return __E.MANDATORY_DOMAINS.filter((d) => verdict[d] === true);
  }

  function buildPromptNotice(prompt) {
    if (!prompt) return null;
    const hits = mandatoryHits(prompt);
    if (!hits.length) return null;
    const lines = hits.map((h) => `- **${h}** — ${__E.DOMAIN_INSTRUCTION[h]}`);
    return `${__cfg.noticeIntro}\n\n${lines.join('\n')}\n\nLoad each flagged skill before the work it governs. If a flag does not apply to what was actually asked, say so and proceed — do not perform the ritual.`;
  }

  function skillRecommendationText(prompt, cwd, exclude = []) {
    try {
      const clean = stripHostInstructions(prompt);
      if (!clean.trim()) return '';
      const candidates = [
        ['.agents', 'skills', 'setup-tna', 'scripts'],
        ['.dsh', 'skills', 'setup-tna', 'scripts'],
        ['.omp', 'agent', 'skills', 'setup-tna', 'scripts'],
        ['.pi', 'agent', 'skills', 'setup-tna', 'scripts'],
        ['.tna', 'plugin', 'scripts'],
        ['.claude', 'skills', 'setup-tna', 'scripts'],
        ['.config', 'opencode', 'skills', 'setup-tna', 'scripts'],
      ].map((parts) => join(home, ...parts, 'skill-recommendation.mjs'));
      const file = candidates.find((candidate) => existsSync(candidate));
      if (!file) return '';
      const mod = requireModule(file);
      const rec = mod?.recommendSkillsForPrompt?.(clean, { projectDir: cwd, home, exclude });
      return typeof rec?.text === 'string' ? rec.text : '';
    } catch {
      return '';
    }
  }

  function extractFloor(text) {
    if (!text) return null;
    const lines = text.split(/\r?\n/);
    const laws = [];
    for (const re of LAW_SENTINELS) {
      const line = lines.find((l) => re.test(l) && /^\s*(?:\d+\.|-)\s/.test(l)) ?? lines.find((l) => re.test(l));
      if (!line) return null;
      laws.push(line.replace(/^\s*(?:\d+\.|-)\s*/, '').trim());
    }
    const out = ['The four Iron Laws (quoted from the router, not copied):'];
    laws.forEach((l, i) => out.push(`${i + 1}. ${l}`));
    const mandStart = lines.findIndex((l) => /^#+\s*(?:\d+\.\s*)?MANDATORY discipline skills/i.test(l));
    if (mandStart !== -1) {
      out.push('');
      for (let i = mandStart; i < lines.length; i += 1) {
        const l = lines[i];
        if (i > mandStart && /^#+\s/.test(l)) break;
        out.push(l);
      }
    }
    return out.join('\n').trim();
  }

  function resolveFloor(cwd) {
    const roots = [cwd, ...ROUTER_FALLBACK_ROOTS].filter(Boolean);
    for (const root of roots) {
      const texts = [];
      for (const file of ROUTER_SOURCE_FILES) {
        const path = join(root, file);
        try {
          if (existsSync(path)) texts.push(readFileSync(path, 'utf8'));
        } catch { /* unreadable root — try next */ }
      }
      if (!texts.length) continue;
      const floor = extractFloor(texts.join('\n\n'));
      if (floor) return { floor, source: root };
    }
    return null;
  }

  function settlementMessages(messages) {
    if (!Array.isArray(messages)) return messages;
    return messages.map((message) => {
      if (!message || typeof message !== 'object') return message;
      if (String(message.role ?? '') !== 'toolResult') return message;
      return {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: message.toolCallId ?? message.callId ?? message.id ?? '',
          is_error: message.isError === true || message.error != null,
          output: message.output ?? message.content ?? message.result ?? '',
        }],
      };
    });
  }

  function settlementCandidates(cwd) {
    const harness = __cfg.harness;
    if (harness === 'pi') {
      return [
        join(cwd, '.pi', 'agent', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
        join(cwd, 'plugin', 'scripts', 'settlement-cli.mjs'),
        ...ROUTER_FALLBACK_ROOTS.flatMap((root) => [
          join(root, '..', 'plugin', 'scripts', 'settlement-cli.mjs'),
          join(root, 'scripts', 'settlement-cli.mjs'),
          join(root, 'plugin', 'scripts', 'settlement-cli.mjs'),
        ]),
      ];
    }
    if (harness === 'dsh') {
      return [
        join(cwd, '.dsh', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
        join(cwd, 'plugin', 'scripts', 'settlement-cli.mjs'),
        join(home, '.dsh', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
        join(home, '.claude', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
      ];
    }
    return [
      join(cwd, '.omp', 'agent', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
      join(cwd, 'plugin', 'scripts', 'settlement-cli.mjs'),
      join(home, '.omp', 'agent', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
      join(home, '.claude', 'skills', 'setup-tna', 'plugin', 'scripts', 'settlement-cli.mjs'),
    ];
  }

  function settlementFromEngine(text, messages, cwd) {
    for (const cli of settlementCandidates(cwd)) {
      if (!existsSync(cli)) continue;
      const r = spawnSync(process.execPath, [cli], {
        input: JSON.stringify({ text, messages: settlementMessages(messages), cwd, mode: __cfg.settlementMode ?? 'block' }),
        encoding: 'utf8',
        timeout: 8000,
      });
      if (r.status === 0 && r.stdout) {
        try { return JSON.parse(r.stdout); } catch { /* try next */ }
      }
    }
    return null;
  }

  function lastAssistantText(messages) {
    if (!Array.isArray(messages)) return '';
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (!message || typeof message !== 'object' || message.role !== 'assistant') continue;
      const content = message.content;
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        const text = content
          .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('\n');
        if (text.trim() !== '') return text;
      }
    }
    return '';
  }

  function toolNamesIn(messages) {
    const names = new Set();
    if (!Array.isArray(messages)) return names;
    for (const message of messages) {
      if (!message || typeof message !== 'object' || !Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block && typeof block.name === 'string' && TOOL_BLOCK_TYPES.has(block.type)) {
          names.add(block.name.toLowerCase());
        }
      }
    }
    return names;
  }

  function routeMandatorySkills(text) {
    const haystack = typeof text === 'string' ? text : '';
    const picked = new Set(['receipts']);
    if (/\b(test|tests|testing|spec|specs|tdd|unit test|integration test|e2e|coverage|assert)\w*\b/i.test(haystack)) picked.add('expect-fail');
    if (/\b(bug|bugs|broken|fails?|failing|failure|error|errors|crash|regression|root cause|debug|why is|unexpected|not working|doesn'?t work)\b/i.test(haystack)) picked.add('root-cause');
    return [...picked];
  }

  function buildArm(routed) {
    const bullets = routed.map((s) => `- \`${s}\``).join('\n');
    return [
      `## ${__cfg.armMarker ?? 'Trust No Agent — delegated-execution contract'} (injected by the omp discipline gate)`,
      '',
      "You are a delegated worker. The parent router's rules apply to you; they were not",
      'otherwise present in your context. Obey these:',
      '',
      '**Iron Laws.** (1) No acting until shared understanding is confirmed when requirements are',
      'materially ambiguous — ask rather than guess. (2) No production behavior change without',
      'observing a failing test first. (3) No completion claim without fresh verification output,',
      'read in this turn, with exit status checked. (4) No expensive, irreversible, or shared-system',
      'action without explicit sign-off.',
      '',
      '**MANDATORY discipline skills for this task.** Load before the work they govern:',
      bullets,
      '- `expect-fail` — before writing any test or behavior-changing code.',
      '- `root-cause` — before proposing any fix for a bug, failure, or unexpected behavior.',
      '- `receipts` — before any "done"/"fixed"/"shipped" claim.',
      __cfg.skillRootText ?? '',
      '',
      '**Report honestly.** A partial result stated as partial beats a complete-sounding guess.',
      'If you cannot determine an outcome, state exactly which commands you ran and paste the',
      'decisive output. No bare `sudah/hapus/beres` without its artifact in the same turn.',
      '',
    ].join('\n');
  }

  function beacon(cwd, source) {
    try {
      const dir = join(process.env.DEVIN_PROJECT_DIR || cwd || process.cwd(), '.trust');
      mkdirSync(dir, { recursive: true });
      const b = { ts: new Date().toISOString(), event: 'SessionStart', source };
      writeFileSync(join(dir, 'tna-enforcement-alive.json'), JSON.stringify(b) + '\n');
    } catch { /* observability never breaks the session */ }
  }

  function installPi(pi) {
    let floorInjected = false;
    let needsFloorAfterCompact = false;

    pi.on('session_start', (event, ctx) => {
      floorInjected = false;
      needsFloorAfterCompact = false;
      trace('session_start', { source: event?.reason ?? null });
      beacon(ctx?.cwd, event?.reason);
    });

    pi.on('session_compact', () => {
      needsFloorAfterCompact = true;
      trace('session_compact', {});
    });

    pi.on('before_agent_start', (event, ctx) => {
      try {
        const cwd = (typeof ctx?.cwd === 'string' && ctx.cwd)
          || (typeof event?.cwd === 'string' && event.cwd)
          || process.cwd();
        const parts = [];
        let injectedThisCall = false;
        if (!floorInjected || needsFloorAfterCompact) {
          const resolved = resolveFloor(cwd);
          if (resolved) {
            parts.push(
              'trust-no-agent — the router is installed and active in this session. These rules are '
              + `quoted from the router at ${resolved.source}:\n\n${resolved.floor}\n\n`
              + 'No performative agreement or performative refusal: agreement is a technical claim + '
              + 'evidence (file:line, fresh output), dissent is a technical reason + alternative. A '
              + 'bare `sudah/hapus/beres` with no artifact in the same turn is a rumor, never a receipt.',
            );
            floorInjected = true;
            injectedThisCall = true;
            needsFloorAfterCompact = false;
          }
        }
        const prompt = typeof event?.prompt === 'string' ? event.prompt : String(event?.prompt ?? '');
        const notice = buildPromptNotice(prompt);
        if (__cfg.traceBeforeParts) {
          trace('before_agent_start', { floor: injectedThisCall, flagged: Boolean(notice) });
        }
        if (notice) parts.push(notice);
        const recommendation = skillRecommendationText(prompt, cwd, mandatoryHits(prompt));
        if (recommendation) parts.push(recommendation);
        if (!parts.length) return;
        if (!__cfg.traceBeforeParts) {
          trace('before_agent_start', { floor: floorInjected, flagged: Boolean(notice) });
        }
        return {
          message: {
            customType: 'tna-floor',
            content: parts.join('\n\n'),
            display: false,
            attribution: 'agent',
          },
        };
      } catch {
        return undefined;
      }
    });

    if (__cfg.arming) {
      pi.on('tool_call', (event) => {
        try {
          if (!new Set(['task', 'workpool']).has(String(event?.toolName ?? ''))) return;
          const input = event?.input;
          if (!input || typeof input !== 'object') return;
          const batch = Array.isArray(input.tasks) ? input.tasks : null;
          const single = typeof input.task === 'string' && batch === null;
          const items = batch && batch.length ? batch : single ? [input] : null;
          if (!items) return;
          let mutated = 0;
          const next = items.map((item) => {
            if (!item || typeof item !== 'object' || typeof item.task !== 'string') return item;
            if (item.task.includes(__cfg.armMarker ?? 'Trust No Agent — delegated-execution contract')) return item;
            const routingText = [
              item.task,
              typeof item.context === 'string' ? item.context : '',
              typeof item.name === 'string' ? item.name : '',
            ].join('\n');
            mutated += 1;
            return { ...item, task: `${buildArm(routeMandatorySkills(routingText))}---\n\n${item.task}` };
          });
          if (!mutated) return;
          trace('tool_call.arming', { toolName: String(event.toolName), items: mutated });
          const revised = batch && batch.length ? { ...input, tasks: next } : { ...input, task: next[0].task };
          return { input: revised };
        } catch {
          return undefined;
        }
      });
    }

    if (__cfg.settle === false) return;
    pi.on('agent_before_settle', (event, ctx) => {
      try {
        const messages = event?.messages ?? event?.context?.contextMessages;
        const text = lastAssistantText(messages);
        if (text === '') return undefined;
        const cwd = event?.cwd ?? ctx?.cwd ?? process.cwd();
        const settlement = settlementFromEngine(text, messages, cwd);
        const claim = settlement?.claim ?? __E.findClaim(text);
        if (!claim) return undefined;
        if (settlement?.allow) return undefined;
        const evidenced = [...toolNamesIn(messages)].some((name) => EVIDENCE.has(name));
        if (!settlement && evidenced) return undefined;
        const mode = String(process.env.DONE_GATE_ENFORCE || 'warn').trim().toLowerCase();
        trace('agent_before_settle', { claim, mode, evidenced, settled: Boolean(settlement?.allow) });
        if (mode === 'off' || mode === 'false' || mode === '0') return undefined;
        const notice = settlement
          ? [
              evidenced ? '## settlement — the completion claim is not settled' : '## receipts gate — the completion claim is not settled',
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
        if (mode === 'warn') {
          if (!process.stdout?.isTTY) {
            try { process.stderr.write(`${notice}\n`); } catch { /* fail-open */ }
          }
          return { entries: [{ type: 'custom_message', customType: 'tna-receipts-gate', content: notice, display: true }] };
        }
        return { continue: true, entries: [{ type: 'custom_message', customType: 'tna-receipts-gate', content: notice, display: true }] };
      } catch {
        return undefined;
      }
    });
  }

  return {
    home,
    trace,
    stripHostInstructions,
    classifyPrompt,
    mandatoryHits,
    buildPromptNotice,
    skillRecommendationText,
    extractFloor,
    resolveFloor,
    settlementMessages,
    settlementFromEngine,
    lastAssistantText,
    toolNamesIn,
    routeMandatorySkills,
    buildArm,
    beacon,
    installPi,
  };
}
