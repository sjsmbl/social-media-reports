import React, { useMemo, useRef, useState } from 'react';
import { ZipReader, BlobReader, TextWriter } from '@zip.js/zip.js';
import {
  Users, Upload, Download, Search, FileArchive, ShieldCheck, AlertCircle,
  MessageCircle, Folder, FileText, ArrowLeft
} from 'lucide-react';

const normalize = v => String(v ?? '').trim().replace(/^@/, '').toLowerCase();
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const isDeleted = n => /^__deleted__/i.test(n);

// Instagram exports text as UTF-8 bytes read as latin1. This repairs names and emoji.
function fixText(v) {
  if (typeof v !== 'string') return '';
  try { return decodeURIComponent(escape(v)); } catch { return v; }
}
const toMs = ts => (ts < 1e11 ? ts * 1000 : ts);
const fmtDate = ts => {
  if (!ts) return '';
  const d = new Date(toMs(ts));
  return isNaN(d) ? '' : d.toLocaleString();
};
const fmtDay = ts => (ts ? new Date(toMs(ts)).toLocaleDateString() : '');
const fmtBytes = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B';
const readJson = async entry => JSON.parse((await entry.getData(new TextWriter())).replace(/^\uFEFF/, ''));
const groupOf = path => {
  const s = path.split('/');
  return s.length === 1 ? '(root)' : s.slice(0, Math.min(3, s.length - 1)).join('/');
};

function downloadCsv(name, rows) {
  const csv = rows.map(r => r.map(v => `"${String(v ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function usernameFromHref(href) {
  if (typeof href !== 'string') return '';
  try {
    const p = new URL(href).pathname.split('/').filter(Boolean);
    return p[0] === '_u' ? (p[1] || '') : (p[0] || '');
  } catch { return ''; }
}

function collectEntries(data) {
  const out = [];
  const visit = v => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach(visit); return; }
    if (Array.isArray(v.string_list_data)) {
      const e = v.string_list_data.find(x => x && (x.href || x.value)) || {};
      const name = usernameFromHref(e.href) || (typeof e.value === 'string' && e.value.trim()) || (typeof v.title === 'string' && v.title.trim());
      if (name) out.push({ name: String(name).replace(/^@/, ''), ts: e.timestamp || 0 });
    }
    for (const [k, c] of Object.entries(v)) if (k !== 'string_list_data') visit(c);
  };
  visit(data);
  return [...new Map(out.map(x => [normalize(x.name), x])).values()];
}

async function parseConnections(entries) {
  const files = entries.filter(e => /followers_and_following\/[^/]+\.json$/i.test(e.filename));
  const sets = new Map();
  for (const e of files) {
    let data;
    try { data = await readJson(e); } catch { continue; }
    const id = e.filename.split('/').pop().replace(/\.json$/i, '').replace(/_\d+$/, '');
    const set = sets.get(id) || { id, label: id.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()), items: [] };
    set.items.push(...collectEntries(data));
    sets.set(id, set);
  }
  const rank = id => (id === 'followers' ? 0 : id === 'following' ? 1 : 2);
  return [...sets.values()]
    .map(s => ({ ...s, items: [...new Map(s.items.map(x => [normalize(x.name), x])).values()] }))
    .sort((a, b) => rank(a.id) - rank(b.id) || b.items.length - a.items.length);
}

async function parseMessages(entries) {
  const files = entries.filter(e => /(^|\/)messages\/inbox\/[^/]+\/message_\d+\.json$/i.test(e.filename));
  const byThread = new Map();
  for (let i = 0; i < files.length; i += 15) {
    const docs = await Promise.all(files.slice(i, i + 15).map(async entry => {
      try { return { entry, json: await readJson(entry) }; } catch { return null; }
    }));
    for (const doc of docs) {
      if (!doc) continue;
      const folder = doc.entry.filename.match(/messages\/inbox\/([^/]+)\//i)[1];
      const t = byThread.get(folder) || { folder, title: '', participants: [], messages: [] };
      if (!t.participants.length && Array.isArray(doc.json.participants)) t.participants = doc.json.participants.map(p => p.name);
      if (!t.title && doc.json.title) t.title = fixText(doc.json.title);
      if (Array.isArray(doc.json.messages)) for (const m of doc.json.messages) t.messages.push({ s: m.sender_name, ts: m.timestamp_ms });
      byThread.set(folder, t);
    }
  }
  const threads = [...byThread.values()].filter(t => t.messages.length);
  if (!threads.length) return null;
  const seen = new Map();
  threads.filter(t => t.participants.length === 2).forEach(t => t.participants.forEach(n => seen.set(n, (seen.get(n) || 0) + 1)));
  const owner = seen.size ? [...seen.entries()].sort((a, b) => b[1] - a[1])[0][0] : '';
  const hours = new Array(24).fill(0);
  const weekdays = new Array(7).fill(0);
  let sentTotal = 0, receivedTotal = 0, first = Infinity, last = 0;
  const chats = threads.map(t => {
    const group = t.participants.length !== 2;
    const other = group
      ? (t.title || t.folder.replace(/_\d+$/, ''))
      : fixText(t.participants.find(n => n !== owner) || t.participants[0] || t.title);
    let sent = 0, received = 0;
    for (const m of t.messages) {
      if (m.s === owner) { sent++; if (m.ts) hours[new Date(m.ts).getHours()]++; } else received++;
      if (m.ts) {
        weekdays[new Date(m.ts).getDay()]++;
        if (m.ts < first) first = m.ts;
        if (m.ts > last) last = m.ts;
      }
    }
    sentTotal += sent; receivedTotal += received;
    return { display: other, group, count: sent + received, sent, received };
  }).sort((a, b) => b.count - a.count);
  const total = sentTotal + receivedTotal;
  const days = last > first ? Math.max(1, (last - first) / 86400000) : 1;
  return {
    chats, hours, weekdays, sentTotal, receivedTotal, total,
    oneToOne: chats.filter(c => !c.group).length, groups: chats.filter(c => c.group).length,
    perDay: Math.round(total / days), first: first === Infinity ? 0 : first, last
  };
}

// ---- generic JSON viewer helpers ----
function getRecords(data) {
  const wrap = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : { value: x });
  if (Array.isArray(data)) return data.map(wrap);
  if (data && typeof data === 'object') {
    const arrays = Object.entries(data).filter(([, v]) => Array.isArray(v));
    if (arrays.length === 1) return arrays[0][1].map(wrap);
    if (arrays.length > 1) return arrays.flatMap(([k, v]) => v.map(x => ({ _section: k, ...wrap(x) })));
    return [data];
  }
  return [{ value: data }];
}
function flatten(value, path, out) {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    if (value.every(v => v === null || typeof v !== 'object')) { out[path.replace(/\.0(?=\.|$)/g, '')] = value.map(v => (typeof v === 'string' ? fixText(v) : v)).join(', '); return; }
    value.forEach((v, i) => flatten(v, path ? `${path}.${i}` : String(i), out));
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
    return;
  }
  const key = (path || 'value').replace(/\.0(?=\.|$)/g, '');
  const last = key.split('.').pop();
  if (typeof value === 'number' && /(timestamp|_ms|time)$/i.test(last) && value > 1e9) out[key] = fmtDate(value);
  else out[key] = typeof value === 'string' ? fixText(value) : String(value);
}
function pickColumns(rows) {
  const freq = new Map();
  rows.slice(0, 300).forEach(r => Object.keys(r).forEach(k => freq.set(k, (freq.get(k) || 0) + 1)));
  return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(e => e[0]);
}

// ---- activity stats (likes, comments, saves, searches, logins, your posts) ----
const ACTIVITY = [
  [/(^|\/)liked_posts\.json$/i, 'Posts you liked'],
  [/(^|\/)liked_comments\.json$/i, 'Comments you liked'],
  [/(^|\/)post_comments(_\d+)?\.json$/i, 'Post comments you wrote'],
  [/(^|\/)reels_comments\.json$/i, 'Reel comments you wrote'],
  [/(^|\/)saved_posts\.json$/i, 'Posts you saved'],
  [/(^|\/)story_likes\.json$/i, 'Story likes'],
  [/(^|\/)(account_searches|word_or_phrase_searches)\.json$/i, 'Searches you made'],
  [/(^|\/)login_activity\.json$/i, 'Logins'],
  [/(^|\/)(posts_\d+|archived_posts|stories|reels)\.json$/i, 'Your posts, stories & reels']
];
async function parseActivity(entries) {
  const counts = new Map();
  const liked = new Map();
  for (const e of entries) {
    if (!e.filename.endsWith('.json') || (e.uncompressedSize || 0) > 80e6) continue;
    const rule = ACTIVITY.find(([re]) => re.test(e.filename));
    if (!rule) continue;
    let data;
    try { data = await readJson(e); } catch { continue; }
    const recs = getRecords(data);
    counts.set(rule[1], (counts.get(rule[1]) || 0) + recs.length);
    if (/liked_posts\.json$/i.test(e.filename)) {
      for (const r of recs) {
        const name = typeof r.title === 'string' && r.title.trim();
        if (name) liked.set(name, (liked.get(name) || 0) + 1);
      }
    }
  }
  return {
    counts: [...counts.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]),
    topLiked: [...liked.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
  };
}

const bar = (pct, h = 6) => ({ display: 'inline-block', height: h, width: Math.max(4, Math.round(pct * 100)), borderRadius: 3, background: 'currentColor', opacity: 0.5 });

export default function App() {
  const readerRef = useRef(null);
  const entriesRef = useRef(new Map());
  const [view, setView] = useState('overview');
  const [fileName, setFileName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [files, setFiles] = useState([]);
  const [conn, setConn] = useState([]);
  const [msg, setMsg] = useState(null);
  const [activity, setActivity] = useState({ counts: [], topLiked: [] });
  const [connTab, setConnTab] = useState('');
  const [sortAz, setSortAz] = useState(false);
  const [query, setQuery] = useState('');
  const [hidden, setHidden] = useState({});
  const [real, setReal] = useState({ followers: '', following: '' });
  const [group, setGroup] = useState('all');
  const [fileQuery, setFileQuery] = useState('');
  const [fileLimit, setFileLimit] = useState(200);
  const [viewer, setViewer] = useState(null);
  const [rowQuery, setRowQuery] = useState('');
  const [limit, setLimit] = useState(200);
  const [openRow, setOpenRow] = useState(-1);

  const loaded = files.length > 0;
  const hide = (setId, name) => setHidden(h => ({ ...h, [setId + ':' + normalize(name)]: true }));

  // "live" = the export minus deleted accounts and anything you hid yourself
  const sets = useMemo(() => conn.map(s => {
    const live = s.items.filter(x => !isDeleted(x.name) && !hidden[s.id + ':' + normalize(x.name)]);
    return { ...s, live, removed: s.items.length - live.length };
  }), [conn, hidden]);
  const followers = sets.find(s => s.id === 'followers');
  const following = sets.find(s => s.id === 'following');
  const hiddenCount = Object.keys(hidden).length;

  const insights = useMemo(() => {
    if (!followers && !following) return null;
    const now = Date.now();
    const d30 = now - 30 * 86400000;
    const f = (followers?.live || []).filter(x => x.ts);
    const g = (following?.live || []).filter(x => x.ts);
    const gained30 = f.filter(x => toMs(x.ts) >= d30).length;
    const followed30 = g.filter(x => toMs(x.ts) >= d30).length;
    const byMonth = new Map();
    const byYear = new Map();
    const byDay = new Map();
    for (const x of f) {
      const d = new Date(toMs(x.ts));
      const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      byMonth.set(m, (byMonth.get(m) || 0) + 1);
      byYear.set(d.getFullYear(), (byYear.get(d.getFullYear()) || 0) + 1);
      const day = d.toLocaleDateString();
      byDay.set(day, (byDay.get(day) || 0) + 1);
    }
    const months = [];
    const cur = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(cur.getFullYear(), cur.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      months.push({ key, label: d.toLocaleString(undefined, { month: 'short' }), n: byMonth.get(key) || 0 });
    }
    const bestDay = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0];
    const spanMonths = f.length ? Math.max(1, (now - Math.min(...f.map(x => toMs(x.ts)))) / (30.4 * 86400000)) : 1;
    return {
      gained30, followed30, months,
      years: [...byYear.entries()].sort((a, b) => a[0] - b[0]),
      bestDay: bestDay ? bestDay[0] : '-', bestDayCount: bestDay ? bestDay[1] : 0,
      avgMonth: f.length ? (f.length / spanMonths).toFixed(1) : '0',
      newest: [...f].sort((a, b) => b.ts - a.ts).slice(0, 5),
      oldestFollowing: [...g].sort((a, b) => a.ts - b.ts).slice(0, 5),
      newestFollowing: [...g].sort((a, b) => b.ts - a.ts).slice(0, 5)
    };
  }, [followers, following]);

  const summary = useMemo(() => {
    const ext = new Map();
    const groups = new Map();
    let size = 0, json = 0;
    for (const f of files) {
      size += f.size;
      if (f.json) json++;
      const e = (f.path.match(/\.([a-z0-9]+)$/i)?.[1] || 'other').toLowerCase();
      const x = ext.get(e) || { count: 0, size: 0 };
      x.count++; x.size += f.size; ext.set(e, x);
      const gr = groupOf(f.path);
      const y = groups.get(gr) || { count: 0, size: 0 };
      y.count++; y.size += f.size; groups.set(gr, y);
    }
    return {
      size, json, media: files.length - json,
      ext: [...ext.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 8),
      groups: [...groups.entries()].sort((a, b) => b[1].count - a[1].count)
    };
  }, [files]);

  const activeSet = sets.find(c => c.id === connTab) || sets[0];
  const connItems = useMemo(() => {
    const list = [...(activeSet?.live || [])];
    list.sort(sortAz ? (a, b) => a.name.localeCompare(b.name) : (a, b) => (b.ts || 0) - (a.ts || 0));
    return list.filter(x => normalize(x.name).includes(normalize(query)));
  }, [activeSet, sortAz, query]);

  const fileList = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    return files.filter(f => (group === 'all' || groupOf(f.path) === group) && (!q || f.path.toLowerCase().includes(q)));
  }, [files, group, fileQuery]);

  const rowText = useMemo(() => (viewer?.rows || []).map(r => Object.values(r).join(' ').toLowerCase()), [viewer]);
  const viewRows = useMemo(() => {
    if (!viewer?.rows) return [];
    const q = rowQuery.trim().toLowerCase();
    return q ? viewer.rows.filter((_, i) => rowText[i].includes(q)) : viewer.rows;
  }, [viewer, rowText, rowQuery]);

  async function handleFileChange(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setLoading(true); setError(''); setFileName(file.name);
    try {
      if (!file.name.toLowerCase().endsWith('.zip')) throw new Error('Please choose the original Instagram .zip export.');
      if (file.size === 0) throw new Error('The selected ZIP is empty. Please download the export again.');
      if (readerRef.current) { try { await readerRef.current.close(); } catch { /* ignore */ } readerRef.current = null; }
      const reader = new ZipReader(new BlobReader(file));
      readerRef.current = reader;
      const entries = (await reader.getEntries()).filter(e => !e.directory);
      if (!entries.length) throw new Error('This ZIP has no files in it.');
      entriesRef.current = new Map(entries.map(e => [e.filename, e]));
      const list = entries.map(e => ({ path: e.filename, size: e.uncompressedSize || 0, json: /\.json$/i.test(e.filename) }));
      const cs = [];
      let m = null;
      try { m = await parseMessages(entries); } catch { /* messages are optional */ }
      let act = { counts: [], topLiked: [] };
      try { act = await parseActivity(entries); } catch { /* optional */ }
      setFiles(list); setConn(cs); setMsg(m); setActivity(act);
      setConnTab(cs[0]?.id || ''); setQuery(''); setHidden({}); setReal({ followers: '', following: '' });
      setGroup('all'); setFileQuery(''); setFileLimit(200); setViewer(null); setView('overview');
    } catch (err) {
      setError(err?.message || 'Could not process this Instagram ZIP.');
      setFileName('');
    } finally {
      setLoading(false);
      input.value = '';
    }
  }

  async function openFile(path) {
    setViewer({ path, loading: true }); setRowQuery(''); setLimit(200); setOpenRow(-1);
    try {
      const data = await readJson(entriesRef.current.get(path));
      const rows = getRecords(data).map(r => { const o = {}; flatten(r, '', o); return o; });
      setViewer({ path, rows, cols: pickColumns(rows) });
    } catch (err) {
      setViewer({ path, error: 'Could not read this file: ' + (err?.message || err) });
    }
  }

  function exportViewer() {
    const keys = [...new Set(viewRows.slice(0, 2000).flatMap(r => Object.keys(r)))].slice(0, 80);
    downloadCsv(viewer.path.split('/').pop().replace(/\.json$/i, '') + '.csv', [keys, ...viewRows.map(r => keys.map(k => r[k] ?? ''))]);
  }

  const tabBtn = (id, label, Icon) => <button key={id} className={view === id ? 'active' : ''} onClick={() => setView(id)}><Icon size={16}/><span>{label}</span></button>;
  const maxChat = msg ? Math.max(1, msg.chats[0]?.count || 1) : 1;
  const maxHour = msg ? Math.max(1, ...msg.hours) : 1;
  const maxDay = msg ? Math.max(1, ...msg.weekdays) : 1;
  const busyHour = msg ? msg.hours.indexOf(Math.max(...msg.hours)) : -1;
  const busyDay = msg ? msg.weekdays.indexOf(Math.max(...msg.weekdays)) : -1;
  const maxMonth = insights ? Math.max(1, ...insights.months.map(m => m.n)) : 1;
  const maxYear = insights ? Math.max(1, ...insights.years.map(y => y[1])) : 1;
  const maxLiked = activity.topLiked[0]?.[1] || 1;
  const cell = { padding: '6px 10px', borderBottom: '1px solid rgba(127,127,127,.2)', textAlign: 'left', verticalAlign: 'top', maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

  const reconcile = (s, label) => {
    const entered = parseInt(real[s?.id], 10);
    if (!s || Number.isNaN(entered)) return null;
    const diff = s.live.length - entered;
    return <p key={s.id} style={{ fontSize: 13, margin: '6px 0' }}>
      <b>{label}:</b> {diff === 0 ? 'matches your real number.' : diff > 0
        ? `the list has ${diff} more than Instagram shows. Hide accounts below that no longer exist (deleted, deactivated or blocked).`
        : `the list has ${-diff} fewer than Instagram shows. The export may be older than your latest changes.`}
    </p>;
  };

  return <main className="shell">
    <header className="top">
      <div className="brand"><div className="logo"><Users size={22}/></div><div><b>Social Media Reports</b><small>Instagram data explorer</small></div></div>
      <span className="privacy"><ShieldCheck size={15}/> Private local analysis</span>
    </header>

    <section className="hero">
      <div className="eyebrow">YOUR DATA, CLEARER</div>
      <h1>Explore everything in your <span>Instagram</span> export.</h1>
      <p>Upload your Instagram data export (JSON format) to see follower growth, message stats, your activity, and every data file inside the ZIP.</p>
      <label className={`upload ${loading ? 'is-loading' : ''}`}>
        <input type="file" accept=".zip,application/zip,application/x-zip-compressed" onChange={handleFileChange} disabled={loading}/>
        <Upload size={18}/>{loading ? 'Analyzing your export…' : 'Upload Instagram ZIP'}
        <small>Choose the ZIP downloaded from Instagram</small>
      </label>
      {fileName && !error && <div className="file"><FileArchive size={15}/>{fileName}</div>}
      {error && <div className="error"><AlertCircle size={17}/><span>{error}</span></div>}
      <div className="privacy-note"><ShieldCheck size={16}/> Your ZIP is processed in this browser. It is not uploaded to a server.</div>
    </section>

    {loaded && <>
      <nav className="tabs" style={{ margin: '16px 0' }}>
        {tabBtn('overview', 'Overview', MessageCircle)}
        
        {tabBtn('explorer', 'All data files', Folder)}
      </nav>

      {view === 'overview' && <>
        <section className="stats">
          {followers && <article><Users/><small>Followers (now)</small><strong>{followers.live.length.toLocaleString()}</strong></article>}
          {following && <article><Users/><small>Following (now)</small><strong>{following.live.length.toLocaleString()}</strong></article>}
          {insights && <article><Users/><small>New followers, 30 days</small><strong>{insights.gained30}</strong></article>}
          {insights && <article><Users/><small>You followed, 30 days</small><strong>{insights.followed30}</strong></article>}
          <article><FileArchive/><small>Files in ZIP</small><strong>{files.length.toLocaleString()}</strong></article>
          <article><Download/><small>Export size</small><strong>{fmtBytes(summary.size)}</strong></article>
          {msg && <>
            <article><MessageCircle/><small>Total messages</small><strong>{msg.total.toLocaleString()}</strong></article>
            <article><MessageCircle/><small>You sent</small><strong>{msg.sentTotal.toLocaleString()}</strong></article>
            <article><MessageCircle/><small>You received</small><strong>{msg.receivedTotal.toLocaleString()}</strong></article>
            <article><Users/><small>Chats (1:1 / groups)</small><strong>{msg.oneToOne} / {msg.groups}</strong></article>
            <article><MessageCircle/><small>Messages per day</small><strong>{msg.perDay.toLocaleString()}</strong></article>
            <article><MessageCircle/><small>Busiest hour (sent)</small><strong>{String(busyHour).padStart(2, '0')}:00</strong></article>
            <article><MessageCircle/><small>Busiest weekday</small><strong>{DAYS[busyDay]}</strong></article>
            <article><MessageCircle/><small>First message</small><strong style={{ fontSize: 16 }}>{fmtDay(msg.first)}</strong></article>
          </>}
          {activity.counts.map(([label, n]) => <article key={label}><FileText/><small>{label}</small><strong>{n.toLocaleString()}</strong></article>)}
        </section>

        {!msg && <section className="panel"><div className="empty">No messages found. Request your Instagram data as JSON and include Messages to see chat stats.</div></section>}

        {activity.topLiked.length > 0 && <section className="panel">
          <div className="panel-head"><div><div className="eyebrow">LIKES</div><h2>Accounts whose posts you like most</h2></div></div>
          <div className="list">{activity.topLiked.map(([name, n]) => <a className="person" key={name} href={`https://www.instagram.com/${encodeURIComponent(name)}/`} target="_blank" rel="noreferrer">
            <span className="avatar">{name[0]?.toUpperCase()}</span><b>@{name}</b>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}><span style={bar(n / maxLiked)}/><small>{n.toLocaleString()} likes</small></span>
          </a>)}</div>
        </section>}

        {msg && <>
          <section className="panel">
            <div className="panel-head"><div><div className="eyebrow">CHATS</div><h2>Your top 10 conversations</h2></div></div>
            <div className="list">
              {msg.chats.slice(0, 10).map((c, i) => <div className="person" key={i}>
                <span className="avatar">{c.display[0]?.toUpperCase() || '?'}</span>
                <b>{c.display}{c.group ? ' (group)' : ''}</b>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
                  <span style={bar(c.count / maxChat)}/>
                  <small>{c.count.toLocaleString()} msgs · {c.sent.toLocaleString()} sent / {c.received.toLocaleString()} received</small>
                </span>
              </div>)}
            </div>
          </section>
          <section className="panel">
            <div className="panel-head"><div><div className="eyebrow">ACTIVITY</div><h2>When you send messages</h2></div></div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 3, height: 90 }}>
              {msg.hours.map((v, h) => <div key={h} title={`${String(h).padStart(2, '0')}:00 - ${v.toLocaleString()} messages`} style={{ flex: 1, height: `${Math.max(2, Math.round((v / maxHour) * 100))}%`, background: 'currentColor', opacity: 0.55, borderRadius: 2 }}/>)}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, opacity: 0.6, marginTop: 4 }}><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div>
            <div style={{ marginTop: 16 }}>
              {msg.weekdays.map((v, d) => <div key={d} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, margin: '4px 0' }}>
                <span style={{ width: 90 }}>{DAYS[d]}</span><span style={bar(v / maxDay, 8)}/><small>{v.toLocaleString()}</small>
              </div>)}
            </div>
          </section>
        </>}

        <section className="panel">
          <div className="panel-head"><div><div className="eyebrow">CONTENTS</div><h2>What's inside your export</h2></div></div>
          <div className="list">
            {summary.ext.map(([e, x]) => <div className="person" key={e}>
              <span className="avatar">{e[0].toUpperCase()}</span><b>.{e}</b>
              <span className="open">{x.count.toLocaleString()} files · {fmtBytes(x.size)}</span>
            </div>)}
          </div>
          <div className="list" style={{ marginTop: 12 }}>
            {summary.groups.slice(0, 12).map(([g, x]) => <a className="person" key={g} href="#" onClick={e => { e.preventDefault(); setGroup(g); setFileQuery(''); setFileLimit(200); setView('explorer'); }}>
              <span className="avatar"><Folder size={14}/></span><b>{g}</b>
              <span className="open">{x.count.toLocaleString()} files · {fmtBytes(x.size)}</span>
            </a>)}
          </div>
        </section>
      </>}

      {view === 'connections' && <>
        {!sets.length && <section className="panel"><div className="empty">No followers_and_following files found in this export.</div></section>}

        {insights && <>
          <section className="stats">
            {[followers, following].map(s => s && <article key={s.id}><Users/><small>{s.label} (counted)</small><strong>{s.live.length.toLocaleString()}</strong><small>export: {s.items.length}{s.removed ? ` · ${s.removed} removed` : ''}</small></article>)}
            <article><Users/><small>New followers, 30 days</small><strong>{insights.gained30}</strong></article>
            <article><Users/><small>You followed, 30 days</small><strong>{insights.followed30}</strong></article>
            <article><Users/><small>Avg new followers / month</small><strong>{insights.avgMonth}</strong></article>
            <article><Users/><small>Best follow day</small><strong style={{ fontSize: 16 }}>{insights.bestDay}</strong><small>{insights.bestDayCount} new</small></article>
          </section>

          <section className="panel">
            <div className="panel-head"><div><div className="eyebrow">MATCH INSTAGRAM</div><h2>Make the counts match your profile</h2></div>
              {hiddenCount > 0 && <button className="export" onClick={() => setHidden({})}>Undo {hiddenCount} hidden</button>}</div>
            <p style={{ fontSize: 13, opacity: 0.75 }}>Instagram's export is a snapshot and can include deleted, deactivated or blocked accounts, so it may not match your profile exactly. Deleted accounts are already removed. Type the numbers you see on Instagram, then use Hide on entries that no longer exist.</p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '8px 0' }}>
              <input type="number" placeholder="Your real followers" value={real.followers} onChange={e => setReal(r => ({ ...r, followers: e.target.value }))} style={{ padding: 8 }}/>
              <input type="number" placeholder="Your real following" value={real.following} onChange={e => setReal(r => ({ ...r, following: e.target.value }))} style={{ padding: 8 }}/>
            </div>
            {reconcile(followers, 'Followers')}
            {reconcile(following, 'Following')}
          </section>

          <section className="panel">
            <div className="panel-head"><div><div className="eyebrow">GROWTH</div><h2>New followers, last 12 months</h2></div></div>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 110 }}>
              {insights.months.map(m => <div key={m.key} style={{ flex: 1, textAlign: 'center', fontSize: 11 }}>
                <div style={{ fontSize: 11, opacity: 0.7 }}>{m.n}</div>
                <div title={`${m.key}: ${m.n}`} style={{ height: Math.max(2, Math.round((m.n / maxMonth) * 80)), background: 'currentColor', opacity: 0.55, borderRadius: 2 }}/>
                <div style={{ opacity: 0.6 }}>{m.label}</div>
              </div>)}
            </div>
            <div style={{ marginTop: 16 }}>
              {insights.years.map(([y, n]) => <div key={y} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, margin: '4px 0' }}>
                <span style={{ width: 50 }}>{y}</span><span style={bar(n / maxYear, 8)}/><small>{n} followers gained</small>
              </div>)}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head"><div><div className="eyebrow">HIGHLIGHTS</div><h2>Newest and oldest</h2></div></div>
            {[['Newest followers', insights.newest], ['Accounts you followed most recently', insights.newestFollowing], ['Accounts you have followed the longest', insights.oldestFollowing]].map(([title, list]) => list.length > 0 && <div key={title} style={{ marginBottom: 12 }}>
              <b style={{ fontSize: 13 }}>{title}</b>
              <div className="list">{list.map(x => <a className="person" key={title + x.name} href={`https://www.instagram.com/${encodeURIComponent(x.name)}/`} target="_blank" rel="noreferrer">
                <span className="avatar">{x.name[0]?.toUpperCase()}</span><b>@{x.name}</b><span className="open">{fmtDate(x.ts)}</span>
              </a>)}</div>
            </div>)}
          </section>
        </>}

        {sets.length > 0 && <section className="panel">
          <div className="panel-head">
            <div><div className="eyebrow">ALL LISTS</div><h2>Followers, following &amp; more</h2></div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="export" onClick={() => setSortAz(s => !s)}>{sortAz ? 'Sorted A–Z' : 'Sorted by date'}</button>
              <button className="export" onClick={() => downloadCsv(`${activeSet?.id || 'list'}.csv`, [['username', 'date'], ...connItems.map(x => [x.name, fmtDate(x.ts)])])}><Download size={15}/> Export CSV</button>
            </div>
          </div>
          <nav className="tabs">{sets.map(s => <button key={s.id} className={activeSet?.id === s.id ? 'active' : ''} onClick={() => { setConnTab(s.id); setQuery(''); }}><Users size={16}/><span>{s.label}</span><b>{s.live.length}</b></button>)}</nav>
          <div className="search"><Search size={17}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search usernames…"/></div>
          <div className="list">{connItems.length ? connItems.map(x => <div className="person" key={normalize(x.name)}>
            <span className="avatar">{x.name[0]?.toUpperCase()}</span>
            <a href={`https://www.instagram.com/${encodeURIComponent(x.name)}/`} target="_blank" rel="noreferrer"><b>@{x.name}</b></a>
            <span className="open" style={{ marginLeft: 'auto' }}>{fmtDate(x.ts) || 'no date'}</span>
            <button className="export" style={{ marginLeft: 8 }} onClick={() => hide(activeSet.id, x.name)} title="Remove from counts (account no longer exists)">Hide</button>
          </div>) : <div className="empty">Nothing here. If this list should have people, open its file under "All data files".</div>}</div>
        </section>}
      </>}

      {view === 'explorer' && <section className="panel">
        {!viewer && <>
          <div className="panel-head"><div><div className="eyebrow">EVERYTHING</div><h2>All files in your ZIP</h2></div></div>
          <select value={group} onChange={e => { setGroup(e.target.value); setFileLimit(200); }} style={{ width: '100%', padding: 10, margin: '8px 0' }}>
            <option value="all">All folders ({files.length.toLocaleString()} files)</option>
            {summary.groups.map(([g, x]) => <option key={g} value={g}>{g} ({x.count.toLocaleString()})</option>)}
          </select>
          <div className="search"><Search size={17}/><input value={fileQuery} onChange={e => { setFileQuery(e.target.value); setFileLimit(200); }} placeholder="Search file names (likes, comments, saved, login…)"/></div>
          <div className="list">{fileList.slice(0, fileLimit).map(f => <a className="person" key={f.path} href="#" onClick={e => { e.preventDefault(); if (f.json) openFile(f.path); }} style={{ opacity: f.json ? 1 : 0.5 }}>
            <span className="avatar"><FileText size={14}/></span><b style={{ wordBreak: 'break-all' }}>{f.path}</b>
            <span className="open">{fmtBytes(f.size)}{f.json ? '' : ' · media'}</span>
          </a>)}
          {!fileList.length && <div className="empty">No files match.</div>}</div>
          {fileList.length > fileLimit && <button className="export" style={{ marginTop: 12 }} onClick={() => setFileLimit(l => l + 300)}>Show more ({(fileList.length - fileLimit).toLocaleString()} left)</button>}
        </>}

        {viewer && <>
          <div className="panel-head">
            <div><div className="eyebrow">DATA FILE</div><h2 style={{ wordBreak: 'break-all', fontSize: 16 }}>{viewer.path}</h2></div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="export" onClick={() => setViewer(null)}><ArrowLeft size={15}/> Back to files</button>
              {viewer.rows && <button className="export" onClick={exportViewer}><Download size={15}/> Export CSV</button>}
            </div>
          </div>
          {viewer.loading && <div className="empty">Reading file…</div>}
          {viewer.error && <div className="error"><AlertCircle size={17}/><span>{viewer.error}</span></div>}
          {viewer.rows && <>
            <div className="search"><Search size={17}/><input value={rowQuery} onChange={e => { setRowQuery(e.target.value); setLimit(200); }} placeholder={`Search ${viewer.rows.length.toLocaleString()} rows…`}/></div>
            <p style={{ fontSize: 12, opacity: 0.7 }}>{viewRows.length.toLocaleString()} rows. Click a row to see all its fields.</p>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                <thead><tr>{viewer.cols.map(c => <th key={c} style={{ ...cell, fontWeight: 700 }}>{c}</th>)}</tr></thead>
                <tbody>{viewRows.slice(0, limit).map((r, i) => <React.Fragment key={i}>
                  <tr onClick={() => setOpenRow(openRow === i ? -1 : i)} style={{ cursor: 'pointer' }}>
                    {viewer.cols.map(c => <td key={c} style={cell}>{r[c] ?? ''}</td>)}
                  </tr>
                  {openRow === i && <tr><td colSpan={viewer.cols.length} style={{ padding: 12, background: 'rgba(127,127,127,.12)' }}>
                    {Object.entries(r).map(([k, v]) => <div key={k} style={{ fontSize: 12, margin: '2px 0', wordBreak: 'break-word' }}><b>{k}:</b> {v}</div>)}
                  </td></tr>}
                </React.Fragment>)}</tbody>
              </table>
            </div>
            {viewRows.length > limit && <button className="export" style={{ marginTop: 12 }} onClick={() => setLimit(l => l + 300)}>Show more ({(viewRows.length - limit).toLocaleString()} left)</button>}
          </>}
        </>}
      </section>}
    </>}
    <footer>Social Media Reports <span>·</span> Independent tool, not affiliated with Instagram or Meta.</footer>
  </main>;
}

