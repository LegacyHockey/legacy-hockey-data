/* ===== Schedule tag filter (Class, Section, Region, School Type) ===== */
/*
 * SportsEngine's day schedule shows the Class / Section / Region / School Type
 * dropdowns and adds tags[]=... to the address, but its server ignores the tags
 * and returns every game. The league stats pages do honor the same tags, so this
 * asks the team stats page which teams carry the chosen tags, then hides the
 * games in which neither team matches.
 */
(function () {
  'use strict';
  var PAGE_SIZE = 30, MAX_PAGES = 12, CACHE_MS = 6 * 60 * 60 * 1000;

  function selectedTags() {
    var p = new URLSearchParams(location.search);
    return { tags: p.getAll('tags[]').filter(Boolean), match: p.get('tag_match') || 'all' };
  }
  function cacheKey(li, sub, sel) { return 'lh_tagteams_' + li + '_' + sub + '_' + sel.match + '_' + sel.tags.join('|'); }
  function cacheGet(k) {
    try { var v = JSON.parse(sessionStorage.getItem(k)); return v && Date.now() - v.t < CACHE_MS ? v.n : null; } catch (e) { return null; }
  }
  function cacheSet(k, n) { try { sessionStorage.setItem(k, JSON.stringify({ t: Date.now(), n: n })); } catch (e) {} }

  async function teamsWithTags(li, sub, sel) {
    var k = cacheKey(li, sub, sel), hit = cacheGet(k);
    if (hit) return new Set(hit);
    var names = new Set();
    for (var page = 1; page <= MAX_PAGES; page++) {
      var q = new URLSearchParams([['subseason', sub], ['tab', 'league_instance_team_stats'],
        ['stat_module', 'ice_hockey_team_scoring'], ['order_by', 'pts'], ['dir', 'desc'], ['page', String(page)]]);
      sel.tags.forEach(function (t) { q.append('tags[]', t); });
      q.append('tag_match', sel.match);
      var res = await fetch('/stats/league_instance/' + li + '?' + q.toString(), { credentials: 'same-origin' });
      if (!res.ok) throw new Error('stats ' + res.status);
      var doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      var table = doc.querySelector('table.statTable');
      var rows = table ? table.querySelectorAll('tbody tr') : [];
      var before = names.size;
      Array.prototype.forEach.call(rows, function (r) {
        var cell = r.querySelector('td, th');
        var n = cell && cell.textContent.replace(/\s+/g, ' ').trim();
        if (n) names.add(n);
      });
      if (rows.length < PAGE_SIZE || names.size === before) break;
    }
    cacheSet(k, Array.from(names));
    return names;
  }

  function note(form, text) {
    var el = document.getElementById('lh-tagfilter-note');
    if (!el) {
      el = document.createElement('div');
      el.id = 'lh-tagfilter-note';
      el.style.cssText = 'margin:8px 0;font-size:13px;color:#555;';
      form.parentNode.insertBefore(el, form.nextSibling);
    }
    el.textContent = text;
  }

  async function run() {
    var form = document.getElementById('tagGroups-filterable-schedule-choices');
    if (!form) return;
    var m = location.pathname.match(/league_instance\/(\d+)/);
    var sub = new URLSearchParams(location.search).get('subseason');
    var sel = selectedTags();
    if (!m || !sub || !sel.tags.length) return;

    var gameRows = Array.prototype.filter.call(document.querySelectorAll('table tr'), function (r) {
      return r.querySelector('a[href*="game/show"]');
    });
    if (!gameRows.length) return;
    gameRows.forEach(function (r) { r.style.visibility = 'hidden'; });
    note(form, 'Filtering games…');

    try {
      var teams = await teamsWithTags(m[1], sub, sel);
      var shown = 0;
      gameRows.forEach(function (r) {
        var names = Array.prototype.map.call(r.querySelectorAll('a[href*="/page/show/"]'), function (a) {
          return a.textContent.replace(/\s+/g, ' ').trim();
        });
        var keep = names.some(function (n) { return teams.has(n); });
        r.style.display = keep ? '' : 'none';
        r.style.visibility = '';
        if (keep) shown++;
      });
      note(form, shown ? 'Showing ' + shown + ' of ' + gameRows.length + ' games: ' + sel.tags.join(', ')
                       : 'No games match ' + sel.tags.join(', ') + ' on this day.');
    } catch (e) {
      gameRows.forEach(function (r) { r.style.visibility = ''; r.style.display = ''; });
      note(form, '');
      console.warn('Schedule tag filter:', e);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();
