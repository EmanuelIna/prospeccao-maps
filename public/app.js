const SLUGS = ['oficina', 'ar-condicionado', 'clinica', 'petshop', 'advocacia', 'psicopedagoga'];
const STATUSES = ['Novo', 'Contatado', 'Follow-up', 'Respondeu', 'Fechado', 'Descartado'];
const PAGE_SIZE = 100;

const state = {
  config: null,
  filterQ: '',
  filterStatus: '',
  filterNicho: '',
  offset: 0,
  totalFiltered: 0,
  running: false,
};

const el = {
  kpiTotal: document.getElementById('kpiTotal'),
  kpiNovos: document.getElementById('kpiNovos'),
  kpiContatados: document.getElementById('kpiContatados'),
  kpiQualificados: document.getElementById('kpiQualificados'),
  inputLocalizacao: document.getElementById('inputLocalizacao'),
  inputAlvoNovos: document.getElementById('inputAlvoNovos'),
  inputMinAval: document.getElementById('inputMinAval'),
  inputMaxAval: document.getElementById('inputMaxAval'),
  inputApenasSemSite: document.getElementById('inputApenasSemSite'),
  inputGitRepoUrl: document.getElementById('inputGitRepoUrl'),
  inputGitBranch: document.getElementById('inputGitBranch'),
  inputGitAutoSync: document.getElementById('inputGitAutoSync'),
  inputTemplate: document.getElementById('inputTemplate'),
  templatePreview: document.getElementById('templatePreview'),
  termsList: document.getElementById('termsList'),
  newTermInput: document.getElementById('newTermInput'),
  newTermSlug: document.getElementById('newTermSlug'),
  btnAddTerm: document.getElementById('btnAddTerm'),
  btnSaveConfig: document.getElementById('btnSaveConfig'),
  btnStartExtract: document.getElementById('btnStartExtract'),
  btnStopExtract: document.getElementById('btnStopExtract'),
  btnExportFiltered: document.getElementById('btnExportFiltered'),
  btnGitSync: document.getElementById('btnGitSync'),
  gitSyncStatus: document.getElementById('gitSyncStatus'),
  saveIndicator: document.getElementById('saveIndicator'),
  liveDot: document.getElementById('liveDot'),
  liveStatusText: document.getElementById('liveStatusText'),
  liveProgressText: document.getElementById('liveProgressText'),
  liveProgressFill: document.getElementById('liveProgressFill'),
  mAnalisados: document.getElementById('mAnalisados'),
  mDuplicados: document.getElementById('mDuplicados'),
  mDescSite: document.getElementById('mDescSite'),
  mDescTel: document.getElementById('mDescTel'),
  mDescAval: document.getElementById('mDescAval'),
  liveLog: document.getElementById('liveLog'),
  searchInput: document.getElementById('searchInput'),
  nichoFilter: document.getElementById('nichoFilter'),
  statusPills: document.getElementById('statusPills'),
  leadsTbody: document.getElementById('leadsTbody'),
  filteredCount: document.getElementById('filteredCount'),
  paginationInfo: document.getElementById('paginationInfo'),
  btnPrevPage: document.getElementById('btnPrevPage'),
  btnNextPage: document.getElementById('btnNextPage'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function showSaveNotice(msg, isError = false) {
  el.saveIndicator.textContent = msg;
  el.saveIndicator.style.color = isError ? 'var(--accent)' : 'var(--success)';
  clearTimeout(showSaveNotice._t);
  showSaveNotice._t = setTimeout(() => {
    el.saveIndicator.textContent = '';
  }, 3000);
}

// ---------- Config UI ----------
function renderTemplatePreview() {
  const tpl = el.inputTemplate.value || '';
  const sampleNome = 'Auto Center Exemplo';
  const sampleSlug = 'oficina';
  const preview = tpl
    .replace(/\{nome\}/g, sampleNome)
    .replace(/\{slug\}/g, sampleSlug)
    .replace(/\{nome_limpo\}/g, encodeURIComponent(sampleNome));
  el.templatePreview.textContent = `Prévia: ${preview}`;
}

function renderTerms() {
  const termos = state.config?.termos || [];
  el.termsList.innerHTML = '';

  termos.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = `term-row${item.ativo ? '' : ' inactive'}`;

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = Boolean(item.ativo);
    checkbox.title = 'Ativar/desativar termo';
    checkbox.addEventListener('change', () => {
      state.config.termos[index].ativo = checkbox.checked;
      row.classList.toggle('inactive', !checkbox.checked);
    });

    const input = document.createElement('input');
    input.type = 'text';
    input.value = item.termo;
    input.addEventListener('input', () => {
      state.config.termos[index].termo = input.value;
    });

    const select = document.createElement('select');
    SLUGS.forEach((slug) => {
      const opt = document.createElement('option');
      opt.value = slug;
      opt.textContent = `/demo/${slug}`;
      opt.selected = item.slug === slug;
      select.appendChild(opt);
    });
    select.addEventListener('change', () => {
      state.config.termos[index].slug = select.value;
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-icon';
    removeBtn.title = 'Remover termo';
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => {
      state.config.termos.splice(index, 1);
      renderTerms();
    });

    row.append(checkbox, input, select, removeBtn);
    el.termsList.appendChild(row);
  });
}

function collectConfigFromForm() {
  return {
    localizacao: el.inputLocalizacao.value.trim(),
    alvo_novos: Math.max(1, Number(el.inputAlvoNovos.value) || 30),
    min_avaliacoes: Math.max(0, Number(el.inputMinAval.value) || 0),
    max_avaliacoes: Math.max(0, Number(el.inputMaxAval.value) || 0),
    apenas_sem_site: el.inputApenasSemSite.checked,
    git_sync_repo_url: el.inputGitRepoUrl.value.trim(),
    git_sync_branch: el.inputGitBranch.value.trim() || 'main',
    git_sync_auto: el.inputGitAutoSync.checked,
    template_whatsapp: el.inputTemplate.value.trim(),
    termos: (state.config?.termos || []).filter((t) => t.termo && t.termo.trim()),
  };
}

async function loadConfig() {
  const res = await fetch('/api/config');
  state.config = await res.json();
  el.inputLocalizacao.value = state.config.localizacao || '';
  el.inputAlvoNovos.value = state.config.alvo_novos ?? 30;
  el.inputMinAval.value = state.config.min_avaliacoes ?? 20;
  el.inputMaxAval.value = state.config.max_avaliacoes ?? 0;
  el.inputApenasSemSite.checked = Boolean(state.config.apenas_sem_site);
  el.inputGitRepoUrl.value = state.config.git_sync_repo_url || '';
  el.inputGitBranch.value = state.config.git_sync_branch || 'main';
  el.inputGitAutoSync.checked = Boolean(state.config.git_sync_auto);
  el.inputTemplate.value = state.config.template_whatsapp || '';
  renderTerms();
  renderTemplatePreview();
}

async function saveConfig() {
  const payload = collectConfigFromForm();
  const res = await fetch('/api/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Erro ao salvar' }));
    showSaveNotice(err.error || 'Erro ao salvar', true);
    return null;
  }
  state.config = await res.json();
  renderTerms();
  renderTemplatePreview();
  await loadLeads();
  showSaveNotice('Configuração salva e links atualizados ✓');
  return state.config;
}

// ---------- Live Extraction SSE ----------
function updateLiveUI(stats, running = state.running) {
  state.running = running;
  el.btnStartExtract.classList.toggle('hidden', running);
  el.btnStopExtract.classList.toggle('hidden', !running);

  el.liveDot.classList.remove('running', 'done');
  if (running) {
    el.liveDot.classList.add('running');
    el.liveStatusText.textContent = stats?.termo_atual
      ? `Extraindo: ${stats.termo_atual}`
      : 'Extração em andamento...';
  } else if (stats?.status === 'done') {
    el.liveDot.classList.add('done');
    el.liveStatusText.textContent = 'Extração concluída';
  } else if (stats?.status === 'stopped') {
    el.liveStatusText.textContent = 'Extração interrompida';
  } else if (stats?.status === 'error') {
    el.liveStatusText.textContent = 'Erro na extração';
  } else {
    el.liveStatusText.textContent = 'Pronto para iniciar';
  }

  const alvo = Math.max(1, Number(stats?.alvo || el.inputAlvoNovos.value) || 30);
  const salvos = Number(stats?.novos_salvos || 0);
  const pct = Math.min(100, Math.round((salvos / alvo) * 100));

  el.liveProgressText.textContent = `${salvos} / ${alvo} novos`;
  el.liveProgressFill.style.width = `${pct}%`;
  el.mAnalisados.textContent = String(stats?.analisados ?? 0);
  el.mDuplicados.textContent = String(stats?.duplicados ?? 0);
  el.mDescSite.textContent = String(stats?.descartados_site ?? 0);
  el.mDescTel.textContent = String(stats?.descartados_telefone ?? 0);
  el.mDescAval.textContent = String(stats?.descartados_avaliacoes ?? 0);
}

function appendLog(entry) {
  if (el.liveLog.children.length === 1 && el.liveLog.children[0].classList.contains('muted')) {
    el.liveLog.innerHTML = '';
  }
  const div = document.createElement('div');
  div.className = `log-entry ${entry.level || 'info'}`;
  const time = entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString('pt-BR') : '';
  div.textContent = `[${time}] ${entry.message}`;
  el.liveLog.appendChild(div);
  while (el.liveLog.children.length > 200) {
    el.liveLog.removeChild(el.liveLog.firstChild);
  }
  el.liveLog.scrollTop = el.liveLog.scrollHeight;
}

function connectSSE() {
  const es = new EventSource('/api/extract/stream');
  es.onmessage = (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }

    if (data.type === 'init' && data.state) {
      updateLiveUI(data.state.stats, Boolean(data.state.running));
      if (Array.isArray(data.state.logs) && data.state.logs.length > 0) {
        el.liveLog.innerHTML = '';
        data.state.logs.forEach(appendLog);
      }
    } else if (data.type === 'log') {
      appendLog(data);
      if (data.stats) updateLiveUI(data.stats, data.stats.status === 'running');
    } else if (data.type === 'stats') {
      updateLiveUI(data.stats, data.stats.status === 'running');
    } else if (data.type === 'lead') {
      updateLiveUI(data.stats, true);
      loadLeads();
    } else if (data.type === 'done' || data.type === 'error') {
      updateLiveUI(data.stats, false);
      loadLeads();
    }
  };
}

// ---------- Leads Table ----------
async function loadLeads() {
  const params = new URLSearchParams({
    q: state.filterQ,
    status: state.filterStatus,
    nicho: state.filterNicho,
    limit: String(PAGE_SIZE),
    offset: String(state.offset),
  });

  const res = await fetch(`/api/leads?${params.toString()}`);
  const data = await res.json();

  state.totalFiltered = data.totalFiltered || 0;

  // Update KPIs
  el.kpiTotal.textContent = String(data.totalAll || 0);
  el.kpiNovos.textContent = String(data.statusCounts?.Novo || 0);
  el.kpiContatados.textContent = String(data.statusCounts?.Contatado || 0);
  el.kpiQualificados.textContent = String(
    (data.statusCounts?.Respondeu || 0) + (data.statusCounts?.Fechado || 0)
  );
  el.filteredCount.textContent = String(state.totalFiltered);

  // Update status pills
  renderStatusPills(data.totalAll || 0, data.statusCounts || {});

  // Update nicho dropdown (preserve selection)
  const currentNicho = state.filterNicho;
  el.nichoFilter.innerHTML = '<option value="">Todos os nichos</option>';
  (data.nichos || []).forEach((n) => {
    const opt = document.createElement('option');
    opt.value = n.nicho;
    opt.textContent = `${n.nicho} (${n.count})`;
    opt.selected = n.nicho === currentNicho;
    el.nichoFilter.appendChild(opt);
  });

  // Render rows
  renderLeadsRows(data.items || []);

  // Update pagination
  const start = state.totalFiltered === 0 ? 0 : state.offset + 1;
  const end = Math.min(state.offset + PAGE_SIZE, state.totalFiltered);
  el.paginationInfo.textContent = `Mostrando ${start}–${end} de ${state.totalFiltered}`;
  el.btnPrevPage.disabled = state.offset <= 0;
  el.btnNextPage.disabled = state.offset + PAGE_SIZE >= state.totalFiltered;
}

function renderStatusPills(totalAll, statusCounts) {
  el.statusPills.innerHTML = '';

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `pill-btn${state.filterStatus === '' ? ' active' : ''}`;
  allBtn.innerHTML = `Todos <span class="pill-count">${totalAll}</span>`;
  allBtn.addEventListener('click', () => {
    state.filterStatus = '';
    state.offset = 0;
    loadLeads();
  });
  el.statusPills.appendChild(allBtn);

  STATUSES.forEach((st) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pill-btn${state.filterStatus === st ? ' active' : ''}`;
    btn.innerHTML = `${escapeHtml(st)} <span class="pill-count">${statusCounts[st] || 0}</span>`;
    btn.addEventListener('click', () => {
      state.filterStatus = st;
      state.offset = 0;
      loadLeads();
    });
    el.statusPills.appendChild(btn);
  });
}

async function patchLeadStatus(id, nextStatus) {
  const res = await fetch(`/api/leads/${id}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: nextStatus }),
  });
  if (!res.ok) return null;
  return res.json();
}

function renderLeadsRows(items) {
  if (!items.length) {
    el.leadsTbody.innerHTML =
      '<tr><td colspan="6" class="empty-cell">Nenhum lead encontrado para os filtros atuais.</td></tr>';
    return;
  }

  el.leadsTbody.innerHTML = '';
  for (const lead of items) {
    const tr = document.createElement('tr');
    tr.dataset.leadId = String(lead.id);

    const ratingStr = lead.avaliacao != null ? Number(lead.avaliacao).toFixed(1).replace('.', ',') : '—';
    const bairroText = lead.bairro || lead.cidade || '';

    tr.innerHTML = `
      <td>
        <span class="lead-name">${escapeHtml(lead.nome)}</span>
        <div class="lead-sub">
          ${bairroText ? `<span>${escapeHtml(bairroText)}</span>` : ''}
          <a class="lead-link" href="${escapeHtml(lead.canonical_url)}" target="_blank" rel="noopener">Maps</a>
          <a class="lead-link" href="${escapeHtml(lead.demo_url)}" target="_blank" rel="noopener">Ver Demo</a>
        </div>
      </td>
      <td class="mono">
        <span class="rating-badge"><span class="rating-star">★</span>${ratingStr}</span>
        <span class="muted"> (${lead.total_avaliacoes})</span>
      </td>
      <td>
        <span class="tag">${escapeHtml(lead.nicho)}</span>
        <div class="lead-sub mono">/demo/${escapeHtml(lead.slug)}</div>
      </td>
      <td class="mono">${escapeHtml(lead.telefone)}</td>
      <td>
        <select class="status-select" data-status="${escapeHtml(lead.status)}" aria-label="Status de ${escapeHtml(lead.nome)}">
          ${STATUSES.map(
            (s) => `<option value="${s}" ${lead.status === s ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
        ${lead.contatado_em ? `<span class="contacted-at mono">${formatDateTime(lead.contatado_em)}</span>` : ''}
      </td>
      <td class="col-action">
        <a
          class="btn btn-whatsapp"
          href="${escapeHtml(lead.whatsapp_url)}"
          target="_blank"
          rel="noopener"
          data-action="whatsapp"
        >Abrir WhatsApp</a>
      </td>
    `;

    const selectEl = tr.querySelector('.status-select');
    selectEl.addEventListener('change', async () => {
      const next = selectEl.value;
      selectEl.dataset.status = next;
      const updated = await patchLeadStatus(lead.id, next);
      if (updated) {
        loadLeads();
      }
    });

    const waBtn = tr.querySelector('[data-action="whatsapp"]');
    waBtn.addEventListener('click', async () => {
      if (lead.status === 'Novo') {
        const updated = await patchLeadStatus(lead.id, 'Contatado');
        if (updated) {
          loadLeads();
        }
      }
    });

    el.leadsTbody.appendChild(tr);
  }
}

// ---------- Event Listeners ----------
el.btnAddTerm.addEventListener('click', () => {
  const termo = el.newTermInput.value.trim();
  const slug = el.newTermSlug.value;
  if (!termo) return;
  state.config.termos.push({ termo, slug, ativo: true });
  el.newTermInput.value = '';
  renderTerms();
});

el.newTermInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    el.btnAddTerm.click();
  }
});

el.inputTemplate.addEventListener('input', renderTemplatePreview);

document.querySelectorAll('.chip-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const token = btn.dataset.var;
    const ta = el.inputTemplate;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
    ta.focus();
    ta.setSelectionRange(start + token.length, start + token.length);
    renderTemplatePreview();
  });
});

el.btnSaveConfig.addEventListener('click', () => {
  saveConfig();
});

el.btnStartExtract.addEventListener('click', async () => {
  const saved = await saveConfig();
  if (!saved) return;
  el.liveLog.innerHTML = '';
  updateLiveUI({ ...state.stats, status: 'running', alvo: saved.alvo_novos, novos_salvos: 0 }, true);
  const res = await fetch('/api/extract/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(saved),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Falha ao iniciar extração' }));
    appendLog({ timestamp: new Date().toISOString(), level: 'error', message: err.error });
    updateLiveUI({ status: 'error' }, false);
  }
});

el.btnStopExtract.addEventListener('click', async () => {
  await fetch('/api/extract/stop', { method: 'POST' });
});

el.btnExportFiltered.addEventListener('click', () => {
  const params = new URLSearchParams({
    q: state.filterQ,
    status: state.filterStatus,
    nicho: state.filterNicho,
  });
  window.location.href = `/api/export/csv?${params.toString()}`;
});

el.btnGitSync.addEventListener('click', async () => {
  const repoUrl = el.inputGitRepoUrl.value.trim();
  const branch = el.inputGitBranch.value.trim() || 'main';

  if (!repoUrl) {
    el.gitSyncStatus.textContent = 'Informe a URL do seu repositório privado nas configurações.';
    el.gitSyncStatus.style.color = 'var(--accent)';
    el.inputGitRepoUrl.focus();
    return;
  }

  el.btnGitSync.disabled = true;
  el.btnGitSync.textContent = 'Sincronizando...';
  el.gitSyncStatus.textContent = '';
  try {
    // Persist current repo URL/branch before syncing
    await saveConfig();
    const res = await fetch('/api/git/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoUrl, branch }),
    });
    const data = await res.json();
    el.gitSyncStatus.textContent = data.message || (res.ok ? 'Backup sincronizado ✓' : 'Erro ao sincronizar');
    el.gitSyncStatus.style.color = res.ok ? 'var(--success)' : 'var(--accent)';
  } catch {
    el.gitSyncStatus.textContent = 'Erro de conexão com o servidor.';
    el.gitSyncStatus.style.color = 'var(--accent)';
  } finally {
    el.btnGitSync.disabled = false;
    el.btnGitSync.textContent = 'Sincronizar Backup Git';
  }
});

// 150ms debounced instant search
let searchTimer = null;
el.searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.filterQ = el.searchInput.value.trim();
    state.offset = 0;
    loadLeads();
  }, 150);
});

el.nichoFilter.addEventListener('change', () => {
  state.filterNicho = el.nichoFilter.value;
  state.offset = 0;
  loadLeads();
});

el.btnPrevPage.addEventListener('click', () => {
  state.offset = Math.max(0, state.offset - PAGE_SIZE);
  loadLeads();
});

el.btnNextPage.addEventListener('click', () => {
  if (state.offset + PAGE_SIZE < state.totalFiltered) {
    state.offset += PAGE_SIZE;
    loadLeads();
  }
});

// Init
await loadConfig();
await loadLeads();
connectSSE();
