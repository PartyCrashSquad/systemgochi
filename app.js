/* Fediscope — a read-only fediverse browser.
 * Talks to any server that speaks the Mastodon client API (Mastodon, Pleroma,
 * Akkoma, GoToSocial, Iceshrimp, …) using only public, unauthenticated endpoints.
 */
'use strict';

// ---------------------------------------------------------------- constants

const SUGGESTED_SERVERS = [
  ['mastodon.social', 'The flagship Mastodon server'],
  ['fosstodon.org', 'Free & open-source software'],
  ['hachyderm.io', 'Tech industry folks'],
  ['mas.to', 'General-purpose community'],
  ['infosec.exchange', 'Information security'],
  ['mastodon.art', 'Artists and art lovers'],
  ['social.vivaldi.net', 'Run by the Vivaldi browser team'],
  ['mstdn.social', 'General-purpose community'],
];

const RECENTS_KEY = 'fediscope:recent-servers';
const PREFS_KEY = 'fediscope:prefs';
const PAGE_SIZE = 20;

// ---------------------------------------------------------------- state

const state = {
  instance: null,
  renderToken: 0, // bumps on each navigation so stale fetches are ignored
};

const prefs = Object.assign({ revealSensitive: false, expandCW: false },
  readJSON(PREFS_KEY, {}));

// ---------------------------------------------------------------- utilities

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or disabled */ }
}

const $ = (sel, root = document) => root.querySelector(sel);

/** Tiny element builder: h('a', {href: '#', class: 'x'}, 'text', childNode) */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, val);
        else el.style[prop] = val;
      }
    }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const fmtNum = (n) => compact.format(Number(n) || 0);

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'narrow' });
function timeAgo(iso) {
  const then = new Date(iso);
  const secs = (then - Date.now()) / 1000;
  const abs = Math.abs(secs);
  if (abs < 45) return 'now';
  if (abs < 3600) return rtf.format(Math.round(secs / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(secs / 3600), 'hour');
  if (abs < 86400 * 7) return rtf.format(Math.round(secs / 86400), 'day');
  return then.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric',
    year: then.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}
const fullDate = (iso) => new Date(iso).toLocaleString();

/** Returns the URL if it is an absolute http(s) URL, else null. */
function safeUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch { return null; }
}

/** Turn whatever the user typed into a bare host name, or null. */
function normalizeHost(input) {
  let s = String(input || '').trim().toLowerCase();
  s = s.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/^@/, '');
  if (s.includes('@')) s = s.split('@').pop();
  return /^[a-z0-9.-]+(:\d+)?$/.test(s) && s.includes('.') ? s : null;
}

/** Full user@domain handle for an account fetched from `instance`. */
function fullAcct(account, instance = state.instance) {
  return account.acct.includes('@') ? account.acct : `${account.acct}@${instance}`;
}

// ---------------------------------------------------------------- routing

const route = {
  home: () => '#/',
  local: (i = state.instance) => `#/${i}/local`,
  federated: (i = state.instance) => `#/${i}/federated`,
  trending: (i = state.instance, kind = 'posts') => `#/${i}/trending/${kind}`,
  about: (i = state.instance) => `#/${i}/about`,
  tag: (tag, i = state.instance) => `#/${i}/tags/${encodeURIComponent(tag)}`,
  account: (acct, i = state.instance, tab = '') =>
    `#/${i}/@${encodeURIComponent(acct).replace(/%40/g, '@')}${tab ? '/' + tab : ''}`,
  status: (id, i = state.instance) => `#/${i}/statuses/${encodeURIComponent(id)}`,
  search: (q, i = state.instance) => `#/${i}/search/${encodeURIComponent(q)}`,
};

function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  return parts;
}

async function render() {
  const token = ++state.renderToken;
  const parts = parseHash();
  const main = $('#main');
  main.replaceChildren();
  closeLightbox();

  if (!parts.length) {
    setInstance(null);
    return renderHome(main);
  }

  const host = normalizeHost(parts[0]);
  if (!host) { location.hash = route.home(); return; }
  setInstance(host);

  const [, section = 'local', ...rest] = parts;
  let active = section;
  const ctx = { main, token, alive: () => token === state.renderToken };

  try {
    if (section === 'local') await renderTimeline(ctx, 'Local', '/api/v1/timelines/public', { local: true });
    else if (section === 'federated') await renderTimeline(ctx, 'Federated', '/api/v1/timelines/public', {});
    else if (section === 'trending') await renderTrending(ctx, rest[0] || 'posts');
    else if (section === 'about') await renderAbout(ctx);
    else if (section === 'tags') { active = null; await renderTag(ctx, rest.join('/')); }
    else if (section === 'statuses') { active = null; await renderThread(ctx, rest[0]); }
    else if (section === 'search') { active = null; await renderSearch(ctx, rest.join('/')); }
    else if (section.startsWith('@')) { active = null; await renderAccount(ctx, section.slice(1), rest[0] || 'posts'); }
    else { location.hash = route.local(); return; }
  } catch (err) {
    if (ctx.alive()) main.append(errorNotice(err));
  } finally {
    if (ctx.alive()) markTab(active);
  }
}

function setInstance(host) {
  state.instance = host;
  const chip = $('#instance-chip');
  const search = $('#search-form');
  const tabs = $('#tabs');
  chip.hidden = search.hidden = tabs.hidden = !host;
  document.title = host ? `${host} · Fediscope` : 'Fediscope — browse the fediverse';
  if (!host) return;
  chip.textContent = host;
  rememberServer(host);
  tabs.replaceChildren(
    h('a', { href: route.local(), dataset: { tab: 'local' } }, 'Local'),
    h('a', { href: route.federated(), dataset: { tab: 'federated' } }, 'Federated'),
    h('a', { href: route.trending(), dataset: { tab: 'trending' } }, 'Trending'),
    h('a', { href: route.about(), dataset: { tab: 'about' } }, 'About'),
  );
}

function markTab(active) {
  for (const a of document.querySelectorAll('#tabs a')) {
    a.classList.toggle('active', a.dataset.tab === active);
  }
}

function rememberServer(host) {
  const list = readJSON(RECENTS_KEY, []).filter((h) => h !== host);
  list.unshift(host);
  writeJSON(RECENTS_KEY, list.slice(0, 8));
}

// ---------------------------------------------------------------- API

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(path, params = {}, instance = state.instance) {
  const url = new URL(`https://${instance}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === false) continue;
    url.searchParams.set(k, v === true ? 'true' : v);
  }
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' }, referrerPolicy: 'no-referrer' });
  } catch {
    throw new ApiError(0, `Couldn't reach ${instance}. It may be offline, not speak the Mastodon API, or block requests from browsers.`);
  }
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).error || ''; } catch { /* not JSON */ }
    if (res.status === 401 || res.status === 403 || res.status === 422) {
      msg = `${instance} only shows this to signed-in users. ${msg ? '(' + msg + ')' : ''}`.trim();
    } else if (res.status === 404) {
      msg = msg || 'Not found.';
    } else if (res.status === 429) {
      msg = 'Rate limited by the server — wait a moment and try again.';
    }
    throw new ApiError(res.status, msg || `Server error (${res.status}).`);
  }
  return res.json();
}

// ---------------------------------------------------------------- HTML sanitising

const ALLOWED_TAGS = new Set([
  'P', 'BR', 'A', 'SPAN', 'STRONG', 'B', 'EM', 'I', 'U', 'DEL', 'S', 'CODE', 'PRE',
  'BLOCKQUOTE', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SUB', 'SUP',
]);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH', 'FORM', 'NOSCRIPT']);
const ALLOWED_CLASSES = new Set(['invisible', 'ellipsis', 'h-card', 'mention', 'hashtag', 'u-url']);

/**
 * Parse untrusted HTML from a remote server into a safe DocumentFragment.
 * Only whitelisted tags survive; links are rewritten so mentions and hashtags
 * stay inside the app.
 */
function sanitize(html, { emojis = [], mentions = [], tags = [] } = {}) {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html || ''}`, 'text/html');
  const emojiMap = emojiIndex(emojis);
  const out = document.createDocumentFragment();

  const walk = (src, dst) => {
    for (const node of src.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        dst.append(emojify(node.textContent, emojiMap));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.tagName;
      if (DROP_TAGS.has(tag)) continue;
      if (!ALLOWED_TAGS.has(tag)) { walk(node, dst); continue; } // unwrap

      const el = document.createElement(tag);
      const classes = (node.getAttribute('class') || '').split(/\s+/).filter((c) => ALLOWED_CLASSES.has(c));
      if (classes.length) el.className = classes.join(' ');

      if (tag === 'A') {
        const href = safeUrl(node.getAttribute('href'));
        const internal = href && internalLinkFor(node, href, mentions, tags);
        if (internal) {
          el.href = internal;
        } else if (href) {
          el.href = href;
          el.target = '_blank';
          el.rel = 'noopener noreferrer nofollow ugc';
        }
      }
      walk(node, el);
      dst.append(el);
    }
  };
  walk(doc.body, out);
  return out;
}

function internalLinkFor(node, href, mentions, tags) {
  const cls = node.getAttribute('class') || '';
  const text = node.textContent.trim();
  if (/\bhashtag\b/.test(cls) || text.startsWith('#')) {
    const name = text.replace(/^#/, '');
    const known = tags.find((t) => t.url === href || t.name.toLowerCase() === name.toLowerCase());
    if (known || /\/tags?\//.test(href)) return route.tag(known ? known.name : name);
  }
  const mention = mentions.find((m) => m.url === href);
  if (mention) return route.account(mention.acct.includes('@') ? mention.acct : `${mention.acct}@${state.instance}`);
  return null;
}

function emojiIndex(emojis) {
  const map = new Map();
  for (const e of emojis || []) {
    const url = safeUrl(e.url || e.static_url);
    if (url && e.shortcode) map.set(e.shortcode, url);
  }
  return map;
}

/** Text → fragment with :shortcode: custom emoji replaced by images. */
function emojify(text, map) {
  if (!map || !map.size || !text.includes(':')) return document.createTextNode(text);
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(/:([a-zA-Z0-9_+-]+):/g)) {
    const url = map.get(m[1]);
    if (!url) continue;
    frag.append(text.slice(last, m.index));
    frag.append(h('img', { class: 'emoji', src: url, alt: m[0], title: m[0], loading: 'lazy', draggable: 'false' }));
    last = m.index + m[0].length;
  }
  frag.append(text.slice(last));
  return frag;
}

const displayName = (account) =>
  emojify(account.display_name || account.username, emojiIndex(account.emojis));

// ---------------------------------------------------------------- shared UI pieces

const spinner = () => h('div', { class: 'spinner', role: 'status', 'aria-label': 'Loading' });

function errorNotice(err) {
  return h('div', { class: 'panel notice error' }, err.message || String(err));
}

function avatarImg(account, cls = 'avatar') {
  return h('img', {
    class: cls,
    src: safeUrl(account.avatar_static || account.avatar) || '',
    alt: '',
    loading: 'lazy',
  });
}

/**
 * A paginated list. `fetchPage(cursor)` returns { items, cursor } where a null
 * cursor means there is nothing more. Loads more automatically on scroll.
 */
function pager(ctx, container, fetchPage, renderItem, emptyText = 'Nothing here yet.') {
  let cursor;
  let loading = false;
  let done = false;
  let count = 0;
  const footer = h('div', { class: 'load-more' });
  const seen = new Set();

  const button = h('button', { class: 'btn', onclick: () => load() }, 'Load more');

  async function load() {
    if (loading || done || !ctx.alive()) return;
    loading = true;
    footer.replaceChildren(spinner());
    try {
      const page = await fetchPage(cursor);
      if (!ctx.alive()) return;
      for (const item of page.items) {
        const key = item.id ?? item.name ?? item.url;
        if (key != null && seen.has(key)) continue;
        seen.add(key);
        container.append(renderItem(item));
        count++;
      }
      cursor = page.cursor;
      done = cursor == null || page.items.length === 0;
      if (done) {
        footer.replaceChildren(count ? h('span', { class: 'muted' }, 'You\'ve reached the end.')
          : h('div', { class: 'panel notice', style: { width: '100%' } }, emptyText));
        observer.disconnect();
      } else {
        footer.replaceChildren(button);
        // Re-observe so a footer that is still on screen triggers the next page.
        observer.unobserve(footer);
        observer.observe(footer);
      }
    } catch (err) {
      if (!ctx.alive()) return;
      footer.replaceChildren(h('div', { style: { width: '100%' } },
        errorNotice(err),
        h('div', { class: 'load-more' }, h('button', { class: 'btn', onclick: () => load() }, 'Retry'))));
    } finally {
      loading = false;
    }
  }

  const observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) load();
  }, { rootMargin: '600px' });
  observer.observe(footer);
  window.addEventListener('hashchange', () => observer.disconnect(), { once: true });

  load();
  return footer;
}

const statusPage = (path, params) => async (maxId) => {
  const items = await api(path, { ...params, limit: PAGE_SIZE, max_id: maxId });
  return { items, cursor: items.length ? items[items.length - 1].id : null };
};

const offsetPage = (path, params = {}, size = PAGE_SIZE) => async (offset = 0) => {
  const items = await api(path, { ...params, limit: size, offset });
  return { items, cursor: items.length >= size ? offset + items.length : null };
};

// ---------------------------------------------------------------- status card

function renderStatus(status, { focused = false, depth = 0, inThread = false } = {}) {
  const boostedBy = status.reblog ? status.account : null;
  const s = status.reblog || status;
  const acct = fullAcct(s.account);

  const card = h('article', {
    class: `panel status${focused ? ' focused' : ''}${depth ? ' reply' : ''}`,
    style: depth ? { '--depth': Math.min(depth, 6) } : null,
  });

  if (boostedBy) {
    card.append(h('div', { class: 'boost-line' }, '↻ ',
      h('a', { href: route.account(fullAcct(boostedBy)) }, displayName(boostedBy)), ' boosted'));
  }

  card.append(h('div', { class: 'status-head' },
    h('a', { href: route.account(acct), 'aria-label': `@${acct}` }, avatarImg(s.account)),
    h('div', { class: 'who' },
      h('a', { class: 'name', href: route.account(acct) }, displayName(s.account)),
      h('span', { class: 'acct' }, `@${acct}`)),
    h('a', { class: 'time', href: route.status(s.id), title: fullDate(s.created_at) },
      timeAgo(s.created_at), s.edited_at ? ' *' : ''),
  ));

  if (s.in_reply_to_id && !inThread) {
    card.append(h('div', { class: 'muted', style: { fontSize: '13px', marginTop: '6px' } },
      h('a', { href: route.status(s.id), class: 'muted' }, '↳ Reply in a thread')));
  }

  const body = h('div', {});
  body.append(h('div', { class: 'content', lang: s.language || null },
    sanitize(s.content, { emojis: s.emojis, mentions: s.mentions, tags: s.tags })));
  if (s.poll) body.append(renderPoll(s.poll));
  if (s.media_attachments?.length) body.append(renderMedia(s.media_attachments, s.sensitive));
  else if (s.card) body.append(renderCard(s.card));

  if (s.spoiler_text) {
    const toggle = h('button', { class: 'cw-toggle' });
    const setOpen = (open) => {
      body.hidden = !open;
      toggle.textContent = open ? 'Show less' : 'Show more';
    };
    toggle.addEventListener('click', () => setOpen(body.hidden));
    setOpen(prefs.expandCW);
    card.append(h('div', { class: 'cw' },
      h('span', { class: 'cw-text' }, emojify(s.spoiler_text, emojiIndex(s.emojis))), toggle));
  }
  card.append(body);

  card.append(h('div', { class: 'status-foot' },
    h('a', { href: route.status(s.id), title: 'Replies' }, `💬 ${fmtNum(s.replies_count)}`),
    h('span', { title: 'Boosts' }, `↻ ${fmtNum(s.reblogs_count)}`),
    h('span', { title: 'Favourites' }, `★ ${fmtNum(s.favourites_count)}`),
    h('span', { class: 'spacer' }),
    safeUrl(s.url || s.uri) && h('a', {
      href: safeUrl(s.url || s.uri), target: '_blank', rel: 'noopener noreferrer',
      title: 'Open on the original server',
    }, 'Original ↗'),
  ));
  return card;
}

function renderMedia(attachments, sensitive) {
  const items = attachments.slice(0, 4);
  const grid = h('div', { class: `media n${items.length}` });
  for (const m of items) {
    const url = safeUrl(m.url || m.remote_url);
    const preview = safeUrl(m.preview_url) || url;
    const alt = m.description || '';
    let el;
    if (m.type === 'image' && preview) {
      el = h('img', { src: preview, alt, title: alt, loading: 'lazy', onclick: () => openLightbox(m) });
    } else if ((m.type === 'gifv') && url) {
      el = h('video', { src: url, autoplay: true, loop: true, muted: true, playsinline: true, 'aria-label': alt, onclick: () => openLightbox(m) });
      el.muted = true;
    } else if (m.type === 'video' && url) {
      el = h('video', { src: url, poster: preview, controls: true, preload: 'none', playsinline: true, 'aria-label': alt });
    } else if (m.type === 'audio' && url) {
      el = h('audio', { src: url, controls: true, preload: 'none', 'aria-label': alt });
    } else {
      el = h('a', { href: safeUrl(m.remote_url || m.url) || '#', target: '_blank', rel: 'noopener noreferrer', style: { display: 'block', padding: '40px 12px', textAlign: 'center' } }, 'Open attachment ↗');
    }
    grid.append(h('div', { class: 'media-item' }, el,
      m.type === 'gifv' ? h('span', { class: 'badge' }, 'GIF') : null,
      alt && m.type === 'image' ? h('span', { class: 'badge', title: alt }, 'ALT') : null));
  }
  if (sensitive && !prefs.revealSensitive) {
    const cover = h('button', { class: 'sensitive-cover', onclick: () => cover.remove() }, 'Sensitive media — click to show');
    grid.append(cover);
  }
  return grid;
}

function renderCard(card) {
  const url = safeUrl(card.url);
  if (!url || !card.title) return document.createTextNode('');
  const img = safeUrl(card.image);
  return h('a', { class: 'card', href: url, target: '_blank', rel: 'noopener noreferrer nofollow' },
    img && h('img', { src: img, alt: '', loading: 'lazy' }),
    h('div', { class: 'card-body' },
      h('div', { class: 'provider' }, card.provider_name || new URL(url).hostname),
      h('div', { class: 'title' }, card.title),
      card.description && h('div', { class: 'desc' }, card.description)));
}

function renderPoll(poll) {
  const total = poll.voters_count ?? poll.votes_count ?? 0;
  const denom = poll.multiple ? (poll.voters_count || poll.votes_count) : poll.votes_count;
  const map = emojiIndex(poll.emojis);
  const box = h('div', { class: 'poll' });
  for (const opt of poll.options) {
    const pct = denom ? Math.round(((opt.votes_count || 0) / denom) * 100) : 0;
    box.append(h('div', { class: 'poll-option' },
      h('div', { class: 'bar', style: { width: `${pct}%` } }),
      h('span', {}, emojify(opt.title, map)),
      h('span', { class: 'muted' }, `${pct}%`)));
  }
  const closes = poll.expires_at ? (poll.expired ? 'Closed' : `Closes ${timeAgo(poll.expires_at)}`) : '';
  box.append(h('div', { class: 'poll-meta' },
    `${fmtNum(total)} ${poll.voters_count != null ? 'people' : 'votes'}`, closes ? ` · ${closes}` : ''));
  return box;
}

// ---------------------------------------------------------------- lightbox

function openLightbox(media) {
  const box = $('#lightbox');
  const url = safeUrl(media.url || media.remote_url);
  if (!url) return;
  const el = media.type === 'image'
    ? h('img', { src: url, alt: media.description || '' })
    : h('video', { src: url, autoplay: true, loop: true, muted: true, controls: true, playsinline: true });
  $('.lightbox-body', box).replaceChildren(el);
  $('.lightbox-caption', box).textContent = media.description || '';
  box.hidden = false;
}

function closeLightbox() {
  const box = $('#lightbox');
  box.hidden = true;
  $('.lightbox-body', box).replaceChildren();
}

// ---------------------------------------------------------------- views

function renderHome(main) {
  const input = h('input', {
    type: 'text', name: 'server', placeholder: 'mastodon.social, @user@server, or a post link',
    'aria-label': 'Server, handle, or link', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const form = h('form', { class: 'go-form', onsubmit: (e) => { e.preventDefault(); go(input.value); } },
    input, h('button', { class: 'btn primary', type: 'submit' }, 'Explore'));

  const recent = readJSON(RECENTS_KEY, []);
  const recentSection = recent.length ? [
    h('div', { class: 'section-label' }, h('span', {}, 'Recently visited'),
      h('button', { onclick: () => { writeJSON(RECENTS_KEY, []); render(); } }, 'Clear')),
    h('div', { class: 'server-grid' }, recent.map((host) =>
      h('a', { class: 'panel server-card', href: route.local(host) }, h('strong', {}, host)))),
  ] : [];

  const prefsSection = [
    h('div', { class: 'section-label' }, h('span', {}, 'Preferences')),
    h('div', { class: 'panel', style: { padding: '12px 16px', display: 'grid', gap: '8px' } },
      prefToggle('expandCW', 'Always expand content warnings'),
      prefToggle('revealSensitive', 'Always show sensitive media')),
  ];

  main.append(
    h('section', { class: 'hero' },
      h('h1', {}, 'Browse the fediverse'),
      h('p', {}, 'Read public timelines, trending posts, hashtags and profiles on any Mastodon-compatible server. No account needed.'),
      form),
    ...recentSection,
    h('div', { class: 'section-label' }, h('span', {}, 'Popular servers')),
    h('div', { class: 'server-grid' }, SUGGESTED_SERVERS.map(([host, blurb]) =>
      h('a', { class: 'panel server-card', href: route.local(host) }, h('strong', {}, host), h('span', {}, blurb)))),
    ...prefsSection,
  );
  setTimeout(() => input.focus(), 0);
}

function prefToggle(key, label) {
  const box = h('input', { type: 'checkbox' });
  box.checked = !!prefs[key];
  box.addEventListener('change', () => { prefs[key] = box.checked; writeJSON(PREFS_KEY, prefs); });
  return h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, box, label);
}

/** Interpret the home-page input: a server, a @user@server handle, or a post/profile URL. */
function go(raw) {
  const text = String(raw || '').trim();
  if (!text) return;

  const handle = text.match(/^@?([a-z0-9_.-]+)@([a-z0-9.-]+\.[a-z]{2,})$/i);
  if (handle) { location.hash = route.account(`${handle[1]}@${handle[2].toLowerCase()}`, handle[2].toLowerCase()); return; }

  const asUrl = safeUrl(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  if (asUrl) {
    const u = new URL(asUrl);
    const host = u.host.toLowerCase();
    // https://server/@user/12345 or https://server/notice/ABC
    const post = u.pathname.match(/^\/@[^/]+\/(\w+)\/?$/) || u.pathname.match(/^\/(?:notice|notes|statuses)\/([\w-]+)\/?$/);
    if (post) { location.hash = route.status(post[1], host); return; }
    const profile = u.pathname.match(/^\/@([^/@]+)(?:@([^/]+))?\/?$/);
    if (profile) { location.hash = route.account(`${profile[1]}@${profile[2] || host}`, host); return; }
    const tag = u.pathname.match(/^\/tags\/([^/]+)\/?$/);
    if (tag) { location.hash = route.tag(decodeURIComponent(tag[1]), host); return; }
  }

  const host = normalizeHost(text);
  if (host) location.hash = route.local(host);
  else alert('That doesn\'t look like a server name, handle, or link.');
}

async function renderTimeline(ctx, title, path, params) {
  const feed = h('div', { class: 'feed' });
  ctx.main.append(feed, pager(ctx, feed, statusPage(path, params), (s) => renderStatus(s),
    `No public posts on the ${title.toLowerCase()} timeline.`));
}

async function renderTag(ctx, tag) {
  tag = tag.replace(/^#/, '');
  const feed = h('div', { class: 'feed' });
  ctx.main.append(h('h2', { class: 'page-title' }, `#${tag}`), feed,
    pager(ctx, feed, statusPage(`/api/v1/timelines/tag/${encodeURIComponent(tag)}`, {}), (s) => renderStatus(s),
      `No posts tagged #${tag} that ${state.instance} knows about.`));
}

async function renderTrending(ctx, kind) {
  const sub = h('nav', { class: 'subtabs' },
    ['posts', 'tags', 'links'].map((k) =>
      h('a', { href: route.trending(state.instance, k), class: k === kind ? 'active' : null },
        k[0].toUpperCase() + k.slice(1))));
  ctx.main.append(sub);

  if (kind === 'tags') {
    const list = h('div', { class: 'panel list' });
    ctx.main.append(list, pager(ctx, list, offsetPage('/api/v1/trends/tags', {}, 10), renderTagRow, 'No trending hashtags.'));
  } else if (kind === 'links') {
    const list = h('div', { class: 'panel list' });
    ctx.main.append(list, pager(ctx, list, offsetPage('/api/v1/trends/links', {}, 10), renderLinkRow, 'No trending links.'));
  } else {
    const feed = h('div', { class: 'feed' });
    ctx.main.append(feed, pager(ctx, feed, offsetPage('/api/v1/trends/statuses'), (s) => renderStatus(s), 'No trending posts.'));
  }
}

function sparkline(history) {
  const pts = (history || []).slice(0, 7).reverse().map((d) => Number(d.uses) || 0);
  if (pts.length < 2) return null;
  const max = Math.max(...pts, 1);
  const w = 60, hgt = 22;
  const d = pts.map((v, i) => `${i ? 'L' : 'M'}${(i / (pts.length - 1)) * w},${hgt - (v / max) * (hgt - 2) - 1}`).join(' ');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('width', w);
  svg.setAttribute('height', hgt);
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function renderTagRow(tag) {
  const hist = tag.history || [];
  const people = hist.slice(0, 2).reduce((n, d) => n + Number(d.accounts || 0), 0);
  return h('a', { class: 'tag-row', href: route.tag(tag.name) },
    h('div', { class: 'grow' },
      h('div', { style: { fontWeight: 700 } }, `#${tag.name}`),
      hist.length ? h('div', { class: 'sub' }, `${fmtNum(people)} people in the past 2 days`) : null),
    sparkline(hist));
}

function renderLinkRow(link) {
  const url = safeUrl(link.url);
  const img = safeUrl(link.image);
  return h('a', { class: 'link-row', href: url || '#', target: '_blank', rel: 'noopener noreferrer nofollow' },
    img && h('img', { src: img, alt: '', loading: 'lazy' }),
    h('div', { class: 'grow' },
      h('div', { class: 'sub' }, link.provider_name || (url ? new URL(url).hostname : '')),
      h('div', { class: 'title' }, link.title || url),
      link.history?.length ? h('div', { class: 'sub' },
        `${fmtNum(link.history.slice(0, 2).reduce((n, d) => n + Number(d.accounts || 0), 0))} people sharing`) : null));
}

function renderAccountRow(account) {
  const acct = fullAcct(account);
  return h('a', { class: 'account-row', href: route.account(acct) },
    avatarImg(account),
    h('div', { class: 'grow' },
      h('div', { class: 'name' }, displayName(account)),
      h('div', { class: 'sub' }, `@${acct} · ${fmtNum(account.followers_count)} followers`)));
}

async function lookupAccount(acct) {
  try {
    return await api('/api/v1/accounts/lookup', { acct });
  } catch (err) {
    if (err.status !== 404 && err.status !== 400) throw err;
  }
  // Fall back to search, which some servers support for remote accounts.
  const res = await api('/api/v2/search', { q: `@${acct}`, type: 'accounts', limit: 1 });
  const hit = res.accounts?.[0];
  if (hit && fullAcct(hit).toLowerCase() === acct.toLowerCase()) return hit;
  throw new ApiError(404, `${state.instance} doesn't know about @${acct}.`);
}

async function renderAccount(ctx, acct, tab) {
  // Normalise: accounts local to this server are looked up without the domain.
  const [user, domain] = acct.split('@');
  const isLocal = !domain || domain === state.instance;
  ctx.main.append(spinner());

  let account;
  try {
    account = await lookupAccount(isLocal ? user : acct);
  } catch (err) {
    if (!ctx.alive()) return;
    ctx.main.replaceChildren(errorNotice(err));
    if (!isLocal) {
      ctx.main.append(h('div', { class: 'load-more' },
        h('a', { class: 'btn primary', href: route.account(acct, domain) }, `View on ${domain} instead`)));
    }
    return;
  }
  if (!ctx.alive()) return;
  ctx.main.replaceChildren(renderProfileHeader(account, acct));

  const tabs = [['posts', 'Posts'], ['replies', 'Posts & replies'], ['media', 'Media']];
  ctx.main.append(h('nav', { class: 'subtabs' }, tabs.map(([key, label]) =>
    h('a', { href: route.account(acct, state.instance, key === 'posts' ? '' : key), class: key === tab ? 'active' : null }, label))));

  const params = tab === 'media' ? { only_media: true }
    : tab === 'replies' ? {} : { exclude_replies: true };

  // Pinned posts on the main tab.
  const feed = h('div', { class: 'feed' });
  if (tab === 'posts') {
    api(`/api/v1/accounts/${account.id}/statuses`, { pinned: true }).then((pinned) => {
      if (!ctx.alive() || !pinned?.length) return;
      feed.prepend(...pinned.map((s) => {
        const el = renderStatus(s);
        el.prepend(h('div', { class: 'boost-line', style: { marginLeft: 0 } }, '📌 Pinned'));
        return el;
      }));
    }).catch(() => { /* pinned posts are optional */ });
  }
  ctx.main.append(feed, pager(ctx, feed, statusPage(`/api/v1/accounts/${account.id}/statuses`, params),
    (s) => renderStatus(s), 'No public posts.'));
}

function renderProfileHeader(a, acct) {
  const [, domain] = acct.split('@');
  const map = emojiIndex(a.emojis);
  const header = safeUrl(a.header_static || a.header);
  const actions = h('div', { class: 'profile-actions' });
  if (domain && domain !== state.instance) {
    actions.append(h('a', { class: 'btn', href: route.account(acct, domain), title: 'Their home server may show more posts' }, `View on ${domain}`));
  }
  if (safeUrl(a.url)) {
    actions.append(h('a', { class: 'btn', href: safeUrl(a.url), target: '_blank', rel: 'noopener noreferrer' }, 'Original ↗'));
  }

  const fields = (a.fields || []).filter((f) => f.name);
  return h('section', { class: 'panel profile' },
    h('div', { class: 'profile-header', style: header ? { backgroundImage: `url("${header.replace(/"/g, '%22')}")` } : null }),
    h('div', { class: 'profile-main' },
      h('div', { class: 'profile-top' }, avatarImg(a, 'profile-avatar'), actions),
      h('h2', {}, displayName(a), a.bot ? h('span', { class: 'bot-tag' }, 'BOT') : null),
      h('div', { class: 'acct' }, `@${acct}`),
      a.note ? h('div', { class: 'content bio' }, sanitize(a.note, { emojis: a.emojis })) : null,
      fields.length ? h('dl', { class: 'fields' }, fields.map((f) => h('div', {},
        h('dt', {}, emojify(f.name, map)),
        h('dd', { class: f.verified_at ? 'verified' : null },
          f.verified_at ? '✓ ' : null, sanitize(f.value, { emojis: a.emojis }))))) : null,
      h('div', { class: 'stats' },
        h('span', {}, h('strong', {}, fmtNum(a.statuses_count)), ' posts'),
        h('span', {}, h('strong', {}, fmtNum(a.following_count)), ' following'),
        h('span', {}, h('strong', {}, fmtNum(a.followers_count)), ' followers'),
        a.created_at ? h('span', { class: 'muted' }, `Joined ${new Date(a.created_at).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`) : null)));
}

async function renderThread(ctx, id) {
  ctx.main.append(spinner());
  const [status, context] = await Promise.all([
    api(`/api/v1/statuses/${encodeURIComponent(id)}`),
    api(`/api/v1/statuses/${encodeURIComponent(id)}/context`).catch(() => ({ ancestors: [], descendants: [] })),
  ]);
  if (!ctx.alive()) return;

  // Work out how deep each reply sits so we can indent the conversation.
  const depth = new Map([[status.id, 0]]);
  const feed = h('div', { class: 'feed' });
  for (const s of context.ancestors) feed.append(renderStatus(s, { inThread: true }));
  const focused = renderStatus(status, { focused: true, inThread: true });
  feed.append(focused);
  for (const s of context.descendants) {
    const d = (depth.get(s.in_reply_to_id) ?? 0) + 1;
    depth.set(s.id, d);
    feed.append(renderStatus(s, { depth: d, inThread: true }));
  }
  ctx.main.replaceChildren(feed);
  if (context.ancestors.length) focused.scrollIntoView({ block: 'start' });
}

async function renderSearch(ctx, q) {
  $('#search-input').value = q;
  ctx.main.append(h('h2', { class: 'page-title' }, `Results for “${q}”`), spinner());
  const res = await api('/api/v2/search', { q, limit: 20 });
  if (!ctx.alive()) return;
  ctx.main.lastChild.remove();

  const sections = [];
  if (res.accounts?.length) {
    sections.push(h('div', { class: 'section-label' }, h('span', {}, 'People')),
      h('div', { class: 'panel list' }, res.accounts.map(renderAccountRow)));
  }
  if (res.hashtags?.length) {
    sections.push(h('div', { class: 'section-label' }, h('span', {}, 'Hashtags')),
      h('div', { class: 'panel list' }, res.hashtags.map((t) => renderTagRow(typeof t === 'string' ? { name: t } : t))));
  }
  if (res.statuses?.length) {
    sections.push(h('div', { class: 'section-label' }, h('span', {}, 'Posts')),
      h('div', { class: 'feed' }, res.statuses.map((s) => renderStatus(s))));
  }
  if (!sections.length) {
    sections.push(h('div', { class: 'panel notice' },
      'No results. Logged-out search on most servers only covers people and hashtags the server already knows. ',
      'Try a full handle like @user@server, or a #hashtag.'));
  }
  ctx.main.append(...sections);
}

async function renderAbout(ctx) {
  ctx.main.append(spinner());
  let info;
  try { info = await api('/api/v2/instance'); } catch { info = await api('/api/v1/instance'); }
  if (!ctx.alive()) return;

  const thumb = safeUrl(info.thumbnail?.url || info.thumbnail);
  const users = info.usage?.users?.active_month ?? info.stats?.user_count;
  const usersLabel = info.usage?.users?.active_month != null ? 'active users this month' : 'users';
  const contact = info.contact?.account || info.contact_account;
  const desc = info.description || info.short_description || '';
  const rules = info.rules || [];
  const langs = info.languages || [];

  ctx.main.replaceChildren(h('section', { class: 'panel about' },
    thumb && h('img', { class: 'about-thumb', src: thumb, alt: '' }),
    h('div', { class: 'about-body' },
      h('h2', {}, info.title || state.instance),
      h('div', { class: 'muted' }, [
        state.instance,
        info.version ? `v${info.version}` : null,
        users != null ? `${fmtNum(users)} ${usersLabel}` : null,
        info.stats?.status_count != null ? `${fmtNum(info.stats.status_count)} posts` : null,
        langs.length ? langs.join(', ') : null,
      ].filter(Boolean).join(' · ')),
      desc ? h('div', { class: 'content', style: { marginTop: '12px' } }, sanitize(desc)) : null,
      contact ? h('p', {}, 'Contact: ', h('a', { href: route.account(fullAcct(contact)) }, `@${fullAcct(contact)}`)) : null,
      rules.length ? [h('h3', {}, 'Server rules'),
        h('ol', { class: 'rules' }, rules.map((r) => h('li', {}, r.text)))] : null,
      h('p', {}, h('a', { href: `https://${state.instance}/`, target: '_blank', rel: 'noopener noreferrer' }, `Visit ${state.instance} ↗`)),
    ),
  ));

  // Directory of active local profiles, where the server publishes one.
  const list = h('div', { class: 'panel list' });
  const section = h('div', {}, h('div', { class: 'section-label' }, h('span', {}, 'Active people here')), list);
  api('/api/v1/directory', { local: true, order: 'active', limit: 12 }).then((accounts) => {
    if (!ctx.alive() || !accounts?.length) return;
    list.append(...accounts.map(renderAccountRow));
    ctx.main.append(section);
  }).catch(() => { /* directory is optional */ });
}

// ---------------------------------------------------------------- wiring

$('#search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#search-input').value.trim();
  if (!q) return;
  if (/^#[^\s#]+$/.test(q)) { location.hash = route.tag(q.slice(1)); return; }
  const handle = q.match(/^@?([a-z0-9_.-]+@[a-z0-9.-]+\.[a-z]{2,})$/i);
  if (handle) { location.hash = route.account(handle[1]); return; }
  location.hash = route.search(q);
});

$('#instance-chip').addEventListener('click', () => {
  const next = prompt('Switch to which server?', state.instance || '');
  const host = normalizeHost(next);
  if (host) location.hash = route.local(host);
});

$('#lightbox').addEventListener('click', (e) => {
  if (e.target.tagName !== 'VIDEO') closeLightbox();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeLightbox();
});

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
render();
