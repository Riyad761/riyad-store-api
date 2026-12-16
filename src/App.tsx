import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/* ================= Types ================= */

type Tab = 'home' | 'commands' | 'developer' | 'support';

interface StoreItem {
  id: number;
  name: string;
  version?: string;
  author?: string;
  category?: string;
  description?: string;
  rawCode?: string;
  downloads?: number;
  views?: number;
  likes?: number;
  createdAt?: string;
  updatedAt?: string;
}

interface Category {
  name: string;
  count?: number;
}

interface Stats {
  total?: number;
  installs?: number;
  views?: number;
  authors?: number;
}

interface Leader {
  author: string;
  commands?: number;
  installs?: number;
}

interface ScanCheck {
  label: string;
  ok: boolean;
  detail: string;
  penalty: number;
}

interface ScanResult {
  score: number;
  grade: string;
  lines: number;
  sizeKb: number;
  checks: ScanCheck[];
}

/* ================= Helpers ================= */

const padId = (id: number | string) => String(id).padStart(2, '0');
const installSnippet = (id: number | string) => `/rs install ${padId(id)}`;

function fmt(n?: number): string {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(v);
}

async function api<T = any>(path: string, init?: RequestInit): Promise<{ data: T; meta?: any; message?: string }> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* non-JSON response */
  }
  if (!res.ok || (json && json.success === false)) {
    throw new Error(json?.message || `Request failed (${res.status})`);
  }
  return { data: (json?.data ?? json) as T, meta: json?.meta, message: json?.message };
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

/* ================= Security scan (client-side) ================= */

function scanCode(code: string): ScanResult {
  const src = code || '';
  const lines = src ? src.split('\n').length : 0;
  const sizeKb = Math.round((new Blob([src]).size / 1024) * 10) / 10;
  const checks: ScanCheck[] = [];

  const hasEval = /\beval\s*\(/.test(src) || /new\s+Function\s*\(/.test(src);
  checks.push({
    label: 'Dynamic code execution',
    ok: !hasEval,
    penalty: hasEval ? 25 : 0,
    detail: hasEval
      ? 'Uses eval() or the Function constructor — code can be executed at runtime from strings.'
      : 'No eval() or Function constructor found.',
  });

  const hasExec =
    /child_process/.test(src) || /\b(exec|execSync|execFile|spawn|spawnSync|fork)\s*\(/.test(src);
  checks.push({
    label: 'Shell / process execution',
    ok: !hasExec,
    penalty: hasExec ? 25 : 0,
    detail: hasExec
      ? 'Runs shell commands via child_process (exec/spawn) — full system access risk.'
      : 'No child_process or shell execution found.',
  });

  const hasDelete =
    /\b(unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync)\s*\(/.test(src) || /fs\.(promises\.)?(unlink|rm|rmdir)/.test(src);
  checks.push({
    label: 'File deletion',
    ok: !hasDelete,
    penalty: hasDelete ? 20 : 0,
    detail: hasDelete
      ? 'Deletes files from disk (unlink/rm/rmdir). Make sure it only removes its own cache.'
      : 'No file-deletion calls found.',
  });

  const hasExit = /process\.exit\s*\(/.test(src) || /process\.kill\s*\(/.test(src);
  checks.push({
    label: 'Process termination',
    ok: !hasExit,
    penalty: hasExit ? 15 : 0,
    detail: hasExit
      ? 'Calls process.exit()/kill() — can shut down or crash the whole bot.'
      : 'No process.exit() or process.kill() found.',
  });

  const longLines = src.split('\n').filter((l) => l.length > 500).length;
  const hexEscapes = (src.match(/\\x[0-9a-fA-F]{2}/g) || []).length;
  const obfuscatedNames = /_0x[0-9a-fA-F]{4,}/.test(src);
  const bigBase64 = /['"`][A-Za-z0-9+/=]{300,}['"`]/.test(src);
  const obfuscationHits = [longLines > 2, hexEscapes > 20, obfuscatedNames, bigBase64].filter(Boolean).length;
  const obfuscated = obfuscationHits > 0;
  checks.push({
    label: 'Obfuscation check',
    ok: !obfuscated,
    penalty: obfuscated ? Math.min(20, 8 + obfuscationHits * 6) : 0,
    detail: obfuscated
      ? `Code looks obfuscated (${[
          longLines > 2 ? 'very long lines' : '',
          hexEscapes > 20 ? 'many hex escapes' : '',
          obfuscatedNames ? '_0x-style names' : '',
          bigBase64 ? 'large base64 blob' : '',
        ]
          .filter(Boolean)
          .join(', ')}) — hard to audit what it really does.`
      : 'Code is readable — no obfuscation patterns detected.',
  });

  const hasNetwork =
    /\b(axios|fetch|https?\.get|https?\.request|request|got|node-fetch)\b/.test(src) || /https?:\/\//.test(src);
  checks.push({
    label: 'Network calls',
    ok: !hasNetwork,
    penalty: hasNetwork ? 5 : 0,
    detail: hasNetwork
      ? 'Makes network requests (API calls / downloads). Normal for many commands — check the URLs in the source.'
      : 'No network calls found — runs fully offline.',
  });

  const hasFs = /require\(\s*['"](?:node:)?fs['"]\s*\)/.test(src) || /from\s+['"](?:node:)?fs['"]/.test(src);
  checks.push({
    label: 'Filesystem access',
    ok: !hasFs,
    penalty: hasFs ? 5 : 0,
    detail: hasFs
      ? 'Reads/writes local files via fs. Common for cache — verify the paths it touches.'
      : 'No direct filesystem access found.',
  });

  const hasEnv = /process\.env/.test(src);
  checks.push({
    label: 'Environment / secrets access',
    ok: !hasEnv,
    penalty: hasEnv ? 10 : 0,
    detail: hasEnv
      ? 'Reads process.env — could access bot tokens or API keys stored in environment variables.'
      : 'Does not read environment variables.',
  });

  const score = Math.max(0, 100 - checks.reduce((sum, c) => sum + c.penalty, 0));
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F';
  return { score, grade, lines, sizeKb, checks };
}

function gradeVerdict(grade: string): string {
  switch (grade) {
    case 'A':
      return 'Looks clean. No risky patterns found in this scan.';
    case 'B':
      return 'Mostly safe, with a few things worth a quick look.';
    case 'C':
      return 'Use with caution — review the flagged items first.';
    case 'D':
      return 'Risky patterns found. Read the source before installing.';
    default:
      return 'High risk. Do not install unless you fully trust the author.';
  }
}

/* ================= Icons (inline SVG) ================= */

const I = {
  search: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  ),
  home: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3 10.5 9-7.5 9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
    </svg>
  ),
  grid: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </svg>
  ),
  code: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <path d="m8 8-4.5 4L8 16" />
      <path d="m16 8 4.5 4L16 16" />
    </svg>
  ),
  help: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.3A2.6 2.6 0 0 1 12 7.5c1.4 0 2.5 1 2.5 2.3 0 1.7-2.5 2-2.5 3.7" />
      <circle cx="12" cy="17" r=".6" fill="currentColor" />
    </svg>
  ),
  arrow: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  ),
  arrowUpRight: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 17 17 7M8 7h9v9" />
    </svg>
  ),
  heart: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20.5S3.5 15.4 3.5 9.6A4.6 4.6 0 0 1 12 6.7a4.6 4.6 0 0 1 8.5 2.9c0 5.8-8.5 10.9-8.5 10.9Z" />
    </svg>
  ),
  download: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 4v11m0 0 4.5-4.5M12 15 7.5 10.5" />
      <path d="M4.5 19.5h15" />
    </svg>
  ),
  eye: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ),
  copy: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="11" height="11" rx="2.5" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  ),
  check: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="m4.5 12.5 5 5 10-11" />
    </svg>
  ),
  x: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  ),
  alert: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round">
      <path d="M12 5v9" />
      <circle cx="12" cy="17.5" r=".7" fill="currentColor" />
    </svg>
  ),
  shield: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3 5 5.5v5c0 4.6 3 8.4 7 10 4-1.6 7-5.4 7-10v-5L12 3Z" />
      <path d="m9 11.8 2.2 2.2L15.5 9.7" />
    </svg>
  ),
  terminal: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4.5" width="18" height="15" rx="3" />
      <path d="m7.5 9.5 3 2.5-3 2.5M13 15h4" />
    </svg>
  ),
  zap: (
    <svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M13 2.5 4.5 13.5H11L9.8 21.5 18.5 10H12L13 2.5Z" />
    </svg>
  ),
  trophy: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 4h10v5a5 5 0 0 1-10 0V4Z" />
      <path d="M7 5H4a3 3 0 0 0 3.2 5M17 5h3a3 3 0 0 1-3.2 5" />
      <path d="M12 14v3m-3.5 3.5h7M12 17l-1.8 3.5h3.6L12 17Z" />
    </svg>
  ),
  upload: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5" />
      <path d="M4.5 19.5h15" />
    </svg>
  ),
};

/* ================= Small components ================= */

function CommandCard({ item, onOpen }: { key?: React.Key; item: StoreItem; onOpen: (item: StoreItem) => void }) {
  return (
    <button type="button" className="rs-card" onClick={() => onOpen(item)}>
      <div className="rs-card-top">
        <span className="rs-avatar">{(item.name || '?').charAt(0)}</span>
        <span className="rs-card-id">#{padId(item.id)}</span>
      </div>
      <h4>{item.name}</h4>
      <p className="rs-card-desc">{item.description || 'No description provided.'}</p>
      <div className="rs-card-meta">
        <div className="rs-card-meta-text">
          <span className="who">
            by <b>{item.author || 'Unknown'}</b>
          </span>
          <span>
            v{item.version || '1.0.0'} · {fmt(item.downloads)} installs
          </span>
        </div>
        <span className="rs-arrow-btn">{I.arrowUpRight}</span>
      </div>
    </button>
  );
}

function EmptyState({
  title,
  text,
  actionLabel,
  onAction,
}: {
  title: string;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="rs-empty">
      <div className="rs-empty-icon">{I.grid}</div>
      <h4>{title}</h4>
      <p>{text}</p>
      {actionLabel && onAction && (
        <button type="button" className="rs-btn-black" onClick={onAction}>
          {I.upload} {actionLabel}
        </button>
      )}
    </div>
  );
}

function CategoryChips({
  categories,
  selected,
  onSelect,
  total,
}: {
  categories: Category[];
  selected: string;
  onSelect: (c: string) => void;
  total?: number;
}) {
  return (
    <div className="rs-chips">
      <button type="button" className={`rs-chip${selected === '' ? ' active' : ''}`} onClick={() => onSelect('')}>
        All{typeof total === 'number' && <small>{total}</small>}
      </button>
      {categories.map((c) => (
        <button
          key={c.name}
          type="button"
          className={`rs-chip${selected === c.name ? ' active' : ''}`}
          onClick={() => onSelect(c.name)}
        >
          {c.name}
          {typeof c.count === 'number' && <small>{c.count}</small>}
        </button>
      ))}
    </div>
  );
}

/* ================= App ================= */

export default function App() {
  const [tab, setTab] = useState<Tab>('home');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  const copyAndToast = useCallback(
    async (text: string, label = 'Copied to clipboard') => {
      const ok = await copyText(text);
      showToast(ok ? label : 'Copy failed — select and copy manually');
    },
    [showToast],
  );

  /* ---- shared data ---- */
  const [categories, setCategories] = useState<Category[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);

  const loadCategories = useCallback(async () => {
    try {
      const { data } = await api<any[]>('/api/store/categories');
      const list = (Array.isArray(data) ? data : []).map((c: any) =>
        typeof c === 'string' ? { name: c } : { name: c.name, count: c.count },
      );
      setCategories(list.filter((c) => c.name));
    } catch {
      /* categories are optional decoration */
    }
  }, []);

  const loadStats = useCallback(async () => {
    try {
      const { data } = await api<Stats>('/api/store/stats');
      setStats(data || null);
    } catch {
      /* stats are optional */
    }
  }, []);

  useEffect(() => {
    loadCategories();
    loadStats();
  }, [loadCategories, loadStats]);

  /* ---- home: popular ---- */
  const [homeCat, setHomeCat] = useState('');
  const [popular, setPopular] = useState<StoreItem[]>([]);
  const [popularLoading, setPopularLoading] = useState(true);
  const [popularError, setPopularError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPopularLoading(true);
    setPopularError(null);
    const q = new URLSearchParams({ page: '1', limit: '8', sort: 'popular' });
    if (homeCat) q.set('category', homeCat);
    api<StoreItem[]>(`/api/store/list?${q.toString()}`)
      .then(({ data }) => {
        if (!cancelled) setPopular(Array.isArray(data) ? data : []);
      })
      .catch((e) => {
        if (!cancelled) {
          setPopular([]);
          setPopularError(e instanceof Error ? e.message : 'Could not load commands');
        }
      })
      .finally(() => {
        if (!cancelled) setPopularLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [homeCat]);

  /* ---- commands tab ---- */
  const [query, setQuery] = useState('');
  const [cmdCat, setCmdCat] = useState('');
  const [items, setItems] = useState<StoreItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const PAGE_SIZE = 12;

  const loadCommands = useCallback(
    async (pageNum: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setListLoading(true);
      setListError(null);
      try {
        if (query.trim()) {
          const q = new URLSearchParams({ q: query.trim() });
          if (cmdCat) q.set('category', cmdCat);
          const { data } = await api<StoreItem[]>(`/api/store/search?${q.toString()}`);
          const list = Array.isArray(data) ? data : [];
          setItems(list);
          setTotal(list.length);
          setTotalPages(1);
          setPage(1);
        } else {
          const q = new URLSearchParams({
            page: String(pageNum),
            limit: String(PAGE_SIZE),
            sort: 'popular',
          });
          if (cmdCat) q.set('category', cmdCat);
          const { data, meta } = await api<StoreItem[]>(`/api/store/list?${q.toString()}`);
          const list = Array.isArray(data) ? data : [];
          setItems((prev) => (append ? [...prev, ...list] : list));
          setPage(pageNum);
          setTotalPages(meta?.totalPages ?? 1);
          setTotal(typeof meta?.total === 'number' ? meta.total : list.length);
        }
      } catch (e) {
        if (!append) setItems([]);
        setListError(e instanceof Error ? e.message : 'Could not load commands');
      } finally {
        setListLoading(false);
        setLoadingMore(false);
      }
    },
    [query, cmdCat],
  );

  useEffect(() => {
    if (tab !== 'commands') return;
    const t = window.setTimeout(() => loadCommands(1, false), query.trim() ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [tab, loadCommands, query]);

  const goSearch = () => {
    setTab('commands');
    window.setTimeout(() => searchInputRef.current?.focus(), 60);
  };

  /* ---- detail sheet ---- */
  const [detail, setDetail] = useState<StoreItem | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'analysis' | 'source'>('analysis');
  const [liked, setLiked] = useState<Set<number>>(new Set());

  const openDetail = useCallback(async (item: StoreItem) => {
    setDetail(item);
    setDetailTab('analysis');
    setDetailError(null);
    setDetailLoading(true);
    try {
      const { data } = await api<StoreItem>(`/api/store/info/${item.id}`);
      if (data) setDetail({ ...item, ...data });
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : 'Could not load command details');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const closeDetail = useCallback(() => setDetail(null), []);

  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeDetail();
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [detail, closeDetail]);

  const bumpLocal = useCallback((id: number, patch: Partial<StoreItem>) => {
    const apply = (list: StoreItem[]) =>
      list.map((it) => (it.id === id ? { ...it, ...patch } : it));
    setPopular(apply);
    setItems(apply);
    setDetail((prev) => (prev && prev.id === id ? { ...prev, ...patch } : prev));
  }, []);

  const handleLike = useCallback(
    async (item: StoreItem) => {
      if (liked.has(item.id)) return;
      setLiked((prev) => new Set(prev).add(item.id));
      bumpLocal(item.id, { likes: (item.likes || 0) + 1 });
      try {
        await api(`/api/store/like/${item.id}`, { method: 'POST' });
      } catch {
        /* keep optimistic like; server may rate-limit */
      }
    },
    [liked, bumpLocal],
  );

  const handleDownload = useCallback(
    async (item: StoreItem) => {
      let code = item.rawCode;
      if (!code) {
        try {
          const { data } = await api<StoreItem>(`/api/store/info/${item.id}`);
          code = data?.rawCode;
        } catch {
          /* handled below */
        }
      }
      if (!code) {
        showToast('Source code is not available for this command');
        return;
      }
      const blob = new Blob([code], { type: 'text/javascript' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${item.name || 'command'}.js`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      bumpLocal(item.id, { downloads: (item.downloads || 0) + 1 });
      showToast(`Downloading ${item.name}.js`);
      api(`/api/store/install/${item.id}`, { method: 'POST' }).catch(() => {});
    },
    [bumpLocal, showToast],
  );

  const detailScan = useMemo(
    () => (detail?.rawCode ? scanCode(detail.rawCode) : null),
    [detail?.rawCode],
  );

  /* ---- developer: leaderboard + upload ---- */
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [leadersLoading, setLeadersLoading] = useState(false);
  const [leadersError, setLeadersError] = useState<string | null>(null);

  useEffect(() => {
    if (tab !== 'developer') return;
    let cancelled = false;
    setLeadersLoading(true);
    setLeadersError(null);
    api<Leader[]>('/api/store/leaderboard')
      .then(({ data }) => {
        if (!cancelled) setLeaders(Array.isArray(data) ? data : []);
      })
      .catch((e) => {
        if (!cancelled) setLeadersError(e instanceof Error ? e.message : 'Could not load leaderboard');
      })
      .finally(() => {
        if (!cancelled) setLeadersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab]);

  const [upCode, setUpCode] = useState('');
  const [upAuthor, setUpAuthor] = useState('');
  const [upCategory, setUpCategory] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishResult, setPublishResult] = useState<StoreItem | null>(null);

  const uploadScan = useMemo(() => (upCode.trim() ? scanCode(upCode) : null), [upCode]);

  const handlePublish = async () => {
    if (!upCode.trim() || publishing) return;
    setPublishing(true);
    setPublishError(null);
    setPublishResult(null);
    try {
      const { data } = await api<StoreItem>('/api/store/upload', {
        method: 'POST',
        body: JSON.stringify({
          rawCode: upCode,
          author: upAuthor.trim() || undefined,
          category: upCategory.trim() || undefined,
        }),
      });
      setPublishResult(data || ({} as StoreItem));
      showToast('Command published');
      loadCategories();
      loadStats();
    } catch (e) {
      setPublishError(e instanceof Error ? e.message : 'Publish failed. Please try again.');
    } finally {
      setPublishing(false);
    }
  };

  /* ================= Render ================= */

  return (
    <div className="rs-shell">
      {/* Header */}
      <header className="rs-header">
        <div className="rs-header-row">
          <div className="rs-logo">
            <span className="rs-logo-mark">R</span>
            <div>
              <h1>RiyadStore</h1>
              <p>Command Platform</p>
            </div>
          </div>
          <button type="button" className="rs-icon-btn" onClick={goSearch} aria-label="Search commands">
            {I.search}
          </button>
        </div>
      </header>

      {/* ============ HOME ============ */}
      {tab === 'home' && (
        <main>
          <section className="rs-hero">
            <span className="rs-hero-badge">
              <i /> RIYAD BOT Store
            </span>
            <h2>Explore Powerful Commands</h2>
            <p>
              Browse community commands for RIYAD BOT, check the safety scan, and install in one
              tap with a single bot command.
            </p>
            <div className="rs-hero-actions">
              <button type="button" className="rs-pill-white" onClick={() => setTab('commands')}>
                Browse Commands {I.arrow}
              </button>
              <button type="button" className="rs-pill-ghost" onClick={() => setTab('developer')}>
                Publish Yours
              </button>
            </div>
            <div className="rs-hero-stats">
              <div>
                <b>{fmt(stats?.total)}</b>
                <span>Commands</span>
              </div>
              <div>
                <b>{fmt(stats?.installs)}</b>
                <span>Installs</span>
              </div>
              <div>
                <b>{fmt(stats?.views)}</b>
                <span>Views</span>
              </div>
              <div>
                <b>{fmt(stats?.authors)}</b>
                <span>Authors</span>
              </div>
            </div>
          </section>

          <section className="rs-section">
            <div className="rs-section-head">
              <div>
                <h3>Categories</h3>
                <p>Find commands by type</p>
              </div>
            </div>
            <CategoryChips
              categories={categories}
              selected={homeCat}
              onSelect={setHomeCat}
              total={stats?.total}
            />
          </section>

          <section className="rs-section" style={{ marginTop: 8 }}>
            <div className="rs-section-head">
              <div>
                <h3>Popular Commands</h3>
                <p>Most installed by the community</p>
              </div>
              <button type="button" className="rs-see-all" onClick={() => setTab('commands')}>
                See all {I.arrow}
              </button>
            </div>

            {popularLoading ? (
              <div className="rs-grid">
                {[0, 1, 2, 3].map((n) => (
                  <div key={n} className="rs-skeleton" />
                ))}
              </div>
            ) : popular.length === 0 ? (
              <EmptyState
                title={homeCat ? `No ${homeCat} commands yet` : 'No commands yet — be the first to publish'}
                text={
                  popularError
                    ? 'The store could not be reached right now. Publish the first command and it will appear here.'
                    : 'The store is empty right now. Publish your command and it will show up here for everyone to install.'
                }
                actionLabel="Publish a Command"
                onAction={() => setTab('developer')}
              />
            ) : (
              <div className="rs-grid cols-4">
                {popular.map((item) => (
                  <CommandCard key={item.id} item={item} onOpen={openDetail} />
                ))}
              </div>
            )}
          </section>

          <section className="rs-free">
            <div>
              <h3>100% Free</h3>
              <p>
                Every command on RiyadStore is free to install. No premium, no locked files —
                just copy the install command into your bot.
              </p>
            </div>
            <button type="button" className="rs-pill-white" onClick={() => setTab('commands')}>
              Start Exploring {I.arrow}
            </button>
          </section>
        </main>
      )}

      {/* ============ COMMANDS ============ */}
      {tab === 'commands' && (
        <main>
          <div className="rs-page-title">
            <h2>Commands</h2>
            <p>Search the store and install any command straight into RIYAD BOT.</p>
          </div>

          <div className="rs-search">
            {I.search}
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Search commands, authors…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button type="button" className="rs-search-clear" onClick={() => setQuery('')} aria-label="Clear search">
                {I.x}
              </button>
            )}
          </div>

          <div style={{ marginTop: 14 }}>
            <CategoryChips categories={categories} selected={cmdCat} onSelect={setCmdCat} total={stats?.total} />
          </div>

          {total !== null && !listLoading && (
            <p className="rs-result-count">
              {total} {total === 1 ? 'command' : 'commands'}
              {query.trim() ? ` matching “${query.trim()}”` : ''}
              {cmdCat ? ` in ${cmdCat}` : ''}
            </p>
          )}

          {listLoading ? (
            <div className="rs-grid">
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <div key={n} className="rs-skeleton" />
              ))}
            </div>
          ) : items.length === 0 ? (
            query.trim() || cmdCat ? (
              <EmptyState
                title="No commands found"
                text="Nothing matches your search. Try a different keyword or category — or publish this command yourself."
                actionLabel="Publish a Command"
                onAction={() => setTab('developer')}
              />
            ) : (
              <EmptyState
                title="No commands yet — be the first to publish"
                text={
                  listError
                    ? 'The store could not be reached right now. Publish the first command and it will appear here.'
                    : 'The store is empty right now. Publish your command and it will show up here for everyone to install.'
                }
                actionLabel="Publish a Command"
                onAction={() => setTab('developer')}
              />
            )
          ) : (
            <>
              <div className="rs-grid cols-4">
                {items.map((item) => (
                  <CommandCard key={item.id} item={item} onOpen={openDetail} />
                ))}
              </div>
              {!query.trim() && page < totalPages && (
                <div className="rs-load-more">
                  <button
                    type="button"
                    className="rs-btn-outline"
                    disabled={loadingMore}
                    onClick={() => loadCommands(page + 1, true)}
                  >
                    {loadingMore ? <span className="rs-spinner" /> : null}
                    {loadingMore ? 'Loading…' : 'Load More'}
                  </button>
                </div>
              )}
            </>
          )}
        </main>
      )}

      {/* ============ DEVELOPER ============ */}
      {tab === 'developer' && (
        <main>
          <div className="rs-page-title">
            <h2>Developer</h2>
            <p>Publish your command to the store and see who is leading the community.</p>
          </div>

          <div className="rs-two-col">
            <section className="rs-panel">
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <span style={{ display: 'inline-grid', placeItems: 'center', width: 22, height: 22 }}>{I.trophy}</span>
                Top Authors
              </h3>
              <p>Ranked by total installs across their commands.</p>
              <div style={{ marginTop: 12 }}>
                {leadersLoading ? (
                  <p style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--muted)', fontSize: 14 }}>
                    <span className="rs-spinner" /> Loading leaderboard…
                  </p>
                ) : leaders.length === 0 ? (
                  <p style={{ color: 'var(--muted)', fontSize: 13.5, lineHeight: 1.65, margin: 0 }}>
                    {leadersError
                      ? 'Leaderboard is unavailable right now.'
                      : 'No authors yet — publish the first command and take the #1 spot.'}
                  </p>
                ) : (
                  leaders.map((leader, idx) => (
                    <div className="rs-rank-row" key={`${leader.author}-${idx}`}>
                      <span className="rs-rank-num">{idx + 1}</span>
                      <span className="rs-avatar">{(leader.author || '?').charAt(0)}</span>
                      <div className="rs-rank-who">
                        <b>{leader.author}</b>
                        <span>
                          {fmt(leader.commands)} {leader.commands === 1 ? 'command' : 'commands'}
                        </span>
                      </div>
                      <div className="rs-rank-installs">
                        <b>{fmt(leader.installs)}</b>
                        <span>installs</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="rs-panel">
              <h3>Publish a Command</h3>
              <p>
                Paste your command file code below. Name, version and description are read from
                the file's config automatically.
              </p>

              <label className="rs-field">
                <span>
                  Command code <small>(.js)</small>
                </span>
                <textarea
                  className="rs-textarea"
                  placeholder={'module.exports = {\n  config: {\n    name: "mycommand",\n    version: "1.0.0",\n    author: "Your Name",\n    category: "tools",\n    shortDescription: "What it does"\n  },\n  onStart: async ({ message }) => {\n    message.reply("Hello!");\n  }\n};'}
                  value={upCode}
                  onChange={(e) => {
                    setUpCode(e.target.value);
                    setPublishError(null);
                    setPublishResult(null);
                  }}
                  spellCheck={false}
                />
              </label>

              <div className="rs-form-grid">
                <label className="rs-field">
                  <span>
                    Author <small>(optional)</small>
                  </span>
                  <input
                    className="rs-input"
                    type="text"
                    placeholder="Your name"
                    value={upAuthor}
                    onChange={(e) => setUpAuthor(e.target.value)}
                  />
                </label>
                <label className="rs-field">
                  <span>
                    Category <small>(optional)</small>
                  </span>
                  <input
                    className="rs-input"
                    type="text"
                    placeholder="tools, ai, media…"
                    value={upCategory}
                    onChange={(e) => setUpCategory(e.target.value)}
                    list="rs-category-list"
                  />
                  <datalist id="rs-category-list">
                    {categories.map((c) => (
                      <option key={c.name} value={c.name} />
                    ))}
                  </datalist>
                </label>
              </div>

              {uploadScan && (
                <div className="rs-scan-summary">
                  <div className="rs-scan-summary-head">
                    <b>
                      {I.shield} Live safety scan
                    </b>
                    <span className="rs-grade-badge">
                      Grade {uploadScan.grade} · {uploadScan.score}/100
                    </span>
                  </div>
                  <ul>
                    {uploadScan.checks
                      .filter((c) => !c.ok)
                      .slice(0, 4)
                      .map((c) => (
                        <li key={c.label}>
                          {I.alert}
                          <span>
                            <b style={{ color: 'var(--ink)' }}>{c.label}:</b> {c.detail}
                          </span>
                        </li>
                      ))}
                    {uploadScan.checks.every((c) => c.ok) && (
                      <li>
                        {I.check}
                        <span>All checks passed — this code looks clean.</span>
                      </li>
                    )}
                  </ul>
                  <p className="rs-scan-facts">
                    {uploadScan.lines} lines · {uploadScan.sizeKb} KB
                  </p>
                </div>
              )}

              {publishError && (
                <div className="rs-alert error">
                  <b>Publish failed</b>
                  {publishError}
                </div>
              )}

              {publishResult && (
                <div className="rs-alert success">
                  <b>Published successfully{publishResult.name ? `: ${publishResult.name}` : ''}</b>
                  {publishResult.id != null ? (
                    <>
                      Your command is live as #{padId(publishResult.id)}. Anyone can install it
                      with:
                      <div className="rs-install-code">
                        <code>{installSnippet(publishResult.id)}</code>
                        <button
                          type="button"
                          className="rs-copy-btn"
                          onClick={() => copyAndToast(installSnippet(publishResult.id), 'Install command copied')}
                        >
                          {I.copy} Copy
                        </button>
                      </div>
                    </>
                  ) : (
                    'Your command is now live in the store.'
                  )}
                </div>
              )}

              <button
                type="button"
                className="rs-btn-black"
                style={{ width: '100%', marginTop: 20 }}
                disabled={!upCode.trim() || publishing}
                onClick={handlePublish}
              >
                {publishing ? <span className="rs-spinner white" /> : I.upload}
                {publishing ? 'Publishing…' : 'Publish Command'}
              </button>
              <p style={{ textAlign: 'center', marginTop: 12 }}>
                Or upload from your bot with <b style={{ color: 'var(--ink)' }}>/rs upload &lt;file&gt;</b>
              </p>
            </section>
          </div>
        </main>
      )}

      {/* ============ SUPPORT ============ */}
      {tab === 'support' && (
        <main>
          <div className="rs-page-title">
            <h2>Support</h2>
            <p>Bot commands, API reference and everything you need to use RiyadStore.</p>
          </div>

          <section className="rs-panel" style={{ marginTop: 20 }}>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <span style={{ display: 'inline-grid', placeItems: 'center', width: 22, height: 22 }}>{I.terminal}</span>
              Bot Commands (CLI)
            </h3>
            <p>Use these inside RIYAD BOT to browse and install commands without leaving Messenger.</p>
            <div style={{ marginTop: 8 }}>
              {[
                { cmd: '/rs', desc: 'Open the RiyadStore menu in your bot.' },
                { cmd: '/rs list', desc: 'List commands available in the store.' },
                { cmd: '/rs search <q>', desc: 'Search the store by keyword, e.g. /rs search ai' },
                { cmd: '/rs install <id>', desc: 'Install a command by its store ID, e.g. /rs install 07' },
                { cmd: '/rs upload <file>', desc: 'Publish one of your command files to the store.' },
                { cmd: '/rs update <id>', desc: 'Update an installed command to the latest version.' },
              ].map((row) => (
                <div className="rs-cli-row" key={row.cmd}>
                  <code className="rs-cli-code">{row.cmd}</code>
                  <p>{row.desc}</p>
                  <button
                    type="button"
                    className="rs-cli-copy"
                    aria-label={`Copy ${row.cmd}`}
                    onClick={() => copyAndToast(row.cmd, 'Command copied')}
                  >
                    {I.copy}
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="rs-panel" style={{ marginTop: 16 }}>
            <h3>API</h3>
            <p>
              RiyadStore has a free public API. Every response uses the shape{' '}
              <code style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12.5 }}>
                {'{ success, message, data, meta }'}
              </code>
              .
            </p>
            <div style={{ marginTop: 8 }}>
              {[
                { method: 'GET', path: '/api/store/list?page&limit&category&sort=popular', desc: 'Paginated command list' },
                { method: 'GET', path: '/api/store/search?q&category', desc: 'Search commands' },
                { method: 'GET', path: '/api/store/info/:id', desc: 'Command details + source code' },
                { method: 'GET', path: '/raw/:id', desc: 'Raw .js source file' },
                { method: 'GET', path: '/api/store/categories', desc: 'Categories with counts' },
                { method: 'GET', path: '/api/store/stats', desc: 'Store totals' },
                { method: 'GET', path: '/api/store/leaderboard', desc: 'Top authors' },
                { method: 'POST', path: '/api/store/upload', desc: 'Publish { rawCode, author, category }' },
                { method: 'POST', path: '/api/store/like/:id', desc: 'Like a command' },
                { method: 'POST', path: '/api/store/install/:id', desc: 'Record an install' },
              ].map((row) => (
                <div className="rs-api-row" key={`${row.method}-${row.path}`}>
                  <span className={`rs-method${row.method === 'GET' ? ' light' : ''}`}>{row.method}</span>
                  <code>{row.path}</code>
                  <span>{row.desc}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="rs-free">
            <div>
              <h3>About RiyadStore</h3>
              <p>
                RiyadStore is the free command platform for RIYAD BOT. Developers publish command
                files, everyone installs them with one bot command — 100% free, forever.
              </p>
            </div>
            <button type="button" className="rs-pill-white" onClick={() => setTab('developer')}>
              Become a Developer {I.arrow}
            </button>
          </section>
        </main>
      )}

      {/* ============ DETAIL SHEET ============ */}
      {detail && (
        <div className="rs-sheet-overlay" onClick={closeDetail}>
          <div className="rs-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="rs-sheet-grab" />
            <div className="rs-sheet-top">
              <div className="rs-tag-row">
                <span className="rs-tag black">#{padId(detail.id)}</span>
                {detail.category && <span className="rs-tag">{detail.category}</span>}
                <span className="rs-tag">v{detail.version || '1.0.0'}</span>
              </div>
              <button type="button" className="rs-icon-btn" onClick={closeDetail} aria-label="Close">
                {I.x}
              </button>
            </div>

            <h2>{detail.name}</h2>
            <p className="rs-sheet-desc">{detail.description || 'No description provided for this command.'}</p>

            <div className="rs-publisher">
              <span className="rs-avatar">{(detail.author || '?').charAt(0)}</span>
              <div>
                <small>Published by</small>
                <b>{detail.author || 'Unknown'}</b>
              </div>
            </div>

            <div className="rs-stat-row">
              <div className="rs-stat">
                {I.eye}
                <b>{fmt(detail.views)}</b>
                <span>Views</span>
              </div>
              <div className="rs-stat">
                {I.download}
                <b>{fmt(detail.downloads)}</b>
                <span>Installs</span>
              </div>
              <div className="rs-stat">
                {I.heart}
                <b>{fmt(detail.likes)}</b>
                <span>Likes</span>
              </div>
            </div>

            <div className="rs-sheet-actions">
              <button
                type="button"
                className={`rs-like-btn${liked.has(detail.id) ? ' liked' : ''}`}
                onClick={() => handleLike(detail)}
              >
                {I.heart} {liked.has(detail.id) ? 'Liked' : 'Like'}
              </button>
              <button type="button" className="rs-btn-black" onClick={() => handleDownload(detail)}>
                {I.download} Download .js
              </button>
            </div>

            <div className="rs-install-card">
              <h4>
                {I.zap} Quick Bot Install
              </h4>
              <p>Send this command in RIYAD BOT and the command installs itself — no file handling needed.</p>
              <div className="rs-install-code">
                <code>{installSnippet(detail.id)}</code>
                <button
                  type="button"
                  className="rs-copy-btn"
                  onClick={() => copyAndToast(installSnippet(detail.id), 'Install command copied')}
                >
                  {I.copy} Copy
                </button>
              </div>
            </div>

            <div className="rs-tabs">
              <button
                type="button"
                className={detailTab === 'analysis' ? 'active' : ''}
                onClick={() => setDetailTab('analysis')}
              >
                {I.shield} Analysis
              </button>
              <button
                type="button"
                className={detailTab === 'source' ? 'active' : ''}
                onClick={() => setDetailTab('source')}
              >
                {I.code} Source Code
              </button>
            </div>

            {detailLoading && !detail.rawCode ? (
              <p style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--muted)', fontSize: 14, marginTop: 22 }}>
                <span className="rs-spinner" /> Loading command…
              </p>
            ) : detailError && !detail.rawCode ? (
              <div style={{ marginTop: 18 }}>
                <EmptyState
                  title="Could not load this command"
                  text={detailError}
                  actionLabel="Try Again"
                  onAction={() => openDetail(detail)}
                />
              </div>
            ) : detailTab === 'analysis' ? (
              detailScan ? (
                <div className="rs-analysis">
                  <div className="rs-grade-card">
                    <div
                      className="rs-grade-ring"
                      style={{ ['--score' as any]: detailScan.score }}
                    >
                      <b>{detailScan.grade}</b>
                    </div>
                    <div className="rs-grade-info">
                      <h4>
                        Security Score {detailScan.score}/100
                      </h4>
                      <p>{gradeVerdict(detailScan.grade)} Scanned in your browser from the published source.</p>
                      <div className="rs-grade-facts">
                        <div>
                          <b>{detailScan.lines}</b>
                          <span>Lines</span>
                        </div>
                        <div>
                          <b>{detailScan.sizeKb} KB</b>
                          <span>Size</span>
                        </div>
                        <div>
                          <b>
                            {detailScan.checks.filter((c) => c.ok).length}/{detailScan.checks.length}
                          </b>
                          <span>Checks passed</span>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="rs-check-list">
                    {detailScan.checks.map((check) => (
                      <div className="rs-check" key={check.label}>
                        <span className={`rs-check-icon${check.ok ? '' : ' bad'}`}>
                          {check.ok ? I.check : I.alert}
                        </span>
                        <div>
                          <b>{check.label}</b>
                          <p>{check.detail}</p>
                        </div>
                        {!check.ok && <span className="rs-check-score">−{check.penalty}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div style={{ marginTop: 18 }}>
                  <EmptyState title="No source to analyze" text="This command has no published source code yet." />
                </div>
              )
            ) : detail.rawCode ? (
              <div className="rs-code-card">
                <div className="rs-code-head">
                  <div className="rs-code-file">
                    <span className="rs-code-dots">
                      <i />
                      <i />
                      <i />
                    </span>
                    <b>{detail.name}.js</b>
                    <span>{detailScan?.lines ?? detail.rawCode.split('\n').length} lines</span>
                  </div>
                  <div className="rs-code-actions">
                    <button type="button" onClick={() => copyAndToast(detail.rawCode || '', 'Source code copied')}>
                      {I.copy} Copy
                    </button>
                    <a href={`/raw/${detail.id}`} target="_blank" rel="noreferrer">
                      {I.arrowUpRight} Raw
                    </a>
                  </div>
                </div>
                <pre className="rs-code-body">{detail.rawCode}</pre>
              </div>
            ) : (
              <div style={{ marginTop: 18 }}>
                <EmptyState title="No source available" text="This command has no published source code yet." />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bottom nav */}
      <nav className="rs-bottom-nav">
        {(
          [
            { key: 'home', label: 'Home', icon: I.home },
            { key: 'commands', label: 'Commands', icon: I.grid },
            { key: 'developer', label: 'Developer', icon: I.code },
            { key: 'support', label: 'Support', icon: I.help },
          ] as { key: Tab; label: string; icon: React.ReactNode }[]
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            className={`rs-nav-item${tab === item.key ? ' active' : ''}`}
            onClick={() => {
              setTab(item.key);
              window.scrollTo({ top: 0 });
            }}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </nav>

      {toast && (
        <div className="rs-toast">
          {I.check} {toast}
        </div>
      )}
    </div>
  );
}
