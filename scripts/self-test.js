import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import Database from 'better-sqlite3';
import { DEMO_BASE_URL, isOwnWebsite, parseBrazilianMobile } from '../src/utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DB_PATH = path.join(ROOT, 'leads.db');
const CSV_PATH = path.join(ROOT, 'leads_novos.csv');
const BASE_URL = 'http://localhost:3333';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/meta`);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await sleep(300);
  }
  throw new Error('Servidor não respondeu em http://localhost:3333');
}

async function main() {
  console.log('1) Iniciando servidor local em http://localhost:3333...');
  const serverProc = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProc.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  serverProc.stderr.on('data', (d) => process.stderr.write(`[server-err] ${d}`));

  let browser;
  try {
    await waitForServer();
    console.log('   Servidor online!');

    console.log('2) Validando interface web via Playwright...');
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });

    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.locator('#inputLocalizacao').waitFor({ state: 'visible' });

    const locVal = await page.locator('#inputLocalizacao').inputValue();
    assert.equal(locVal, 'São Paulo, SP', `Localização esperada São Paulo, SP, obtida: ${locVal}`);

    // Test saving config via UI and persistence across reload
    await page.locator('#inputMinAval').fill('20');
    await page.locator('#inputAlvoNovos').fill('30');
    await page.locator('#btnSaveConfig').click();
    await page.locator('#saveIndicator').waitFor({ state: 'visible' });
    await sleep(400);
    const saveMsg = await page.locator('#saveIndicator').textContent();
    assert.ok(saveMsg.includes('Configuração salva'), `Indicador inesperado: ${saveMsg}`);

    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#inputAlvoNovos').inputValue(), '30');
    assert.equal(await page.locator('#inputMinAval').inputValue(), '20');
    assert.equal(consoleErrors.length, 0, `Erros de console na UI: ${consoleErrors.join(' | ')}`);
    assert.equal(pageErrors.length, 0, `Page errors na UI: ${pageErrors.join(' | ')}`);
    console.log('   UI validada sem erros de console e com persistência de config OK!');

    console.log('3) Disparando extração real de 30 leads inéditos via /api/extract/start...');
    const startRes = await fetch(`${BASE_URL}/api/extract/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localizacao: 'São Paulo, SP',
        alvo_novos: 30,
        min_avaliacoes: 20,
        max_avaliacoes: 0,
        apenas_sem_site: true,
      }),
    });
    assert.ok(startRes.ok, `Falha ao iniciar extração: ${startRes.status}`);

    // Poll extraction status until finished
    let lastLogCount = 0;
    const maxWaitMs = 10 * 60 * 1000; // 10 min safety cap
    const t0 = Date.now();
    let finalState = null;

    while (Date.now() - t0 < maxWaitMs) {
      await sleep(3000);
      const stRes = await fetch(`${BASE_URL}/api/extract/status`);
      const st = await stRes.json();

      if (st.logs && st.logs.length > lastLogCount) {
        for (const entry of st.logs.slice(lastLogCount)) {
          console.log(`   [extract] ${entry.message}`);
        }
        lastLogCount = st.logs.length;
      }

      if (!st.running && st.stats?.status && st.stats.status !== 'idle' && st.stats.status !== 'running') {
        finalState = st;
        break;
      }
    }

    assert.ok(finalState, 'Extração excedeu o tempo limite.');
    assert.equal(
      finalState.stats.novos_salvos,
      30,
      `Esperado 30 novos leads salvos, obtido: ${finalState.stats.novos_salvos}`
    );

    console.log('4) Auditando leads.db e leads_novos.csv...');
    const db = new Database(DB_PATH, { readonly: true });
    const rows = db.prepare('SELECT * FROM leads ORDER BY id ASC').all();
    db.close();

    assert.ok(rows.length >= 30, `Esperado >= 30 registros no banco, obtido ${rows.length}`);

    const placeIds = new Set();
    const phones = new Set();

    for (const r of rows) {
      assert.ok(r.place_id && !placeIds.has(r.place_id), `place_id duplicado ou vazio: ${r.place_id}`);
      placeIds.add(r.place_id);

      assert.ok(r.telefone_limpo && !phones.has(r.telefone_limpo), `telefone duplicado: ${r.telefone_limpo}`);
      phones.add(r.telefone_limpo);

      const mobile = parseBrazilianMobile(r.telefone_limpo);
      assert.ok(mobile.valid, `Telefone inválido salvo: ${r.telefone_limpo} (${r.nome})`);

      assert.ok(r.total_avaliacoes >= 20, `Avaliações < 20: ${r.total_avaliacoes} (${r.nome})`);
      assert.equal(isOwnWebsite(r.website), false, `Site próprio indevido salvo: ${r.website} (${r.nome})`);

      // Validate Demo URL
      const expectedHost = new URL(DEMO_BASE_URL).hostname;
      const demoUrl = new URL(r.demo_url);
      assert.equal(demoUrl.hostname, expectedHost);
      assert.ok(demoUrl.pathname.startsWith('/demo/'), `Demo path inválido: ${r.demo_url}`);
      assert.ok(demoUrl.searchParams.get('empresa'), `Param ?empresa= ausente: ${r.demo_url}`);

      // Validate WhatsApp URL
      const waUrl = new URL(r.whatsapp_url);
      assert.equal(waUrl.hostname, 'wa.me');
      assert.equal(waUrl.pathname, `/55${r.telefone_limpo}`);
      const waText = waUrl.searchParams.get('text') || '';
      assert.ok(waText.includes(`${expectedHost}/demo/`), `Link demo ausente no texto WA: ${waText}`);
      assert.ok(waText.includes('?empresa='), `Query ?empresa= ausente no texto WA: ${waText}`);
    }

    // Validate leads_novos.csv
    assert.ok(fs.existsSync(CSV_PATH), 'Arquivo leads_novos.csv não encontrado.');
    const csvRaw = fs.readFileSync(CSV_PATH, 'utf8');
    assert.ok(csvRaw.startsWith('\uFEFF'), 'leads_novos.csv deve começar com BOM UTF-8 (\\uFEFF)');
    const csvLines = csvRaw.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    assert.equal(csvLines.length, 31, `Esperado 1 cabeçalho + 30 linhas no CSV, obtido ${csvLines.length}`);
    assert.ok(csvLines[0].includes(';'), 'CSV deve usar separador ;');

    console.log('5) Validando tabela populada e busca instantânea na UI...');
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#leadsTbody tr').first().waitFor({ state: 'visible' });
    const totalKpi = await page.locator('#kpiTotal').textContent();
    assert.ok(Number(totalKpi) >= 30, `KPI Total esperado >= 30, obtido: ${totalKpi}`);

    const firstLeadName = rows[0].nome.split(' ')[0];
    await page.locator('#searchInput').fill(firstLeadName);
    await sleep(350);
    const filteredCount = Number(await page.locator('#filteredCount').textContent());
    assert.ok(filteredCount >= 1, `Busca por "${firstLeadName}" retornou 0 resultados.`);

    assert.equal(consoleErrors.length, 0, `Erros de console após popular tabela: ${consoleErrors.join(' | ')}`);
    assert.equal(pageErrors.length, 0, `Page errors após popular tabela: ${pageErrors.join(' | ')}`);

    console.log('\n=== TODOS OS AUTO-TESTES PASSARAM COM SUCESSO ===');
    console.log(`Leads únicos no banco: ${rows.length}`);
    console.log(`Linhas em leads_novos.csv: ${csvLines.length - 1}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    serverProc.kill();
  }
}

main().catch((err) => {
  console.error('\n[FALHA NO AUTO-TESTE]', err);
  process.exit(1);
});
