const NON_OWN_DOMAINS = [
  'instagram.com',
  'facebook.com',
  'fb.com',
  'linktr.ee',
  'wa.me',
  'api.whatsapp.com',
  'whatsapp.com',
  'bit.ly',
  'beacons.ai',
  'bio.link',
  'linkr.bio',
  'tiktok.com',
  'youtube.com',
  'youtu.be',
  't.me',
  'm.me',
  'negocio.site',
  'business.site',
  'sites.google.com',
  'google.com',
  'goo.gl',
  'maps.app.goo.gl',
];

export const DEMO_BASE_URL = (process.env.DEMO_BASE_URL || 'https://seu-portfolio.exemplo.com').replace(/\/+$/, '');
export const VALID_SLUGS = ['oficina', 'ar-condicionado', 'clinica', 'petshop', 'advocacia', 'psicopedagoga'];
export const VALID_STATUSES = ['Novo', 'Contatado', 'Follow-up', 'Respondeu', 'Fechado', 'Descartado'];

export const DEFAULT_CONFIG = {
  localizacao: 'São Paulo, SP',
  termos: [
    { termo: 'ar condicionado', slug: 'ar-condicionado', ativo: true },
    { termo: 'oficina mecanica', slug: 'oficina', ativo: true },
    { termo: 'clinica estetica', slug: 'clinica', ativo: true },
    { termo: 'pet shop', slug: 'petshop', ativo: true },
    { termo: 'escritorio advocacia', slug: 'advocacia', ativo: false },
    { termo: 'psicopedagoga', slug: 'psicopedagoga', ativo: false },
  ],
  alvo_novos: 30,
  min_avaliacoes: 20,
  max_avaliacoes: 0,
  apenas_sem_site: true,
  git_sync_repo_url: '',
  git_sync_branch: 'main',
  git_sync_auto: false,
  template_whatsapp:
    `Olá, tudo bem? Vi a {nome} no Google Maps e notei que vocês têm ótimas avaliações, mas ainda não têm um site próprio profissional. Montei uma demonstração exclusiva de como ficaria a página de vocês: ${DEMO_BASE_URL}/demo/{slug}?empresa={nome_limpo} — posso te mostrar como funciona?`,
};

export function cleanBusinessName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    // Remove emojis & pictographs while preserving Latin accented characters
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}]/gu, '')
    // Remove control characters
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    // Collapse multiple spaces
    .replace(/\s+/g, ' ')
    // Trim leading/trailing decorative separators
    .replace(/^[\s\-|•·—–:]+|[\s\-|•·—–:]+$/g, '')
    .trim();
}

export function parseBrazilianMobile(raw) {
  if (!raw || typeof raw !== 'string') {
    return { valid: false, clean: '', formatted: '' };
  }

  let digits = raw.replace(/\D/g, '');

  // Strip country code 55 when present (e.g., 5567999999999)
  if (digits.startsWith('55') && (digits.length === 13 || digits.length === 12)) {
    digits = digits.slice(2);
  }

  // Strip leading trunk 0 (e.g., 067999999999)
  if (digits.startsWith('0') && digits.length === 12) {
    digits = digits.slice(1);
  }

  // Must be exactly 11 digits: DDD (11-99) + 9 + 8 digits
  if (!/^[1-9][1-9]9\d{8}$/.test(digits)) {
    return { valid: false, clean: digits, formatted: '' };
  }

  // Reject all-identical subscriber digits like 99999999
  if (/^(\d)\1{7}$/.test(digits.slice(3))) {
    return { valid: false, clean: digits, formatted: '' };
  }

  const ddd = digits.slice(0, 2);
  const part1 = digits.slice(2, 7);
  const part2 = digits.slice(7, 11);

  return {
    valid: true,
    clean: digits,
    formatted: `(${ddd}) ${part1}-${part2}`,
  };
}

export function isOwnWebsite(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  try {
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');

    if (!host || !host.includes('.')) return false;

    for (const domain of NON_OWN_DOMAINS) {
      if (host === domain || host.endsWith(`.${domain}`)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function extractPlaceId(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { placeId: '', canonicalUrl: '' };
  }

  const cleanUrl = rawUrl.split('&authuser=')[0].split('?authuser=')[0].trim();

  // Prefer stable Google Maps Place hex CID (!1s0x...:0x...) or ChIJ ID
  const hexMatch = cleanUrl.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i);
  if (hexMatch) {
    return { placeId: hexMatch[1].toLowerCase(), canonicalUrl: cleanUrl };
  }

  const chijMatch = cleanUrl.match(/!1s(ChIJ[A-Za-z0-9_-]+)/);
  if (chijMatch) {
    return { placeId: chijMatch[1], canonicalUrl: cleanUrl };
  }

  const placeSlugMatch = cleanUrl.match(/\/maps\/place\/([^/?]+)/);
  if (placeSlugMatch) {
    return {
      placeId: `slug:${decodeURIComponent(placeSlugMatch[1]).toLowerCase()}`,
      canonicalUrl: cleanUrl,
    };
  }

  return { placeId: cleanUrl.toLowerCase(), canonicalUrl: cleanUrl };
}

export function extractNeighborhood(address, cityHint = '') {
  if (!address || typeof address !== 'string') return '';
  // Typical BR Google Maps format: "R. Exemplo, 123 - Centro, São Paulo - SP, 01001-000"
  const cleaned = address.replace(/^Endereço:\s*/i, '').trim();
  const dashMatch = cleaned.match(/\s[-–—]\s([^,]+),/);
  if (dashMatch && dashMatch[1]) {
    const candidate = dashMatch[1].trim();
    if (candidate.length >= 2 && candidate.length <= 60 && !/^[A-Z]{2}$/.test(candidate)) {
      return candidate;
    }
  }
  const parts = cleaned.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    const maybeBairro = parts[1].replace(/^\d+\s*[-–—]?\s*/, '').trim();
    if (maybeBairro && maybeBairro.toLowerCase() !== cityHint.toLowerCase()) {
      return maybeBairro;
    }
  }
  return '';
}

export function buildDemoUrl(slug, nomeLimpo) {
  const safeSlug = VALID_SLUGS.includes(slug) ? slug : 'oficina';
  return `${DEMO_BASE_URL}/demo/${encodeURIComponent(safeSlug)}?empresa=${encodeURIComponent(nomeLimpo)}`;
}

export function buildWhatsappUrl(telefoneLimpo, { nome, nome_limpo, slug }, template) {
  const tpl = (template && template.trim()) || DEFAULT_CONFIG.template_whatsapp;
  const safeSlug = VALID_SLUGS.includes(slug) ? slug : 'oficina';
  const encodedNomeLimpo = encodeURIComponent(nome_limpo || cleanBusinessName(nome));

  const message = tpl
    .replace(/\{nome\}/g, nome || nome_limpo || '')
    .replace(/\{slug\}/g, encodeURIComponent(safeSlug))
    .replace(/\{nome_limpo\}/g, encodedNomeLimpo);

  return `https://wa.me/55${telefoneLimpo}?text=${encodeURIComponent(message)}`;
}

export function csvEscape(value) {
  const str = value == null ? '' : String(value);
  const sanitized = str.replace(/\r?\n/g, ' ');
  if (sanitized.includes(';') || sanitized.includes('"') || sanitized.includes(',')) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

export function leadsToCsv(leads) {
  const headers = [
    'Nome',
    'Nome Limpo',
    'Telefone',
    'Telefone Limpo',
    'Nota',
    'Avaliacoes',
    'Bairro',
    'Endereco',
    'Nicho',
    'Slug',
    'Status',
    'Demo URL',
    'WhatsApp URL',
    'Website',
    'Place ID',
    'Criado Em',
    'Contatado Em',
  ];

  const lines = [headers.join(';')];
  for (const lead of leads) {
    lines.push(
      [
        lead.nome,
        lead.nome_limpo,
        lead.telefone,
        lead.telefone_limpo,
        lead.avaliacao ?? '',
        lead.total_avaliacoes ?? 0,
        lead.bairro ?? '',
        lead.endereco ?? '',
        lead.nicho,
        lead.slug,
        lead.status,
        lead.demo_url,
        lead.whatsapp_url,
        lead.website ?? '',
        lead.place_id,
        lead.criado_em,
        lead.contatado_em ?? '',
      ]
        .map(csvEscape)
        .join(';')
    );
  }

  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function inferSlugForTerm(termo) {
  const t = (termo || '').toLowerCase();
  if (/ar\s*condicionado|climatiza|refriger|split|inverter/.test(t)) return 'ar-condicionado';
  if (/pet|vet|banho|tosa|cachorro|gato|animal/.test(t)) return 'petshop';
  if (/clinic|estetic|odonto|dentist|dermato|fisio|saude|pilates|salao|beleza|barbearia/.test(t)) return 'clinica';
  if (/advog|advocac|juridic|direito|escritorio|contab/.test(t)) return 'advocacia';
  if (/psicoped|psicolog|terap|fono|neuro/.test(t)) return 'psicopedagoga';
  return 'oficina';
}
