import { chromium } from 'playwright';
import {
  exportLatestRunCsv,
  getConfig,
  insertLead,
  leadExists,
  placeExists,
} from './db.js';
import { syncLeadsToGit } from './git-sync.js';
import {
  buildDemoUrl,
  buildWhatsappUrl,
  cleanBusinessName,
  extractNeighborhood,
  extractPlaceId,
  inferSlugForTerm,
  isOwnWebsite,
  parseBrazilianMobile,
} from './utils.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function unwrapGoogleRedirect(href) {
  if (!href) return '';
  try {
    const u = new URL(href, 'https://www.google.com');
    if (u.pathname === '/url' && u.searchParams.get('q')) {
      return u.searchParams.get('q');
    }
    return href;
  } catch {
    return href;
  }
}

async function dismissConsentIfPresent(page) {
  const selectors = [
    'button:has-text("Aceitar tudo")',
    'button:has-text("Concordo")',
    'button:has-text("Accept all")',
    'button:has-text("I agree")',
    'form[action*="consent"] button[type="submit"]',
  ];
  for (const sel of selectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 800 })) {
        await btn.click({ timeout: 2000 });
        await sleep(800);
        return true;
      }
    } catch {
      // Ignore if not visible
    }
  }
  return false;
}

async function extractPlaceDetails(detailPage, url) {
  await detailPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await dismissConsentIfPresent(detailPage);

  // Wait for place title h1 to render
  try {
    await detailPage.locator('h1').first().waitFor({ state: 'visible', timeout: 10000 });
  } catch {
    return null;
  }

  // Wait briefly for action buttons (phone, website, address) to hydrate
  await sleep(900);

  const data = await detailPage.evaluate(() => {
    const h1 = document.querySelector('h1');
    const nome = h1 ? (h1.textContent || '').trim() : '';

    // Phone via stable data-item-id^="phone:tel:"
    const phoneBtn = document.querySelector('button[data-item-id^="phone:tel:"]');
    let rawPhone = '';
    if (phoneBtn) {
      const itemId = phoneBtn.getAttribute('data-item-id') || '';
      rawPhone = itemId.replace(/^phone:tel:/i, '').trim() || (phoneBtn.textContent || '').trim();
    }

    // Website via stable data-item-id="authority"
    const websiteLink = document.querySelector('a[data-item-id="authority"]');
    const website = websiteLink ? websiteLink.getAttribute('href') || '' : '';

    // Address via stable data-item-id="address"
    const addressBtn = document.querySelector('button[data-item-id="address"]');
    const endereco = addressBtn
      ? (addressBtn.getAttribute('aria-label') || addressBtn.textContent || '')
          .replace(/^Endereço:\s*/i, '')
          .replace(/^Address:\s*/i, '')
          .trim()
      : '';

    // Rating and review count using semantic aria-labels & text near stars
    let avaliacao = null;
    let totalAvaliacoes = 0;

    // Strategy 1: aria-label with stars/estrelas and avaliações/reviews
    const ariaEls = Array.from(document.querySelectorAll('[aria-label]'));
    for (const el of ariaEls) {
      const label = (el.getAttribute('aria-label') || '').trim();
      if (!label) continue;

      if (avaliacao === null) {
        const starMatch = label.match(/(\d[.,]\d)\s*(?:estrelas?|stars?)/i);
        if (starMatch) {
          avaliacao = parseFloat(starMatch[1].replace(',', '.'));
        }
      }

      if (totalAvaliacoes === 0) {
        const revMatch = label.match(/([\d.]+)\s*(?:avaliaç(?:ões|ão)|comentários?|reviews?)/i);
        if (revMatch) {
          const parsed = parseInt(revMatch[1].replace(/\./g, ''), 10);
          if (!Number.isNaN(parsed) && parsed > 0) {
            totalAvaliacoes = parsed;
          }
        }
      }

      if (avaliacao !== null && totalAvaliacoes > 0) break;
    }

    // Strategy 2: fallback to text near h1 header (e.g., "4,8 (123)" or "4,8\n(1.234)")
    if (avaliacao === null || totalAvaliacoes === 0) {
      const mainRegion = document.querySelector('div[role="main"]') || document.body;
      const headerText = (mainRegion.innerText || '').slice(0, 800);

      if (avaliacao === null) {
        const ratingFallback = headerText.match(/\b([1-5][.,]\d)\b/);
        if (ratingFallback) {
          avaliacao = parseFloat(ratingFallback[1].replace(',', '.'));
        }
      }

      if (totalAvaliacoes === 0) {
        const parenMatch = headerText.match(/\(([\d.]+)\)/);
        if (parenMatch) {
          const parsed = parseInt(parenMatch[1].replace(/\./g, ''), 10);
          if (!Number.isNaN(parsed) && parsed > 0) {
            totalAvaliacoes = parsed;
          }
        }
      }
    }

    return {
      nome,
      rawPhone,
      website,
      endereco,
      avaliacao,
      totalAvaliacoes,
      currentUrl: window.location.href,
    };
  });

  return data;
}

export async function runExtraction({
  configOverride = null,
  onEvent = () => {},
  signal = null,
} = {}) {
  const baseConfig = getConfig();
  const config = configOverride ? { ...baseConfig, ...configOverride } : baseConfig;

  const activeTerms = (config.termos || []).filter((t) => t.ativo && t.termo && t.termo.trim());
  if (activeTerms.length === 0) {
    throw new Error('Nenhum termo de busca ativo configurado.');
  }

  const runId = `run_${Date.now()}`;
  const alvo = Math.max(1, Number(config.alvo_novos) || 30);
  const minAvaliacoes = Math.max(0, Number(config.min_avaliacoes) || 0);
  const maxAvaliacoes = Math.max(0, Number(config.max_avaliacoes) || 0);
  const apenasSemSite = Boolean(config.apenas_sem_site);
  const localizacao = (config.localizacao || 'São Paulo, SP').trim();

  const stats = {
    runId,
    status: 'running',
    alvo,
    analisados: 0,
    duplicados: 0,
    descartados_site: 0,
    descartados_telefone: 0,
    descartados_avaliacoes: 0,
    novos_salvos: 0,
    termo_atual: '',
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };

  const log = (message, level = 'info') => {
    onEvent({
      type: 'log',
      level,
      timestamp: new Date().toISOString(),
      message,
      stats: { ...stats },
    });
  };

  const emitStats = () => {
    onEvent({ type: 'stats', stats: { ...stats } });
  };

  log(
    `Iniciando extração em "${localizacao}" — alvo: ${alvo} leads inéditos | mín. avaliações: ${minAvaliacoes}${apenasSemSite ? ' | apenas sem site próprio' : ''}`
  );

  let browser;
  const seenPlaceIdsThisRun = new Set();

  // Build search queue: primary terms + fallback localized variations if primary terms run dry
  const searchQueue = activeTerms.map((t) => ({
    query: `${t.termo} em ${localizacao}`,
    nicho: t.termo,
    slug: t.slug || inferSlugForTerm(t.termo),
  }));

  const fallbackSuffixes = ['centro', 'zona sul', 'zona norte', 'zona leste', 'zona oeste'];
  for (const suffix of fallbackSuffixes) {
    for (const t of activeTerms) {
      searchQueue.push({
        query: `${t.termo} ${suffix} ${localizacao}`,
        nicho: t.termo,
        slug: t.slug || inferSlugForTerm(t.termo),
      });
    }
  }

  try {
    browser = await chromium.launch({
      headless: false,
      args: ['--disable-blink-features=AutomationControlled'],
    });

    const context = await browser.newContext({
      locale: 'pt-BR',
      viewport: { width: 1280, height: 860 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    });

    // Reduce webdriver fingerprint
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });

    const searchPage = await context.newPage();
    const detailPage = await context.newPage();

    for (const item of searchQueue) {
      if (signal?.aborted || stats.novos_salvos >= alvo) break;

      stats.termo_atual = item.query;
      emitStats();
      log(`Buscando: "${item.query}" (slug: ${item.slug})`);

      const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(item.query)}?hl=pt-BR`;
      try {
        await searchPage.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await dismissConsentIfPresent(searchPage);
      } catch (err) {
        log(`Falha ao abrir busca "${item.query}": ${err.message}`, 'warn');
        continue;
      }

      // Wait for results feed
      const feedLocator = searchPage.locator('div[role="feed"]').first();
      let hasFeed = false;
      try {
        await feedLocator.waitFor({ state: 'visible', timeout: 15000 });
        hasFeed = true;
      } catch {
        log(`Nenhum feed de resultados encontrado para "${item.query}". Pulando.`, 'warn');
      }

      if (!hasFeed) continue;

      let staleScrolls = 0;
      const queuedLinksForTerm = new Set();

      while (!signal?.aborted && stats.novos_salvos < alvo && staleScrolls < 6) {
        // Collect all currently rendered place links in the feed
        const candidates = await searchPage.evaluate(() => {
          const feed = document.querySelector('div[role="feed"]');
          if (!feed) return { links: [], reachedEnd: false };

          const anchors = Array.from(feed.querySelectorAll('a[href*="/maps/place/"]'));
          const links = anchors.map((a) => ({
            href: a.href,
            label: (a.getAttribute('aria-label') || a.textContent || '').trim(),
          }));

          const feedText = feed.innerText || '';
          const reachedEnd =
            /chegou ao final da lista/i.test(feedText) ||
            /reached the end of the list/i.test(feedText);

          return { links, reachedEnd };
        });

        const freshCandidates = [];
        for (const c of candidates.links) {
          const { placeId } = extractPlaceId(c.href);
          if (!placeId) continue;
          if (queuedLinksForTerm.has(placeId)) continue;
          queuedLinksForTerm.add(placeId);

          if (seenPlaceIdsThisRun.has(placeId) || placeExists(placeId)) {
            stats.duplicados += 1;
            continue;
          }
          seenPlaceIdsThisRun.add(placeId);
          freshCandidates.push({ ...c, placeId });
        }

        emitStats();

        if (freshCandidates.length === 0) {
          staleScrolls += 1;
        } else {
          staleScrolls = 0;
        }

        for (const candidate of freshCandidates) {
          if (signal?.aborted || stats.novos_salvos >= alvo) break;

          stats.analisados += 1;
          emitStats();

          let details;
          try {
            details = await extractPlaceDetails(detailPage, candidate.href);
          } catch (err) {
            log(`Timeout/erro ao ler "${candidate.label || candidate.placeId}": ${err.message}`, 'warn');
            continue;
          }

          if (!details || !details.nome) continue;

          // Re-check canonical place_id after navigation
          const { placeId: resolvedPlaceId, canonicalUrl } = extractPlaceId(
            details.currentUrl || candidate.href
          );
          const finalPlaceId = resolvedPlaceId || candidate.placeId;

          // Filter 1: Reviews count
          const totalAvaliacoes = details.totalAvaliacoes || 0;
          if (totalAvaliacoes < minAvaliacoes) {
            stats.descartados_avaliacoes += 1;
            emitStats();
            continue;
          }
          if (maxAvaliacoes > 0 && totalAvaliacoes > maxAvaliacoes) {
            stats.descartados_avaliacoes += 1;
            emitStats();
            continue;
          }

          // Filter 2: Website filter
          const cleanWebsite = unwrapGoogleRedirect(details.website);
          const temSiteProprio = isOwnWebsite(cleanWebsite);
          if (apenasSemSite && temSiteProprio) {
            stats.descartados_site += 1;
            emitStats();
            continue;
          }

          // Filter 3: Valid Brazilian mobile phone (WhatsApp)
          const phone = parseBrazilianMobile(details.rawPhone);
          if (!phone.valid) {
            stats.descartados_telefone += 1;
            emitStats();
            continue;
          }

          // Filter 4: Strict Anti-Duplicity against SQLite (place_id AND telefone_limpo)
          if (leadExists(finalPlaceId, phone.clean) || leadExists(candidate.placeId, phone.clean)) {
            stats.duplicados += 1;
            emitStats();
            continue;
          }

          const nomeLimpo = cleanBusinessName(details.nome) || details.nome.trim();
          const bairro = extractNeighborhood(details.endereco, localizacao);
          const demoUrl = buildDemoUrl(item.slug, nomeLimpo);
          const whatsappUrl = buildWhatsappUrl(
            phone.clean,
            { nome: details.nome.trim(), nome_limpo: nomeLimpo, slug: item.slug },
            config.template_whatsapp
          );

          const saved = insertLead({
            place_id: finalPlaceId,
            canonical_url: canonicalUrl || candidate.href,
            nome: details.nome.trim(),
            nome_limpo: nomeLimpo,
            telefone: phone.formatted,
            telefone_limpo: phone.clean,
            avaliacao: details.avaliacao,
            total_avaliacoes: totalAvaliacoes,
            endereco: details.endereco || '',
            bairro,
            cidade: localizacao,
            website: cleanWebsite,
            tem_site_proprio: temSiteProprio,
            nicho: item.nicho,
            slug: item.slug,
            demo_url: demoUrl,
            whatsapp_url: whatsappUrl,
            status: 'Novo',
            criado_em: new Date().toISOString(),
            run_id: runId,
          });

          if (!saved) {
            stats.duplicados += 1;
            emitStats();
            continue;
          }

          stats.novos_salvos += 1;
          onEvent({ type: 'lead', lead: saved, stats: { ...stats } });
          log(
            `[${stats.novos_salvos}/${alvo}] Salvo: ${saved.nome} (${saved.telefone}) — ${saved.total_avaliacoes} aval. | ${saved.nicho}`,
            'success'
          );
        }

        if (signal?.aborted || stats.novos_salvos >= alvo) break;
        if (candidates.reachedEnd) {
          log(`Fim da lista alcançado para "${item.query}".`);
          break;
        }

        // Scroll feed container down to load more places
        await searchPage.evaluate(() => {
          const feed = document.querySelector('div[role="feed"]');
          if (feed) {
            feed.scrollBy(0, 1400);
          }
        });
        await sleep(1600);
      }
    }

    const csvResult = exportLatestRunCsv(runId);
    stats.status = signal?.aborted ? 'stopped' : 'done';
    stats.finishedAt = new Date().toISOString();

    log(
      `Extração finalizada (${stats.status}): ${stats.novos_salvos} novos leads salvos | ${stats.analisados} analisados | ${stats.duplicados} duplicados ignorados. CSV exportado: ${csvResult.count} registros.`,
      stats.novos_salvos >= alvo ? 'success' : 'warn'
    );

    if (stats.novos_salvos > 0 && config.git_sync_auto && config.git_sync_repo_url) {
      log('Sincronizando backup (leads.db e leads_novos.csv) com seu repositório Git...');
      const gitResult = await syncLeadsToGit({
        reason: `+${stats.novos_salvos} novos em ${localizacao}`,
      });
      log(gitResult.message, gitResult.ok ? 'success' : 'warn');
    }

    onEvent({ type: 'done', stats: { ...stats }, csv: csvResult });
    return { stats, csv: csvResult };
  } catch (err) {
    stats.status = 'error';
    stats.finishedAt = new Date().toISOString();
    log(`Erro fatal na extração: ${err.message}`, 'error');
    onEvent({ type: 'error', error: err.message, stats: { ...stats } });
    throw err;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}
