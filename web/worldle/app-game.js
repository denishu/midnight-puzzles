// Worldle Frontend — talks to /game endpoints

import { initDiscord, getDiscordUser, getSessionToken } from './dist/discord-sdk.js?v=1';
import { spawnConfetti } from './shared/confetti.js';

let sessionUserId = null;
let discordGuildId = null;
let discordChannelId = null;
let gameOver = false;
/** True once boot() has the Discord identity and today's state. */
let booted = false;
let lastState = null;
let units = localStorage.getItem('worldle_units') === 'mi' ? 'mi' : 'km';

/** [{ name, keys: [normalised aliases] }] from /game/countries. */
let countryList = [];
let suggestions = [];
let selected = -1;

// Include the verified session token (JWT) so the server reads identity from it
// rather than the ?id= query param.
function authHeaders(extra) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, extra || {});
  const token = getSessionToken();
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return headers;
}

function getSessionParam() {
  if (sessionUserId) {
    let param = '?id=' + encodeURIComponent(sessionUserId);
    if (discordGuildId) param += '&guildId=' + encodeURIComponent(discordGuildId);
    return param;
  }
  let id = localStorage.getItem('worldle_session_id');
  if (!id) {
    id = 'local_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('worldle_session_id', id);
  }
  return '?id=' + encodeURIComponent(id);
}

const $ = (id) => document.getElementById(id);
const setStatus = (msg) => { $('status').textContent = msg || ''; };
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// --- name matching (mirror of games/worldle/normalize.ts) ---
function normalize(input) {
  let s = String(input || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  s = s.replace(/^the /, '');
  s = s.replace(/(^| )st( |$)/g, '$1saint$2');
  return s.replace(/\s+/g, ' ').trim();
}

// Same tiers as WorldleCountries.suggest: name starts with the input, a word in
// the name starts with it, then the same two checks against aliases.
function suggest(query, limit) {
  const q = normalize(query);
  if (!q) return [];
  const guessed = new Set((lastState?.guesses || []).map(g => g.name));
  const tiers = [[], [], [], []];
  for (const c of countryList) {
    if (guessed.has(c.name)) continue;
    const n = normalize(c.name);
    if (n.startsWith(q)) tiers[0].push(c.name);
    else if (n.includes(' ' + q)) tiers[1].push(c.name);
    else if (c.keys.some(k => k.startsWith(q))) tiers[2].push(c.name);
    else if (c.keys.some(k => k.includes(' ' + q))) tiers[3].push(c.name);
  }
  return tiers.flatMap(t => t.sort((a, b) => a.localeCompare(b))).slice(0, limit);
}

function showSuggestions() {
  const box = $('suggestions');
  suggestions = gameOver ? [] : suggest($('guess-input').value, 8);
  selected = suggestions.length ? 0 : -1;
  if (!suggestions.length) { box.classList.remove('active'); return; }
  box.innerHTML = suggestions.map((name, i) =>
    '<div class="suggestion' + (i === selected ? ' selected' : '') + '" data-index="' + i + '">' + escapeHtml(name) + '</div>'
  ).join('');
  box.classList.add('active');
}

function hideSuggestions() {
  $('suggestions').classList.remove('active');
  suggestions = [];
  selected = -1;
}

function moveSelection(dir) {
  if (!suggestions.length) return;
  selected = (selected + dir + suggestions.length) % suggestions.length;
  $('suggestions').querySelectorAll('.suggestion').forEach((el, i) => {
    el.classList.toggle('selected', i === selected);
    if (i === selected) el.scrollIntoView({ block: 'nearest' });
  });
}

/** Put the highlighted suggestion into the input. Returns true if one was picked. */
function acceptSelection() {
  if (selected < 0 || !suggestions[selected]) return false;
  $('guess-input').value = suggestions[selected];
  hideSuggestions();
  return true;
}

// --- rendering ---
const ARROW_DEG = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };

/**
 * Twemoji flag image (HTML) from web/worldle/flags/, so flags look the same on
 * every platform (Windows has no flag emoji). If an image fails to load, the
 * error listener below swaps it for the emoji text.
 */
function flag(iso) {
  const code = String(iso || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!code) return '';
  return '<img class="flag" src="flags/' + code + '.svg" alt="" data-iso="' + code + '">';
}
function flagEmoji(iso) {
  return String(iso || '').toUpperCase().replace(/[A-Z]/g, ch => String.fromCodePoint(0x1f1e6 + ch.charCodeAt(0) - 65));
}
// Image errors don't bubble, so listen in the capture phase.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.classList.contains('flag')) return;
  const span = document.createElement('span');
  span.className = 'flag flag-text';
  span.textContent = flagEmoji(img.dataset.iso);
  img.replaceWith(span);
}, true);

function formatDistance(km) {
  const value = units === 'mi' ? km * 0.621371 : km;
  return Math.round(value).toLocaleString('en-US') + ' ' + units;
}

function render(state) {
  lastState = state;
  gameOver = state.isComplete;

  const rows = state.guesses.map(g => {
    if (g.direction === 'correct') {
      return '<div class="guess-row correct"><span class="name">' + flag(g.iso) + ' ' + escapeHtml(g.name) + '</span>' +
        '<span class="dist"></span><span class="arrow">🎉</span><span class="prox">100%</span></div>';
    }
    return '<div class="guess-row"><span class="name">' + flag(g.iso) + ' ' + escapeHtml(g.name) + '</span>' +
      '<span class="dist">' + formatDistance(g.distanceKm) + '</span>' +
      '<span class="arrow" style="transform: rotate(' + ARROW_DEG[g.direction] + 'deg)" title="' + g.direction + '">↑</span>' +
      '<span class="prox">' + g.proximity + '%</span></div>';
  });
  for (let i = state.guesses.length; i < state.maxGuesses; i++) rows.push('<div class="guess-row empty"></div>');
  $('guesses').innerHTML = rows.join('');

  $('counter').textContent = state.isComplete ? '' : 'Guess ' + (state.guessesUsed + 1) + ' of ' + state.maxGuesses;
  if (state.isComplete) {
    $('guess-input').disabled = true;
    $('submit-btn').disabled = true;
    hideSuggestions();
    showGameOver(state);
  }
}

// The overlay opens once per page load: when the game ends, or on load if it
// already had. Later re-renders (e.g. the km/mi toggle) leave it closed.
let gameOverShown = false;
function showGameOver(state) {
  if (gameOverShown) return;
  const overlay = $('game-over');
  overlay.classList.toggle('win', state.isWin);
  overlay.classList.toggle('loss', !state.isWin);
  const name = state.target ? flag(state.target.iso) + ' ' + escapeHtml(state.target.name) : '';
  $('go-title').textContent = state.isWin ? '🎉 Found it!' : '🌍 Out of guesses';
  $('go-msg').innerHTML = state.isWin
    ? 'It was <b>' + name + '</b>.<br>You got it in <b>' + state.guessesUsed + '/' + state.maxGuesses + '</b>.'
    : 'The country was <b>' + name + '</b>.';
  $('go-share').textContent = state.share || '';
  overlay.classList.add('active');
  if (state.isWin) spawnConfetti();
  gameOverShown = true;
}

// --- server calls ---
async function loadSilhouette() {
  const resp = await fetch('/game/silhouette' + getSessionParam(), { headers: authHeaders() });
  if (!resp.ok) { setStatus('Could not load the silhouette.'); return; }
  const svg = await resp.text();
  const img = $('shape');
  img.onload = () => img.classList.add('loaded');
  img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
}

async function loadState() {
  const user = getDiscordUser();
  const usernameParam = user ? '&username=' + encodeURIComponent(user.username) : '';
  const resp = await fetch('/game/state' + getSessionParam() + usernameParam, { headers: authHeaders() });
  render(await resp.json());
}

async function loadCountries() {
  try { countryList = await (await fetch('/game/countries', { headers: authHeaders() })).json(); }
  catch (e) { console.error('Failed to load country list', e); }
}

async function submitGuess() {
  // A guess sent before boot() finishes would go out without the Discord user
  // and guild ids, and the server would file the game under 'activity'.
  if (!booted || gameOver) return;
  const input = $('guess-input');
  const country = input.value.trim();
  if (!country) { setStatus('Type a country name.'); input.focus(); return; }
  setStatus('');
  hideSuggestions();
  const user = getDiscordUser();
  const resp = await fetch('/game/guess' + getSessionParam(), {
    method: 'POST', headers: authHeaders(),
    body: JSON.stringify({ country, username: user ? user.username : undefined }),
  });
  const data = await resp.json();
  if (!data.isValid) { setStatus(data.error || 'Invalid guess.'); input.focus(); return; }
  input.value = '';
  render(data);
  // Post spoiler-free results to the server's configured channel, only for a
  // completion that just happened (never on reload).
  if (data.isComplete && (discordChannelId || discordGuildId)) {
    const u = getDiscordUser();
    // Same format as the bot's resultMessage() in games/worldle/WorldleGame.ts.
    const name = '**' + (u ? u.username : 'Someone') + '**';
    const used = data.guessesUsed + '/' + data.maxGuesses;
    const summary = data.isWin
      ? name + ' solved today\'s Worldle in **' + used + '** guesses!'
      : name + ' — ❌ DNF\nDidn\'t solve today\'s Worldle';
    const message = summary + '\n' + (data.grid || '');
    fetch('/game/complete', {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ channelId: discordChannelId, serverId: discordGuildId, message }),
    }).catch(e => console.error('Failed to post results:', e));
  }
  if (!data.isComplete) input.focus();
}

// --- events ---
const inputEl = $('guess-input');
inputEl.addEventListener('input', () => { setStatus(''); showSuggestions(); });
inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); moveSelection(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveSelection(-1); }
  else if (e.key === 'Tab' && suggestions.length) { e.preventDefault(); acceptSelection(); }
  else if (e.key === 'Enter') { e.preventDefault(); acceptSelection(); submitGuess(); }
  else if (e.key === 'Escape') { hideSuggestions(); }
});
inputEl.addEventListener('blur', () => setTimeout(hideSuggestions, 150));
// mousedown (not click) so the input doesn't lose focus before the pick lands.
$('suggestions').addEventListener('mousedown', (e) => {
  const el = e.target.closest('.suggestion');
  if (!el) return;
  e.preventDefault();
  selected = Number(el.dataset.index);
  acceptSelection();
  submitGuess();
});
const submitBtn = $('submit-btn');
submitBtn.addEventListener('mousedown', (e) => e.preventDefault());
submitBtn.addEventListener('click', () => { acceptSelection(); submitGuess(); });

$('units-btn').textContent = units;
$('units-btn').addEventListener('click', () => {
  units = units === 'km' ? 'mi' : 'km';
  localStorage.setItem('worldle_units', units);
  $('units-btn').textContent = units;
  if (lastState) render(lastState);
});
$('info-btn').addEventListener('click', () => $('info-popup').classList.add('active'));
$('info-close').addEventListener('click', () => $('info-popup').classList.remove('active'));
$('go-close').addEventListener('click', () => $('game-over').classList.remove('active'));

async function boot() {
  // Keep the input locked until we know who the player is and where they are.
  $('guess-input').disabled = true;
  $('submit-btn').disabled = true;
  const discord = await initDiscord();
  if (discord) { sessionUserId = discord.user.id; discordGuildId = discord.guildId; discordChannelId = discord.channelId; }
  await Promise.all([loadState(), loadSilhouette(), loadCountries()]);
  booted = true;
  if (!gameOver) {
    $('guess-input').disabled = false;
    $('submit-btn').disabled = false;
    $('guess-input').focus();
  }
}

boot().catch(e => { console.error('boot failed', e); setStatus('Failed to load. Refresh to retry.'); });
