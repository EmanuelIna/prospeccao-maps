import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import {
  DEFAULT_CONFIG,
  VALID_STATUSES,
  buildDemoUrl,
  buildWhatsappUrl,
  leadsToCsv,
} from './utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DB_PATH = path.join(PROJECT_ROOT, 'leads.db');
export const LATEST_CSV_PATH = path.join(PROJECT_ROOT, 'leads_novos.csv');

let dbInstance = null;

export function getDb() {
  if (dbInstance) return dbInstance;

  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      place_id TEXT UNIQUE NOT NULL,
      canonical_url TEXT NOT NULL,
      nome TEXT NOT NULL,
      nome_limpo TEXT NOT NULL,
      telefone TEXT NOT NULL,
      telefone_limpo TEXT UNIQUE NOT NULL,
      avaliacao REAL,
      total_avaliacoes INTEGER NOT NULL DEFAULT 0,
      endereco TEXT NOT NULL DEFAULT '',
      bairro TEXT NOT NULL DEFAULT '',
      cidade TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '',
      tem_site_proprio INTEGER NOT NULL DEFAULT 0,
      nicho TEXT NOT NULL,
      slug TEXT NOT NULL,
      demo_url TEXT NOT NULL,
      whatsapp_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Novo',
      contatado_em TEXT,
      criado_em TEXT NOT NULL,
      run_id TEXT
    );

    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_leads_place_id ON leads(place_id);
    CREATE INDEX IF NOT EXISTS idx_leads_telefone ON leads(telefone_limpo);
    CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
    CREATE INDEX IF NOT EXISTS idx_leads_nicho ON leads(nicho);
    CREATE INDEX IF NOT EXISTS idx_leads_run_id ON leads(run_id);
    CREATE INDEX IF NOT EXISTS idx_leads_criado_em ON leads(criado_em DESC);
  `);

  // Seed default config if absent
  const existingConfig = db.prepare('SELECT value FROM config WHERE key = ?').get('app_config');
  if (!existingConfig) {
    db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run(
      'app_config',
      JSON.stringify(DEFAULT_CONFIG)
    );
  }

  dbInstance = db;
  return db;
}

export function getConfig() {
  const db = getDb();
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get('app_config');
  if (!row) return structuredClone(DEFAULT_CONFIG);
  try {
    const parsed = JSON.parse(row.value);
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      termos: Array.isArray(parsed.termos) && parsed.termos.length > 0 ? parsed.termos : DEFAULT_CONFIG.termos,
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(nextConfig) {
  const db = getDb();
  const current = getConfig();

  const merged = {
    localizacao:
      typeof nextConfig.localizacao === 'string' && nextConfig.localizacao.trim()
        ? nextConfig.localizacao.trim()
        : current.localizacao,
    termos: Array.isArray(nextConfig.termos)
      ? nextConfig.termos
          .filter((t) => t && typeof t.termo === 'string' && t.termo.trim())
          .map((t) => ({
            termo: t.termo.trim(),
            slug: typeof t.slug === 'string' && t.slug.trim() ? t.slug.trim() : 'oficina',
            ativo: Boolean(t.ativo),
          }))
      : current.termos,
    alvo_novos: Math.max(1, Math.min(500, Number(nextConfig.alvo_novos ?? current.alvo_novos) || 30)),
    min_avaliacoes: Math.max(0, Number(nextConfig.min_avaliacoes ?? current.min_avaliacoes) || 0),
    max_avaliacoes: Math.max(0, Number(nextConfig.max_avaliacoes ?? current.max_avaliacoes) || 0),
    apenas_sem_site:
      typeof nextConfig.apenas_sem_site === 'boolean' ? nextConfig.apenas_sem_site : current.apenas_sem_site,
    git_sync_repo_url:
      typeof nextConfig.git_sync_repo_url === 'string'
        ? nextConfig.git_sync_repo_url.trim()
        : current.git_sync_repo_url || '',
    git_sync_branch:
      typeof nextConfig.git_sync_branch === 'string' && nextConfig.git_sync_branch.trim()
        ? nextConfig.git_sync_branch.trim().replace(/[^a-zA-Z0-9._/-]/g, '')
        : current.git_sync_branch || 'main',
    git_sync_auto:
      typeof nextConfig.git_sync_auto === 'boolean' ? nextConfig.git_sync_auto : Boolean(current.git_sync_auto),
    template_whatsapp:
      typeof nextConfig.template_whatsapp === 'string' && nextConfig.template_whatsapp.trim()
        ? nextConfig.template_whatsapp.trim()
        : current.template_whatsapp,
  };

  db.prepare(
    'INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run('app_config', JSON.stringify(merged));

  refreshAllLeadUrls(merged);

  return merged;
}

export function refreshAllLeadUrls(config) {
  const db = getDb();
  const termSlugMap = new Map(
    (config.termos || [])
      .filter((t) => t && t.termo && t.slug)
      .map((t) => [t.termo.trim().toLowerCase(), t.slug.trim()])
  );

  const rows = db
    .prepare('SELECT id, nome, nome_limpo, telefone_limpo, nicho, slug FROM leads')
    .all();

  if (rows.length === 0) return 0;

  const updateStmt = db.prepare(
    'UPDATE leads SET slug = ?, demo_url = ?, whatsapp_url = ? WHERE id = ?'
  );

  const runUpdate = db.transaction((items) => {
    for (const lead of items) {
      const nextSlug = termSlugMap.get((lead.nicho || '').trim().toLowerCase()) || lead.slug;
      const demoUrl = buildDemoUrl(nextSlug, lead.nome_limpo);
      const whatsappUrl = buildWhatsappUrl(
        lead.telefone_limpo,
        { nome: lead.nome, nome_limpo: lead.nome_limpo, slug: nextSlug },
        config.template_whatsapp
      );
      updateStmt.run(nextSlug, demoUrl, whatsappUrl, lead.id);
    }
  });

  runUpdate(rows);

  if (fs.existsSync(LATEST_CSV_PATH)) {
    const latestRun = db
      .prepare('SELECT run_id FROM leads WHERE run_id IS NOT NULL ORDER BY id DESC LIMIT 1')
      .get();
    if (latestRun?.run_id) {
      exportLatestRunCsv(latestRun.run_id);
    }
  }

  return rows.length;
}

export function placeExists(placeId) {
  if (!placeId) return false;
  const db = getDb();
  const row = db.prepare('SELECT 1 FROM leads WHERE place_id = ? LIMIT 1').get(placeId);
  return Boolean(row);
}

export function phoneExists(telefoneLimpo) {
  if (!telefoneLimpo) return false;
  const db = getDb();
  const row = db.prepare('SELECT 1 FROM leads WHERE telefone_limpo = ? LIMIT 1').get(telefoneLimpo);
  return Boolean(row);
}

export function leadExists(placeId, telefoneLimpo) {
  const db = getDb();
  const row = db
    .prepare('SELECT 1 FROM leads WHERE place_id = ? OR telefone_limpo = ? LIMIT 1')
    .get(placeId || '__none__', telefoneLimpo || '__none__');
  return Boolean(row);
}

export function insertLead(lead) {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO leads (
      place_id, canonical_url, nome, nome_limpo, telefone, telefone_limpo,
      avaliacao, total_avaliacoes, endereco, bairro, cidade, website,
      tem_site_proprio, nicho, slug, demo_url, whatsapp_url, status,
      contatado_em, criado_em, run_id
    ) VALUES (
      @place_id, @canonical_url, @nome, @nome_limpo, @telefone, @telefone_limpo,
      @avaliacao, @total_avaliacoes, @endereco, @bairro, @cidade, @website,
      @tem_site_proprio, @nicho, @slug, @demo_url, @whatsapp_url, @status,
      @contatado_em, @criado_em, @run_id
    )
  `);

  const payload = {
    place_id: lead.place_id,
    canonical_url: lead.canonical_url,
    nome: lead.nome,
    nome_limpo: lead.nome_limpo,
    telefone: lead.telefone,
    telefone_limpo: lead.telefone_limpo,
    avaliacao: lead.avaliacao ?? null,
    total_avaliacoes: lead.total_avaliacoes ?? 0,
    endereco: lead.endereco ?? '',
    bairro: lead.bairro ?? '',
    cidade: lead.cidade ?? '',
    website: lead.website ?? '',
    tem_site_proprio: lead.tem_site_proprio ? 1 : 0,
    nicho: lead.nicho,
    slug: lead.slug,
    demo_url: lead.demo_url,
    whatsapp_url: lead.whatsapp_url,
    status: lead.status || 'Novo',
    contatado_em: lead.contatado_em ?? null,
    criado_em: lead.criado_em || new Date().toISOString(),
    run_id: lead.run_id ?? null,
  };

  const info = stmt.run(payload);
  if (info.changes === 0) {
    return null;
  }
  return db.prepare('SELECT * FROM leads WHERE id = ?').get(info.lastInsertRowid);
}

export function queryLeads({ q = '', status = '', nicho = '', limit = 200, offset = 0 } = {}) {
  const db = getDb();
  const conditions = [];
  const params = {};

  if (status && VALID_STATUSES.includes(status)) {
    conditions.push('status = @status');
    params.status = status;
  }

  if (nicho && nicho.trim()) {
    conditions.push('nicho = @nicho');
    params.nicho = nicho.trim();
  }

  if (q && q.trim()) {
    const trimmed = q.trim();
    const digits = trimmed.replace(/\D/g, '');
    if (digits.length >= 4) {
      conditions.push(
        '(nome LIKE @like OR bairro LIKE @like OR nicho LIKE @like OR endereco LIKE @like OR telefone LIKE @like OR telefone_limpo LIKE @digitsLike)'
      );
      params.digitsLike = `%${digits}%`;
    } else {
      conditions.push(
        '(nome LIKE @like OR bairro LIKE @like OR nicho LIKE @like OR endereco LIKE @like OR telefone LIKE @like)'
      );
    }
    params.like = `%${trimmed}%`;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(5000, Number(limit) || 200));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const items = db
    .prepare(`SELECT * FROM leads ${whereClause} ORDER BY id DESC LIMIT @limit OFFSET @offset`)
    .all({ ...params, limit: safeLimit, offset: safeOffset });

  const totalFiltered = db
    .prepare(`SELECT COUNT(*) AS count FROM leads ${whereClause}`)
    .get(params).count;

  const statusRows = db
    .prepare('SELECT status, COUNT(*) AS count FROM leads GROUP BY status')
    .all();

  const statusCounts = Object.fromEntries(VALID_STATUSES.map((s) => [s, 0]));
  let totalAll = 0;
  for (const row of statusRows) {
    statusCounts[row.status] = row.count;
    totalAll += row.count;
  }

  const nichos = db
    .prepare('SELECT nicho, COUNT(*) AS count FROM leads GROUP BY nicho ORDER BY count DESC, nicho ASC')
    .all();

  return {
    items,
    totalFiltered,
    totalAll,
    statusCounts,
    nichos,
  };
}

export function updateLeadStatus(id, status) {
  if (!VALID_STATUSES.includes(status)) {
    throw new Error(`Status inválido: ${status}`);
  }
  const db = getDb();
  const existing = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  if (!existing) return null;

  const contatadoEm =
    status === 'Contatado'
      ? new Date().toISOString()
      : existing.contatado_em;

  db.prepare('UPDATE leads SET status = ?, contatado_em = ? WHERE id = ?').run(
    status,
    contatadoEm,
    id
  );

  return db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
}

export function deleteLead(id) {
  const db = getDb();
  const info = db.prepare('DELETE FROM leads WHERE id = ?').run(id);
  return info.changes > 0;
}

export function getLeadsByRunId(runId) {
  const db = getDb();
  return db.prepare('SELECT * FROM leads WHERE run_id = ? ORDER BY id ASC').all(runId);
}

export function exportLatestRunCsv(runId) {
  const leads = getLeadsByRunId(runId);
  const csv = leadsToCsv(leads);
  fs.writeFileSync(LATEST_CSV_PATH, csv, 'utf8');
  return { count: leads.length, filePath: LATEST_CSV_PATH };
}
