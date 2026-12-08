/**
 * Legacy.Hockey Tweetsheet: mark finals
 *
 * When a FINAL tweet is copied in the Tweet Watcher, the watcher calls this script.
 * The script finds the game's row on that day's tab and shades A–G pure yellow.
 * Nothing else in the row is touched. Yellow means "final AND tweeted."
 *
 * Web app actions (GET or POST): final | status | ping | postGoal | goalStatus
 *
 * postGoal: uploads a goal clip MP4 to X and posts it on the connected account (OAuth 2.0).
 * Only runs when a person clicks Approve & post in the Tweet Watcher. Never posts the same clip twice.
 * Connecting X (once): put X_CLIENT_ID and X_CLIENT_SECRET in Script properties, run getXAuthLink(),
 * open the link it logs, approve. The script keeps the token renewed after that.
 * Params: token (required), action, away, home, date (YYYY-MM-DD) or tab ("Feb. 26"), time (optional)
 *
 * Optional "Aliases" tab: column A = name as Legacy.Hockey shows it, column B = name on the tweetsheet.
 */

const CONFIG = {
  YELLOW: '#ffff00',
  FIRST_COL: 1,     // A
  SHADE_COLS: 7,    // A–G
  AWAY_COL: 1,      // A
  HOME_COL: 3,      // C
  TIME_COL: 7,      // G
  LOG_SHEET: 'Claude Log',
  ALIAS_SHEET: 'Aliases',
};

const MONTHS_ = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.code && p.state) return xOAuthCallback_(p);   // X sends you back here after "Authorize app"
  if (String(p.action || '').toLowerCase() === 'connect') return xConnectPage_(p);
  return respond_(handle_(p), p);
}

function doPost(e) {
  let p = (e && e.parameter) || {};
  try {
    if (e && e.postData && e.postData.contents) p = Object.assign({}, p, JSON.parse(e.postData.contents));
  } catch (err) { /* form-encoded body */ }
  return respond_(handle_(p), p);
}

function handle_(p) {
  const action = String(p.action || 'final').toLowerCase();
  let result;
  try {
    checkToken_(p.token);
    if (action === 'final') result = markFinal_(p);
    else if (action === 'status') result = dayStatus_(p);
    else if (action === 'ping') result = { ok: true, sheet: SpreadsheetApp.getActive().getName() };
    else if (action === 'postgoal') result = postGoal_(p);
    else if (action === 'goalstatus') result = goalStatus_(p);
    else throw new Error('Unknown action: ' + action);
  } catch (err) {
    result = { ok: false, error: String((err && err.message) || err) };
  }
  if (action === 'final' || action === 'postgoal') log_(action, p, result);
  return result;
}

function respond_(result, p) {
  const json = JSON.stringify(result);
  const cb = p && p.callback;
  if (cb && /^[A-Za-z_$][\w$.]*$/.test(cb)) {
    return ContentService.createTextOutput(cb + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function markFinal_(p) {
  requireTeams_(p);
  const lock = LockService.getDocumentLock();
  lock.waitLock(20000);
  try {
    const sheet = findTab_(p);
    const hit = findRow_(sheet, p.away, p.home, p.time);
    if (hit.done) return { ok: true, alreadyDone: true, tab: sheet.getName(), row: hit.row };
    sheet.getRange(hit.row, CONFIG.FIRST_COL, 1, CONFIG.SHADE_COLS).setBackground(CONFIG.YELLOW);
    SpreadsheetApp.flush();
    return { ok: true, tab: sheet.getName(), row: hit.row, matched: hit.matched, swapped: hit.swapped };
  } finally {
    lock.releaseLock();
  }
}

function dayStatus_(p) {
  const sheet = findTab_(p);
  const games = readGames_(sheet).map(g => ({ row: g.row, away: g.away, home: g.home, time: g.time, done: g.done }));
  return { ok: true, tab: sheet.getName(), games: games };
}

function findTab_(p) {
  const sheets = SpreadsheetApp.getActive().getSheets();
  if (p.tab) {
    const want = squash_(p.tab);
    const s = sheets.find(sh => squash_(sh.getName()) === want);
    if (!s) throw new Error('No tab named "' + p.tab + '"');
    return s;
  }
  const d = parseIsoDate_(p.date) ||
    parseIsoDate_(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'));
  const matches = sheets.filter(sh => {
    const md = parseTabName_(sh.getName());
    return md && md.month === d.month && md.day === d.day;
  });
  if (!matches.length) throw new Error('No tab for ' + MONTHS_[d.month] + ' ' + d.day);
  matches.sort((a, b) => a.getName().length - b.getName().length);
  return matches[0];
}

function readGames_(sheet) {
  const last = sheet.getLastRow();
  if (last < 1) return [];
  const width = Math.max(CONFIG.SHADE_COLS, CONFIG.TIME_COL);
  const range = sheet.getRange(1, 1, last, width);
  const vals = range.getDisplayValues();
  const bgs = range.getBackgrounds();
  const aliases = loadAliases_();
  const games = [];
  for (let i = 0; i < vals.length; i++) {
    const away = vals[i][CONFIG.AWAY_COL - 1].trim();
    const home = vals[i][CONFIG.HOME_COL - 1].trim();
    if (!away || !home) continue;
    if (normTeam_(away) === 'away' || normTeam_(home) === 'home') continue;
    const rowBgs = bgs[i].slice(CONFIG.FIRST_COL - 1, CONFIG.FIRST_COL - 1 + CONFIG.SHADE_COLS);
    games.push({
      row: i + 1, away: away, home: home,
      awayKey: alias_(normTeam_(away), aliases),
      homeKey: alias_(normTeam_(home), aliases),
      time: vals[i][CONFIG.TIME_COL - 1].trim(),
      done: rowBgs.every(c => String(c).toLowerCase() === CONFIG.YELLOW),
    });
  }
  return games;
}

function findRow_(sheet, away, home, time) {
  const games = readGames_(sheet);
  const aliases = loadAliases_();
  const a = alias_(normTeam_(away), aliases);
  const h = alias_(normTeam_(home), aliases);
  const loose = (x, y) => x === y || (x.length >= 4 && y.length >= 4 && (x.indexOf(y) !== -1 || y.indexOf(x) !== -1));
  const passes = [
    { matched: 'exact', swapped: false, f: g => g.awayKey === a && g.homeKey === h },
    { matched: 'exact', swapped: true, f: g => g.awayKey === h && g.homeKey === a },
    { matched: 'loose', swapped: false, f: g => loose(g.awayKey, a) && loose(g.homeKey, h) },
    { matched: 'loose', swapped: true, f: g => loose(g.awayKey, h) && loose(g.homeKey, a) },
  ];
  for (const pass of passes) {
    let hits = games.filter(pass.f);
    if (!hits.length) continue;
    if (hits.length > 1 && time) {
      const t = squash_(time);
      const byTime = hits.filter(g => squash_(g.time) === t);
      if (byTime.length) hits = byTime;
    }
    // same matchup twice in a day: take the first one not yet yellow
    const pick = hits.length > 1 ? (hits.find(g => !g.done) || hits[0]) : hits[0];
    return Object.assign({}, pick, pass);
  }
  throw new Error('No row for ' + away + ' at ' + home + ' on tab "' + sheet.getName() + '"');
}

function normTeam_(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/#\s*\d+/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/\bsaint\b/g, 'st')
    .replace(/\bst\./g, 'st')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function squash_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseTabName_(name) {
  const m = String(name || '').trim().match(/^([A-Za-z]+)\.?\s*(\d{1,2})(?!\d)/);
  if (!m) return null;
  const month = MONTHS_.indexOf(m[1].slice(0, 3).toLowerCase());
  const day = parseInt(m[2], 10);
  if (month === -1 || day < 1 || day > 31) return null;
  return { month: month, day: day };
}

function parseIsoDate_(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  return { month: parseInt(m[2], 10) - 1, day: parseInt(m[3], 10) };
}

function alias_(key, aliases) {
  return aliases[key] || key;
}

function loadAliases_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(CONFIG.ALIAS_SHEET);
  const map = {};
  if (!sh || sh.getLastRow() < 1) return map;
  sh.getRange(1, 1, sh.getLastRow(), 2).getDisplayValues().forEach(r => {
    const from = normTeam_(r[0]);
    const to = normTeam_(r[1]);
    if (from && to) map[from] = to;
  });
  return map;
}

function log_(action, p, result) {
  try {
    const ss = SpreadsheetApp.getActive();
    let sh = ss.getSheetByName(CONFIG.LOG_SHEET);
    if (!sh) {
      sh = ss.insertSheet(CONFIG.LOG_SHEET);
      sh.appendRow(['When', 'Action', 'Tab', 'Row', 'Away', 'Home', 'Result']);
      sh.setFrozenRows(1);
    }
    sh.appendRow([
      new Date(), action, result.tab || p.tab || p.date || '', result.row || '',
      p.away || p.clip || '', p.home || result.tweet || '',
      result.ok ? (result.alreadyDone ? 'already done' : 'ok') : 'ERROR: ' + result.error,
    ]);
  } catch (err) { }
}

function checkToken_(token) {
  const want = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!want) throw new Error('No token set. Run setupToken() in the script editor.');
  if (String(token || '') !== want) throw new Error('Bad token');
}

function requireTeams_(p) {
  if (!p.away || !p.home) throw new Error('Need both away and home');
}

function setupToken() {
  const props = PropertiesService.getScriptProperties();
  let t = props.getProperty('TOKEN');
  if (!t) {
    t = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('TOKEN', t);
  }
  Logger.log('Tweetsheet token: ' + t);
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Claude')
    .addItem('Mark selected row final (yellow)', 'menuMarkSelected')
    .addItem('Clear yellow on selected row', 'menuClearSelected')
    .addSeparator()
    .addItem('Show status of this tab', 'menuStatus')
    .addToUi();
}

function menuMarkSelected() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const row = sheet.getActiveRange().getRow();
  let r;
  try {
    r = markFinal_({ tab: sheet.getName(), away: sheet.getRange(row, CONFIG.AWAY_COL).getDisplayValue(),
      home: sheet.getRange(row, CONFIG.HOME_COL).getDisplayValue(), time: sheet.getRange(row, CONFIG.TIME_COL).getDisplayValue() });
  } catch (err) { r = { ok: false, error: err.message }; }
  SpreadsheetApp.getActive().toast(r.ok ? (r.alreadyDone ? 'Already yellow.' : 'Row ' + r.row + ' shaded yellow.') : 'Error: ' + r.error, 'Claude', 5);
}

function menuClearSelected() {
  const sheet = SpreadsheetApp.getActiveSheet();
  const row = sheet.getActiveRange().getRow();
  sheet.getRange(row, CONFIG.FIRST_COL, 1, CONFIG.SHADE_COLS).setBackground(null);
  SpreadsheetApp.getActive().toast('Yellow cleared on row ' + row + '.', 'Claude', 5);
}

function menuStatus() {
  const r = dayStatus_({ tab: SpreadsheetApp.getActiveSheet().getName() });
  SpreadsheetApp.getUi().alert(r.tab + ': ' + r.games.length + ' games, ' + r.games.filter(g => g.done).length + ' final and tweeted (yellow)');
}


/* ───────────────────────── Goal videos → X (official API, OAuth 2.0 user context) ───────────────────────── */

const MP4_BASE = 'https://cdn.jsdelivr.net/gh/LegacyHockey/legacy-hockey-data@main/highlights/clips/';
const X_API = 'https://api.x.com';
const X_SCOPES = 'tweet.read tweet.write users.read media.write offline.access';
const CHUNK = 4 * 1024 * 1024;   // X asks for chunks of 5 MB or less

function goalStatus_(p) {
  const props = PropertiesService.getScriptProperties();
  const out = {};
  String(p.clips || '').split(',').filter(Boolean).forEach(c => {
    const v = props.getProperty('goal_' + c.toLowerCase());
    if (v) out[c] = v;
  });
  return { ok: true, posted: out, connected: !!props.getProperty('X_REFRESH_TOKEN') };
}

function postGoal_(p) {
  const clip = String(p.clip || '').toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clip)) throw new Error('Bad clip id');
  const text = String(p.text || '').trim();
  if (!text) throw new Error('No tweet text');
  if (/https?:\/\/|\b[a-z0-9-]+\.(com|net|org|hockey|tv|io)\b/i.test(text)) throw new Error('Remove links from the text (a post with a link costs $0.20 instead of $0.015)');
  const props = PropertiesService.getScriptProperties();
  const key = 'goal_' + clip;

  // one post per clip, even if Approve is clicked twice
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const already = props.getProperty(key);
    if (already === 'pending') throw new Error('Already posting this clip');
    if (already) return { ok: true, alreadyPosted: true, tweet: already, url: 'https://x.com/i/status/' + already };
    props.setProperty(key, 'pending');
  } finally { lock.releaseLock(); }

  try {
    const resp = UrlFetchApp.fetch(MP4_BASE + clip + '.mp4', { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) throw new Error('MP4 not ready yet (HTTP ' + resp.getResponseCode() + '). Try again in a couple of minutes.');
    const mediaId = uploadVideo_(resp.getBlob().getBytes());
    const tw = xRequest_('post', '/2/tweets', { json: { text: text, media: { media_ids: [mediaId] } } });
    const id = tw.data && tw.data.id;
    if (!id) throw new Error('Post failed: ' + JSON.stringify(tw).slice(0, 300));
    props.setProperty(key, id);
    return { ok: true, tweet: id, url: 'https://x.com/i/status/' + id, clip: clip };
  } catch (err) {
    props.deleteProperty(key);   // let it be retried
    throw err;
  }
}

function uploadVideo_(bytes) {
  const init = xRequest_('post', '/2/media/upload/initialize',
    { json: { media_type: 'video/mp4', total_bytes: bytes.length, media_category: 'tweet_video' } });
  const id = init.data && init.data.id;
  if (!id) throw new Error('Upload start failed: ' + JSON.stringify(init).slice(0, 300));
  for (let i = 0, seg = 0; i < bytes.length; i += CHUNK, seg++) {
    const part = Utilities.newBlob(bytes.slice(i, i + CHUNK), 'video/mp4', 'clip.mp4');
    xRequest_('post', '/2/media/upload/' + id + '/append', { form: { segment_index: String(seg), media: part } });
  }
  let st = xRequest_('post', '/2/media/upload/' + id + '/finalize', {});
  let info = st.data && st.data.processing_info;
  for (let tries = 0; info && info.state !== 'succeeded' && tries < 40; tries++) {
    if (info.state === 'failed') throw new Error('X could not process the video: ' + JSON.stringify(info.error || info));
    Utilities.sleep(Math.max(1, info.check_after_secs || 2) * 1000);
    st = xRequest_('get', '/2/media/upload', { query: { command: 'STATUS', media_id: id } });
    info = st.data && st.data.processing_info;
  }
  if (info && info.state !== 'succeeded') throw new Error('Video still processing; try again shortly');
  return id;
}

function xRequest_(method, path, opts) {
  const query = (opts && opts.query) || {};
  const qs = Object.keys(query).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(query[k])).join('&');
  const params = { method: method, headers: { Authorization: 'Bearer ' + xAccessToken_() }, muteHttpExceptions: true };
  if (opts && opts.json) { params.contentType = 'application/json'; params.payload = JSON.stringify(opts.json); }
  else if (opts && opts.form) { params.payload = opts.form; }      // multipart
  const r = UrlFetchApp.fetch(X_API + path + (qs ? '?' + qs : ''), params);
  const code = r.getResponseCode(), body = r.getContentText();
  if (code >= 300) throw new Error('X API ' + code + ' on ' + path + ': ' + body.slice(0, 300));
  try { return body ? JSON.parse(body) : {}; } catch (e) { return {}; }
}

/* ── OAuth 2.0 (Authorization Code + PKCE), connected once, then refreshed automatically ── */

// The published web app address. X sends you back here after you click "Authorize app",
// and it must match the Callback URL in the X app settings exactly.
const WEB_APP_URL = 'https://script.google.com/macros/s/AKfycbyg8uj2P3P0Vd3Z2Pxp8bBZqpzoImyU8xl3T34v7aQJ4BK9qwYleaB6dRModTPQhrjS7g/exec';
function webAppUrl_() {
  return WEB_APP_URL;
}

function b64url_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

/** Page with a "Continue to X" button: <web app URL>?action=connect&token=<TOKEN>. Needs the token so only you can connect. */
function xConnectPage_(p) {
  let body;
  try {
    checkToken_(p.token);
    const url = makeXAuthUrl_();
    body = '<p>Make sure you are signed in to X as <b>@Legacy_Hockey</b>, then:</p>' +
      '<p><a target="_top" href="' + url.replace(/"/g, '&quot;') + '" style="display:inline-block;background:#000;color:#fff;' +
      'padding:12px 22px;border-radius:24px;text-decoration:none;font-weight:600">Continue to X</a></p>';
  } catch (err) {
    body = '<p>Cannot connect: ' + String(err.message).replace(/[<>&]/g, '') + '</p>';
  }
  return HtmlService.createHtmlOutput('<div style="font:18px system-ui;margin:40px">' + body + '</div>')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** Run once from the editor: logs the link to open (signed in to X as @Legacy_Hockey) to connect the account. */
function getXAuthLink() {
  Logger.log('Callback URL to put in the X app settings:\n' + webAppUrl_());
  Logger.log('Open this link to connect X:\n' + makeXAuthUrl_());
}

function makeXAuthUrl_() {
  const props = PropertiesService.getScriptProperties();
  const clientId = props.getProperty('X_CLIENT_ID');
  if (!clientId || !props.getProperty('X_CLIENT_SECRET')) throw new Error('Add X_CLIENT_ID and X_CLIENT_SECRET to Script properties first');
  const verifier = (Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const challenge = b64url_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, verifier, Utilities.Charset.US_ASCII));
  const state = Utilities.getUuid().replace(/-/g, '');
  props.setProperties({ X_PKCE_VERIFIER: verifier, X_OAUTH_STATE: state });
  const url = 'https://x.com/i/oauth2/authorize?' + [
    'response_type=code', 'client_id=' + encodeURIComponent(clientId),
    'redirect_uri=' + encodeURIComponent(webAppUrl_()), 'scope=' + encodeURIComponent(X_SCOPES),
    'state=' + state, 'code_challenge=' + challenge, 'code_challenge_method=S256'].join('&');
  return url;
}

function xOAuthCallback_(p) {
  const props = PropertiesService.getScriptProperties();
  let msg;
  try {
    if (p.state !== props.getProperty('X_OAUTH_STATE')) throw new Error('This link is out of date. Run getXAuthLink() again.');
    const tok = xTokenRequest_({
      grant_type: 'authorization_code', code: p.code, redirect_uri: webAppUrl_(),
      code_verifier: props.getProperty('X_PKCE_VERIFIER'), client_id: props.getProperty('X_CLIENT_ID'),
    });
    props.deleteProperty('X_OAUTH_STATE'); props.deleteProperty('X_PKCE_VERIFIER');
    const me = xRequest_('get', '/2/users/me', {});
    msg = 'Connected: goal videos will post as @' + (me.data && me.data.username) +
      '. Scopes: ' + (tok.scope || '') + '. You can close this tab.';
  } catch (err) {
    msg = 'Not connected: ' + err.message;
  }
  return HtmlService.createHtmlOutput('<p style="font:18px system-ui;margin:40px">' +
    msg.replace(/[<>&]/g, '') + '</p>');
}

function xTokenRequest_(form) {
  const props = PropertiesService.getScriptProperties();
  const basic = Utilities.base64Encode(props.getProperty('X_CLIENT_ID') + ':' + props.getProperty('X_CLIENT_SECRET'));
  const r = UrlFetchApp.fetch(X_API + '/2/oauth2/token', {
    method: 'post', payload: form, headers: { Authorization: 'Basic ' + basic }, muteHttpExceptions: true,
  });
  const body = r.getContentText();
  if (r.getResponseCode() >= 300) throw new Error('X token error ' + r.getResponseCode() + ': ' + body.slice(0, 300));
  const tok = JSON.parse(body);
  const set = { X_ACCESS_TOKEN: tok.access_token, X_TOKEN_EXPIRES: String(Date.now() + (tok.expires_in || 7200) * 1000) };
  if (tok.refresh_token) set.X_REFRESH_TOKEN = tok.refresh_token;   // X rotates refresh tokens: always keep the newest
  props.setProperties(set);
  return tok;
}

function xAccessToken_() {
  const props = PropertiesService.getScriptProperties();
  const exp = Number(props.getProperty('X_TOKEN_EXPIRES') || 0);
  if (props.getProperty('X_ACCESS_TOKEN') && Date.now() < exp - 120000) return props.getProperty('X_ACCESS_TOKEN');
  const refresh = props.getProperty('X_REFRESH_TOKEN');
  if (!refresh) throw new Error('X is not connected. Run getXAuthLink() and open the link.');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // another request may have refreshed while we waited
    if (Date.now() < Number(props.getProperty('X_TOKEN_EXPIRES') || 0) - 120000) return props.getProperty('X_ACCESS_TOKEN');
    xTokenRequest_({ grant_type: 'refresh_token', refresh_token: props.getProperty('X_REFRESH_TOKEN'), client_id: props.getProperty('X_CLIENT_ID') });
  } finally { lock.releaseLock(); }
  return props.getProperty('X_ACCESS_TOKEN');
}

/** Run any time from the editor: checks the X connection without posting anything. */
function testXConnection() {
  const me = xRequest_('get', '/2/users/me', {});
  Logger.log('Connected to X as @' + (me.data && me.data.username));
}

/** Run once from the editor: makes Google ask for permission to contact X (external requests). */
function grantXAccess() {
  const code = UrlFetchApp.fetch('https://api.x.com/2/users/me', { muteHttpExceptions: true }).getResponseCode();
  Logger.log('Script can reach X (HTTP ' + code + ', 401 is expected here).');
}

/** Diagnostic: shows only lengths and whether there are hidden spaces, never the values. */
function checkXClient() {
  const p = PropertiesService.getScriptProperties();
  ['X_CLIENT_ID', 'X_CLIENT_SECRET'].forEach(k => {
    const v = p.getProperty(k);
    if (v === null) { Logger.log(k + ': MISSING'); return; }
    Logger.log(k + ': length ' + v.length + (v !== v.trim() ? ', HAS spaces/line breaks at the ends' : ', no stray spaces') + (/\s/.test(v.trim()) ? ', HAS spaces inside' : '') + (k === 'X_CLIENT_ID' ? ', starts ' + v.trim().slice(0, 6) : ''));
  });
  Logger.log('All properties: ' + p.getKeys().sort().join(', '));
}
