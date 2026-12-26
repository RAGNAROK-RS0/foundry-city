#!/usr/bin/env node
// Documentation drift guard (Gate 2 Batch 2, #37).
// Runs standalone; exits 1 on stale/stale-path/missing-reference/count drift.
// Deliberately not counted inside `verify` (104 frozen) or `audit-live` (68 frozen).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, relative, isAbsolute, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
let pass = 0; const fails = [];
const ok = (cond, label, detail = '') => { if (cond) { pass++; console.log(`PASS  ${label}${detail ? ' — ' + detail : ''}`); } else { fails.push(label + (detail ? ' — ' + detail : '')); console.log(`FAIL  ${label}${detail ? ' — ' + detail : ''}`); } };

const agents = read('AGENTS.md');
const readme = read('README.md');
const html = read('index.html');
const verify = read('scripts/verify.mjs');

// 1-4. AGENTS contract freshness + no internal paths (AGENTS is tracked/public-facing).
const STALE_AGENTS = /VELA-9|Phase\s+D|95\s+checks|E-4a\s+pending|V3\s+Phase|six-block\s+ring\s+city/i;
const INTERNAL = /C:\\Users|\/c\/Users|workspace[\/\\](team|llms)|team[\/\\]runs|projects[\/\\]foundry-exploded|\bteoal\b|brain[\/\\]00-inbox/i;
const mAgents = agents.match(STALE_AGENTS);
ok(!mAgents, 'AGENTS.md has no stale V3/VELA-9/95-checks/E-4a-pending terms', mAgents ? `found "${mAgents[0]}"` : '');
ok(/V4\.1/.test(agents) && /ANVIL WORKS/.test(agents), 'AGENTS.md describes current V4.1 ANVIL WORKS');
ok(/\b104\b/.test(agents) && /audit-live/.test(agents) && /68/.test(agents), 'AGENTS.md states current frozen counts');
const mAgentsPath = agents.match(INTERNAL);
ok(!mAgentsPath, 'AGENTS.md contains no internal workspace/user paths', mAgentsPath ? `found "${mAgentsPath[0]}"` : '');

// 5-8. README contract freshness, current counts, no internal paths, tracked local references.
const STALE_README = /VELA-9|Phase\s+D|95\s+checks|E-4a\s+pending|six-block\s+ring\s+city|flow\s+edge\s+or\s+sky\s+board|research\s+record/i;
const mReadme = readme.match(STALE_README);
ok(!mReadme, 'README.md has no stale V3/VELA-9/95-checks/E-4a/sky-board-primary terms', mReadme ? `found "${mReadme[0]}"` : '');
const mReadmePath = readme.match(INTERNAL);
ok(!mReadmePath, 'README.md contains no internal workspace/user paths', mReadmePath ? `found "${mReadmePath[0]}"` : '');
ok(/ANVIL WORKS/.test(readme) && /V4\.1|Gate D/.test(readme), 'README.md describes the ANVIL WORKS/Gate D build');
// Every "<n> checks" / "<n> PASS" claim must be one of the frozen totals.
const ALLOWED_COUNTS = new Set([104, 128, 44, 36, 68]);
const countClaims = [...readme.matchAll(/(\d+)\s*(?:checks?\b|PASS\b)/g)].map((m) => Number(m[1]));
const badCounts = [...new Set(countClaims.filter((n) => !ALLOWED_COUNTS.has(n)))];
ok(countClaims.length > 0 && badCounts.length === 0 && /\b104\b/.test(readme), 'README numeric check claims match frozen totals', `claims=${[...new Set(countClaims)].join(',')}${badCounts.length ? ' BAD=' + badCounts.join(',') : ''}`);
ok(/104\b/.test(readme) && /128\b/.test(readme) && /44\b/.test(readme) && /36\b/.test(readme) && /68\b/.test(readme), 'README names all five frozen counts (104/128/44/36/68)');

// README local links/images: must exist and be tracked (or addable, non-ignored).
let tracked = new Set(); let hasGit = false;
try { hasGit = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, encoding: 'utf8' }).trim() === 'true'; tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)); } catch { /* no git: fall back to existence check only */ }
const ignored = (rel) => { try { execFileSync('git', ['check-ignore', '-q', '--', rel], { cwd: ROOT }); return true; } catch { return false; } };
const refs = [...readme.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]);
const badRefs = [];
for (const raw of refs) {
  if (/^(https?:|mailto:|tel:|data:|#)/i.test(raw)) continue;
  const cleaned = raw.replace(/[<>]/g, '').split('#')[0].split('?')[0];
  if (!cleaned) continue;
  const abs = resolve(ROOT, cleaned);
  const rel = normalize(relative(ROOT, abs)).replaceAll('\\', '/');
  if (rel.startsWith('..') || !existsSync(abs) || !statSync(abs).isFile()) { badRefs.push(`${raw} (missing)`); continue; }
  if (hasGit && ignored(rel)) { badRefs.push(`${raw} (ignored)`); continue; }
  if (hasGit && !tracked.has(rel)) { badRefs.push(`${raw} (untracked)`); continue; }
}
ok(badRefs.length === 0, 'README local links/images exist, are tracked and not gitignored', badRefs.join('; '));

// 9. index hint no longer points at the old sky board/flow-edge control surface.
ok(!/flow edge or sky board/i.test(html) && /Click a station, switchboard, block or operator/i.test(html), 'index.html hint points at current ANVIL controls');

// 10. verify constants stay exact; guard against regression to lower bounds.
ok(/auditPass\s*===\s*128\b/.test(verify) && /realPass\s*===\s*44\b/.test(verify) && /fleetPass\s*===\s*36\b/.test(verify) && !/auditPass\s*>=\s*100/.test(verify) && !/realPass\s*>=\s*40/.test(verify) && !/fleetPass\s*>=\s*25/.test(verify), 'scripts/verify.mjs keeps exact 128/44/36 assertions');

// 11. Gate A plate copy stays byte-identical to the approved artifact.
const GATE_A_SHA = '26dc4a66b514832a48d7d12b4b8cca34dde8cfebd7b6e2a8dab8a80db556e309';
const plate = resolve(ROOT, 'docs/fig01-anvil-works-plate.html');
const plateSha = existsSync(plate) ? createHash('sha256').update(readFileSync(plate)).digest('hex') : '';
ok(plateSha === GATE_A_SHA, 'docs/fig01-anvil-works-plate.html matches Gate A sha256', plateSha.slice(0, 16) || 'missing');

// 12-15. Workspace-level pointers (present in the owner workspace; skipped in a clean clone).
const WS = resolve(ROOT, '..', '..');
const wsChecks = [];
const llmsPath = resolve(WS, 'llms.txt');
if (existsSync(llmsPath)) {
  const llms = readFileSync(llmsPath, 'utf8');
  const line = llms.split(/\r?\n/).find((l) => l.includes('projects/foundry-city/')) || '';
  ok(line.includes('ANVIL WORKS') && !/VELA-9|six-block ring city|E-4a pending/i.test(line), 'workspace llms.txt Foundry City entry is V4.1 ANVIL WORKS (not VELA-9)', line.slice(0, 90));
  wsChecks.push('llms');
} else { console.log('SKIP  workspace llms.txt (clean clone)'); }
const idxPath = resolve(WS, 'research/knowledge/_INDEX.md');
if (existsSync(idxPath)) {
  const idx = readFileSync(idxPath, 'utf8');
  const row = idx.split(/\r?\n/).find((l) => l.startsWith('| Foundry City')) || '';
  ok(row.includes('ANVIL WORKS') && row.includes('Gates A–D PASS') && !/VELA-9|V3 Phase D|awaiting E-4a gate|awaiting E-3 gate|awaiting E-2 gate/i.test(row), '_INDEX.md Foundry City row is current ANVIL WORKS/Gates A–D', row.slice(0, 90));
  wsChecks.push('_INDEX');
} else { console.log('SKIP  workspace _INDEX.md (clean clone)'); }
const vaultPath = resolve(WS, 'brain/00-inbox/agent/foundry-city-pointer-2026-12-25.md');
if (existsSync(vaultPath)) {
  const ptr = readFileSync(vaultPath, 'utf8');
  ok((ptr.match(/ANVIL WORKS/g) || []).length >= 1 && !/VELA-9|E-4a machine-connections gate pending/i.test(ptr), 'vault pointer draft reflects ANVIL WORKS (not VELA-9/E-4a pending)');
  wsChecks.push('vault pointer');
} else { console.log('SKIP  vault pointer pointer (clean clone/absent)'); }
ok(wsChecks.length >= 2 || !existsSync(llmsPath), 'workspace pointer checks ran in owner workspace', wsChecks.join(', '));

console.log(`\n${fails.length ? 'DOCS AUDIT FAILED' : 'DOCS AUDIT PASSED'} — ${pass} PASS / ${fails.length} FAIL`);
if (fails.length) { for (const f of fails) console.log('  - ' + f); process.exit(1); }
