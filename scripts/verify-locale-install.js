#!/usr/bin/env node
/**
 * Verifies locale-aware skill install produces the same tree as pre-migration layout.
 * Compares stageAgentSource('pt-br') output against git HEAD agents/{id}/ snapshots.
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

const SAMPLE_AGENTS = [
  'reversa-agents-help',
  'reversa',
  'reversa-scout',
  'reversa-migrate',
  'reversa-spec-sdd',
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

function gitHeadAgentFiles(agentId) {
  const files = new Map();
  let listing;
  try {
    listing = execSync(`git ls-tree -r HEAD --name-only agents/${agentId}`, {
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
      const content = execSync(`git show HEAD:${gitPath}`, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      });
      files.set(rel, hashContent(content));
    } catch {
      // binary or missing
      try {
        const buf = execSync(`git show HEAD:${gitPath}`, {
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

function main() {
  const agents = SAMPLE_AGENTS.filter(id => listAgentIds().includes(id));
  let totalErrors = [];

  console.log('Verifying pt-br locale install parity against git HEAD agents/ …\n');

  for (const agentId of agents) {
    const expected = gitHeadAgentFiles(agentId);
    const staged = stageAgentSource(agentId, 'pt-br');
    if (!staged) {
      totalErrors.push(`  ! failed to stage: ${agentId}`);
      continue;
    }

    const actual = collectFiles(staged.stagingDir);
    cleanupStaging(staged.stagingDir);

    const errors = compareTrees(agentId, expected, actual);
    if (errors.length === 0) {
      console.log(`  ✓ ${agentId} (${expected.size} files)`);
    } else {
      console.log(`  ✗ ${agentId}`);
      totalErrors.push(...errors);
    }
  }

  // Spot-check all agents have installable content
  const missing = listAgentIds().filter(id => !stageAgentSource(id, 'pt-br'));
  if (missing.length > 0) {
    totalErrors.push(`  ! agents with no installable content: ${missing.join(', ')}`);
  } else {
    console.log(`\n  ✓ all ${listAgentIds().length} manifest agents stage successfully`);
  }

  if (totalErrors.length > 0) {
    console.error('\nParity check FAILED:\n');
    totalErrors.forEach(e => console.error(e));
    process.exit(1);
  }

  console.log('\nParity check passed.\n');
}

main();
