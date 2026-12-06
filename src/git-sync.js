import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DB_PATH, LATEST_CSV_PATH, getConfig, getDb } from './db.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const BACKUP_REPO_DIR = path.join(PROJECT_ROOT, '.leads-backup');

let syncInProgress = false;

export function isValidGitRepoUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return /^(https?:\/\/.+|ssh:\/\/.+|git@[a-zA-Z0-9._-]+:.+)$/.test(trimmed);
}

async function runGit(args, cwd = BACKUP_REPO_DIR) {
  return execFileAsync('git', args, {
    cwd,
    windowsHide: true,
    timeout: 60000,
  });
}

async function ensureBackupRepo(repoUrl, branch) {
  if (!fs.existsSync(BACKUP_REPO_DIR)) {
    fs.mkdirSync(BACKUP_REPO_DIR, { recursive: true });
  }

  const gitDir = path.join(BACKUP_REPO_DIR, '.git');
  if (!fs.existsSync(gitDir)) {
    await runGit(['init', '-b', branch]);
  }

  // Ensure origin matches the user-configured repository URL
  try {
    const { stdout } = await runGit(['remote', 'get-url', 'origin']);
    if (stdout.trim() !== repoUrl) {
      await runGit(['remote', 'set-url', 'origin', repoUrl]);
    }
  } catch {
    await runGit(['remote', 'add', 'origin', repoUrl]);
  }

  // Ensure we are on the requested branch
  try {
    await runGit(['checkout', '-B', branch]);
  } catch {
    // Empty repo before first commit
  }
}

export async function syncLeadsToGit({ reason = 'manual', repoUrl, branch } = {}) {
  if (syncInProgress) {
    return { ok: false, busy: true, message: 'Sincronização já está em andamento.' };
  }

  const config = getConfig();
  const targetRepo = (typeof repoUrl === 'string' ? repoUrl : config.git_sync_repo_url || '').trim();
  const targetBranch =
    (typeof branch === 'string' ? branch : config.git_sync_branch || 'main')
      .trim()
      .replace(/[^a-zA-Z0-9._/-]/g, '') || 'main';

  if (!targetRepo) {
    return {
      ok: false,
      needsConfig: true,
      message: 'Informe a URL do seu repositório privado de backup nas configurações antes de sincronizar.',
    };
  }

  if (!isValidGitRepoUrl(targetRepo)) {
    return {
      ok: false,
      message: 'URL de repositório Git inválida. Use https://... ou git@github.com:usuario/repo.git',
    };
  }

  syncInProgress = true;
  try {
    const db = getDb();
    // Flush SQLite WAL so leads.db contains all recent writes
    db.pragma('wal_checkpoint(TRUNCATE)');
    const total = db.prepare('SELECT COUNT(*) AS c FROM leads').get().c;

    await ensureBackupRepo(targetRepo, targetBranch);

    const filesToStage = [];
    if (fs.existsSync(DB_PATH)) {
      fs.copyFileSync(DB_PATH, path.join(BACKUP_REPO_DIR, 'leads.db'));
      filesToStage.push('leads.db');
    }
    if (fs.existsSync(LATEST_CSV_PATH)) {
      fs.copyFileSync(LATEST_CSV_PATH, path.join(BACKUP_REPO_DIR, 'leads_novos.csv'));
      filesToStage.push('leads_novos.csv');
    }

    if (filesToStage.length === 0) {
      return { ok: true, skipped: true, total, message: 'Nenhum arquivo de leads encontrado para sincronizar.' };
    }

    await runGit(['add', ...filesToStage]);

    // Check if there are staged changes
    let hasChanges = true;
    try {
      await runGit(['diff', '--cached', '--quiet']);
      hasChanges = false;
    } catch {
      hasChanges = true;
    }

    if (!hasChanges) {
      return {
        ok: true,
        skipped: true,
        total,
        message: `Backup já atualizado (${total} leads).`,
      };
    }

    const commitMsg = `chore(backup): sync leads (${total} registros - ${reason})`;
    await runGit(['commit', '-m', commitMsg]);

    try {
      await runGit(['push', '-u', 'origin', targetBranch]);
    } catch (pushErr) {
      // If remote branch already has commits (e.g. initial README), try rebase once and push again
      try {
        await runGit(['pull', '--rebase', '--allow-unrelated-histories', 'origin', targetBranch]);
        await runGit(['push', '-u', 'origin', targetBranch]);
      } catch {
        throw pushErr;
      }
    }

    return {
      ok: true,
      pushed: true,
      total,
      branch: targetBranch,
      message: `Backup enviado para seu repositório (${total} leads em ${targetBranch}) ✓`,
    };
  } catch (err) {
    const detail = (err.stderr || err.stdout || err.message || 'Erro desconhecido').trim();
    return {
      ok: false,
      message: `Falha ao sincronizar backup Git: ${detail.slice(0, 240)}`,
    };
  } finally {
    syncInProgress = false;
  }
}
