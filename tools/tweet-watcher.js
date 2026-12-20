/* Legacy.Hockey Tweet Watcher
 * Loaded by the "LH Tweets" bookmark on a legacy.hockey page while signed in as admin.
 * The bookmark holds the tweetsheet web-app address and code (kept out of this public file) and loads this
 * script fresh each time, so changes pushed here reach the bookmark on the next click.
 * Reads public day page + box scores + Quick Score page (for the Comment). Never posts anything:
 * each queued tweet has a Copy button; you paste it into X and post it yourself.
 */
(() => {
  if (!/legacy\.hockey$/.test(location.hostname)) { alert('Open a Legacy.Hockey page first, then click the bookmark.'); return; }
  if (window.__lhw) { window.__lhw.show(); return; }

  const CFG = {
    league: '230869', subseason: '963021', referrer: '9515473',
    pollSec: 30,
    // Names as tweeted, when different from the site
    short: { 'Park of Cottage Grove': 'Park' },
    // Tweetsheet web app (optional until the Apps Script is deployed)
    // Set by the LH Tweets bookmark (never stored in this public file)
    sheetUrl: localStorage.getItem('lhw_sheetUrl') || '',
    sheetToken: localStorage.getItem('lhw_sheetToken') || '',
  };

  const ORD = ['', '1st', '2nd', '3rd', 'OT', '2OT', '3OT'];
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }); // YYYY-MM-DD
  const ymd = () => today().replace(/-/g, '/');
  const scoreboardUrl = () =>
    `https://legacy.hockey/schedule/day/league_instance/${CFG.league}/${ymd()}?subseason=${CFG.subseason}&referrer=${CFG.referrer}`;
  const boxUrl = id => `https://legacy.hockey/game/show/${id}?subseason=${CFG.subseason}&referrer=${CFG.referrer}`;
  const nm = n => CFG.short[n] || n;

  // posted[gameId] = { label, text, final: {a,h} }  (persists across reloads, per day)
  const KEY = 'lhw_posted_' + today();
  const posted = JSON.parse(localStorage.getItem(KEY) || '{}');
  const savePosted = () => localStorage.setItem(KEY, JSON.stringify(posted));

  const games = {};   // id -> latest state
  const queue = {};   // id -> { label, text, final, flag }
  const flags = {};   // id -> message
  const yellow = {};  // "away|home" normalized -> true (from sheet status)
  const manual = {};  // id -> label you typed with "tweet now"

  const parse = h => new DOMParser().parseFromString(h, 'text/html');
  const get = u => fetch(u, { credentials: 'include' }).then(r => r.text());
  const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

  async function readDay() {
    const d = parse(await get(`/schedule/day/league_instance/${CFG.league}/${ymd()}?subseason=${CFG.subseason}`));
    const tbl = [...d.querySelectorAll('table')].find(t => /visitor/i.test(t.textContent));
    if (!tbl) return [];
    return [...tbl.querySelectorAll('tbody tr')].map((r, idx) => {
      const c = r.cells, link = c[5] && c[5].querySelector('a[href*="/game/show/"]');
      const img = c[5] && c[5].querySelector('img');
      if (!link) return null;
      return {
        id: link.getAttribute('href').match(/game\/show\/(\d+)/)[1],
        away: c[0].textContent.trim(), as: c[1].textContent.trim(),
        home: c[2].textContent.trim(), hs: c[3].textContent.trim(),
        status: img ? img.getAttribute('alt').trim() : c[5].textContent.trim(),
        order: idx,   // the schedule page lists games in start-time order
      };
    }).filter(Boolean);
  }

  // Live-scored games. The box score has no game clock, so:
  //  - period = last period with any shots, goals or penalties
  //  - early / mid / late = the later of (a) the time of the last goal or penalty in that period and
  //    (b) how many shots have been taken in it (about 20 combined in a typical 17-minute period)
  //  - right after a new period starts (no goals/penalties yet, fewer than 4 shots): "end" of the previous one
  const PERIOD_SECS = 17 * 60;
  const stage = f => (f < 1 / 3 ? 'early' : f < 2 / 3 ? 'mid' : 'late');
  async function readBox(id) {
    const d = parse(await get(`/game/show/${id}`));
    const tables = [...d.querySelectorAll('table.line_score_v2')];
    const pick = w => tables.find(t => t.rows[0] && t.rows[0].cells[0].textContent.trim().toUpperCase() === w);
    const shots = pick('SHOTS') || pick('SCORING');
    if (!shots) return { live: false };
    const hdr = [...shots.rows[0].cells].map(c => c.textContent.trim());
    let period = 0;
    for (let i = 1; i < hdr.length; i++) {
      if (hdr[i] === 'T') break;
      const any = [...shots.rows].slice(1).some(r => (parseInt(r.cells[i] && r.cells[i].textContent, 10) || 0) > 0);
      if (any) period = i;
    }
    const shotsIn = i => i < hdr.length && hdr[i] !== 'T'
      ? [...shots.rows].slice(1).reduce((n, r) => n + (parseInt(r.cells[i] && r.cells[i].textContent, 10) || 0), 0) : 0;
    // goals and penalties, each with its period and time (from the Scoring and Penalty Summary lists)
    const events = [];
    d.querySelectorAll('ul.scoring_summary').forEach(ul => {
      let p = 0;
      [...ul.children].forEach(li => {
        if (li.classList.contains('interval_row')) {
          const t = (li.querySelector('span') || li).textContent.trim().toUpperCase();
          p = /^1/.test(t) ? 1 : /^2/.test(t) ? 2 : /^3/.test(t) ? 3 : /OT|OVER/.test(t) ? 4 : p;
          return;
        }
        const c = li.querySelector('.game_clock');
        const m = c && c.textContent.trim().match(/^(\d{1,2}):(\d{2})$/);
        if (p && m) events.push({ p, s: +m[1] * 60 + +m[2] });
      });
    });
    events.forEach(e => { if (e.p > period) period = e.p; });
    let label = '';
    if (period >= 4) label = ORD[period];                      // overtime: just "OT"
    else if (period > 0) {
      const ev = events.filter(e => e.p === period);
      const sh = shotsIn(period);
      if (period > 1 && !ev.length && sh < 4) label = `end ${ORD[period - 1]}`;
      else {
        const byEvent = ev.length ? Math.max(...ev.map(e => e.s)) / PERIOD_SECS : 0;
        const byShots = Math.min(sh / 20, 0.99);
        label = `${stage(Math.max(byEvent, byShots))} ${ORD[period]}`;
      }
    }
    return { live: true, period, label };
  }

  // Quick Score Comment (admin page, needs your sign-in)
  async function readQS(id) {
    try {
      const d = parse(await get(`/quick_score/edit_game_quick_score/${id}`));
      const ta = d.querySelector(`textarea[name="quick_score[${id}][comments]"]`);
      const ot = d.querySelector(`input[type=checkbox][name="game_properties[${id}][quick_score_overtime]"]`);
      return { comment: ta ? ta.value.trim() : '', ot: !!(ot && ot.checked) };
    } catch (e) { return { comment: '', ot: false }; }
  }

  // Comment like "End 1st", "mid 2nd", "End 2" -> label as you tweet it
  function labelFromComment(c) {
    const m = String(c).match(/\b(start|early|mid|late|end)\s*(?:of\s*)?(1st|2nd|3rd|ot|[123])\b/i);
    if (!m) return '';
    const p = m[2].toLowerCase();
    const per = { '1': '1st', '2': '2nd', '3': '3rd', ot: 'OT' }[p] || p;
    return m[1].toLowerCase() + ' ' + per;
  }

  function buildTweet(g, label, isFinal, ot, live) {
    const a = +g.as || 0, h = +g.hs || 0;
    // leader first; tie -> away first
    const [t1, s1, t2, s2] = h > a ? [g.home, h, g.away, a] : [g.away, a, g.home, h];
    const head = isFinal
      ? `${ot ? 'Final/OT' : 'Final'}: ${nm(t1)} ${s1}, ${nm(t2)} ${s2}`
      : `Update: ${nm(t1)} ${s1}, ${nm(t2)} ${s2} - ${label}`;
    return [head, `Scoreboard: ${scoreboardUrl()}`, live ? `Boxscore: ${boxUrl(g.id)}` : null]
      .filter(Boolean).join('\n');
  }

  async function sheetStatus() {
    if (!CFG.sheetUrl) return;
    try {
      const r = await fetch(`${CFG.sheetUrl}?action=status&token=${encodeURIComponent(CFG.sheetToken)}&date=${today()}`).then(r => r.json());
      if (r.ok) r.games.forEach(x => { if (x.done) yellow[norm(x.away) + '|' + norm(x.home)] = true; });
    } catch (e) { console.warn('[LHW] sheet status failed', e); }
  }
  // Loose match: site "Tartan/North" vs sheet "Tartan"
  const near = (x, y) => x === y || (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x)));
  const isYellow = g => Object.keys(yellow).some(k => {
    const [a, h] = k.split('|'), ga = norm(g.away), gh = norm(g.home);
    return (near(a, ga) && near(h, gh)) || (near(a, gh) && near(h, ga));
  });

  let busy = false, again = false;
  // What to queue for one game, given its latest state
  function decide(g, live) {
    const done = posted[g.id];
    // "tweet now": you chose the period; stays queued until copied or skipped
    if (manual[g.id] && !g.isFinal) {
      queue[g.id] = { key: 'manual', text: buildTweet(g, manual[g.id], false, false, live), isFinal: false, manual: true, g };
      return;
    }
    // already-tweeted final: warn while the score disagrees (box score entry can reset it to 0-0), never re-queue
    if (done && done.final) {
      if (done.final.a !== g.as || done.final.h !== g.hs) flags[g.id] = `Score now ${g.as}-${g.hs}, tweeted ${done.final.a}-${done.final.h}`;
      else delete flags[g.id];
      delete queue[g.id];
      return;
    }
    if (g.isFinal && isYellow(g)) { delete queue[g.id]; return; }
    const key = g.isFinal ? 'FINAL' : g.label;
    if (!key) return;                                  // no period info yet
    if (done && done.label === key) { delete queue[g.id]; return; }   // this period already tweeted
    queue[g.id] = { key, text: buildTweet(g, g.label, g.isFinal, g.ot, live), isFinal: g.isFinal, g };
  }

  // Fast path for Quick Score games: their Quick Score page has score, status, comment and OT, and loads in under a second
  async function refreshQS(id) {
    const g = games[id];
    if (!g || g.live) return false;
    const d = parse(await get(`/quick_score/edit_game_quick_score/${id}`));
    const val = n => { const e = d.querySelector(`[name="quick_score[${id}][${n}]"]`); return e ? e.value.trim() : null; };
    const as = val('away_team_score'), hs = val('home_team_score');
    if (as === null || hs === null) return false;
    const sel = d.querySelector(`#game_status_${id}`) || d.querySelector('select[name^="game_status"]');
    const opt = sel && (sel.querySelector('option[selected]') || sel.options[sel.selectedIndex]);
    const status = (opt && opt.textContent.trim()) || g.status;
    const comment = (val('comments') || '');
    const otBox = d.querySelector(`input[type=checkbox][name="game_properties[${id}][quick_score_overtime]"]`);
    Object.assign(g, { as, hs, status, comment, label: labelFromComment(comment), ot: !!(otBox && otBox.checked), isFinal: /final/i.test(status) });
    decide(g, false);
    render();
    return true;
  }

  async function tick() {
    if (busy) { again = true; return; }
    busy = true;
    setStatus('checking…');
    try {
      const [, day] = await Promise.all([sheetStatus(), readDay()]);
      await Promise.all(day.map(async g => {
        if (g.status === '' || /scheduled/i.test(g.status)) return;
        const prev = games[g.id] || {};
        // finished and already tweeted: only the day page is needed (to catch score changes)
        if (/final/i.test(g.status) && posted[g.id] && posted[g.id].final) {
          const done = posted[g.id];
          games[g.id] = Object.assign(prev, g, { isFinal: true });
          if (done.final.a !== g.as || done.final.h !== g.hs) flags[g.id] = `Score now ${g.as}-${g.hs}, tweeted ${done.final.a}-${done.final.h}`;
          else delete flags[g.id];
          delete queue[g.id];
          return;
        }
        const box = await readBox(g.id);
        const qs = box.live ? { comment: '', ot: false } : await readQS(g.id);
        const isFinal = /final/i.test(g.status);
        let label = '';
        if (box.live) {
          // queue "end Nth" once period N+1 shows up
          label = box.label || '';
        } else {
          label = labelFromComment(qs.comment);
        }
        const ot = qs.ot || (box.live && box.period >= 4);
        games[g.id] = Object.assign(g, { live: box.live, period: box.period, comment: qs.comment, label, isFinal, ot });

        decide(games[g.id], box.live);
      }));
      setStatus('updated ' + new Date().toLocaleTimeString());
    } catch (e) {
      setStatus('error: ' + e.message);
      console.error('[LHW]', e);
    }
    busy = false;
    render();
    if (again) { again = false; tick(); }
  }

  // Check right away when a Quick Score is saved on this page (instead of waiting for the next poll)
  const soon = u => {
    const m = String(u || '').match(/(\d{6,})/);
    if (m && games[m[1]] && !games[m[1]].live) {
      const id = m[1];
      setTimeout(() => refreshQS(id).catch(() => {}), 400);
      setTimeout(() => refreshQS(id).catch(() => {}), 2000);
    } else { setTimeout(tick, 1500); }
  };
  (() => {
    const isQS = u => /quick_score/.test(String(u || ''));
    const origOpen = XMLHttpRequest.prototype.open, origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__lhwURL = u; this.__lhwQS = /post|put|patch/i.test(m) && isQS(u); return origOpen.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () { if (this.__lhwQS) { const u = this.__lhwURL; this.addEventListener('loadend', () => soon(u)); } return origSend.apply(this, arguments); };
    const origFetch = window.fetch;
    window.fetch = function (u, o) { const p = origFetch.apply(this, arguments); if (o && /post|put|patch/i.test(o.method || '') && isQS(u && u.url || u)) p.finally(() => soon(u && u.url || u)); return p; };
    document.addEventListener('submit', e => { if (isQS(e.target && e.target.action)) soon(e.target.action); }, true);
  })();

  async function post(id) {
    const q = queue[id]; if (!q) return;
    // Copy only: you paste into X's composer yourself, the same way you always post.
    // (Opening X with the text pre-filled got the account flagged as automated on Nov 25.)
    const ok = await copyText(q.text);
    if (!ok) { flags[id] = 'Could not copy. Select the text in the panel and copy it by hand.'; render(); return; }
    toast(q.isFinal ? 'Final copied: paste it into X. Tweetsheet row shaded yellow.' : 'Copied: paste it into X.');
    // a hand-picked update also counts as this period's update, so it isn't queued again
    posted[id] = { label: q.manual ? (games[id].label || 'manual') : q.key, text: q.text };
    delete manual[id];
    if (q.isFinal) {
      posted[id].final = { a: q.g.as, h: q.g.hs };
      if (CFG.sheetUrl) {
        const u = `${CFG.sheetUrl}?action=final&token=${encodeURIComponent(CFG.sheetToken)}&date=${today()}` +
          `&away=${encodeURIComponent(q.g.away)}&home=${encodeURIComponent(q.g.home)}`;
        fetch(u).then(r => r.json()).then(r => { if (!r.ok) flags[id] = 'Sheet: ' + r.error; render(); })
          .catch(() => { flags[id] = 'Sheet call failed; shade the row by hand'; render(); });
      }
    }
    savePosted();
    delete queue[id];
    render();
  }

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) {
      const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) {}
      ta.remove(); return ok;
    }
  }
  function toast(msg) {
    const t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;top:20px;transform:translateX(-50%);z-index:1000000;background:#0b2a4a;color:#fff;padding:8px 16px;border-radius:18px;font:14px system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.3)';
    document.body.appendChild(t); setTimeout(() => t.remove(), 2500);
  }

  /* ───── panels: score tweets (box) and goal videos (vbox), each moved and collapsed on its own ───── */
  function makePanel(posKey, left, width) {
    const el = document.createElement('div');
    el.style.cssText = `position:fixed;left:${left}px;top:60px;width:${width}px;max-height:calc(100vh - 80px);overflow:auto;z-index:999999;` +
      'background:#fff;border:2px solid #0b2a4a;border-radius:8px;font:13px/1.35 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.25)';
    document.body.appendChild(el);
    // keep the title bar on screen no matter how tall the panel gets
    const pos = JSON.parse(localStorage.getItem(posKey) || 'null');
    if (pos && pos.top != null) Object.assign(el.style, { left: Math.min(pos.left, innerWidth - 120) + 'px', top: Math.max(0, Math.min(pos.top, innerHeight - 40)) + 'px' });
    let drag = null;
    el.addEventListener('mousedown', e => {
      const hdr = el.firstElementChild;
      if (!hdr || !hdr.contains(e.target) || e.target.closest('a')) return;
      const r = el.getBoundingClientRect(); drag = { dx: e.clientX - r.left, dy: e.clientY - r.top }; e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
      if (!drag) return;
      el.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      el.style.top = Math.max(0, Math.min(e.clientY - drag.dy, innerHeight - 40)) + 'px';
    });
    document.addEventListener('mouseup', () => {
      if (!drag) return; drag = null;
      const r = el.getBoundingClientRect();
      localStorage.setItem(posKey, JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) }));
    });
    el.addEventListener('dblclick', e => {
      if (!el.firstElementChild || !el.firstElementChild.contains(e.target)) return;
      el.__collapsed = !el.__collapsed;
      el.style.maxHeight = el.__collapsed ? '34px' : 'calc(100vh - 80px)'; el.style.overflow = el.__collapsed ? 'hidden' : 'auto';
    });
    return el;
  }
  const box = makePanel('lhw_pos', 70, 340);        // score updates and finals
  const vbox = makePanel('lhw_pos_v', 420, 340);    // goal videos
  let statusText = '';
  const setStatus = t => { statusText = t; render(); };
  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  // same outlined video-camera icon as the box score "Watch" buttons
  const VIDEO_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M23 7l-7 5 7 5V7z"></path><rect x="1" y="5" width="15" height="14" rx="2"></rect></svg>';
  /* ───── goal videos: MNHockey.TV clips, posted to X with video by the tweetsheet script ───── */
  const HL = 'https://raw.githubusercontent.com/LegacyHockey/legacy-hockey-data/main/highlights/';
  const MP4 = 'https://cdn.jsdelivr.net/gh/LegacyHockey/legacy-hockey-data@main/highlights/clips/';
  const GKEY = 'lhw_goals_' + today();
  const goalSeen = JSON.parse(localStorage.getItem(GKEY) || '{}');   // clipId -> 'posted:<tweetId>' | 'skipped'
  const saveGoals = () => localStorage.setItem(GKEY, JSON.stringify(goalSeen));
  const goals = {};          // clipId -> { cid, gid, order, idx, text, auto, edited, ready, posting, err }
  const noFile = {};         // gameId -> when we last found no highlights file (re-check every 5 min)
  const recentGoals = [];    // last few posted: { text, url }
  const UUIDRE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const cleanName = s => String(s || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();   // "Braylen Maciej (2nd goal)" -> name only

  // past games added by hand ("+ past game"), kept for two days: id -> { id, added, away, home }
  const XKEY = 'lhw_extra_games';
  const extraGames = JSON.parse(localStorage.getItem(XKEY) || '{}');
  Object.keys(extraGames).forEach(id => { if (Date.now() - extraGames[id].added > 2 * 864e5) delete extraGames[id]; });
  const saveExtra = () => localStorage.setItem(XKEY, JSON.stringify(extraGames));
  saveExtra();

  async function goalTick() {
    const list = Object.values(games).concat(Object.values(extraGames).filter(x => !games[x.id])
      .map(x => Object.assign(x, { order: -1, past: true })));
    await Promise.all(list.map(async g => {
      if (noFile[g.id] && Date.now() - noFile[g.id] < 5 * 60e3) return;
      let j;
      try {
        const r = await fetch(HL + g.id + '.json?t=' + Math.floor(Date.now() / 60000));
        if (r.status === 404) { noFile[g.id] = Date.now(); return; }
        if (!r.ok) return;
        j = await r.json();
      } catch (e) { return; }
      delete noFile[g.id];
      if (g.past) {   // a past game isn't on today's page, so take the teams from the clip file
        const [aw, hm] = String(j.matchup || '').split(' at ');
        if (hm) { g.away = aw.trim(); g.home = hm.trim(); }
        if (!(j.goals || []).some(x => UUIDRE.test(String(x.clip || '')))) g.noClips = true;
      }
      const homeTeam = (String(j.matchup || '').split(' at ')[1] || g.home).trim().toLowerCase();
      let a = 0, h = 0;
      (j.goals || []).forEach((x, idx) => {
        if (String(x.team || '').trim().toLowerCase() === homeTeam) h++; else a++;
        const m = String(x.clip || '').match(UUIDRE);
        if (!m) return;                                   // goal without a clip
        const cid = m[0].toLowerCase();
        if (goalSeen[cid]) { delete goals[cid]; return; } // already posted or skipped
        const [t1, s1, t2, s2] = h > a ? [g.home, h, g.away, a] : [g.away, a, g.home, h];
        const per = /^(1st|2nd|3rd)$/i.test(x.period || '') ? x.period + ' period' : (x.period || '');
        const auto = `📹 GOAL: ${cleanName(x.scorer)} (${nm(x.team)}), ${per} ${x.time || ''}. ${nm(t1)} ${s1}, ${nm(t2)} ${s2}. @MNHockeyTV`;
        const cur = goals[cid] || { cid, gid: g.id, ready: false };
        Object.assign(cur, { order: g.order, idx, auto });
        if (!cur.edited) cur.text = auto;
        goals[cid] = cur;
      });
    }));
    // the MP4 shows up a few minutes after the clip
    await Promise.all(Object.values(goals).filter(x => !x.ready).map(async x => {
      try { x.ready = (await fetch(MP4 + x.cid + '.mp4', { method: 'HEAD' })).ok; } catch (e) {}
    }));
    // posted from another computer or tab? the tweetsheet script remembers every posted clip
    const ids = Object.keys(goals);
    if (ids.length && CFG.sheetUrl) {
      try {
        const r = await fetch(`${CFG.sheetUrl}?action=goalStatus&token=${encodeURIComponent(CFG.sheetToken)}&clips=${ids.join(',')}`).then(r => r.json());
        if (r.ok) Object.entries(r.posted || {}).forEach(([c, t]) => {
          if (t !== 'pending' && goals[c] && !goals[c].posting) { goalSeen[c] = 'posted:' + t; delete goals[c]; }
        });
        saveGoals();
      } catch (e) {}
    }
    render();
  }

  async function approveGoal(cid) {
    const x = goals[cid];
    if (!x || x.posting || !x.ready) return;
    x.posting = true; x.err = ''; render();
    try {
      const r = await fetch(`${CFG.sheetUrl}?action=postGoal&token=${encodeURIComponent(CFG.sheetToken)}` +
        `&clip=${cid}&text=${encodeURIComponent(x.text)}`).then(r => r.json());
      if (!r.ok) throw new Error(r.error || 'Post failed');
      goalSeen[cid] = 'posted:' + r.tweet; saveGoals();
      recentGoals.unshift({ text: x.text, url: r.url }); recentGoals.length = Math.min(recentGoals.length, 3);
      delete goals[cid];
      toast(r.alreadyPosted ? 'Already on X (not posted twice).' : 'Posted to X with video ✓');
    } catch (e) {
      x.err = e.message; x.posting = false;
    }
    render();
  }

  const byTime = (a, b) => (a.order ?? 999) - (b.order ?? 999);
  let renderWaiting = false;
  function render() {
    // don't rebuild the panel while you're editing a goal tweet (it would wipe your typing)
    const ae = document.activeElement;
    if (ae && ae.tagName === 'TEXTAREA' && vbox.contains(ae)) { renderWaiting = true; return; }
    renderWaiting = false;
    const gl = Object.values(goals).sort((a, b) => byTime(a, b) || a.idx - b.idx);
    // queue: finals waiting to be tweeted first, then updates in schedule order
    const qs = Object.entries(queue).sort((a, b) => (b[1].isFinal - a[1].isFinal) || byTime(a[1].g, b[1].g));
    const fl = Object.entries(flags);
    // all games: schedule order, finals at the bottom
    const all = Object.values(games).sort((a, b) => (!!a.isFinal - !!b.isFinal) || byTime(a, b));
    box.innerHTML =
      `<div title="Drag to move · double-click to collapse" style="cursor:move;background:#0b2a4a;color:#fff;padding:6px 10px;display:flex;justify-content:space-between;align-items:center">
         <b>Tweet queue (${qs.length})</b><span style="font-size:11px">${esc(statusText)}</span>
         <span><a href="#" data-act="refresh" style="color:#fff">↻</a>&nbsp;<a href="#" data-act="hide" style="color:#fff">✕</a></span></div>` +
      (fl.length ? `<div style="background:#fff3cd;padding:6px 10px">${fl.map(([id, m]) => {
        const g = games[id] || {}; return `⚠ ${esc(g.away)} @ ${esc(g.home)}: ${esc(m)}`; }).join('<br>')}</div>` : '') +

      qs.map(([id, q]) => `<div style="padding:8px 10px;border-bottom:1px solid #ddd">
         <pre style="white-space:pre-wrap;margin:0 0 6px;font:inherit;user-select:text">${esc(q.text)}</pre>
         <button data-act="post" data-id="${id}" style="background:${q.isFinal ? '#d4a017' : '#1d9bf0'};color:#fff;border:0;border-radius:14px;padding:4px 14px;cursor:pointer">
           ${q.isFinal ? 'Copy final' : 'Copy'}</button>
         <a href="#" data-act="skip" data-id="${id}" style="margin-left:8px;font-size:12px">skip</a></div>`).join('') +
      `<details open style="padding:6px 10px"><summary>All games (${all.length})</summary>${all.map(g =>
        `${!g.isFinal ? `<a href="#" data-act="now" data-id="${g.id}" title="Queue an update with the current score">tweet now</a> · ` : ''}${esc(g.away)} ${esc(g.as)} @ ${esc(g.home)} ${esc(g.hs)} · ${esc(g.status)}${g.live ? ' · live P' + g.period : ''}${g.comment ? ' · “' + esc(g.comment) + '”' : ''}${posted[g.id] ? ' · tweeted ' + esc(posted[g.id].label) : ''}`).join('<br>')}</details>`;;
    vbox.innerHTML =
      `<div title="Drag to move · double-click to collapse" style="cursor:move;background:#0b2a4a;color:#fff;padding:6px 10px;display:flex;justify-content:space-between;align-items:center">
         <b>${VIDEO_ICON} Goal videos (${gl.length})</b>
         <span><a href="#" data-act="addpast" style="color:#fff;font-size:11px" title="Pull up goal clips from an earlier game">+ past game</a>&nbsp;
           <a href="#" data-act="refresh" style="color:#fff">↻</a>&nbsp;<a href="#" data-act="hidev" style="color:#fff">✕</a></span></div>` +
      (gl.length ? '' : '<div style="padding:8px 10px;color:#777">No goal clips waiting. New MNHockey.TV clips show up here a few minutes after the goal.</div>') +
      gl.map(x => `<div style="padding:8px 10px;border-bottom:1px solid #ddd">
          <textarea data-cid="${x.cid}" rows="3" style="width:100%;box-sizing:border-box;font:inherit;border:1px solid #ccc;border-radius:4px;padding:4px">${esc(x.text)}</textarea>
          <div style="margin-top:4px">${x.ready
            ? `<button data-act="approve" data-cid="${x.cid}" ${x.posting ? 'disabled' : ''} style="background:#0b2a4a;color:#fff;border:0;border-radius:14px;padding:4px 14px;cursor:pointer">${x.posting ? 'Posting… (up to a minute)' : VIDEO_ICON + ' Approve &amp; post'}</button>`
            : '<i style="color:#777">waiting for the video file…</i>'}
            <a href="${MP4 + x.cid}.mp4" target="_blank" rel="noopener" style="margin-left:8px;font-size:12px">preview</a>
            <a href="#" data-act="skipgoal" data-cid="${x.cid}" style="margin-left:8px;font-size:12px">skip</a>
            ${x.err ? `<div style="color:#b00020;font-size:12px;margin-top:3px">${esc(x.err)}</div>` : ''}</div></div>`).join('') +
        recentGoals.map(r => `<div style="padding:4px 10px;font-size:12px;color:#2e7d32">✓ Posted: <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.text.slice(0, 60))}…</a></div>`).join('');
  }

  const onClick = e => {
    const a = e.target.closest('[data-act]'); if (!a) return;
    e.preventDefault();
    const id = a.dataset.id;
    if (a.dataset.act === 'post') post(id);
    if (a.dataset.act === 'skip') {
      if (queue[id].manual) delete manual[id];
      else { posted[id] = { label: queue[id].key, skipped: true }; savePosted(); }
      delete queue[id]; render();
    }
    if (a.dataset.act === 'now') {
      const g = games[id];
      const v = prompt(`Tweet ${g.away} @ ${g.home} now. Period (e.g. mid 2nd):`, g.label || '');
      if (v && v.trim()) { manual[id] = v.trim(); tick(); }
    }
    if (a.dataset.act === 'addpast') {
      const v = prompt('Past game: paste its Legacy.Hockey game page link or game ID');
      const m = String(v || '').match(/(\d{6,})/);
      if (m) {
        extraGames[m[1]] = { id: m[1], added: Date.now(), away: '', home: '' };
        delete noFile[m[1]]; saveExtra();
        toast('Looking for goal clips…');
        goalTick().then(() => {
          const x = extraGames[m[1]];
          if (noFile[m[1]] || (x && x.noClips)) { toast('No goal clips on file for that game yet.'); delete extraGames[m[1]]; saveExtra(); }
        });
      }
    }
    if (a.dataset.act === 'approve') approveGoal(a.dataset.cid);
    if (a.dataset.act === 'skipgoal') { goalSeen[a.dataset.cid] = 'skipped'; saveGoals(); delete goals[a.dataset.cid]; render(); }
    if (a.dataset.act === 'refresh') { tick(); goalTick(); }
    if (a.dataset.act === 'hide') box.style.display = 'none';
    if (a.dataset.act === 'hidev') vbox.style.display = 'none';
  };
  box.addEventListener('click', onClick);
  vbox.addEventListener('click', onClick);

  // edits to a goal tweet stick; the panel catches up when you click away
  vbox.addEventListener('input', e => {
    const t = e.target.closest('textarea[data-cid]'); if (!t || !goals[t.dataset.cid]) return;
    goals[t.dataset.cid].text = t.value; goals[t.dataset.cid].edited = true;
  });
  vbox.addEventListener('focusout', () => setTimeout(() => { if (renderWaiting) render(); }, 300));   // after any click lands

  const timer = setInterval(tick, CFG.pollSec * 1000);
  const goalTimer = setInterval(goalTick, 60000);
  setTimeout(goalTick, 4000);
  const fastTimer = setInterval(() => {
    Object.values(games).filter(g => !g.live && !(posted[g.id] && posted[g.id].final))
      .forEach(g => refreshQS(g.id).catch(() => {}));
  }, 10000);
  window.__lhw = { cfg: CFG, show: () => { box.style.display = ''; vbox.style.display = ''; }, tick, games, queue, posted, goals, stop: () => { clearInterval(timer); clearInterval(fastTimer); clearInterval(goalTimer); },
    setSheet: (url, token) => { localStorage.setItem('lhw_sheetUrl', url); localStorage.setItem('lhw_sheetToken', token); CFG.sheetUrl = url; CFG.sheetToken = token; } };
  tick();
})();
