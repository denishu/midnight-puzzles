// Semantle Frontend — talks to /game endpoints

import { initDiscord, getDiscordUser, getDiscordChannelId, getDiscordGuildId, getSessionToken } from './dist/discord-sdk.js?v=3';
import { spawnConfetti } from './shared/confetti.js';
import { createMap } from './map.js?v=2';

// Galaxy map of word meanings. Hidden until the server says it's available.
const mapWrap = document.getElementById('map-wrap');
const map = createMap(document.getElementById('map'), {
  tempOf: g => getTemp(g.rank, g.similarity),
  // Same rank display as the list: a number only inside the top 1000.
  rankText: g => (g.rank ? '#' + g.rank : null),
});

let sessionUserId = null;
let discordChannelId = null;
let discordGuildId = null;
let guesses = [];
let gameOver = false;

// Build headers for /game requests, including the verified session token (JWT)
// when authenticated via Discord. The server reads identity from this token
// rather than the ?id= query param.
let devToken = null;   // localhost-only test sign-in, see boot()

function authHeaders(extra) {
  const headers = Object.assign({}, extra || {});
  const token = getSessionToken() || devToken;
  if (token) headers['Authorization'] = 'Bearer ' + token;
  return headers;
}

function getSessionParam() {
  if (sessionUserId) {
    let param = '?id=' + encodeURIComponent(sessionUserId);
    if (discordGuildId) param += '&guildId=' + encodeURIComponent(discordGuildId);
    return param;
  }
  let id = localStorage.getItem('semantle_session_id');
  if (!id) {
    id = 'local_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('semantle_session_id', id);
  }
  return '?id=' + encodeURIComponent(id);
}

// --- API calls ---
async function loadState() {
  const user = getDiscordUser();
  const usernameParam = user ? '&username=' + encodeURIComponent(user.username) : '';
  const resp = await fetch('/game/state' + getSessionParam() + usernameParam, { headers: authHeaders() });
  const data = await resp.json();
  guesses = data.guesses || [];
  gameOver = data.isComplete;

  document.getElementById('guess-count').textContent = data.guessCount;
  document.getElementById('best-rank').textContent = data.bestRank ? '#' + data.bestRank : '—';
  document.getElementById('submit-btn').disabled = gameOver;

  // Show similarity thresholds
  if (data.thresholds) {
    const t = data.thresholds;
    if (typeof t.tepid === 'number') {
      tepidCutoff = t.tepid;
      const pct = +(t.tepid * 100).toFixed(1) + '%';
      document.querySelectorAll('.tepid-cutoff').forEach(el => { el.textContent = pct; });
    }
    const fmt = (v) => v != null ? (v * 100).toFixed(2) + '%' : '?';
    document.getElementById('hints').innerHTML =
      'The nearest word has a similarity of <span>' + fmt(t.rank1) + '</span>. ' +
      'The 10th nearest has <span>' + fmt(t.rank10) + '</span>. ' +
      'The 1000th nearest has <span>' + fmt(t.rank1000) + '</span>.';
  }

  renderGuesses();

  mapWrap.classList.toggle('show', !!data.hasMap);
  map.setAnswer(gameOver && data.targetWord ? data.targetWord : null);
  if (data.hasMap) loadMap();

  if (gameOver && data.targetWord) {
    showGameOver(data.targetWord, data.guessCount, false);
  }
}

// Background dots for today's answer (positions only, no words).
async function loadMap() {
  try {
    const resp = await fetch('/game/map' + getSessionParam(), { headers: authHeaders() });
    if (!resp.ok) { mapWrap.classList.remove('show'); return; }
    map.setDots(await resp.arrayBuffer());
  } catch (e) {
    console.error('Failed to load map:', e);
    mapWrap.classList.remove('show');
  }
}

async function submitGuess() {
  const input = document.getElementById('guess-input');
  const word = input.value.trim().toLowerCase();
  if (!word || gameOver) return;

  const resp = await fetch('/game/guess' + getSessionParam(), {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ word, username: getDiscordUser()?.username }),
  });
  const result = await resp.json();

  if (!result.isValid) {
    updateStatus(result.feedback);
    return;
  }

  // Detect puzzle reset (server has fewer guesses than frontend — date rolled over)
  if (result.serverGuessCount !== undefined && result.serverGuessCount < guesses.length) {
    // Puzzle changed — reload to get the new state
    await loadState();
    updateStatus('Daily puzzle has reset! Loading new puzzle...');
    return;
  }

  // Add to local guesses list
  guesses.push({
    word,
    similarity: result.similarity,
    rank: result.rank,
    mapRank: result.mapRank,
    x: result.x,
    y: result.y,
    hinted: !!result.hinted,
  });

  gameOver = result.isComplete;

  document.getElementById('guess-count').textContent = guesses.length;
  document.getElementById('best-rank').textContent = result.bestRank ? '#' + result.bestRank : '—';
  document.getElementById('submit-btn').disabled = gameOver;

  renderGuesses();
  input.value = '';
  // Keep focus so the mobile keyboard stays up for the next guess.
  input.focus();

  if (result.isComplete) {
    map.setAnswer(result.targetWord);
    showGameOver(result.targetWord, guesses.length, true);
  }
}

// Cold/tepid cut-off for unranked guesses; the server sends the real value
// with /game/state (it depends on which word vectors it uses).
let tepidCutoff = 0.25;

function getTemp(rank, similarity) {
  if (rank === 0) return 'correct';
  if (rank && rank <= 10) return 'hot';
  if (rank && rank <= 100) return 'warm';
  if (rank && rank <= 1000) return 'ranked';
  if (similarity >= tepidCutoff) return 'tepid';
  return 'cold';
}

function getRankText(rank, similarity) {
  if (rank === 0) return '🎯 FOUND';
  if (rank) return '#' + rank;
  if (similarity >= tepidCutoff) return '🌊 Tepid';
  return '❄️ Cold';
}

function renderGuesses() {
  const list = document.getElementById('guess-list');
  const latestWord = guesses.length > 0 ? guesses[guesses.length - 1].word : null;

  // Sort by similarity descending, but pin the latest guess to the top
  const sorted = [...guesses].sort((a, b) => {
    if (a.word === latestWord) return -1;
    if (b.word === latestWord) return 1;
    return (b.similarity || 0) - (a.similarity || 0);
  });

  list.innerHTML = sorted.map(g => {
    const temp = getTemp(g.rank, g.similarity);
    const simPct = g.similarity != null ? (g.similarity * 100).toFixed(1) + '%' : '—';
    const rankText = getRankText(g.rank, g.similarity);
    const barWidth = Math.max(2, (g.similarity || 0) * 100);
    const isLatest = g.word === latestWord ? ' latest' : '';

    return '<div class="guess-row temp-' + temp + isLatest + '" data-word="' + g.word + '">' +
      '<span class="guess-word"><span class="guess-text">' + g.word + '</span>' +
        (g.hinted ? '<span class="guess-hint" title="From a hint" aria-label="from a hint">💡</span>' : '') +
      '</span>' +
      '<div class="guess-bar"><div class="guess-bar-fill" style="width:' + barWidth + '%"></div></div>' +
      '<span class="guess-similarity">' + simPct + '</span>' +
      '<span class="guess-rank">' + rankText + '</span>' +
    '</div>';
  }).join('');
  map.setGuesses(guesses);
}

let statusTimeout = null;
function updateStatus(msg) {
  const bar = document.getElementById('status-bar');
  bar.textContent = msg;
  bar.classList.add('active');
  if (statusTimeout) clearTimeout(statusTimeout);
  statusTimeout = setTimeout(() => bar.classList.remove('active'), 3000);
}

function showGameOver(targetWord, guessCount, shouldPost) {
  const overlay = document.getElementById('game-over');
  overlay.classList.add('win');
  document.getElementById('go-title').textContent = '🎉 You found the word!';
  // Celebrate only on a fresh win, not when reopening a solved puzzle.
  if (shouldPost) spawnConfetti();

  // Find best rank from guesses (excluding the correct answer)
  const bestRanked = guesses
    .filter(g => g.rank && g.rank > 0)
    .sort((a, b) => a.rank - b.rank)[0];
  const bestRankText = bestRanked ? ' | Best rank: #' + bestRanked.rank : '';

  document.getElementById('go-msg').textContent =
    'The word was "' + targetWord + '" — solved in ' + guessCount + ' guesses' + bestRankText;
  overlay.classList.add('active');

  // Only auto-post when the game was just won, not when loading a completed game
  if (shouldPost && (discordChannelId || discordGuildId)) {
    const user = getDiscordUser();
    const username = user ? user.username : 'Someone';
    const bestRankedForShare = guesses
      .filter(g => g.rank && g.rank > 0)
      .sort((a, b) => a.rank - b.rank)[0];
    const bestText = bestRankedForShare ? '\nBest rank: #' + bestRankedForShare.rank : '';
    const shareText = '**' + username + '** solved today\'s Semantle in **' + guessCount + '** guesses!' + bestText;
    fetch('/game/complete', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ channelId: discordChannelId, serverId: discordGuildId, message: shareText }),
    }).catch(e => console.error('Failed to post results:', e));
  }
}

// --- Events ---
function toggleInfo() {
  document.getElementById('info-popup').classList.toggle('active');
}
document.getElementById('info-btn').addEventListener('click', toggleInfo);
document.getElementById('info-close').addEventListener('click', toggleInfo);
document.getElementById('guess-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitGuess(); }
});
document.getElementById('submit-btn').addEventListener('click', submitGuess);
document.getElementById('hint-btn').addEventListener('click', async () => {
  const resp = await fetch('/game/hint' + getSessionParam(), { headers: authHeaders() });
  const data = await resp.json();
  if (data.hint) {
    document.getElementById('guess-input').value = data.hint;
    updateStatus('💡 Hint: try "' + data.hint + '" (rank #' + data.rank + ')');
  } else {
    updateStatus('No hint available');
  }
  // Keep focus so the mobile keyboard stays up (and doesn't flash out/in).
  document.getElementById('guess-input').focus();
});
// Hovering (or tapping) a row in the list labels that guess on the map.
const guessList = document.getElementById('guess-list');
const rowWord = e => e.target.closest('.guess-row')?.dataset.word || null;
guessList.addEventListener('mouseover', e => map.setHighlight(rowWord(e)));
guessList.addEventListener('mouseleave', () => map.setHighlight(null));
guessList.addEventListener('click', e => map.setHighlight(rowWord(e)));
document.getElementById('map-recenter').addEventListener('click', () => map.recenter());

// Collapse/expand the map; the choice is remembered in this browser.
const MAP_COLLAPSED_KEY = 'semantle_map_collapsed';
function setMapCollapsed(collapsed) {
  mapWrap.classList.toggle('collapsed', collapsed);
  try { localStorage.setItem(MAP_COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* storage blocked */ }
}
try { mapWrap.classList.toggle('collapsed', localStorage.getItem(MAP_COLLAPSED_KEY) === '1'); } catch { /* storage blocked */ }
document.getElementById('map-collapse').addEventListener('click', () => setMapCollapsed(true));
document.getElementById('map-bar').addEventListener('click', () => setMapCollapsed(false));
document.getElementById('go-close').addEventListener('click', () => {
  document.getElementById('game-over').classList.remove('active');
});

// --- Init ---
async function boot() {
  const discord = await initDiscord();
  if (discord) {
    sessionUserId = discord.user.id;
    discordChannelId = discord.channelId;
    discordGuildId = discord.guildId;
    console.log('Session keyed to Discord user:', sessionUserId);
  } else if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    // Local testing: sign in as a fixed test user if the server has dev routes on.
    try {
      const resp = await fetch('/game/dev-token');
      if (resp.ok) devToken = (await resp.json()).sessionToken;
    } catch { /* dev routes off */ }
    console.log(devToken ? 'Local dev sign-in active' : 'Running outside Discord, using localStorage session');
  } else {
    console.log('Running outside Discord, using localStorage session');
  }
  await loadState();
}

boot();
