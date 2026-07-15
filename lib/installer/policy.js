import { existsSync, readFileSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { normalizeSkillLocale, DEFAULT_SKILL_LOCALE } from './locale.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const POLICY_TEMPLATE_DIR = join(REPO_ROOT, 'templates', 'engines', 'locales');

const LOCALE_CONJUNCTION = {
  'pt-br': ' e ',
  'en-us': ' and ',
};

// Fonte única da regra de não-destrutividade do Reversa: as únicas pastas em
// que o framework pode criar/escrever. Renderiza o texto da regra injetado em
// cada arquivo de entrada de engine no momento do install.
//
// `_reversa_sdd` e `_reversa_forward` são configuráveis pelo usuário
// (state.json: output_folder / forward_folder). `_reversa_docs` é fixo por
// enquanto; se um dia virar configurável (docs_folder), basta passá-lo aqui.

// Exportada também para uso futuro por updateGitignore/uninstall, que hoje
// só conhecem `.reversa/` + output_folder e divergem da regra global.
export function getWritableFolders({
  outputFolder = '_reversa_sdd',
  forwardFolder = '_reversa_forward',
} = {}) {
  return ['.reversa/', `${outputFolder}/`, '_reversa_docs/', `${forwardFolder}/`];
}

function formatFolderList(folders, locale) {
  const quoted = folders.map((f) => `\`${f}\``);
  const conjunction = LOCALE_CONJUNCTION[locale] ?? LOCALE_CONJUNCTION[DEFAULT_SKILL_LOCALE];
  return `${quoted.slice(0, -1).join(', ')}${conjunction}${quoted[quoted.length - 1]}`;
}

function loadPolicyTemplate(locale) {
  const templatePath = join(POLICY_TEMPLATE_DIR, locale, 'policy.txt');
  if (existsSync(templatePath)) {
    return readFileSync(templatePath, 'utf8').trimEnd();
  }
  if (locale !== DEFAULT_SKILL_LOCALE) {
    return loadPolicyTemplate(DEFAULT_SKILL_LOCALE);
  }
  return null;
}

export function renderPolicyBlock(opts = {}) {
  const locale = normalizeSkillLocale(opts.skillLanguage);
  const folders = getWritableFolders(opts);
  const folderList = formatFolderList(folders, locale);
  const template = loadPolicyTemplate(locale);

  if (template) {
    return template.replace('{{FOLDER_LIST}}', folderList);
  }

  // Fallback if template files are missing
  return [
    'Nunca apague, modifique ou sobrescreva arquivos pré-existentes do projeto legado.',
    `O Reversa escreve apenas em ${folderList}.`,
  ].join('\n');
}
