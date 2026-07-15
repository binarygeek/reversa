#!/usr/bin/env node
/**
 * Verifies locale-aware skill install:
 * - pt-br: staged tree matches pre-migration baseline (e135e0d) agents/{id}/ snapshots
 * - en-us: all manifest agents stage; sample agents have English content
 */
import { execSync } from 'child_process';
import { createHash } from 'crypto';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { cleanupStaging, listAgentIds, stageAgentSource } from '../lib/installer/locale.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const PT_BR_BASELINE_REF = 'e135e0d';

const PT_BR_SAMPLE_AGENTS = [
  'reversa-agents-help',
  'reversa',
  'reversa-scout',
  'reversa-migrate',
  'reversa-spec-sdd',
];

const EN_US_SAMPLE_AGENTS = [
  'reversa-agents-help',
  'reversa',
];

const EN_US_MARKERS = [
  /Present exactly the text below/i,
  /You are Reversa/i,
  /central orchestrator/i,
  /guide with analogies/i,
];

const PT_BR_MARKERS = [
  /Apresente exatamente/i,
  /Você é o Reversa/i,
  /orquestrador central/i,
  /guia com analogias/i,
];

function hashContent(content) {
  return createHash('sha256').update(content).digest('hex');
}

function collectFiles(dir, prefix = '') {
  const files = new Map();
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [k, v] of collectFiles(full, rel)) files.set(k, v);
    } else if (entry.isFile()) {
      files.set(rel, hashContent(readFileSync(full)));
    }
  }
  return files;
}

function gitRefAgentFiles(agentId, ref) {
  const files = new Map();
  let listing;
  try {
    listing = execSync(`git ls-tree -r ${ref} --name-only agents/${agentId}`, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
  } catch {
    return files;
  }
  if (!listing) return files;

  for (const gitPath of listing.split('\n').filter(Boolean)) {
    const rel = gitPath.replace(`agents/${agentId}/`, '');
    try {
      const content = execSync(`git show ${ref}:${gitPath}`, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      });
      files.set(rel, hashContent(content));
    } catch {
      try {
        const buf = execSync(`git show ${ref}:${gitPath}`, {
          cwd: REPO_ROOT,
          maxBuffer: 10 * 1024 * 1024,
        });
        files.set(rel, hashContent(buf));
      } catch { /* skip */ }
    }
  }
  return files;
}

function compareTrees(agentId, expected, actual) {
  const errors = [];
  const allPaths = new Set([...expected.keys(), ...actual.keys()]);

  for (const rel of [...allPaths].sort()) {
    const exp = expected.get(rel);
    const act = actual.get(rel);
    if (!exp) errors.push(`  + extra: ${agentId}/${rel}`);
    else if (!act) errors.push(`  - missing: ${agentId}/${rel}`);
    else if (exp !== act) errors.push(`  ≠ changed: ${agentId}/${rel}`);
  }
  return errors;
}

function compareLocaleStructure(localeA, localeB) {
  const errors = [];
  const dirA = join(REPO_ROOT, 'agents', 'locales', localeA);
  const dirB = join(REPO_ROOT, 'agents', 'locales', localeB);
  const filesA = collectFiles(dirA);
  const filesB = collectFiles(dirB);
  const allPaths = new Set([...filesA.keys(), ...filesB.keys()]);

  for (const rel of [...allPaths].sort()) {
    if (!filesA.has(rel)) errors.push(`  - missing in ${localeA}: ${rel}`);
    else if (!filesB.has(rel)) errors.push(`  - missing in ${localeB}: ${rel}`);
  }
  return errors;
}

function verifyPtBrParity() {
  const errors = [];
  const agents = PT_BR_SAMPLE_AGENTS.filter(id => listAgentIds().includes(id));

  console.log(`Verifying pt-br locale install parity against ${PT_BR_BASELINE_REF} agents/ …\n`);

  for (const agentId of agents) {
    const expected = gitRefAgentFiles(agentId, PT_BR_BASELINE_REF);
    const staged = stageAgentSource(agentId, 'pt-br');
    if (!staged) {
      errors.push(`  ! failed to stage: ${agentId}`);
      continue;
    }

    const actual = collectFiles(staged.stagingDir);
    cleanupStaging(staged.stagingDir);

    const agentErrors = compareTrees(agentId, expected, actual);
    if (agentErrors.length === 0) {
      console.log(`  ✓ ${agentId} (${expected.size} files)`);
    } else {
      console.log(`  ✗ ${agentId}`);
      errors.push(...agentErrors);
    }
  }

  const missing = listAgentIds().filter(id => !stageAgentSource(id, 'pt-br'));
  if (missing.length > 0) {
    errors.push(`  ! agents with no installable content: ${missing.join(', ')}`);
  } else {
    console.log(`\n  ✓ all ${listAgentIds().length} manifest agents stage successfully (pt-br)`);
  }

  return errors;
}

function verifyEnUs() {
  const errors = [];

  console.log('\nVerifying en-us locale structure and staging …\n');

  const structureErrors = compareLocaleStructure('pt-br', 'en-us');
  if (structureErrors.length === 0) {
    console.log(`  ✓ en-us mirrors pt-br structure (${collectFiles(join(REPO_ROOT, 'agents/locales/en-us')).size} files)`);
  } else {
    console.log('  ✗ en-us structure mismatch vs pt-br');
    errors.push(...structureErrors);
  }

  const missing = listAgentIds().filter(id => !stageAgentSource(id, 'en-us'));
  if (missing.length > 0) {
    errors.push(`  ! agents with no installable content (en-us): ${missing.join(', ')}`);
  } else {
    console.log(`  ✓ all ${listAgentIds().length} manifest agents stage successfully (en-us)`);
  }

  for (const agentId of EN_US_SAMPLE_AGENTS) {
    const staged = stageAgentSource(agentId, 'en-us');
    if (!staged) {
      errors.push(`  ! failed to stage en-us: ${agentId}`);
      continue;
    }

    const skillPath = join(staged.stagingDir, 'SKILL.md');
    const content = existsSync(skillPath) ? readFileSync(skillPath, 'utf8') : '';
    cleanupStaging(staged.stagingDir);

    if (!content) {
      errors.push(`  - missing SKILL.md after en-us stage: ${agentId}`);
      continue;
    }
    const hasEn = EN_US_MARKERS.some(re => re.test(content));
    const hasPt = PT_BR_MARKERS.some(re => re.test(content));

    if (!hasEn || hasPt) {
      errors.push(`  ! ${agentId}/SKILL.md does not look like English content`);
    } else {
      console.log(`  ✓ ${agentId}/SKILL.md spot-check (English)`);
    }
  }

  return errors;
}

function main() {
  const totalErrors = [
    ...verifyPtBrParity(),
    ...verifyEnUs(),
  ];

  if (totalErrors.length > 0) {
    console.error('\nLocale verification FAILED:\n');
    totalErrors.forEach(e => console.error(e));
    process.exit(1);
  }

  console.log('\nLocale verification passed.\n');
}

main();
