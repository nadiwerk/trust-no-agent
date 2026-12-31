#!/usr/bin/env node
/**
 * build-adapters.mjs — generate the self-contained harness adapters from the
 * canonical trust engine.
 *
 * The veto/discipline/receipts adapters are installed where `scripts/` does
 * not exist, so they cannot import the canonical modules at runtime. They used
 * to carry hand-maintained copies of the classifier, evidence binding and
 * receipt contract — the exact drift surface P0.1 forbids. This
 * generator embeds the canonical sources once, under a hash header, and keeps
 * only a thin payload translator per harness in scripts/adapter-hosts/.
 *
 * Zero dependencies. Run:
 *   node scripts/build-adapters.mjs --write   regenerate every adapter
 *   node scripts/build-adapters.mjs --check   fail on any hand edit/drift
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(HERE, '..');
const HOST_DIR = 'scripts/adapter-hosts';

const ENGINE_ROOTS = {
  veto: [
    'gate-veto.mjs',
    'tna-gate.mjs',
    'action-gate.mjs',
    'action-gate-shell.mjs',
    'action-gate-taxonomy.mjs',
    'action-gate-write.mjs',
    'action-gate-match.mjs',
    'action-gate-indirect.mjs',
    'receipt-contract.mjs',
    'receipt-enforcement.mjs',
    'done-gate.mjs',
    'evidence-binding.mjs',
    'test-runners.mjs',
    'denial-template.mjs',
    'onboarding-stamp.mjs',
    'gate-fastpath.mjs',
    'output-trim-runtime.mjs',
  ],
  discipline: ['mandatory-gate.mjs', 'done-gate.mjs'],
  receipts: ['mandatory-gate.mjs', 'done-gate.mjs'],
};

export const ADAPTERS = [
  { rel: 'veto-hooks/pi/tna-veto.ts', host: ['veto-core.mjs', 'veto-pi.mjs'], engine: 'veto' },
  { rel: 'veto-hooks/omp/tna-veto.ts', host: ['veto-core.mjs', 'veto-omp.mjs'], engine: 'veto' },
  { rel: 'veto-hooks/dsh/tna-veto.mjs', host: ['veto-core.mjs', 'veto-dsh.mjs'], engine: 'veto' },
  { rel: 'veto-hooks/pi/tna-discipline.ts', host: ['discipline-core.mjs', 'discipline-pi.mjs'], engine: 'discipline' },
  { rel: 'veto-hooks/omp/tna-discipline.ts', host: ['discipline-core.mjs', 'discipline-omp.mjs'], engine: 'discipline' },
  { rel: 'veto-hooks/dsh/tna-discipline.mjs', host: ['discipline-core.mjs', 'discipline-dsh.mjs'], engine: 'discipline' },
  { rel: 'veto-hooks/omp/tna-receipts-gate.ts', host: 'receipts-omp.mjs', engine: 'receipts' },
];

const NODE_MODULES = ['node:fs', 'node:path', 'node:crypto', 'node:child_process', 'node:os', 'node:url', 'node:module'];

const aliasOf = (spec) => `__node_${spec.replace(/^node:/, '').replace(/[^a-z0-9]/gi, '_')}`;
const idOf = (spec) => spec.replace(/^\.\//, '').replace(/\.mjs$/, '');

/** Resolve the transitive relative-import closure of the engine roots. */
function collectModules(root, roots) {
  const sources = new Map();
  const visit = (id) => {
    if (sources.has(id)) return;
    const file = join(root, 'scripts', `${id}.mjs`);
    if (!existsSync(file)) throw new Error(`build-adapters: missing canonical module ${file}`);
    const raw = readFileSync(file, 'utf8').replace(/^#!.*\r?\n/, '');
    sources.set(id, raw);
    for (const m of raw.matchAll(/^import\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm)) {
      if (m[1].startsWith('./')) visit(idOf(m[1]));
    }
  };
  for (const r of roots) visit(idOf(r));
  return sources;
}

function parseNamedList(list) {
  return list
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const m = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
      return m ? { imported: m[1], local: m[2] } : { imported: part, local: part };
    });
}

/** Rewrite one canonical module into a registry definition body. */
function transformModule(source) {
  let code = source;
  const deps = [];
  const exportExprs = [];

  // import { a, b as c } from '…' (single or multiline, named imports only)
  code = code.replace(/^import\s+\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"];?[ \t]*$/gm, (_, list, spec) => {
    const named = parseNamedList(list);
    if (spec.startsWith('node:')) {
      const alias = aliasOf(spec);
      const pattern = named.map((n) => (n.imported === n.local ? n.imported : `${n.imported}: ${n.local}`)).join(', ');
      return `const { ${pattern} } = ${alias};`;
    }
    if (spec.startsWith('./')) {
      const id = idOf(spec);
      deps.push(id);
      const pattern = named.map((n) => (n.imported === n.local ? n.imported : `${n.imported}: ${n.local}`)).join(', ');
      return `const { ${pattern} } = __load(${JSON.stringify(id)});`;
    }
    throw new Error(`build-adapters: unsupported import specifier ${spec}`);
  });

  // export { a, b as c } from './x'
  let reexportIndex = 0;
  code = code.replace(/^export\s*\{([\s\S]*?)\}\s*from\s+['"]([^'"]+)['"];?[ \t]*$/gm, (_, list, spec) => {
    if (!spec.startsWith('./')) throw new Error(`build-adapters: unsupported re-export specifier ${spec}`);
    const id = idOf(spec);
    deps.push(id);
    const named = parseNamedList(list);
    const tmp = `__reexport_${reexportIndex++}`;
    for (const n of named) exportExprs.push([n.local, `${tmp}.${n.imported}`]);
    return `const ${tmp} = __load(${JSON.stringify(id)});`;
  });

  // export { a, b as c }; (local bindings)
  code = code.replace(/^export\s*\{([\s\S]*?)\};?[ \t]*$/gm, (_, list) => {
    for (const n of parseNamedList(list)) exportExprs.push([n.local, n.imported]);
    return '';
  });

  // export [async] function/const/let/var/class NAME
  code = code.replace(/^export\s+(async\s+)?(function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm, (_, asyncKw, kind, name) => {
    exportExprs.push([name, name]);
    return `${asyncKw ?? ''}${kind} ${name}`;
  });

  if (/^export\s+default\b/m.test(code)) throw new Error('build-adapters: default exports are not supported');

  const exportsCode = exportExprs.map(([name, expr]) => `  __exports[${JSON.stringify(name)}] = ${expr};`).join('\n');
  return { body: `${code}\n${exportsCode}\n`, deps };
}

function moduleHash(sources) {
  const h = createHash('sha256');
  for (const id of [...sources.keys()].sort()) {
    h.update(`\0${id}\0`);
    h.update(sources.get(id));
  }
  return h.digest('hex');
}

function buildEngineBlock(root, engineName) {
  const sources = collectModules(root, ENGINE_ROOTS[engineName]);
  const blocks = [];
  for (const [id, source] of sources) {
    const { body } = transformModule(source);
    blocks.push(`  __defs[${JSON.stringify(id)}] = (__exports) => {\n${body}\n  };`);
  }
  const roots = [...new Set(ENGINE_ROOTS[engineName].map(idOf))];
  const returnExprs = roots.map((id) => `__load(${JSON.stringify(id)})`).join(', ');
  const block = [
    'const __tnaEngine = (() => {',
    '  const __cache = {};',
    '  const __defs = {};',
    ...blocks,
    '  const __load = (id) => {',
    '    if (__cache[id]) return __cache[id];',
    '    const out = {};',
    '    __cache[id] = out;',
    '    __defs[id](out);',
    '    return out;',
    '  };',
    `  return Object.assign({}, ${returnExprs});`,
    '})();',
  ].join('\n');
  return { block, hash: moduleHash(sources) };
}

function hostSource(root, host) {
  const parts = Array.isArray(host) ? host : [host];
  return parts.map((name) => {
    const file = join(root, HOST_DIR, name);
    if (!existsSync(file)) throw new Error(`build-adapters: missing host template ${file}`);
    return readFileSync(file, 'utf8');
  }).join('\n');
}

export function buildAll(root = DEFAULT_ROOT) {
  const files = {};
  const engines = {};
  for (const spec of ADAPTERS) {
    if (!engines[spec.engine]) engines[spec.engine] = buildEngineBlock(root, spec.engine);
    const { block, hash } = engines[spec.engine];
    const header = [
      '// @generated by scripts/build-adapters.mjs — DO NOT EDIT.',
      `// TNA-ENGINE-SHA256: ${hash}`,
      '// Source of truth: scripts/*.mjs (engine) + scripts/adapter-hosts/* (thin payload translation).',
      '',
    ].join('\n');
    const imports = NODE_MODULES.map((spec) => `import * as ${aliasOf(spec)} from '${spec}';`).join('\n');
    const host = hostSource(root, spec.host);
    const nodeBag = 'const __node = { fs: __node_fs, path: __node_path, crypto: __node_crypto, cp: __node_child_process, os: __node_os, url: __node_url, module: __node_module };';
    files[spec.rel] = `${header}${imports}\n\n${block}\nconst __E = __tnaEngine;\n${nodeBag}\n\n${host}`;
  }
  return { files };
}

export function verifyAll(root = DEFAULT_ROOT) {
  const built = buildAll(root);
  const drift = [];
  for (const [rel, expected] of Object.entries(built.files)) {
    const file = join(root, rel);
    const actual = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (actual !== expected) drift.push(rel);
  }
  return { ok: drift.length === 0, drift };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const root = DEFAULT_ROOT;
  if (args.includes('--check')) {
    const result = verifyAll(root);
    if (!result.ok) {
      console.error(`adapter drift: ${result.drift.join(', ')}`);
      console.error('Run: node scripts/build-adapters.mjs --write');
      process.exit(1);
    }
    console.log('adapters generated — no drift');
    process.exit(0);
  }
  if (args.includes('--write')) {
    const built = buildAll(root);
    for (const [rel, content] of Object.entries(built.files)) {
      writeFileSync(join(root, rel), content);
    }
    console.log(`wrote ${Object.keys(built.files).length} adapters`);
    process.exit(0);
  }
  console.log('usage: node scripts/build-adapters.mjs [--write|--check]');
}
