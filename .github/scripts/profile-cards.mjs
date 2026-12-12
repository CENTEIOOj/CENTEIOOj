// Generates the profile cards from the user's public GitHub activity:
//   dist/dev-level.svg     1–10 level with an ELO score
//   dist/achievements.svg  10 medals, unlocked or with progress
//   dist/bug-chase.svg     the last 12 months of contributions as a maze-chase game
// Usage: GITHUB_TOKEN=... GH_USER=name node .github/scripts/profile-cards.mjs
//        MOCK='{"contributions":150,...}' node .github/scripts/profile-cards.mjs  (offline preview)
import { mkdirSync, writeFileSync } from 'node:fs';

const USER = process.env.GH_USER;
const TOKEN = process.env.GITHUB_TOKEN;
const OUT_DIR = process.env.OUT_DIR ?? 'dist';
const TZ = process.env.TZ_NAME ?? 'Europe/Lisbon';

const LEVELS = [
  { lvl: 1, min: 100, max: 500, color: '#EDEDED' },
  { lvl: 2, min: 501, max: 750, color: '#1CE400' },
  { lvl: 3, min: 751, max: 900, color: '#1CE400' },
  { lvl: 4, min: 901, max: 1050, color: '#FFC800' },
  { lvl: 5, min: 1051, max: 1200, color: '#FFC800' },
  { lvl: 6, min: 1201, max: 1350, color: '#FFC800' },
  { lvl: 7, min: 1351, max: 1530, color: '#FFC800' },
  { lvl: 8, min: 1531, max: 1750, color: '#FF6309' },
  { lvl: 9, min: 1751, max: 2000, color: '#FF6309' },
  { lvl: 10, min: 2001, max: Infinity, color: '#FE1F00' },
];

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

async function fetchStats() {
  const base = await gql(
    `query($login: String!) {
      user(login: $login) {
        createdAt
        followers { totalCount }
        contributionsCollection { contributionCalendar { weeks { contributionDays { date contributionCount weekday } } } }
        pullRequests(states: MERGED) { totalCount }
        repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC, first: 100) {
          totalCount
          nodes { nameWithOwner stargazerCount languages(first: 10) { nodes { name } } }
        }
        repositoriesContributedTo(first: 50, includeUserRepositories: false,
          contributionTypes: [COMMIT, PULL_REQUEST]) {
          nodes { nameWithOwner isPrivate isFork languages(first: 10) { nodes { name } } }
        }
      }
    }`,
    { login: USER },
  );
  const u = base.user;
  const langs = new Set();
  for (const r of [...u.repositories.nodes, ...u.repositoriesContributedTo.nodes])
    for (const l of r.languages.nodes) langs.add(l.name);

  // Contributions year by year (the API allows at most one year per query).
  const days = [];
  let contributions = 0;
  let lastYear = 0;
  const now = new Date();
  for (let y = new Date(u.createdAt).getUTCFullYear(); y <= now.getUTCFullYear(); y++) {
    const from = new Date(Date.UTC(y, 0, 1)).toISOString();
    const to = y === now.getUTCFullYear() ? now.toISOString() : new Date(Date.UTC(y, 11, 31, 23, 59, 59)).toISOString();
    const d = await gql(
      `query($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) { contributionsCollection(from: $from, to: $to) {
          contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } }
        } }
      }`,
      { login: USER, from, to },
    );
    const cal = d.user.contributionsCollection.contributionCalendar;
    contributions += cal.totalContributions;
    for (const w of cal.weeks) for (const day of w.contributionDays) days.push(day);
  }
  const yearAgo = Date.now() - 365 * 864e5;
  let streak = 0;
  let longest = 0;
  for (const day of days.sort((a, b) => a.date.localeCompare(b.date))) {
    if (new Date(day.date).getTime() >= yearAgo) lastYear += day.contributionCount;
    streak = day.contributionCount > 0 ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }

  // Commit times from public repos, for the rhythm card and the Night Owl medal.
  const hours = Array(24).fill(0);
  const weekdays = Array(7).fill(0); // Monday first
  const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23', weekday: 'short' });
  const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
  const repoNames = [...u.repositories.nodes, ...u.repositoriesContributedTo.nodes].map((r) => r.nameWithOwner);
  for (const name of repoNames) {
    for (let page = 1; page <= 5; page++) {
      const res = await fetch(`https://api.github.com/repos/${name}/commits?author=${USER}&per_page=100&page=${page}`, {
        headers: { Authorization: `bearer ${TOKEN}`, Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) break;
      const commits = await res.json();
      for (const c of commits) {
        const parts = Object.fromEntries(hourFmt.formatToParts(new Date(c.commit.author.date)).map((x) => [x.type, x.value]));
        hours[Number(parts.hour)]++;
        weekdays[WD[parts.weekday]]++;
      }
      if (commits.length < 100) break;
    }
  }

  return {
    calendar: u.contributionsCollection.contributionCalendar.weeks.map((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, weekday: d.weekday })),
    ),
    hours,
    weekdays,
    contributions,
    lastYear,
    // Own public repos plus public repos I committed to or opened PRs in (for example my organisation's).
    repos: u.repositories.totalCount + u.repositoriesContributedTo.nodes.filter((r) => !r.isPrivate && !r.isFork).length,
    stars: u.repositories.nodes.reduce((s, r) => s + r.stargazerCount, 0),
    followers: u.followers.totalCount,
    prs: u.pullRequests.totalCount,
    languages: langs.size,
    years: (Date.now() - new Date(u.createdAt).getTime()) / (365.25 * 864e5),
    longestStreak: longest,
  };
}

// Every factor is capped so one number alone can't carry the score.
export function elo(s) {
  return Math.round(
    100 +
      Math.min(s.contributions, 1000) * 1.5 +
      Math.min(s.lastYear, 500) * 1.2 +
      Math.min(s.repos, 30) * 15 +
      Math.min(s.stars, 200) * 5 +
      Math.min(s.followers, 200) * 3 +
      Math.min(s.prs, 200) * 4 +
      Math.min(s.languages, 10) * 30 +
      Math.min(s.years, 10) * 20 +
      Math.min(s.longestStreak, 100) * 3,
  );
}

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const fmt = (n) => Math.round(n).toLocaleString('en-US');

function render(s) {
  const score = elo(s);
  const L = LEVELS.find((l) => score >= l.min && score <= l.max) ?? LEVELS[0];
  const next = LEVELS[L.lvl]; // undefined at level 10
  const pct = next ? (score - L.min) / (next.min - L.min) : 1;
  const c = L.color;

  // Gauge: 270° arc around the level number, filled by progress inside the level.
  const cx = 92, cy = 100, r = 52, sweep = 270, start = 135;
  const pt = (deg) => {
    const a = (deg * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  const arc = (from, len) => {
    const [x1, y1] = pt(from);
    const [x2, y2] = pt(from + len);
    return `M${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 ${len > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  };
  const fill = Math.max(4, sweep * pct);

  const segs = LEVELS.map((l, i) => {
    const x = 196 + i * 27;
    const on = l.lvl <= L.lvl;
    return `<rect x="${x}" y="150" width="23" height="6" rx="3" fill="${on ? l.color : '#2A2F3A'}" opacity="${l.lvl === L.lvl ? 1 : on ? 0.55 : 1}"/>
    <text x="${x + 11.5}" y="172" class="tiny" text-anchor="middle" fill="${l.lvl === L.lvl ? c : '#5B6170'}">${l.lvl}</text>`;
  }).join('');

  const stats = [
    ['CONTRIBUTIONS', fmt(s.contributions)],
    ['REPOS', fmt(s.repos)],
    ['LANGUAGES', fmt(s.languages)],
    ['STARS', fmt(s.stars)],
  ]
    .map(([k, v], i) => `<g transform="translate(${[196, 296, 352, 428][i]},112)"><text class="val">${esc(v)}</text><text y="14" class="tiny" fill="#7D8590">${k}</text></g>`)
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="495" height="195" viewBox="0 0 495 195" role="img" aria-label="Dev level ${L.lvl}, ${score} ELO">
  <style>
    text { font-family: 'Segoe UI', Ubuntu, 'Helvetica Neue', Arial, sans-serif; }
    .tiny { font-size: 9px; font-weight: 700; letter-spacing: .6px; }
    .val { font-size: 15px; font-weight: 800; fill: #E6EDF3; }
    @keyframes grow { from { stroke-dashoffset: ${((fill / 360) * 2 * Math.PI * r).toFixed(1)}; } to { stroke-dashoffset: 0; } }
    .prog { stroke-dasharray: ${((fill / 360) * 2 * Math.PI * r).toFixed(1)}; animation: grow 1.4s ease-out forwards; }
    @keyframes glow { 0%,100% { opacity: .35 } 50% { opacity: .7 } }
    .glow { animation: glow 2.6s ease-in-out infinite; }
  </style>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#161B22"/><stop offset="1" stop-color="#0D1117"/></linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FF8A3D"/><stop offset=".5" stop-color="#FF3D9A"/><stop offset="1" stop-color="#7C3AED"/></linearGradient>
    <radialGradient id="halo"><stop offset="0" stop-color="${c}" stop-opacity=".45"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>
  </defs>
  <clipPath id="card"><rect width="495" height="195" rx="12"/></clipPath>
  <rect x=".5" y=".5" width="494" height="194" rx="12" fill="url(#bg)" stroke="#30363D"/>
  <rect width="495" height="3" fill="url(#edge)" clip-path="url(#card)"/>

  <circle cx="${cx}" cy="${cy}" r="70" fill="url(#halo)" class="glow"/>
  <path d="${arc(start, sweep)}" fill="none" stroke="#2A2F3A" stroke-width="9" stroke-linecap="round"/>
  <path d="${arc(start, fill)}" fill="none" stroke="${c}" stroke-width="9" stroke-linecap="round" class="prog"/>
  <circle cx="${cx}" cy="${cy}" r="38" fill="#0D1117" stroke="${c}" stroke-opacity=".35"/>
  <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="44" font-weight="900" fill="${c}">${L.lvl}</text>
  <text x="${cx}" y="${cy + 62}" text-anchor="middle" class="tiny" fill="#7D8590">LEVEL</text>

  <text x="196" y="40" class="tiny" fill="#7D8590">DEV LEVEL · @${esc(USER ?? '')}</text>
  <text x="196" y="78" font-size="34" font-weight="900" fill="#E6EDF3">${fmt(score)}<tspan font-size="14" font-weight="800" fill="${c}" dx="6">ELO</tspan></text>
  <text x="474" y="78" text-anchor="end" font-size="11" font-weight="700" fill="#7D8590">${next ? `+${fmt(next.min - score)} to Level ${next.lvl}` : 'MAX LEVEL'}</text>
  <rect x="196" y="88" width="278" height="5" rx="2.5" fill="#2A2F3A"/>
  <rect x="196" y="88" width="${(278 * pct).toFixed(1)}" height="5" rx="2.5" fill="${c}"/>
  ${stats}
  ${segs}
</svg>`;
}


const CARD_STYLE = `text { font-family: 'Segoe UI', Ubuntu, 'Helvetica Neue', Arial, sans-serif; }
    .tiny { font-size: 9px; font-weight: 700; letter-spacing: .6px; }
    .lbl { font-size: 11px; font-weight: 700; fill: #E6EDF3; }
    .sub { font-size: 10px; font-weight: 600; fill: #7D8590; }
    .fade { opacity: 0; animation: in .6s ease-out forwards; }
    @keyframes in { to { opacity: 1 } }`;
const cardDefs = (w, h) => `<defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#161B22"/><stop offset="1" stop-color="#0D1117"/></linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FF8A3D"/><stop offset=".5" stop-color="#FF3D9A"/><stop offset="1" stop-color="#7C3AED"/></linearGradient>
    <clipPath id="card"><rect width="${w}" height="${h}" rx="12"/></clipPath>
  </defs>
  <rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="12" fill="url(#bg)" stroke="#30363D"/>
  <rect width="${w}" height="3" fill="url(#edge)" clip-path="url(#card)"/>`;

const nightShare = (s) => {
  const total = s.hours.reduce((a, b) => a + b, 0);
  const night = [22, 23, 0, 1, 2, 3, 4].reduce((a, h) => a + s.hours[h], 0);
  return { total, night, pct: total ? night / total : 0 };
};

// Icons are drawn in a 24×24 box centred on the medal.
const ICONS = {
  commit: '<circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M0 12h7M17 12h7" stroke="currentColor" stroke-width="2.4"/>',
  hundred: '<text x="12" y="16.5" text-anchor="middle" font-size="12" font-weight="900" fill="currentColor">100</text>',
  thousand: '<text x="12" y="17" text-anchor="middle" font-size="14" font-weight="900" fill="currentColor">1K</text>',
  code: '<path d="M8 6 2 12l6 6M16 6l6 6-6 6M14 3l-4 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
  fire: '<path d="M12 1c1 4 6 6.5 6 12.5A6 6 0 0 1 6 13.5c0-2.5 1.2-4 2.5-5.2.2 1.8 1 3 2.3 3.6C10.3 8 10.8 4.4 12 1z" fill="currentColor"/>',
  blocks: '<rect x="2" y="13" width="9" height="9" rx="1.5" fill="currentColor"/><rect x="13" y="13" width="9" height="9" rx="1.5" fill="currentColor"/><rect x="7.5" y="2" width="9" height="9" rx="1.5" fill="currentColor"/>',
  star: '<path d="m12 1.5 3.2 6.6 7.3 1-5.3 5.1 1.3 7.2L12 18l-6.5 3.4 1.3-7.2L1.5 9.1l7.3-1z" fill="currentColor"/>',
  merge: '<circle cx="6" cy="4.5" r="2.8" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="6" cy="19.5" r="2.8" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="18" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M6 7.3v9.4M6 7.5c0 4.5 4 4.5 9.2 4.5" fill="none" stroke="currentColor" stroke-width="2.2"/>',
  moon: '<path d="M15.5 2A10 10 0 1 0 22 17.5 8 8 0 0 1 15.5 2z" fill="currentColor"/>',
  shield: '<path d="M12 1 3 4.5v6.8c0 5.6 3.8 10.2 9 11.7 5.2-1.5 9-6.1 9-11.7V4.5z" fill="currentColor"/><path d="m8 12 3 3 5-6" fill="none" stroke="#0D1117" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
};

function achievements(s) {
  const n = nightShare(s);
  return [
    { name: 'First Commit', icon: 'commit', have: s.contributions, need: 1 },
    { name: 'Century', icon: 'hundred', have: s.contributions, need: 100 },
    { name: 'Thousand Club', icon: 'thousand', have: s.contributions, need: 1000 },
    { name: 'Polyglot', icon: 'code', have: s.languages, need: 5 },
    { name: 'On Fire', icon: 'fire', have: s.longestStreak, need: 7, unit: 'days' },
    { name: 'Builder', icon: 'blocks', have: s.repos, need: 10, unit: 'repos' },
    { name: 'Rising Star', icon: 'star', have: s.stars, need: 10, unit: 'stars' },
    { name: 'Team Player', icon: 'merge', have: s.prs, need: 1, unit: 'PR' },
    { name: 'Night Owl', icon: 'moon', have: Math.round(n.pct * 100), need: 25, unit: '% at night' },
    { name: 'Veteran', icon: 'shield', have: Math.floor(s.years), need: 5, unit: 'years' },
  ];
}

function renderAchievements(s) {
  const list = achievements(s);
  const got = list.filter((a) => a.have >= a.need).length;
  const W = 850, H = 250;
  const hex = (cx, cy, r) =>
    Array.from({ length: 6 }, (_, i) => {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
    }).join(' ');
  const medals = list
    .map((a, i) => {
      const col = i % 5, row = Math.floor(i / 5);
      const cx = 85 + col * 170, cy = 78 + row * 92;
      const on = a.have >= a.need;
      const pct = Math.min(1, a.have / a.need);
      return `<g class="fade" style="animation-delay:${(i * 0.08).toFixed(2)}s">
      <polygon points="${hex(cx - 48, cy, 26)}" fill="${on ? 'url(#medal)' : '#1C2129'}" stroke="${on ? '#FFB37A' : '#30363D'}" stroke-width="1.5"/>
      <g transform="translate(${cx - 60},${cy - 12})" color="${on ? '#FFFFFF' : '#4B5260'}">${ICONS[a.icon]}</g>
      <text x="${cx - 14}" y="${cy - 4}" class="lbl" fill="${on ? '#E6EDF3' : '#8B929C'}" style="fill:${on ? '#E6EDF3' : '#8B929C'}">${a.name}</text>
      ${
        on
          ? `<text x="${cx - 14}" y="${cy + 12}" class="sub" style="fill:#3FB950">✓ Unlocked</text>`
          : `<rect x="${cx - 14}" y="${cy + 4}" width="64" height="4" rx="2" fill="#2A2F3A"/><rect x="${cx - 14}" y="${cy + 4}" width="${(64 * pct).toFixed(1)}" height="4" rx="2" fill="#FF8A3D"/>
      <text x="${cx - 14}" y="${cy + 20}" class="sub">${fmt(a.have)}/${fmt(a.need)}${a.unit ? (a.unit.startsWith('%') ? '' : ' ') + a.unit : ''}</text>`
      }
    </g>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${got} of ${list.length} achievements unlocked">
  <style>${CARD_STYLE}</style>
  ${cardDefs(W, H)}
  <defs><linearGradient id="medal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF8A3D"/><stop offset="1" stop-color="#FF3D9A"/></linearGradient></defs>
  <text x="28" y="34" class="tiny" fill="#7D8590">ACHIEVEMENTS</text>
  <text x="${W - 28}" y="34" class="tiny" text-anchor="end" fill="#FF8A3D">${got} / ${list.length} UNLOCKED</text>
  ${medals}
</svg>`;
}

function renderBugChase(s) {
  const W = 850, H = 280, CELL = 12, GAP = 3, X0 = 28, Y0 = 84, STEP = CELL + GAP;
  const TICK = 1 / 9; // seconds per move
  const INTRO = 0.6, OUTRO = 2.8, MAX_TICKS = 240;
  const COLORS = ['#FF8A3D', '#FF5A6E', '#FF3D9A', '#9B6BFF'];
  const weeks = s.calendar.slice(-53);
  const cols = weeks.length, ROWS = 7;
  const max = Math.max(1, ...weeks.flat().map((d) => d.count));
  const total = weeks.flat().reduce((a, d) => a + d.count, 0);
  const key = (c, r) => `${c}:${r}`;
  const day = new Map(weeks.flatMap((w, c) => w.map((d) => [key(c, d.weekday), d])));
  const px = (c) => X0 + c * STEP + CELL / 2;
  const py = (r) => Y0 + r * STEP + CELL / 2;

  // Maze: short walls hanging from the top and bottom, plus a few islands in the middle row.
  const walls = new Set();
  for (let c = 3, i = 0; c < cols - 2; c += 6, i++) {
    const rows = i % 2 ? [4, 5, 6] : [0, 1, 2];
    for (const r of rows) walls.add(key(c, r));
    if (i % 2 && c + 4 < cols - 1) for (let x = c + 2; x <= c + 4; x++) walls.add(key(x, 3));
  }
  for (const k of [...walls]) if (!day.has(k) || day.get(k).count > 0) walls.delete(k); // never wall over a commit
  const open = (c, r) => day.has(key(c, r)) && !walls.has(key(c, r));
  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  const neighbours = (c, r) => DIRS.map(([dc, dr]) => [c + dc, r + dr]).filter(([x, y]) => open(x, y));
  const bfs = (c, r) => {
    const dist = new Map([[key(c, r), 0]]);
    const q = [[c, r]];
    while (q.length) {
      const [x, y] = q.shift();
      for (const [nx, ny] of neighbours(x, y)) if (!dist.has(key(nx, ny))) { dist.set(key(nx, ny), dist.get(key(x, y)) + 1); q.push([nx, ny]); }
    }
    return dist;
  };
  const nearestOpen = (c, r) => {
    let best = null, bd = Infinity;
    for (const k of day.keys()) { const [x, y] = k.split(':').map(Number); if (!open(x, y)) continue; const d = Math.abs(x - c) + Math.abs(y - r); if (d < bd) { bd = d; best = [x, y]; } }
    return best;
  };

  // Simulation.
  let hero = nearestOpen(0, 3);
  const roaches = [nearestOpen(cols - 1, 0), nearestOpen(cols - 1, 6)];
  const commits = new Set([...day.entries()].filter(([k, d]) => d.count > 0 && !walls.has(k)).map(([k]) => k));
  const dots = new Set([...day.keys()].filter((k) => !walls.has(k) && !commits.has(k)));
  const eatenAt = new Map([[key(...hero), 0]]);
  dots.delete(key(...hero));
  const heroPath = [hero], roachPaths = roaches.map((r) => [r]);
  let lastDir = [1, 0];
  let ticks = 0;
  let caught = 0;
  for (let t = 1; t <= MAX_TICKS; t++) {
    const fromRoach = roaches.map((r) => bfs(...r));
    const roachDist = (c, r) => Math.min(...fromRoach.map((m) => m.get(key(c, r)) ?? 99));
    const pool = commits.size ? commits : dots;
    if (!pool.size) break;
    const fromHero = bfs(...hero);
    let target = null, td = Infinity;
    for (const k of pool) { const d = fromHero.get(k) ?? Infinity; if (d < td) { td = d; target = k; } }
    if (!target) break;
    const toTarget = bfs(...target.split(':').map(Number));
    const danger = roachDist(...hero) <= 3;
    let best = hero, bs = -Infinity;
    for (const [nx, ny] of neighbours(...hero)) {
      const dT = toTarget.get(key(nx, ny)) ?? 99;
      const dR = roachDist(nx, ny);
      if (dR === 0) continue;
      const same = nx - hero[0] === lastDir[0] && ny - hero[1] === lastDir[1] ? 0.1 : 0;
      const sc = (danger ? dR * 3 - dT : -dT) + same;
      if (sc > bs) { bs = sc; best = [nx, ny]; }
    }
    lastDir = [best[0] - hero[0], best[1] - hero[1]];
    hero = best;
    const hk = key(...hero);
    if (!eatenAt.has(hk) && (commits.has(hk) || dots.has(hk))) eatenAt.set(hk, t);
    commits.delete(hk); dots.delete(hk);
    // Cockroaches wake up after a moment and move a bit slower than the hero.
    if (t > 10 && t % 3 !== 0) {
      const toHero = bfs(...hero);
      roaches.forEach((r, i) => {
        let nb = r, nd = toHero.get(key(...r)) ?? 99;
        for (const [nx, ny] of neighbours(...r)) { const d = toHero.get(key(nx, ny)) ?? 99; if (d < nd && !roaches.some((o, j) => j !== i && o[0] === nx && o[1] === ny)) { nd = d; nb = [nx, ny]; } }
        roaches[i] = nb;
      });
    }
    if (roaches.some((r) => r[0] === hero[0] && r[1] === hero[1])) caught++;
    heroPath.push(hero);
    roaches.forEach((r, i) => roachPaths[i].push(r));
    ticks = t;
    if (!commits.size && t > 120) break; // all commits collected, enough dots for one run
  }

  const PLAY = INTRO + ticks * TICK;
  const CYCLE = +(PLAY + OUTRO).toFixed(2);
  const k = (t) => Math.min(1, Math.max(0, t / CYCLE)).toFixed(4);
  const tt = (tick) => INTRO + tick * TICK;

  const motion = (path) => {
    const pts = [];
    path.forEach((p, i) => {
      const prev = path[i - 1], next = path[i + 1];
      const straight = prev && next && next[0] - p[0] === p[0] - prev[0] && next[1] - p[1] === p[1] - prev[1];
      if (!straight) pts.push([p, tt(i)]);
    });
    const all = [[path[0], 0], ...pts, [path[path.length - 1], CYCLE]];
    const clean = all.filter((p, i) => i === 0 || p[1] > all[i - 1][1]);
    return `<animateMotion dur="${CYCLE}s" repeatCount="indefinite" calcMode="linear" values="${clean.map(([p]) => `${px(p[0])},${py(p[1])}`).join(';')}" keyTimes="${clean.map(([, t], i) => (i === clean.length - 1 ? '1' : k(t))).join(';')}"/>`;
  };
  const facing = (path, mode) => {
    const vals = [], times = [];
    let prev = null;
    path.forEach((p, i) => {
      const n = path[i + 1];
      if (!n) return;
      const dc = n[0] - p[0], dr = n[1] - p[1];
      if (!dc && !dr) return;
      const v = mode === 'rotate' ? String(dr ? (dr > 0 ? 90 : -90) : dc > 0 ? 0 : 180) : dr ? '1 1' : dc > 0 ? '1 1' : '-1 1';
      const v2 = mode === 'heroRotate' ? String(dr ? (dr > 0 ? 90 : -90) : 0) : v;
      if (v2 !== prev) { vals.push(v2); times.push(i === 0 ? 0 : tt(i)); prev = v2; }
    });
    if (!vals.length) return '';
    times[0] = 0;
    const type = mode === 'scale' ? 'scale' : 'rotate';
    return `<animateTransform attributeName="transform" type="${type}" dur="${CYCLE}s" repeatCount="indefinite" calcMode="discrete" values="${vals.join(';')}" keyTimes="${times.map((t) => k(t)).join(';')}"/>`;
  };

  // Board.
  const wallSvg = [...walls].map((w) => { const [c, r] = w.split(':').map(Number); return `<rect x="${X0 + c * STEP - 1}" y="${Y0 + r * STEP - 1}" width="${CELL + 2}" height="${CELL + 2}" rx="3" fill="#24124A" stroke="#7C3AED" stroke-opacity=".8"/>`; }).join('');
  const field = [...day.entries()]
    .filter(([kk]) => !walls.has(kk))
    .map(([kk, d]) => {
      const [c, r] = kk.split(':').map(Number);
      const x = px(c), y = py(r);
      const t = eatenAt.has(kk) ? tt(eatenAt.get(kk)) : null;
      const gone = (from) => (t === null ? '' : `<animate attributeName="opacity" dur="${CYCLE}s" repeatCount="indefinite" values="${from};${from};0;0;${from}" keyTimes="0;${k(t)};${k(t + 0.05)};${k(CYCLE - 0.15)};1"/>`);
      if (!d.count) return `<circle cx="${x}" cy="${y}" r="1.6" fill="#5B6170">${gone(1)}</circle>`;
      const c2 = COLORS[Math.min(3, Math.ceil((d.count / max) * 4) - 1)];
      return `<g>
      <circle cx="${x}" cy="${y}" r="7.5" fill="${c2}" opacity=".25">${gone(0.25)}<animate attributeName="r" values="6;8;6" dur="1.2s" repeatCount="indefinite"/></circle>
      <circle cx="${x}" cy="${y}" r="4.2" fill="${c2}"><title>${d.date}: ${d.count} contributions</title>${gone(1)}</circle>
      ${t === null ? '' : `<text x="${x}" y="${y - 9}" text-anchor="middle" font-size="11" font-weight="900" fill="${c2}" opacity="0">+${d.count}
        <animate attributeName="opacity" dur="${CYCLE}s" repeatCount="indefinite" values="0;0;1;0;0" keyTimes="0;${k(t)};${k(t + 0.05)};${k(t + 0.9)};1"/>
        <animateTransform attributeName="transform" type="translate" dur="${CYCLE}s" repeatCount="indefinite" values="0 0;0 0;0 -14;0 -14" keyTimes="0;${k(t)};${k(t + 0.9)};1"/></text>`}
    </g>`;
    })
    .join('');
  // Rebuild running totals in time order.
  let acc = 0;
  const timeline = [...day.entries()].filter(([kk, d]) => d.count > 0 && eatenAt.has(kk)).map(([kk, d]) => ({ t: tt(eatenAt.get(kk)), n: d.count })).sort((a, b) => a.t - b.t).map((e) => ({ t: e.t, score: (acc += e.n) }));

  const hero$ = `<g>${motion(heroPath)}<g>${facing(heroPath, 'heroRotate')}<g>${facing(heroPath, 'scale')}
      <circle r="10" fill="url(#heroGlow)"/>
      <circle r="7" fill="url(#hero)"/>
      <path d="M2 -1.5L8 -4.5L8 4.5L2 1.5Z" fill="#0D1117"><animateTransform attributeName="transform" type="scale" values="1 1;1 .1;1 1" dur=".26s" repeatCount="indefinite"/></path>
      <circle cx="0.5" cy="-3.4" r="1.7" fill="#FFFFFF"/><circle cx="1" cy="-3.3" r=".8" fill="#0D1117"/>
    </g></g></g>`;
  const roach = (path, tone) => `<g>${motion(path)}<g>${facing(path, 'rotate')}
      <g stroke="#3B2314" stroke-width="1" stroke-linecap="round"><path d="M-2 -3l-2 -4M1 -3l1 -4M3 -3l3 -3M-2 3l-2 4M1 3l1 4M3 3l3 3"><animateTransform attributeName="transform" type="scale" values="1 1;1 .7;1 1" dur=".2s" repeatCount="indefinite"/></path></g>
      <ellipse cx="-1" rx="6.5" ry="4" fill="${tone}"/>
      <path d="M-6 0h10" stroke="#3B2314" stroke-width=".7" opacity=".7"/>
      <ellipse cx="5.5" rx="2.2" ry="2.6" fill="#3B2314"/>
      <path d="M7 -1.5q4 -2 6 -5M7 1.5q4 2 6 5" stroke="#3B2314" stroke-width=".8" fill="none"/>
    </g></g>`;

  const scoreTexts = [{ t: 0, score: 0 }, ...timeline]
    .map((e, i, arr) => {
      const end = i + 1 < arr.length ? arr[i + 1].t : CYCLE;
      return `<text x="${W - 28}" y="52" text-anchor="end" font-size="20" font-weight="900" fill="#E6EDF3" opacity="${i === 0 ? 1 : 0}">${String(e.score).padStart(4, '0')}
        <animate attributeName="opacity" dur="${CYCLE}s" repeatCount="indefinite" calcMode="discrete" values="${i === 0 ? '1;0;0' : '0;1;0'}" keyTimes="0;${k(i === 0 ? end : e.t)};${k(i === 0 ? CYCLE : end)}"/></text>`;
    })
    .join('');

  const centre = X0 + (cols * STEP) / 2;
  const collected = timeline.length;
  const clear = `<g opacity="0">
    <animate attributeName="opacity" dur="${CYCLE}s" repeatCount="indefinite" values="0;0;1;1;0" keyTimes="0;${k(PLAY + 0.2)};${k(PLAY + 0.5)};${k(CYCLE - 0.3)};1"/>
    <rect x="${centre - 170}" y="${Y0 + 22}" width="340" height="62" rx="14" fill="#0D1117" fill-opacity=".92" stroke="url(#edge)"/>
    <text x="${centre}" y="${Y0 + 51}" text-anchor="middle" font-size="20" font-weight="900" fill="url(#edge)" letter-spacing="2">COMMITS COLLECTED</text>
    <text x="${centre}" y="${Y0 + 72}" text-anchor="middle" class="sub" style="fill:#C9D1D9">${fmt(acc)} points · ${collected} days · ${caught ? `caught ${caught}×` : 'never caught'}</text>
  </g>`;
  const gx = X0 - 6, gy = Y0 - 6, gw = cols * STEP + 9, gh = ROWS * STEP + 9;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Bug Chase: ${total} contributions in the last 12 months">
  <style>${CARD_STYLE}</style>
  ${cardDefs(W, H)}
  <defs>
    <radialGradient id="hero" cx=".35" cy=".3"><stop offset="0" stop-color="#FFE0EE"/><stop offset=".5" stop-color="#FF3D9A"/><stop offset="1" stop-color="#9B6BFF"/></radialGradient>
    <radialGradient id="heroGlow"><stop offset="0" stop-color="#FF3D9A" stop-opacity=".55"/><stop offset="1" stop-color="#FF3D9A" stop-opacity="0"/></radialGradient>
  </defs>
  <text x="28" y="34" class="tiny" fill="#7D8590">BUG CHASE · LAST 12 MONTHS</text>
  <text x="28" y="50" class="sub">Collect my commits, dodge the cockroaches</text>
  <text x="${W - 28}" y="30" text-anchor="end" class="tiny" fill="#7D8590">SCORE</text>
  ${scoreTexts}
  <rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" rx="10" fill="none" stroke="#7C3AED" stroke-opacity=".7" stroke-width="2"/>
  <rect x="${gx + 3}" y="${gy + 3}" width="${gw - 6}" height="${gh - 6}" rx="8" fill="none" stroke="#7C3AED" stroke-opacity=".25"/>
  ${wallSvg}
  ${field}
  ${roach(roachPaths[0], '#8B4A22')}
  ${roach(roachPaths[1], '#A35A2A')}
  ${hero$}
  ${clear}
  <text x="28" y="${H - 16}" class="sub"><tspan style="fill:#E6EDF3" font-weight="800">${fmt(total)}</tspan> contributions in the last 12 months · big glowing dots are days I committed</text>
</svg>`;
}

const stats = process.env.MOCK ? JSON.parse(process.env.MOCK) : await fetchStats();
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(`${OUT_DIR}/dev-level.svg`, render(stats));
writeFileSync(`${OUT_DIR}/achievements.svg`, renderAchievements(stats));
writeFileSync(`${OUT_DIR}/bug-chase.svg`, renderBugChase(stats));
console.log(`ELO ${elo(stats)}`, { ...stats, calendar: `${stats.calendar.length} weeks`, hours: stats.hours.join(','), weekdays: stats.weekdays.join(',') });
