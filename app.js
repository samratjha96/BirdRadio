// Bird Radio - Continuous bird song playback using Xeno-canto API
// 
// Structure:
//   1. Config (lines ~10-50)
//   2. State (lines ~50-70)
//   3. DOM refs (lines ~70-100)
//   4. Core functions: fetch, play, UI updates (lines ~100-300)
//   5. Event handlers (lines ~300-400)
//   6. Init (bottom)

// ============================================================================
// CONFIG
// ============================================================================

const CONFIG = {
    // API key is now server-side in Cloudflare Worker
    apiUrl: '/api/recordings',
    perPage: 100,
    cacheTTL: 10 * 60 * 1000, // 10 min
    cachePrefix: 'birdRadioCache:',
    maxHistory: 50,
    defaultRegion: 'asia',
    defaultVolume: 0.7
};

const REGIONS = [
    { id: '', label: 'Worldwide' },
    { id: 'europe', label: 'Europe' },
    { id: 'north america', label: 'North America' },
    { id: 'south america', label: 'South America' },
    { id: 'africa', label: 'Africa' },
    { id: 'asia', label: 'Asia' },
    { id: 'australia', label: 'Australia' }
];

// Some regions don't work with area: filter, use country fallbacks
const REGION_FALLBACKS = {
    'north america': ['cnt:canada', 'cnt:"united states"', 'cnt:usa', 'cnt:mexico'],
    'south america': ['cnt:brazil', 'cnt:argentina', 'cnt:peru', 'cnt:chile', 'cnt:colombia']
};

// ============================================================================
// STATE
// ============================================================================

let state = {
    isPlaying: false,
    currentBird: null,
    recordings: [],
    playHistory: [],
    historyIndex: -1,
    regionIndex: 0,
    volume: CONFIG.defaultVolume,
    userInteracted: false,
    pendingAutoPlay: false
};

// For debouncing region selection
let regionSelectTimeout = null;

// ============================================================================
// ANALYTICS (Umami)
// ============================================================================

const LISTEN_MILESTONES = [
    { seconds: 60, label: '1m' },
    { seconds: 300, label: '5m' },
    { seconds: 900, label: '15m' },
    { seconds: 1800, label: '30m' },
    { seconds: 3600, label: '60m' }
];

const analytics = {
    visits: 1,
    daysSinceFirst: 0,
    playStarted: false,
    listeningMs: 0,
    playingSince: null,
    tracksCompleted: 0,
    milestonesSent: new Set(),
    summarySent: false,
    ticker: null
};

function regionName(id = getRegion()) {
    return id || 'worldwide';
}

function track(event, data) {
    try {
        window.umami?.track?.(event, data);
    } catch (e) {}
}

function initUsageHistory() {
    try {
        const key = 'birdRadioUsage';
        const today = new Date().toISOString().slice(0, 10);
        const saved = JSON.parse(localStorage.getItem(key) || 'null');
        const firstSeen = saved?.firstSeen || today;
        const visits = (saved?.visits || 0) + 1;
        localStorage.setItem(key, JSON.stringify({ visits, firstSeen }));
        analytics.visits = visits;
        analytics.daysSinceFirst = Math.max(0, Math.floor((Date.parse(today) - Date.parse(firstSeen)) / 86400000));
    } catch (e) {}
}

function getActiveListeningSeconds() {
    const extra = analytics.playingSince ? Date.now() - analytics.playingSince : 0;
    return (analytics.listeningMs + extra) / 1000;
}

function checkListenMilestones() {
    const secs = getActiveListeningSeconds();
    for (const m of LISTEN_MILESTONES) {
        if (secs >= m.seconds && !analytics.milestonesSent.has(m.label)) {
            analytics.milestonesSent.add(m.label);
            track('listen_milestone', {
                milestone: m.label,
                minutes: m.seconds / 60,
                region: regionName(),
                tracks: analytics.tracksCompleted
            });
        }
    }
}

function startListeningClock() {
    if (!analytics.playStarted) {
        analytics.playStarted = true;
        track('play_start', {
            region: regionName(),
            returning: analytics.visits > 1,
            visits: analytics.visits,
            days_since_first: analytics.daysSinceFirst
        });
    }
    if (!analytics.playingSince) {
        analytics.playingSince = Date.now();
    }
    if (!analytics.ticker) {
        analytics.ticker = setInterval(checkListenMilestones, 15000);
    }
}

function pauseListeningClock() {
    if (analytics.playingSince) {
        analytics.listeningMs += Date.now() - analytics.playingSince;
        analytics.playingSince = null;
        checkListenMilestones();
    }
    if (analytics.ticker) {
        clearInterval(analytics.ticker);
        analytics.ticker = null;
    }
}

function sendListenSummary() {
    if (analytics.summarySent) return;
    pauseListeningClock();
    const seconds = Math.round(analytics.listeningMs / 1000);
    if (seconds < 10) return;
    analytics.summarySent = true;
    track('listen_summary', {
        seconds,
        minutes: Math.round(seconds / 60),
        tracks: analytics.tracksCompleted,
        region: regionName(),
        returning: analytics.visits > 1
    });
}

// ============================================================================
// DOM REFERENCES
// ============================================================================

const $ = id => document.getElementById(id);

const dom = {
    audio: $('birdAudio'),
    playBtn: $('playBtn'),
    playLed: $('playLed'),
    playIcon: $('playIcon'),
    prevBtn: $('prevBtn'),
    nextBtn: $('nextBtn'),
    dialScroll: $('regionDialScroll'),
    dialLeft: $('dialLeft'),
    dialRight: $('dialRight'),
    volumeKnob: $('volumeKnob'),
    birdName: $('birdName'),
    birdLocation: $('birdLocation'),
    sonogramImg: $('sonogramImg'),
    antennaStatus: $('antennaStatus'),
    startOverlay: $('startOverlay')
};

// ============================================================================
// STORAGE
// ============================================================================

function loadCache(region) {
    const key = CONFIG.cachePrefix + (region || 'worldwide');
    try {
        const data = JSON.parse(localStorage.getItem(key));
        if (data && Date.now() - data.timestamp < CONFIG.cacheTTL) {
            return data.recordings;
        }
    } catch (e) {}
    return null;
}

function saveCache(region, recordings) {
    const key = CONFIG.cachePrefix + (region || 'worldwide');
    try {
        localStorage.setItem(key, JSON.stringify({ timestamp: Date.now(), recordings }));
    } catch (e) {}
}

function loadPrefs() {
    const vol = localStorage.getItem('birdRadioVolume');
    if (vol) state.volume = parseFloat(vol);
    
    const region = localStorage.getItem('birdRadioRegion') || CONFIG.defaultRegion;
    const idx = REGIONS.findIndex(r => r.id === region);
    state.regionIndex = idx >= 0 ? idx : 0;
}

function savePrefs() {
    localStorage.setItem('birdRadioVolume', state.volume);
    localStorage.setItem('birdRadioRegion', REGIONS[state.regionIndex].id);
}

// ============================================================================
// API
// ============================================================================

function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

async function fetchRecordings(region) {
    // Try cache first
    const cached = loadCache(region);
    if (cached?.length) {
        state.recordings = shuffle([...cached]);
        return true;
    }
    
    // Build queries
    const base = 'grp:birds type:song q:A';
    let queries = [];
    
    const fallbacks = REGION_FALLBACKS[region];
    if (fallbacks) {
        queries = fallbacks.map(f => `${base} ${f}`);
    } else if (region) {
        const r = region.includes(' ') ? `"${region}"` : region;
        queries = [`${base} area:${r}`];
    } else {
        queries = [base];
    }
    
    // Try each query until one works
    for (const q of queries) {
        try {
            // API key is injected server-side by the Cloudflare Worker
            const url = `${CONFIG.apiUrl}?query=${encodeURIComponent(q)}&per_page=${CONFIG.perPage}`;
            const res = await fetch(url);
            if (!res.ok) continue;
            
            const data = await res.json();
            // Some recordings have file:null (recordist disabled downloads); skip them
            const playable = (data.recordings || []).filter(r => r.file);
            if (playable.length) {
                saveCache(region, playable);
                state.recordings = shuffle([...playable]);
                return true;
            }
        } catch (e) {
            console.warn('Fetch failed:', e);
        }
    }
    
    track('playback_error', { type: 'api', region: regionName(region) });
    return false;
}

// ============================================================================
// PLAYBACK
// ============================================================================

function getRegion() {
    return REGIONS[state.regionIndex].id;
}

async function playNext() {
    // Check history first
    if (state.historyIndex < state.playHistory.length - 1) {
        state.historyIndex++;
        playBird(state.playHistory[state.historyIndex]);
        return;
    }
    
    // Need fresh recording
    if (!state.recordings.length) {
        await fetchRecordings(getRegion());
    }
    
    if (!state.recordings.length) {
        showStatus('No signal...', true);
        return;
    }
    
    // Pick random, avoid repeat
    let bird;
    if (state.recordings.length > 1 && state.currentBird) {
        const filtered = state.recordings.filter(b => b.id !== state.currentBird.id);
        bird = filtered[Math.floor(Math.random() * filtered.length)];
    } else {
        bird = state.recordings[Math.floor(Math.random() * state.recordings.length)];
    }
    
    // Add to history
    state.playHistory.push(bird);
    state.historyIndex = state.playHistory.length - 1;
    if (state.playHistory.length > CONFIG.maxHistory) {
        state.playHistory.shift();
        state.historyIndex--;
    }
    
    playBird(bird);
}

function playPrevious() {
    if (state.historyIndex > 0) {
        state.historyIndex--;
        playBird(state.playHistory[state.historyIndex]);
    } else {
        showStatus('Start of tape', true);
    }
}

function playBird(bird) {
    state.currentBird = bird;
    
    // Update display
    const name = bird.en || `${bird.gen} ${bird.sp}`;
    dom.birdName.textContent = name.toUpperCase();
    dom.birdLocation.textContent = (bird.loc ? `${bird.loc}, ${bird.cnt}` : bird.cnt).toUpperCase();
    
    // Sonogram
    if (bird.sono?.large) {
        const url = bird.sono.large.startsWith('//') ? 'https:' + bird.sono.large : bird.sono.large;
        dom.sonogramImg.style.opacity = '0';
        dom.sonogramImg.onload = () => dom.sonogramImg.style.opacity = '0.6';
        dom.sonogramImg.src = url;
    }
    
    // Audio
    const audioUrl = bird.file.startsWith('//') ? 'https:' + bird.file : bird.file;
    dom.audio.src = audioUrl;
    dom.audio.play()
        .then(() => {
            state.isPlaying = true;
            updatePlayButton();
            hideStatus();
        })
        .catch(err => {
            if (err.name !== 'NotAllowedError') {
                setTimeout(playNext, 500);
            }
            state.isPlaying = false;
            updatePlayButton();
        });
}

function togglePlay() {
    if (state.isPlaying) {
        dom.audio.pause();
        state.isPlaying = false;
    } else if (state.currentBird) {
        dom.audio.play().then(() => state.isPlaying = true).catch(() => {});
    } else {
        playNext();
        return;
    }
    updatePlayButton();
}

// ============================================================================
// UI UPDATES
// ============================================================================

function updatePlayButton() {
    const iconPlay = dom.playIcon.querySelector('.icon-play');
    const iconPause = dom.playIcon.querySelector('.icon-pause');
    
    if (state.isPlaying) {
        dom.startOverlay?.classList.add('hidden');
        dom.playLed.classList.add('on');
        dom.playBtn.classList.add('playing');
        if (iconPlay) iconPlay.style.display = 'none';
        if (iconPause) iconPause.style.display = 'block';
    } else {
        dom.playLed.classList.remove('on');
        dom.playBtn.classList.remove('playing');
        if (iconPlay) iconPlay.style.display = 'block';
        if (iconPause) iconPause.style.display = 'none';
    }
}

function updateVolumeKnob() {
    const angle = -135 + (state.volume * 270);
    dom.volumeKnob.style.transform = `rotate(${angle}deg)`;
}

function setVolume(v) {
    state.volume = Math.max(0, Math.min(1, v));
    dom.audio.volume = state.volume;
    updateVolumeKnob();
    savePrefs();
}

function showStatus(msg, autoHide = false) {
    if (!dom.antennaStatus) return;
    dom.antennaStatus.textContent = msg;
    dom.antennaStatus.classList.add('show');
    if (autoHide) {
        setTimeout(() => dom.antennaStatus.classList.remove('show'), 3000);
    }
}

function hideStatus() {
    dom.antennaStatus?.classList.remove('show');
}

// ============================================================================
// REGION DIAL
// ============================================================================

function setupDialPadding() {
    const options = dom.dialScroll.querySelectorAll('.region-option');
    if (!options.length) return;
    
    const scrollW = dom.dialScroll.clientWidth;
    const optW = options[0].offsetWidth;
    const pad = scrollW / 2 - optW / 2;
    dom.dialScroll.style.paddingLeft = `${Math.max(0, pad)}px`;
    dom.dialScroll.style.paddingRight = `${Math.max(0, pad)}px`;
}

function scrollToRegion(idx, animate = true) {
    const options = dom.dialScroll.querySelectorAll('.region-option');
    const opt = options[idx];
    if (!opt) return;
    
    const center = opt.offsetLeft + opt.offsetWidth / 2;
    const scroll = center - dom.dialScroll.clientWidth / 2;
    dom.dialScroll.scrollTo({ left: Math.max(0, scroll), behavior: animate ? 'smooth' : 'instant' });
    
    options.forEach((o, i) => o.classList.toggle('active', i === idx));
}

function selectRegion(idx, fetch = true) {
    if (idx < 0 || idx >= REGIONS.length) return;
    
    const prevRegion = REGIONS[state.regionIndex].id;
    const changed = idx !== state.regionIndex;
    state.regionIndex = idx;
    scrollToRegion(idx);
    savePrefs();
    
    if (changed && fetch) {
        track('region_change', { from: regionName(prevRegion), to: regionName(REGIONS[idx].id) });
        state.recordings = [];
        state.playHistory = [];
        state.historyIndex = -1;
        
        showStatus(`Tuning: ${REGIONS[idx].label}...`);
        fetchRecordings(REGIONS[idx].id).then(() => {
            hideStatus();
            if (state.isPlaying) playNext();
        });
    }
}

// Debounced region selection for rapid clicks
function queueRegionSelect(idx) {
    clearTimeout(regionSelectTimeout);
    regionSelectTimeout = setTimeout(() => selectRegion(idx), 120);
}

// ============================================================================
// EVENT BINDING
// ============================================================================

function bindEvents() {
    // Playback
    dom.playBtn.addEventListener('click', e => { e.stopPropagation(); togglePlay(); });
    dom.prevBtn.addEventListener('click', () => { track('track_skip', { dir: 'prev', region: regionName() }); playPrevious(); });
    dom.nextBtn.addEventListener('click', () => { track('track_skip', { dir: 'next', region: regionName() }); playNext(); });
    dom.audio.addEventListener('playing', startListeningClock);
    dom.audio.addEventListener('pause', pauseListeningClock);
    dom.audio.addEventListener('ended', () => {
        analytics.tracksCompleted++;
        pauseListeningClock();
        playNext();
    });
    dom.audio.addEventListener('error', () => {
        pauseListeningClock();
        track('playback_error', { type: 'audio', region: regionName() });
        showStatus('Signal lost...', true);
        playNext();
    });
    window.addEventListener('pagehide', sendListenSummary);
    
    // Keyboard
    document.addEventListener('keydown', e => {
        if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); togglePlay(); }
        if (e.code === 'ArrowRight') { track('track_skip', { dir: 'next', region: regionName() }); playNext(); }
        if (e.code === 'ArrowLeft') { track('track_skip', { dir: 'prev', region: regionName() }); playPrevious(); }
    });
    
    // Start overlay
    dom.startOverlay?.addEventListener('click', () => {
        dom.startOverlay.classList.add('hidden');
        state.userInteracted = true;
        if (!state.isPlaying) {
            state.recordings.length ? playNext() : showStatus('Tuning in...');
        }
    });
    
    // Region dial arrows
    dom.dialLeft.addEventListener('click', () => {
        if (state.regionIndex > 0) queueRegionSelect(state.regionIndex - 1);
    });
    dom.dialRight.addEventListener('click', () => {
        if (state.regionIndex < REGIONS.length - 1) queueRegionSelect(state.regionIndex + 1);
    });
    
    // Region option clicks
    dom.dialScroll.querySelectorAll('.region-option').forEach((opt, i) => {
        opt.addEventListener('click', () => queueRegionSelect(i));
    });
    
    // Dial drag
    let dragging = false, startX = 0, scrollStart = 0;
    dom.dialScroll.addEventListener('mousedown', e => {
        dragging = true;
        startX = e.clientX;
        scrollStart = dom.dialScroll.scrollLeft;
        e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
        if (dragging) dom.dialScroll.scrollLeft = scrollStart + (startX - e.clientX);
    });
    document.addEventListener('mouseup', () => {
        if (dragging) {
            dragging = false;
            // Snap to nearest
            const options = dom.dialScroll.querySelectorAll('.region-option');
            const target = dom.dialScroll.scrollLeft + dom.dialScroll.clientWidth / 2;
            let closest = 0, minDist = Infinity;
            options.forEach((opt, i) => {
                const dist = Math.abs(target - (opt.offsetLeft + opt.offsetWidth / 2));
                if (dist < minDist) { minDist = dist; closest = i; }
            });
            if (closest !== state.regionIndex) selectRegion(closest);
        }
    });
    
    // Dial scroll wheel
    dom.dialScroll.addEventListener('wheel', e => {
        e.preventDefault();
        const dir = e.deltaY > 0 ? 1 : -1;
        const next = Math.max(0, Math.min(REGIONS.length - 1, state.regionIndex + dir));
        if (next !== state.regionIndex) selectRegion(next);
    });
    
    // Volume knob drag
    let volDragging = false, lastY = 0;
    dom.volumeKnob.addEventListener('mousedown', e => {
        volDragging = true;
        lastY = e.clientY;
        e.preventDefault();
    });
    document.addEventListener('mousemove', e => {
        if (volDragging) {
            setVolume(state.volume + (lastY - e.clientY) * 0.01);
            lastY = e.clientY;
        }
    });
    document.addEventListener('mouseup', () => volDragging = false);
    
    // Volume scroll
    dom.volumeKnob.parentElement.addEventListener('wheel', e => {
        e.preventDefault();
        setVolume(state.volume + (e.deltaY > 0 ? -0.05 : 0.05));
    });
    
    // Window resize
    window.addEventListener('resize', () => {
        setupDialPadding();
        scrollToRegion(state.regionIndex, false);
    });
    
    // Autoplay unlock
    ['click', 'keydown', 'touchstart'].forEach(evt => {
        document.addEventListener(evt, () => {
            state.userInteracted = true;
            if (state.pendingAutoPlay && !state.isPlaying) {
                state.pendingAutoPlay = false;
                playNext();
            }
        }, { once: true });
    });
}

// ============================================================================
// INIT
// ============================================================================

document.addEventListener('DOMContentLoaded', () => {
    initUsageHistory();
    loadPrefs();
    dom.audio.volume = state.volume;
    updateVolumeKnob();
    
    bindEvents();
    
    setTimeout(() => {
        setupDialPadding();
        scrollToRegion(state.regionIndex, false);
    }, 50);
    
    fetchRecordings(getRegion()).then(ok => {
        if (ok) {
            state.pendingAutoPlay = true;
            if (state.userInteracted) playNext();
        }
    });
});
