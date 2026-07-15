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
import {
  cleanupStaging,
  defaultsFromSkillLocale,
  listAgentIds,
  normalizeSkillLocale,
  stageAgentSource,
} from '../lib/installer/locale.js';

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

const AGENTS_HELP_ID = 'reversa-agents-help';

const EN_US_SAMPLE_AGENTS = [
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

function verifyNormalizeSkillLocale() {
  const errors = [];
  const cases = [
    ['pt', 'pt-br'],
    ['en', 'en-us'],
    ['pt-br', 'pt-br'],
    ['en-us', 'en-us'],
    ['PT', 'pt-br'],
    ['EN', 'en-us'],
    [undefined, 'pt-br'],
    [null, 'pt-br'],
    ['fr', 'pt-br'],
  ];

  console.log('Verifying normalizeSkillLocale …\n');

  for (const [input, expected] of cases) {
    const actual = normalizeSkillLocale(input);
    if (actual === expected) {
      console.log(`  ✓ normalizeSkillLocale(${JSON.stringify(input)}) → ${actual}`);
    } else {
      errors.push(`  ! normalizeSkillLocale(${JSON.stringify(input)}): expected ${expected}, got ${actual}`);
    }
  }

  return errors;
}

function verifyDefaultsFromSkillLocale() {
  const errors = [];
  const cases = [
    ['pt-br', { chat_language: 'pt-br', doc_language: 'Português' }],
    ['en-us', { chat_language: 'en-us', doc_language: 'English' }],
    ['pt', { chat_language: 'pt-br', doc_language: 'Português' }],
    ['en', { chat_language: 'en-us', doc_language: 'English' }],
  ];

  console.log('\nVerifying defaultsFromSkillLocale …\n');

  for (const [input, expected] of cases) {
    const actual = defaultsFromSkillLocale(input);
    const match = actual.chat_language === expected.chat_language
      && actual.doc_language === expected.doc_language;

    if (match) {
      console.log(`  ✓ defaultsFromSkillLocale(${JSON.stringify(input)}) → chat=${actual.chat_language}, doc=${actual.doc_language}`);
    } else {
      errors.push(
        `  ! defaultsFromSkillLocale(${JSON.stringify(input)}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  }

  return errors;
}

function verifySkillContent(skillPath, { locale, markers, antiMarkers }) {
  if (!existsSync(skillPath)) {
    return [`  - missing SKILL.md after ${locale} stage: ${AGENTS_HELP_ID}`];
  }

  const content = readFileSync(skillPath, 'utf8');
  const hasLocale = markers.some(re => re.test(content));
  const hasOther = antiMarkers.some(re => re.test(content));

  if (!hasLocale || hasOther) {
    return [`  ! ${AGENTS_HELP_ID}/SKILL.md does not look like ${locale} content`];
  }

  return [];
}

function verifyAgentsHelpLocaleStaging() {
  const errors = [];

  console.log('\nVerifying reversa-agents-help staging by locale …\n');

  if (!listAgentIds().includes(AGENTS_HELP_ID)) {
    errors.push(`  ! missing manifest agent: ${AGENTS_HELP_ID}`);
    return errors;
  }

  for (const [locale, markers, antiMarkers] of [
    ['pt-br', PT_BR_MARKERS, EN_US_MARKERS],
    ['en-us', EN_US_MARKERS, PT_BR_MARKERS],
  ]) {
    const staged = stageAgentSource(AGENTS_HELP_ID, locale);
    if (!staged) {
      errors.push(`  ! failed to stage ${locale}: ${AGENTS_HELP_ID}`);
      continue;
    }

    const skillPath = join(staged.stagingDir, 'SKILL.md');
    const localeErrors = verifySkillContent(skillPath, { locale, markers, antiMarkers });
    cleanupStaging(staged.stagingDir);

    if (localeErrors.length === 0) {
      console.log(`  ✓ ${AGENTS_HELP_ID}/SKILL.md spot-check (${locale})`);
    } else {
      errors.push(...localeErrors);
    }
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
    ...verifyNormalizeSkillLocale(),
    ...verifyDefaultsFromSkillLocale(),
    ...verifyAgentsHelpLocaleStaging(),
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
