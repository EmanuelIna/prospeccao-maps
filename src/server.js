import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  LATEST_CSV_PATH,
  deleteLead,
  getConfig,
  getDb,
  queryLeads,
  saveConfig,
  updateLeadStatus,
} from './db.js';
import { runExtraction } from './extractor.js';
import { syncLeadsToGit } from './git-sync.js';
import { VALID_SLUGS, VALID_STATUSES, leadsToCsv } from './utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const PORT = Number(process.env.PORT) || 3333;

// Initialize SQLite immediately on startup
getDb();

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(PUBLIC_DIR));

// Extraction state & SSE subscribers
const sseClients = new Set();
let currentAbortController = null;
let extractionState = {
  running: false,
  stats: {
    status: 'idle',
    alvo: 30,
    analisados: 0,
    duplicados: 0,
    descartados_site: 0,
    descartados_telefone: 0,
    descartados_avaliacoes: 0,
    novos_salvos: 0,
    termo_atual: '',
  },
  logs: [],
};

function broadcastEvent(event) {
  if (event.stats) {
    extractionState.stats = event.stats;
  }
  if (event.type === 'log') {
    extractionState.logs.push({
      timestamp: event.timestamp,
      level: event.level,
      message: event.message,
    });
    if (extractionState.logs.length > 200) {
      extractionState.logs.shift();
    }
  }

  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

// Health & metadata
app.get('/api/meta', (_req, res) => {
  res.json({
    slugs: VALID_SLUGS,
    statuses: VALID_STATUSES,
    hasLatestCsv: fs.existsSync(LATEST_CSV_PATH),
  });
});

// Config endpoints
app.get('/api/config', (_req, res) => {
  res.json(getConfig());
});

app.put('/api/config', (req, res) => {
  try {
    const saved = saveConfig(req.body || {});
    res.json(saved);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Leads query endpoint (indexed SQLite)
app.get('/api/leads', (req, res) => {
  try {
    const { q = '', status = '', nicho = '', limit = '200', offset = '0' } = req.query;
    const result = queryLeads({
      q: String(q),
      status: String(status),
      nicho: String(nicho),
      limit: Number(limit),
      offset: Number(offset),
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update lead status (1-click WhatsApp -> Contatado + timestamp)
app.patch('/api/leads/:id/status', (req, res) => {
  try {
    const id = Number(req.params.id);
    const { status } = req.body || {};
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID inválido' });
    }
    const updated = updateLeadStatus(id, status);
    if (!updated) {
      return res.status(404).json({ error: 'Lead não encontrado' });
    }
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/leads/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID inválido' });
    }
    const ok = deleteLead(id);
    if (!ok) {
      return res.status(404).json({ error: 'Lead não encontrado' });
    }
    res.json({ deleted: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Export filtered leads CSV (UTF-8 BOM, ; separator)
app.get('/api/export/csv', (req, res) => {
  try {
    const { q = '', status = '', nicho = '' } = req.query;
    const { items } = queryLeads({
      q: String(q),
      status: String(status),
      nicho: String(nicho),
      limit: 50000,
      offset: 0,
    });
    const csv = leadsToCsv(items);
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="leads_export_${stamp}.csv"`);
    res.send(csv);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Export latest extraction CSV (leads_novos.csv)
app.get('/api/export/latest-csv', (_req, res) => {
  if (!fs.existsSync(LATEST_CSV_PATH)) {
    return res.status(404).json({ error: 'Arquivo leads_novos.csv ainda não foi gerado.' });
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="leads_novos.csv"');
  res.sendFile(LATEST_CSV_PATH);
});

// Extraction control endpoints
app.get('/api/extract/status', (_req, res) => {
  res.json(extractionState);
});

app.get('/api/extract/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`data: ${JSON.stringify({ type: 'init', state: extractionState })}\n\n`);
  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

app.post('/api/extract/start', (req, res) => {
  if (extractionState.running) {
    return res.status(409).json({ error: 'Já existe uma extração em andamento.' });
  }

  // Persist optional config sent with start request
  if (req.body && Object.keys(req.body).length > 0) {
    saveConfig(req.body);
  }

  extractionState.running = true;
  extractionState.logs = [];
  currentAbortController = new AbortController();

  res.json({ started: true });

  runExtraction({
    onEvent: broadcastEvent,
    signal: currentAbortController.signal,
  })
    .catch((err) => {
      console.error('[extractor] erro:', err);
    })
    .finally(() => {
      extractionState.running = false;
      currentAbortController = null;
    });
});

app.post('/api/git/sync', async (req, res) => {
  const { repoUrl, branch } = req.body || {};
  const result = await syncLeadsToGit({
    reason: 'manual',
    repoUrl,
    branch,
  });
  if (result.busy) {
    return res.status(409).json(result);
  }
  if (result.needsConfig) {
    return res.status(400).json(result);
  }
  if (!result.ok) {
    return res.status(500).json(result);
  }
  res.json(result);
});

app.post('/api/extract/stop', (_req, res) => {
  if (!extractionState.running || !currentAbortController) {
    return res.json({ stopped: false, message: 'Nenhuma extração em execução.' });
  }
  currentAbortController.abort();
  broadcastEvent({
    type: 'log',
    level: 'warn',
    timestamp: new Date().toISOString(),
    message: 'Solicitação de parada recebida. Encerrando com segurança...',
  });
  res.json({ stopped: true });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Prospecção Maps rodando em http://localhost:${PORT}`);
});
