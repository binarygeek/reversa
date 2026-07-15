import {
  existsSync, mkdirSync, readdirSync,
  cpSync, rmSync, mkdtempSync,
} from 'fs';
import { join, dirname, resolve } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { readJsonSafe } from '../utils/json-safe.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const AGENTS_DIR = join(REPO_ROOT, 'agents');
const MANIFEST_PATH = join(AGENTS_DIR, 'manifest.json');

export const SUPPORTED_SKILL_LOCALES = ['pt-br', 'en-us'];
export const DEFAULT_SKILL_LOCALE = 'pt-br';
export const FALLBACK_SKILL_LOCALE = 'en-us';

/** Legacy stored values from Phase 1 — normalized at read time, not filesystem aliases. */
const LEGACY_SKILL_LOCALE_ALIASES = {
  pt: 'pt-br',
  en: 'en-us',
};

const CHAT_LANGUAGE_BY_SKILL = {
  'pt-br': 'pt-br',
  'en-us': 'en-us',
};

const DOC_LANGUAGE_BY_SKILL = {
  'pt-br': 'Português',
  'en-us': 'English',
};

const SKILL_LOCALE_LABELS = {
  'pt-br': 'Portuguese',
  'en-us': 'English',
};

export function formatSkillLocaleLabel(locale) {
  const normalized = normalizeSkillLocale(locale);
  const label = SKILL_LOCALE_LABELS[normalized] ?? normalized;
  return `${label} (${normalized})`;
}

/** Infer skill locale from LANG / LC_ALL. */
export function detectSkillLocale() {
  const raw = process.env.LC_ALL || process.env.LANG || '';
  const tag = raw.split('.')[0].replace('_', '-').toLowerCase();
  if (tag.startsWith('pt-pt') || tag === 'pt_pt') return null; // pt-pt pack not available yet
  if (tag.startsWith('pt')) return 'pt-br';
  if (tag.startsWith('en-gb') || tag === 'en_gb') return null; // en-gb pack not available yet
  if (tag.startsWith('en')) return 'en-us';
  return null;
}

export function normalizeSkillLocale(locale) {
  const value = (locale ?? DEFAULT_SKILL_LOCALE).toLowerCase();
  const resolved = LEGACY_SKILL_LOCALE_ALIASES[value] ?? value;
  return SUPPORTED_SKILL_LOCALES.includes(resolved) ? resolved : DEFAULT_SKILL_LOCALE;
}

export function defaultsFromSkillLocale(skillLocale) {
  const locale = normalizeSkillLocale(skillLocale);
  return {
    chat_language: CHAT_LANGUAGE_BY_SKILL[locale],
    doc_language: DOC_LANGUAGE_BY_SKILL[locale],
  };
}

/** Canonical agent IDs — do not readdir locale roots. */
export function listAgentIds() {
  if (!existsSync(MANIFEST_PATH)) return [];
  const manifest = readJsonSafe(MANIFEST_PATH);
  return manifest.agents ?? [];
}

export function agentExists(agentId) {
  return listAgentIds().includes(agentId);
}

function collectRelativePaths(dir, prefix, paths) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectRelativePaths(join(dir, entry.name), rel, paths);
    } else if (entry.isFile()) {
      paths.add(rel);
    }
  }
}

function resolveFileSource(agentId, relPath, locale) {
  const sharedPath = join(AGENTS_DIR, agentId, relPath);
  const localePath = join(AGENTS_DIR, 'locales', locale, agentId, relPath);
  const fallbackPath = join(AGENTS_DIR, 'locales', FALLBACK_SKILL_LOCALE, agentId, relPath);

  if (existsSync(localePath)) {
    return { absPath: localePath, source: locale };
  }
  if (locale !== FALLBACK_SKILL_LOCALE && existsSync(fallbackPath)) {
    return { absPath: fallbackPath, source: FALLBACK_SKILL_LOCALE, fallback: true };
  }
  if (existsSync(sharedPath)) {
    return { absPath: sharedPath, source: 'shared' };
  }
  return null;
}

/**
 * Stage merged agent tree (shared + locale overlay, en-us fallback) into a temp dir.
 * Returns { stagingDir, warnings } — caller must call cleanupStaging() when done.
 */
export function stageAgentSource(agentId, locale, { warnings = [] } = {}) {
  const normalized = normalizeSkillLocale(locale);
  const sharedDir = join(AGENTS_DIR, agentId);

  if (!agentExists(agentId) && !existsSync(sharedDir)) {
    return null;
  }

  const relPaths = new Set();
  collectRelativePaths(sharedDir, '', relPaths);
  collectRelativePaths(join(AGENTS_DIR, 'locales', normalized, agentId), '', relPaths);
  if (normalized !== FALLBACK_SKILL_LOCALE) {
    collectRelativePaths(join(AGENTS_DIR, 'locales', FALLBACK_SKILL_LOCALE, agentId), '', relPaths);
  }

  if (relPaths.size === 0) return null;

  const stagingDir = mkdtempSync(join(tmpdir(), `reversa-agent-${agentId}-`));

  for (const relPath of relPaths) {
    const resolved = resolveFileSource(agentId, relPath, normalized);
    if (!resolved) continue;

    if (resolved.fallback) {
      warnings.push(
        `${agentId}/${relPath}: missing in locales/${normalized}/, using ${FALLBACK_SKILL_LOCALE} fallback`
      );
    }

    const destPath = join(stagingDir, relPath);
    mkdirSync(dirname(destPath), { recursive: true });
    cpSync(resolved.absPath, destPath);
  }

  return { stagingDir, warnings };
}

export function cleanupStaging(stagingDir) {
  if (stagingDir && existsSync(stagingDir)) {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}
