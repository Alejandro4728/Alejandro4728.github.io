const GameState = {
  TITLE: "TITLE",
  MENU: "MENU",
  LOADING: "LOADING",
  PLAYING: "PLAYING",
  PAUSED: "PAUSED",
  RESULTS: "RESULTS",
  ERROR: "ERROR"
};

const DIFFICULTIES = ["Easy", "Normal", "Hard"];

const LANE_COUNT = 4;
const TRAVEL_TIME = 2.0;
const GLOBAL_OFFSET_SEC = 0;
const PERFECT_MS = 50;
const GREAT_MS = 100;
const MAX_INPUT_AGE_MS = 150;
const ENABLE_METRONOME = false;
const ENABLE_SPAWN_SOUNDS = true;

const BASE_POINTS = {
  perfect: 100,
  great: 70,
  miss: 0
};

const KEY_TO_LANE = {
  a: 0,
  ArrowLeft: 0,
  s: 1,
  ArrowDown: 1,
  d: 2,
  ArrowUp: 2,
  f: 3,
  ArrowRight: 3
};

const LANE_LABELS = ["A", "S", "D", "F"];

const palette = {
  bgTop: [16, 23, 39],
  bgBottom: [7, 10, 17],
  lane: [26, 35, 58],
  laneDivider: [69, 84, 121],
  note: [72, 233, 255],
  hitLine: [255, 128, 66],
  text: [238, 244, 255],
  dimText: [160, 173, 209],
  warn: [255, 151, 92],
  good: [118, 245, 255],
  ok: [164, 255, 148],
  bad: [255, 122, 122]
};

let gameState = GameState.TITLE;
let layout;

let songManifest = [];
let selectedSongIndex = 0;
let selectedDifficultyIndex = 1;

let activeSongDef = null;
let activeChartPath = "";
let activeChart = [];
let activeAudio = null;
let loadToken = 0;

let inputBuffer = [];
let feedback = "";
let feedbackLane = null;
let feedbackUntil = 0;
let missFlashUntil = 0;
let laneFeedback = [];
let laneOscillators = [];

let webAudioContext = null;
let webAudioNodes = [];
let toneSynths = {};
let errorMessage = "";
let loadingMessage = "";

let runtime = makeFreshRuntime();
let resultsDeterminism = null;

function setup() {
  const canvas = createCanvas(1120, 700);
  if (typeof canvas.parent === "function") {
    const appNode = typeof document !== "undefined" ? document.getElementById("app") : null;
    if (appNode) {
      canvas.parent("app");
    }
  }
  textFont("Bebas Neue");
}

function draw() {
  updateLayout();
  drawBackground();

  if (gameState === GameState.TITLE) {
    drawTitle();
    return;
  }

  if (gameState === GameState.MENU) {
    drawMenu();
    return;
  }

  if (gameState === GameState.LOADING) {
    drawLoading();
    return;
  }

  if (gameState === GameState.PLAYING) {
    updatePlaying();
    drawPlaying();
    return;
  }

  if (gameState === GameState.PAUSED) {
    drawPlaying();
    drawPausedOverlay();
    return;
  }

  if (gameState === GameState.RESULTS) {
    drawResults();
    return;
  }

  if (gameState === GameState.ERROR) {
    drawError();
  }
}

function keyPressed() {
  if (gameState === GameState.TITLE) {
    goToMenu();
    return false;
  }

  if (gameState === GameState.MENU) {
    handleMenuInput();
    return false;
  }

  if (gameState === GameState.LOADING) {
    if (key === "m" || key === "M" || keyCode === ESCAPE) {
      goToMenu();
    }
    return false;
  }

  if (gameState === GameState.ERROR) {
    if (key === "m" || key === "M" || keyCode === ENTER) {
      goToMenu();
    }
    return false;
  }

  if (gameState === GameState.RESULTS) {
    if (key === "r" || key === "R" || keyCode === ENTER) {
      startLoadingSelection();
    } else if (key === "m" || key === "M") {
      goToMenu();
    }
    return false;
  }

  if (gameState === GameState.PAUSED) {
    if (keyCode === ESCAPE || key === "p" || key === "P") {
      resumePlay();
    } else if (key === "r" || key === "R") {
      startLoadingSelection();
    } else if (key === "m" || key === "M") {
      stopActiveAudio();
      goToMenu();
    }
    return false;
  }

  if (gameState !== GameState.PLAYING) {
    return false;
  }

  if (keyCode === ESCAPE || key === "p" || key === "P") {
    pausePlay();
    return false;
  }

  const lane = keyToLane(key, keyCode);
  if (lane === null) {
    return false;
  }

  const gameplayTime = getGameplayTime();
  inputBuffer.push({ lane, time: gameplayTime });
  // Immediate visual press feedback while we evaluate hit/miss
  laneFeedback[lane] = laneFeedback[lane] || { state: "idle", until: 0 };
  laneFeedback[lane].state = "press";
  laneFeedback[lane].until = millis() + 180;
  processInputsAndMisses(gameplayTime);
  return false;
}

function handleMenuInput() {
  if (!songManifest.length) {
    if (key === "r" || key === "R" || keyCode === ENTER) {
      startLoadingSelection();
    }
    return;
  }

  if (keyCode === UP_ARROW) {
    selectedSongIndex = (selectedSongIndex - 1 + songManifest.length) % songManifest.length;
    return;
  }
  if (keyCode === DOWN_ARROW) {
    selectedSongIndex = (selectedSongIndex + 1) % songManifest.length;
    return;
  }
  if (keyCode === LEFT_ARROW) {
    selectedDifficultyIndex = (selectedDifficultyIndex - 1 + DIFFICULTIES.length) % DIFFICULTIES.length;
    return;
  }
  if (keyCode === RIGHT_ARROW) {
    selectedDifficultyIndex = (selectedDifficultyIndex + 1) % DIFFICULTIES.length;
    return;
  }
  if (keyCode === ENTER || key === " ") {
    startLoadingSelection();
  }
}

async function ensureAudioUnlocked() {
  if (typeof userStartAudio !== "function" || typeof getAudioContext !== "function") {
    return false;
  }

  if (getAudioContext().state === "running") {
    return true;
  }

  await userStartAudio();
  return getAudioContext().state === "running";
}

function goToMenu() {
  if (!songManifest.length) {
    startLoadingSelection(true);
    return;
  }
  gameState = GameState.MENU;
}

function startLoadingSelection(isBootstrap = false) {
  const token = ++loadToken;
  gameState = GameState.LOADING;
  loadingMessage = "Loading manifest...";
  errorMessage = "";
  stopActiveAudio();

  loadSelection(token, isBootstrap)
    .then(() => {
      if (token !== loadToken) {
        return;
      }
      startRunFromLoadedAssets();
    })
    .catch((err) => {
      if (token !== loadToken) {
        return;
      }
      errorMessage = err instanceof Error ? err.message : String(err);
      gameState = GameState.ERROR;
    });
}

async function loadSelection(token, isBootstrap) {
  const audioReady = await ensureAudioUnlocked();
  if (!audioReady) {
    console.warn("Audio context unavailable/locked; gameplay will continue with silent fallback audio if needed.");
  }

  if (!songManifest.length || isBootstrap) {
    loadingMessage = "Loading song manifest...";
    try {
      songManifest = await fetchJsonWithFallback(
        [
          "./assets/songs.json",
          "assets/songs.json",
          "./songs.json",
          "songs.json",
          "./web-editor-package/songs.json",
          "web-editor-package/songs.json",
          "./BUILD/web-editor-package/songs.json",
          "BUILD/web-editor-package/songs.json"
        ],
        "Failed to load songs manifest"
      );
    } catch (err) {
      console.warn("Songs manifest unavailable; using fallback manifest.", err);
      songManifest = buildFallbackManifest();
    }
    if (!Array.isArray(songManifest) || !songManifest.length) {
      songManifest = buildFallbackManifest();
    }
    selectedSongIndex = constrain(selectedSongIndex, 0, songManifest.length - 1);
  }

  if (token !== loadToken) {
    return;
  }

  activeSongDef = songManifest[selectedSongIndex];
  const difficulty = DIFFICULTIES[selectedDifficultyIndex];
  const charts = activeSongDef && activeSongDef.charts ? activeSongDef.charts : null;
  activeChartPath = charts ? charts[difficulty] : null;
  if (!activeChartPath) {
    console.warn(`No chart path for difficulty ${difficulty}; using generated fallback chart.`);
    activeChartPath = "generated:fallback";
  }

  loadingMessage = `Loading chart (${difficulty})...`;

  const difficultyEntries = Object.entries(charts || {});
  const selectedEntry = [difficulty, activeChartPath];
  const remainingEntries = difficultyEntries.filter(([name, path]) => name !== difficulty && path);
  const chartCandidatesByDifficulty = [selectedEntry, ...remainingEntries];

  let loadedChart = null;
  let loadedDifficulty = difficulty;
  let loadedChartPath = activeChartPath;
  let chartLoadError = null;

  for (const [difficultyName, difficultyPath] of chartCandidatesByDifficulty) {
    if (isGeneratedPath(difficultyPath)) {
      loadedChart = buildFallbackChart();
      loadedDifficulty = difficulty;
      loadedChartPath = "generated:fallback";
      break;
    }

    try {
      const candidateJson = await fetchJsonWithFallback(pathCandidates(difficultyPath), "Failed to load chart file");
      const validation = validateChart(candidateJson);
      if (!validation.ok) {
        throw new Error(`Chart validation failed: ${validation.error}`);
      }

      console.log(`✓ Chart loaded: ${difficultyName} from ${difficultyPath}`);
      loadedChart = candidateJson;
      loadedDifficulty = difficultyName;
      loadedChartPath = difficultyPath;
      break;
    } catch (err) {
      console.warn(`✗ Chart load failed for ${difficultyName}: ${err.message}`);
      chartLoadError = err;
    }
  }

  if (!loadedChart) {
    console.warn("⚠ All charts failed to load; using generated fallback chart.");
    loadedChart = buildFallbackChart();
    loadedDifficulty = difficulty;
    loadedChartPath = "generated:fallback";
  }

  activeChart = loadedChart;
  activeChartPath = loadedChartPath;
  const resolvedDifficultyIndex = DIFFICULTIES.indexOf(loadedDifficulty);
  if (resolvedDifficultyIndex >= 0) {
    selectedDifficultyIndex = resolvedDifficultyIndex;
  }

  if (token !== loadToken) {
    return;
  }

  loadingMessage = "Loading audio...";
  try {
    activeAudio = await loadSoundFile(pathCandidates(activeSongDef.audioPath));
    console.log("Audio loaded.");
  } catch (err) {
    console.warn("Audio load failed; using silent fallback.");
    activeAudio = createFallbackAudioTrack();
  }
}

function startRunFromLoadedAssets() {
  const notes = activeChart.map((n) => ({
    time: n.time,
    lane: n.lane,
    playedSpawnSound: false,
    playedMetronomeSound: false,
    resolved: false,
    result: null
  }));

  runtime = makeFreshRuntime();
  runtime.notes = notes;
  runtime.bpm = activeSongDef.bpm || 0;
  runtime.songTitle = activeSongDef.title || activeSongDef.id || "Unknown Song";
  runtime.songArtist = activeSongDef.artist || "Unknown";

  inputBuffer = [];
  feedback = "";
  feedbackLane = null;
  feedbackUntil = 0;
  missFlashUntil = 0;
  resultsDeterminism = null;

  if (!activeAudio) {
    console.warn("Audio asset failed to load; using silent fallback track.");
    activeAudio = createFallbackAudioTrack();
  }

  initLaneAudio();
  if (ENABLE_METRONOME) {
    initMetronome();
  } else {
    runtime.metronome = {
      enabled: false,
      intervalSec: 0,
      nextBeatTime: 0,
      beatIndex: 0,
      toleranceSec: 0.05,
      sample: null
    };
  }

  activeAudio.stop();
  activeAudio.play();
  gameState = GameState.PLAYING;
}

function pausePlay() {
  if (activeAudio && activeAudio.isPlaying()) {
    activeAudio.pause();
  }
  gameState = GameState.PAUSED;
}

function resumePlay() {
  if (activeAudio && !activeAudio.isPlaying()) {
    activeAudio.play();
  }
  gameState = GameState.PLAYING;
}

function stopActiveAudio() {
  if (activeAudio) {
    activeAudio.stop();
  }
}

function getGameplayTime() {
  if (!activeAudio) {
    return 0;
  }
  return activeAudio.currentTime() + GLOBAL_OFFSET_SEC;
}

function updatePlaying() {
  const gameplayTime = getGameplayTime();
  if (ENABLE_METRONOME) {
    updateMetronome(gameplayTime);
  }
  processInputsAndMisses(gameplayTime);

  const unresolved = runtime.notes.some((note) => !note.resolved);
  const songDone = activeAudio && !activeAudio.isPlaying() && activeAudio.currentTime() >= max(0, activeAudio.duration() - 0.02);
  if (songDone && !unresolved) {
    resultsDeterminism = runDeterminismSelfCheck(runtime.notes);
    gameState = GameState.RESULTS;
  }
}

function processInputsAndMisses(gameplayTime) {
  purgeStaleInputs(gameplayTime);

  for (let i = 0; i < inputBuffer.length; i++) {
    const input = inputBuffer[i];
    const candidate = findBestCandidate(input.lane, input.time);
    if (candidate && candidate.deltaMs <= GREAT_MS) {
      resolveHit(candidate.note, candidate.deltaMs);
    }
    inputBuffer.splice(i, 1);
    i -= 1;
  }

  for (const note of runtime.notes) {
    if (note.resolved) {
      continue;
    }
    if ((gameplayTime - note.time) * 1000 > GREAT_MS) {
      resolveMiss(note);
    }
  }
}

function purgeStaleInputs(gameplayTime) {
  inputBuffer = inputBuffer.filter((entry) => (gameplayTime - entry.time) * 1000 <= MAX_INPUT_AGE_MS);
}

function findBestCandidate(lane, inputTime) {
  let best = null;
  let bestDelta = Infinity;
  for (const note of runtime.notes) {
    if (note.resolved || note.lane !== lane) {
      continue;
    }
    const deltaMs = Math.abs(inputTime - note.time) * 1000;
    if (deltaMs < bestDelta) {
      bestDelta = deltaMs;
      best = note;
    }
  }
  return best ? { note: best, deltaMs: bestDelta } : null;
}

function resolveHit(note, deltaMs) {
  note.resolved = true;
  const judgment = deltaMs <= PERFECT_MS ? "perfect" : "great";
  note.result = judgment;

  const awarded = scoreForJudgment(judgment);
  runtime.actualScore += awarded;
  runtime.maxScore += 100;
  runtime.score += awarded;
  runtime.combo += 1;
  runtime.maxCombo = max(runtime.maxCombo, runtime.combo);
  runtime.stats[judgment] += 1;

  feedback = "HIT";
  feedbackLane = note.lane;
  feedbackUntil = millis() + 260;
  // Visual + audio feedback per lane
  laneFeedback[note.lane] = laneFeedback[note.lane] || { state: "idle", until: 0 };
  laneFeedback[note.lane].state = "hit";
  laneFeedback[note.lane].until = millis() + 300;
  playLaneTone(note.lane, { kind: "hit", judgment });
}

function resolveMiss(note) {
  note.resolved = true;
  note.result = "miss";
  runtime.maxScore += 100;
  runtime.combo = 0;
  runtime.stats.miss += 1;

  feedback = "MISS";
  feedbackLane = note.lane;
  feedbackUntil = millis() + 260;
  missFlashUntil = millis() + 130;
  laneFeedback[note.lane] = laneFeedback[note.lane] || { state: "idle", until: 0 };
  laneFeedback[note.lane].state = "miss";
  laneFeedback[note.lane].until = millis() + 320;
  playLaneTone(note.lane, { kind: "miss" });
}

function scoreForJudgment(judgment) {
  const base = BASE_POINTS[judgment];
  const multiplier = min(4.0, 1 + runtime.combo * 0.05);
  return Math.round(base * multiplier);
}

function drawPlaying() {
  const gameplayTime = getGameplayTime();
  const laneW = layout.trackWidth / LANE_COUNT;

  drawTrack(laneW);

  for (const note of runtime.notes) {
    if (note.resolved) {
      continue;
    }
    const timeUntilHit = note.time - gameplayTime;
    if (timeUntilHit > TRAVEL_TIME || timeUntilHit < -0.16) {
      continue;
    }
    // Play a short spawn sound once when the note enters the visible travel window
    if (ENABLE_SPAWN_SOUNDS && !note.playedSpawnSound && timeUntilHit <= TRAVEL_TIME) {
      note.playedSpawnSound = true;
      playLaneTone(note.lane, { kind: "spawn" });
    }
    const t = 1 - timeUntilHit / TRAVEL_TIME;
    const y = lerp(layout.spawnY, layout.hitLineY, t);
    const x = layout.trackLeft + laneW * note.lane + laneW * 0.5;

    noStroke();
    fill(...palette.note);
    rectMode(CENTER);
    rect(x, y, laneW * 0.62, 18, 6);
  }

  drawHud(gameplayTime);
}

function drawTrack(laneW) {
  rectMode(CORNER);
  noStroke();
  fill(...palette.lane);
  rect(layout.trackLeft, layout.trackTop, layout.trackWidth, layout.trackHeight, 12);

  stroke(...palette.laneDivider);
  strokeWeight(2);
  for (let i = 1; i < LANE_COUNT; i++) {
    const x = layout.trackLeft + laneW * i;
    line(x, layout.trackTop, x, layout.trackBottom);
  }

  stroke(...palette.hitLine);
  strokeWeight(4);
  line(layout.trackLeft, layout.hitLineY, layout.trackRight, layout.hitLineY);

  for (let i = 0; i < LANE_COUNT; i++) {
    const x = layout.trackLeft + laneW * i + laneW * 0.5;
    const labelY = layout.hitLineY + 28;
    rectMode(CENTER);
    noStroke();
    // Key area background changes color based on recent input feedback
    const fb = laneFeedback[i] || { state: "idle", until: 0 };
    if (millis() < fb.until) {
      if (fb.state === "hit") {
        fill(...palette.good);
      } else if (fb.state === "miss") {
        fill(...palette.bad);
      } else if (fb.state === "press") {
        fill(...palette.warn);
      } else {
        fill(11, 15, 24, 230);
      }
    } else {
      fill(11, 15, 24, 230);
    }
    rect(x, labelY, laneW * 0.48, 30, 8);
    stroke(...palette.laneDivider);
    strokeWeight(1);
    noFill();
    rect(x, labelY, laneW * 0.48, 30, 8);
    noStroke();
    fill(...palette.text);
    textAlign(CENTER, CENTER);
    textSize(16);
    textStyle(BOLD);
    text(LANE_LABELS[i], x, labelY + 1);
    textStyle(NORMAL);
  }

  if (millis() < missFlashUntil) {
    rectMode(CORNER);
    noStroke();
    fill(255, 60, 60, 70);
    rect(layout.trackLeft, layout.trackTop, layout.trackWidth, layout.trackHeight, 12);
  }
}

function drawBeatGuide(gameplayTime) {
  // Beat guide pulse disabled - was causing visual distraction
  // in upper left quarter of screen
  return;
}

function drawHud(gameplayTime) {
  const acc = runtime.maxScore === 0 ? 0 : (runtime.actualScore / runtime.maxScore) * 100;
  fill(...palette.text);
  noStroke();
  textAlign(LEFT, TOP);
  textSize(24);
  text(`Score: ${runtime.score}`, 34, 22);
  textSize(22);
  text(`Combo: ${runtime.combo}`, 34, 58);
  textSize(18);
  text(`Accuracy: ${acc.toFixed(2)}%`, 34, 92);

  textAlign(RIGHT, TOP);
  textSize(20);
  text(`${runtime.songTitle}`, width - 34, 22);
  textSize(16);
  text(`${runtime.songArtist}  |  Pattern Run`, width - 34, 52);

  if (millis() < feedbackUntil) {
    const feedbackColor = feedback === "MISS" ? palette.bad : palette.good;
    const feedbackLabel = feedback === "MISS" ? "MISS" : "HIT";
    const chipW = 112;
    const chipH = 32;
    const chipX = width - 34 - chipW;
    const chipY = 72;

    rectMode(CORNER);
    noStroke();
    fill(feedbackColor[0], feedbackColor[1], feedbackColor[2], 38);
    rect(chipX, chipY, chipW, chipH, 10);
    stroke(feedbackColor[0], feedbackColor[1], feedbackColor[2], 145);
    strokeWeight(1.5);
    noFill();
    rect(chipX, chipY, chipW, chipH, 10);
    noStroke();
    fill(...feedbackColor);
    textAlign(RIGHT, CENTER);
    textSize(15);
    textStyle(BOLD);
    text(feedbackLabel, width - 44, chipY + chipH * 0.5 + 1);
  }

  fill(...palette.dimText);
  textAlign(CENTER, TOP);
  textSize(15);
  text(
    `Flow ${gameplayTime.toFixed(2)}s  |  Perfect ${runtime.stats.perfect}  Great ${runtime.stats.great}  Miss ${runtime.stats.miss}`,
    width * 0.5,
    height - 30
  );
}

function drawTitle() {
  const panelW = min(width * 0.82, 900);
  const panelH = min(height * 0.58, 460);
  const panelX = width * 0.5 - panelW * 0.5;
  const panelY = height * 0.5 - panelH * 0.5;

  noStroke();
  fill(8, 12, 20, 246);
  rectMode(CORNER);
  rect(panelX, panelY, panelW, panelH, 22);

  const accentPhase = (millis() * 0.0015) % TWO_PI;
  const accentPulse = 0.4 + 0.6 * sin(accentPhase);
  noStroke();
  fill(72, 233, 255, 16);
  rect(panelX + 18, panelY + 18, panelW * 0.36, panelH - 36, 18);
  fill(255, 149, 81, 14);
  rect(panelX + panelW * 0.62, panelY + 18, panelW * 0.2, panelH - 36, 18);

  strokeWeight(2);
  stroke(134, 224, 255, 110 * accentPulse);
  const cornerSize = 24;
  line(panelX + 20, panelY + 12, panelX + 20 + cornerSize, panelY + 12);
  line(panelX + 12, panelY + 20, panelX + 12, panelY + 20 + cornerSize);
  line(panelX + panelW - 20, panelY + 12, panelX + panelW - 20 - cornerSize, panelY + 12);
  line(panelX + panelW - 12, panelY + 20, panelX + panelW - 12, panelY + 20 + cornerSize);
  line(panelX + 20, panelY + panelH - 12, panelX + 20 + cornerSize, panelY + panelH - 12);
  line(panelX + 12, panelY + panelH - 20, panelX + 12, panelY + panelH - 20 - cornerSize);
  line(panelX + panelW - 20, panelY + panelH - 12, panelX + panelW - 20 - cornerSize, panelY + panelH - 12);
  line(panelX + panelW - 12, panelY + panelH - 20, panelX + panelW - 12, panelY + panelH - 20 - cornerSize);

  textAlign(CENTER, CENTER);
  fill(134, 224, 255, 180);
  textSize(15);
  textStyle(BOLD);
  text("PATTERN SESSION", width * 0.5, panelY + 44);

  const titleX = width * 0.5;
  const titleY = panelY + 150;

  fill(0, 0, 0, 110);
  textSize(88);
  textStyle(BOLD);
  text("RHYTHM GAME", titleX + 4, titleY + 5);

  fill(...palette.text);
  textSize(88);
  textStyle(BOLD);
  text("RHYTHM GAME", titleX, titleY);

  noFill();
  stroke(72, 233, 255, 60);
  strokeWeight(1);
  textSize(88);
  text("RHYTHM GAME", titleX, titleY);

  textStyle(NORMAL);
  textSize(18);
  fill(255, 255, 255, 220);
  text("Press any key to start", width * 0.5, panelY + 238);

  textSize(14);
  fill(...palette.dimText);
  text("A designed flow of hits, misses, and movement", width * 0.5, panelY + 276);

  textSize(16);
  fill(134, 224, 255, 220);
  textStyle(BOLD);
  text("A  S  D  F   or   Arrow Keys", width * 0.5, panelY + 310);
  textStyle(NORMAL);
}

function drawMenu() {
  fill(...palette.text);
  textAlign(CENTER, CENTER);
  textSize(52);
  text("TRACK SELECT", width * 0.5, 92);

  textSize(19);
  fill(...palette.dimText);
  text("Up/Down: Song   Left/Right: Difficulty   Enter: Start Run", width * 0.5, 132);

  const startY = 230;
  const rowGap = 52;
  for (let i = 0; i < songManifest.length; i++) {
    const song = songManifest[i];
    const selected = i === selectedSongIndex;
    textAlign(LEFT, CENTER);
    textSize(24);
    fill(...(selected ? palette.good : palette.dimText));
    const prefix = selected ? ">" : " ";
    text(`${prefix} ${song.title} - ${song.artist}`, 180, startY + i * rowGap);
  }

  fill(...palette.text);
  textAlign(CENTER, CENTER);
  textSize(26);
  text(`Difficulty: ${DIFFICULTIES[selectedDifficultyIndex]}`, width * 0.5, height - 150);

  textSize(18);
  fill(...palette.dimText);
  text("Controls: A S D F or Arrow Keys | Esc: Pause", width * 0.5, height - 112);
}

function drawLoading() {
  fill(...palette.text);
  textAlign(CENTER, CENTER);
  textSize(44);
  text("LOADING", width * 0.5, height * 0.43);
  textSize(22);
  fill(...palette.dimText);
  text(loadingMessage || "Preparing assets...", width * 0.5, height * 0.52);
  textSize(16);
  text("Press M or Esc to return to menu", width * 0.5, height * 0.58);
}

function drawPausedOverlay() {
  fill(8, 11, 18, 190);
  noStroke();
  rect(0, 0, width, height);

  fill(...palette.text);
  textAlign(CENTER, CENTER);
  textSize(50);
  text("PAUSED", width * 0.5, height * 0.40);

  textSize(20);
  fill(...palette.dimText);
  text("Esc/P: Resume   R: Restart   M: Menu", width * 0.5, height * 0.50);
}

function drawResults() {
  const acc = runtime.maxScore === 0 ? 0 : (runtime.actualScore / runtime.maxScore) * 100;
  fill(...palette.text);
  textAlign(CENTER, CENTER);
  textSize(48);
  text("RESULTS", width * 0.5, 96);

  textSize(20);
  fill(...palette.dimText);
  text(`${runtime.songTitle} - ${runtime.songArtist}`, width * 0.5, 136);

  fill(...palette.text);
  textSize(28);
  text(`Score: ${runtime.score}`, width * 0.5, 220);
  text(`Accuracy: ${acc.toFixed(2)}%`, width * 0.5, 270);
  text(`Max Combo: ${runtime.maxCombo}`, width * 0.5, 320);

  textSize(24);
  text(`Perfect ${runtime.stats.perfect}`, width * 0.5 - 180, 400);
  text(`Great ${runtime.stats.great}`, width * 0.5, 400);
  text(`Miss ${runtime.stats.miss}`, width * 0.5 + 180, 400);

  textSize(16);
  fill(...palette.dimText);
  if (resultsDeterminism) {
    text(`Replay Check 60fps vs 30fps: ${resultsDeterminism.pass ? "PASS" : "MISMATCH"}`, width * 0.5, 470);
  }
  text("Press R/Enter to replay, or M for menu", width * 0.5, 510);
}

function drawError() {
  fill(...palette.bad);
  textAlign(CENTER, CENTER);
  textSize(44);
  text("ERROR", width * 0.5, height * 0.36);

  fill(...palette.text);
  textSize(18);
  text(errorMessage || "Unknown load error.", width * 0.5, height * 0.48, width * 0.75, height * 0.28);

  fill(...palette.dimText);
  textSize(18);
  text("Press M or Enter to return to menu", width * 0.5, height * 0.62);
}

function updateLayout() {
  const marginX = 140;
  const marginY = 100;
  const trackWidth = width - marginX * 2;
  const trackHeight = height - marginY * 2;
  const trackTop = marginY;

  layout = {
    trackLeft: marginX,
    trackTop,
    trackRight: marginX + trackWidth,
    trackBottom: trackTop + trackHeight,
    trackWidth,
    trackHeight,
    spawnY: trackTop + 40,
    hitLineY: trackTop + trackHeight - 90
  };
}

function drawBackground() {
  for (let y = 0; y < height; y++) {
    const t = map(y, 0, height, 0, 1);
    const r = lerp(palette.bgTop[0], palette.bgBottom[0], t);
    const g = lerp(palette.bgTop[1], palette.bgBottom[1], t);
    const b = lerp(palette.bgTop[2], palette.bgBottom[2], t);
    stroke(r, g, b);
    line(0, y, width, y);
  }
}

function keyToLane(rawKey, rawCode) {
  const normalizedKey = typeof rawKey === "string" ? rawKey.toLowerCase() : rawKey;
  if (KEY_TO_LANE[normalizedKey] !== undefined) {
    return KEY_TO_LANE[normalizedKey];
  }
  if (rawCode === LEFT_ARROW) {
    return 0;
  }
  if (rawCode === DOWN_ARROW) {
    return 1;
  }
  if (rawCode === UP_ARROW) {
    return 2;
  }
  if (rawCode === 68) {
    return 2;
  }
  if (rawCode === RIGHT_ARROW) {
    return 3;
  }
  if (rawCode === 70) {
    return 3;
  }
  return null;
}

function validateChart(chart) {
  if (!Array.isArray(chart)) {
    return { ok: false, error: "Chart root must be an array." };
  }

  let prevTime = -Infinity;
  for (let i = 0; i < chart.length; i++) {
    const note = chart[i];
    if (!note || typeof note !== "object" || Array.isArray(note)) {
      return { ok: false, error: `Note ${i} is not an object.` };
    }

    const time = note.time;
    const lane = note.lane;

    if (!Number.isFinite(time) || time < 0) {
      return { ok: false, error: `Note ${i} has invalid time.` };
    }
    if (!Number.isInteger(lane) || lane < 0 || lane >= LANE_COUNT) {
      return { ok: false, error: `Note ${i} has invalid lane.` };
    }
    if (time < prevTime) {
      return { ok: false, error: `Chart is not sorted at note ${i}.` };
    }
    prevTime = time;
  }

  return { ok: true };
}

function buildFallbackChart() {
  const notes = [];
  const startTime = 1.2;
  const beatSec = 60 / 128;
  const stepSec = beatSec;
  const totalNotes = 64;

  for (let i = 0; i < totalNotes; i++) {
    notes.push({
      time: Number((startTime + i * stepSec).toFixed(3)),
      lane: i % LANE_COUNT
    });
  }

  return notes;
}

function buildFallbackManifest() {
  return [
    {
      id: "fallback-track",
      title: "Fallback Track",
      artist: "Auto Generated",
      bpm: 128,
      audioPath: "generated:silent",
      charts: {
        Easy: "generated:fallback",
        Normal: "generated:fallback",
        Hard: "generated:fallback"
      }
    }
  ];
}

function isGeneratedPath(path) {
  return String(path || "")
    .trim()
    .startsWith("generated:");
}

function pathCandidates(path) {
  const raw = String(path || "").trim();
  if (!raw) {
    return [];
  }

  if (isGeneratedPath(raw)) {
    return [raw];
  }

  const normalized = raw.replace(/\\/g, "/");
  const clean = normalized.replace(/^\.\//, "").replace(/^\//, "");
  const noAssets = clean.replace(/^assets\//, "");
  const noWebEditor = clean.replace(/^web-editor-package\//, "");
  const noBuildWebEditor = clean.replace(/^BUILD\/web-editor-package\//, "");
  const leaf = clean.split("/").pop() || "";

  const candidates = [
    raw,
    normalized,
    `./${clean}`,
    clean,
    `../${clean}`,
    `./assets/${clean}`,
    `assets/${clean}`,
    `./${noAssets}`,
    noAssets,
    `../${noAssets}`,
    `./assets/${noAssets}`,
    `assets/${noAssets}`,
    `./web-editor-package/${clean}`,
    `web-editor-package/${clean}`,
    `./web-editor-package/${noAssets}`,
    `web-editor-package/${noAssets}`,
    `./${noWebEditor}`,
    noWebEditor,
    `./${noBuildWebEditor}`,
    noBuildWebEditor,
    `./BUILD/web-editor-package/${clean}`,
    `BUILD/web-editor-package/${clean}`,
    `./BUILD/web-editor-package/${noAssets}`,
    `BUILD/web-editor-package/${noAssets}`,
    `./charts/${leaf}`,
    `charts/${leaf}`,
    `../charts/${leaf}`,
    leaf,
    `./${leaf}`,
    `../${leaf}`,
    `assets/${leaf}`,
    `./assets/${leaf}`,
    `web-editor-package/${leaf}`,
    `./web-editor-package/${leaf}`
  ].filter(Boolean);

  return [...new Set(candidates)];
}

async function fetchJsonWithFallback(candidates, fallbackMessage) {
  let lastError = null;

  for (const candidate of candidates) {
    try {
      return await fetchJson(candidate, fallbackMessage);
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error(fallbackMessage);
}

function loadSoundFile(paths) {
  return new Promise((resolve, reject) => {
    if (typeof loadSound !== "function") {
      reject(new Error("p5.sound is not available. Audio cannot be loaded."));
      return;
    }

    const candidates = Array.isArray(paths) ? [...new Set(paths)] : pathCandidates(paths);
    let idx = 0;

    const tryNext = () => {
      if (idx >= candidates.length) {
        reject(new Error(`Audio load failed (${candidates.join(", ")}): all candidate paths failed.`));
        return;
      }

      const currentPath = candidates[idx++];
      loadSound(
        currentPath,
        (snd) => resolve(snd),
        () => tryNext()
      );
    };

    tryNext();
  });
}

function createFallbackAudioTrack() {
  const state = {
    playing: false,
    startMs: 0,
    pausedSec: 0,
    lengthSec: 36
  };

  return {
    play() {
      state.startMs = millis() - state.pausedSec * 1000;
      state.playing = true;
    },
    pause() {
      state.pausedSec = this.currentTime();
      state.playing = false;
    },
    stop() {
      state.playing = false;
      state.pausedSec = 0;
      state.startMs = 0;
    },
    isPlaying() {
      return state.playing;
    },
    currentTime() {
      if (!state.playing) {
        return state.pausedSec;
      }
      return Math.max(0, (millis() - state.startMs) / 1000);
    },
    duration() {
      return state.lengthSec;
    }
  };
}

// Initialize simple per-lane audio synths (uses p5.Oscillator if available)
function getWebAudioContext() {
  if (!webAudioContext && typeof window !== "undefined" && typeof window.AudioContext !== "undefined") {
    try {
      webAudioContext = new window.AudioContext();
    } catch (e) {
      return null;
    }
  }
  return webAudioContext;
}

function initLaneAudio() {
  laneFeedback = new Array(LANE_COUNT).fill(null).map(() => ({ state: "idle", until: 0 }));
  if (typeof Oscillator === "undefined" && typeof p5 !== "undefined" && typeof p5.Oscillator === "function") {
    // p5 provides Oscillator via p5.Oscillator; we'll use that below
  }
  if (laneOscillators.length) {
    return;
  }

  // Harmonic frequencies tied to A minor key for musical coherence
  // Lane 0: A3 (minor key root), Lane 1: C4 (minor third), Lane 2: E4 (perfect fifth), Lane 3: A4 (octave)
  const freqs = [220, 262, 330, 440];
  const noteNames = ["A3", "C4", "E4", "A4"];

  for (let i = 0; i < LANE_COUNT; i++) {
    try {
      const osc = typeof p5 !== "undefined" && typeof p5.Oscillator === "function" ? new p5.Oscillator() : null;
      if (osc) {
        osc.setType("sine");
        osc.freq(freqs[i]);
        osc.amp(0);
        osc.start();
      }
      laneOscillators[i] = { osc, freq: freqs[i] };
    } catch (err) {
      laneOscillators[i] = { osc: null, freq: freqs[i] };
    }
  }

  // Initialize Tone.js synths for cleaner, more professional audio
  if (typeof Tone !== "undefined" && Tone.Synth) {
    try {
      for (let i = 0; i < LANE_COUNT; i++) {
        const synth = new Tone.Synth({
          oscillator: { type: "triangle" },
          envelope: {
            attack: 0.005,
            decay: 0.1,
            sustain: 0,
            release: 0.1
          }
        }).toDestination();
        toneSynths[i] = synth;
      }
      console.log("✓ Tone.js synths initialized for enhanced audio");
    } catch (err) {
      console.warn("✗ Tone.js synth initialization failed:", err.message);
    }
  }

  // Initialize Web Audio nodes for each lane
  const ctx = getWebAudioContext();
  if (ctx) {
    webAudioNodes = freqs.map((freq) => ({
      freq,
      oscillators: [],
      gains: []
    }));
  }
}

// Metronome: initialize based on runtime bpm and current audio time
function initMetronome() {
  runtime.metronome = {
    enabled: false,
    intervalSec: 0,
    nextBeatTime: 0,
    beatIndex: 0,
    toleranceSec: 0.05
  };
  runtime.metronome.sample = null;

  const bpm = runtime.bpm || 0;
  if (bpm > 0 && activeAudio) {
    const interval = 60 / bpm;
    const now = activeAudio.currentTime();
    // align to the next quantized beat
    const nextBeat = Math.ceil(now / interval) * interval;
    runtime.metronome.enabled = true;
    runtime.metronome.intervalSec = interval;
    runtime.metronome.nextBeatTime = nextBeat;
    runtime.metronome.beatIndex = Math.round(nextBeat / interval);
  }

  // Try to load a metronome click sample from assets/metronome-click.wav (optional)
  try {
    const candidates = pathCandidates("assets/metronome-click.wav");
    loadSoundFile(candidates)
      .then((snd) => {
        if (runtime && runtime.metronome) {
          runtime.metronome.sample = snd;
        }
      })
      .catch(() => {
        // No sample available; continue using synth fallback
      });
  } catch (e) {
    // ignore if loading is not possible in this environment
  }
}

function updateMetronome(gameplayTime) {
  const m = runtime.metronome;
  if (!m || !m.enabled) return;

  // trigger all beats that have passed (in case of frame skip)
  while (gameplayTime + 1e-9 >= m.nextBeatTime) {
    const beatTime = m.nextBeatTime;
    triggerBeat(beatTime, m.beatIndex);
    m.beatIndex += 1;
    m.nextBeatTime += m.intervalSec;
  }
}

function triggerBeat(beatTime, beatIndex) {
  // play metronome click sample if available, otherwise fallback to synth click
  if (runtime && runtime.metronome && runtime.metronome.sample) {
    try {
      runtime.metronome.sample.play();
    } catch (e) {
      if (laneOscillators[0]) {
        playLaneTone(0, { kind: "metronome" });
      }
    }
  } else {
    if (laneOscillators[0]) {
      playLaneTone(0, { kind: "metronome" });
    }
  }

  // Play per-note metronome-linked sounds for any notes that fall on this beat
  const tol = runtime.metronome ? runtime.metronome.toleranceSec : 0.05;
  for (const note of runtime.notes) {
    if (note.playedMetronomeSound) continue;
    if (Math.abs(note.time - beatTime) <= tol) {
      note.playedMetronomeSound = true;
      playLaneTone(note.lane, { kind: "metronomeNote" });
    }
  }
}

function playToneSynth(lane, opts = {}) {
  if (!toneSynths[lane] || typeof Tone === "undefined") {
    return false;
  }

  const synth = toneSynths[lane];
  const kind = opts.kind || "hit";
  const freqs = [220, 262, 330, 440];
  const noteNames = ["A3", "C4", "E4", "A4"];
  const baseNote = noteNames[lane];

  let note = baseNote;
  let duration = "8n";
  let velocity = 0.7;

  if (kind === "spawn") {
    note = noteNames[(lane + 2) % 4]; // Higher octave for spawn
    duration = "16n";
    velocity = 0.4;
  } else if (kind === "metronome") {
    note = "C5"; // High click for metronome
    duration = "32n";
    velocity = 0.5;
  } else if (kind === "metronomeNote") {
    note = baseNote;
    duration = "16n";
    velocity = 0.6;
  } else if (kind === "miss") {
    note = noteNames[(lane + 2) % 4].replace(/\d/, "2"); // Lower octave
    duration = "8n";
    velocity = 0.8;
  } else if (kind === "hit") {
    if (opts.judgment === "perfect") {
      note = baseNote;
      duration = "8n";
      velocity = 0.95;
    } else {
      note = noteNames[(lane + 1) % 4];
      duration = "16n";
      velocity = 0.75;
    }
  }

  try {
    synth.triggerAttackRelease(note, duration);
    return true;
  } catch (err) {
    return false;
  }
}

function playWebAudioTone(lane, opts = {}) {
  const ctx = getWebAudioContext();
  if (!ctx || !webAudioNodes[lane]) return false;

  const node = webAudioNodes[lane];
  const kind = opts.kind || "hit";
  const baseFreq = node.freq;

  let freqMult = 1.0;
  let ampTarget = 0.08;
  let dur = 0.12;
  let attackTime = 0.005;
  let releaseTime = 0.12;

  if (kind === "spawn") {
    ampTarget = 0.03;
    dur = 0.08;
    releaseTime = 0.08;
  } else if (kind === "metronome") {
    ampTarget = 0.04;
    dur = 0.05;
    freqMult = 1.6;
    releaseTime = 0.04;
  } else if (kind === "metronomeNote") {
    ampTarget = 0.06;
    dur = 0.09;
    releaseTime = 0.08;
  } else if (kind === "miss") {
    ampTarget = 0.1;
    dur = 0.22;
    freqMult = 0.7;
    releaseTime = 0.16;
  } else if (kind === "hit") {
    if (opts.judgment === "perfect") {
      ampTarget = 0.18;
      dur = 0.18;
      freqMult = 1.08;
      attackTime = 0.002;
      releaseTime = 0.14;
    } else {
      ampTarget = 0.12;
      dur = 0.14;
      freqMult = 1.15;
      attackTime = 0.004;
      releaseTime = 0.12;
    }
  }

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(baseFreq * freqMult, now);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(ampTarget, now + attackTime);
    gain.gain.linearRampToValueAtTime(0, now + attackTime + dur + releaseTime);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + attackTime + dur + releaseTime + 0.01);

    return true;
  } catch (err) {
    return false;
  }
}

function playLaneTone(lane, opts = {}) {
  // Priority 1: Try Tone.js for professional, well-timed audio synthesis
  if (playToneSynth(lane, opts)) {
    return;
  }

  // Priority 2: Try Web Audio API for fallback synthesis
  if (playWebAudioTone(lane, opts)) {
    return;
  }

  // Priority 3: Fallback to p5.Oscillator
  const entry = laneOscillators[lane];
  if (!entry) return;
  const osc = entry.osc;
  const kind = opts.kind || "hit";
  if (!osc) return;

  let ampTarget = 0.35;
  let dur = 0.12;
  if (kind === "spawn") {
    ampTarget = 0.09;
    dur = 0.08;
  } else if (kind === "metronome") {
    ampTarget = 0.08;
    dur = 0.05;
    // quick high click
    osc.freq(entry.freq * 1.8);
  } else if (kind === "metronomeNote") {
    ampTarget = 0.18;
    dur = 0.09;
    osc.freq(entry.freq * 1.0);
  } else if (kind === "miss") {
    ampTarget = 0.28;
    dur = 0.22;
    osc.freq(entry.freq * 0.55);
  } else if (kind === "hit") {
    if (opts.judgment === "perfect") {
      ampTarget = 0.9;
      dur = 0.18;
      osc.freq(entry.freq * 1.05);
    } else {
      ampTarget = 0.6;
      dur = 0.14;
      osc.freq(entry.freq * 1.2);
    }
  }

  try {
    osc.amp(ampTarget, 0.005);
    setTimeout(() => {
      try {
        osc.amp(0, 0.12);
        // restore base freq after release
        setTimeout(() => {
          try {
            osc.freq(entry.freq);
          } catch (e) {}
        }, 160);
      } catch (e) {}
    }, Math.max(30, dur * 1000));
  } catch (err) {}
}

async function fetchJson(path, fallbackMessage) {
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`${fallbackMessage} (${res.status})`);
  }
  return res.json();
}

function makeFreshRuntime() {
  return {
    notes: [],
    bpm: 0,
    songTitle: "",
    songArtist: "",
    score: 0,
    combo: 0,
    maxCombo: 0,
    stats: {
      perfect: 0,
      great: 0,
      miss: 0
    },
    actualScore: 0,
    maxScore: 0
  };
}

function runDeterminismSelfCheck(notes) {
  const replayInputs = notes.map((n, idx) => ({
    lane: n.lane,
    time: n.time + (Math.sin(idx * 0.83) * 0.018)
  }));

  const at60 = simulateReplay(notes, replayInputs, 1 / 60);
  const at30 = simulateReplay(notes, replayInputs, 1 / 30);

  const pass =
    at60.perfect === at30.perfect &&
    at60.great === at30.great &&
    at60.miss === at30.miss;

  return {
    pass,
    at60,
    at30
  };
}

function simulateReplay(notes, replayInputs, dt) {
  const simNotes = notes.map((n) => ({
    time: n.time,
    lane: n.lane,
    resolved: false
  }));
  let inputIndex = 0;
  let t = 0;
  const lastSimNote = simNotes[simNotes.length - 1];
  const endTime = (lastSimNote ? lastSimNote.time : 0) + 1.0;
  const stats = { perfect: 0, great: 0, miss: 0 };

  while (t <= endTime) {
    const frameInputs = [];
    while (inputIndex < replayInputs.length && replayInputs[inputIndex].time <= t) {
      frameInputs.push(replayInputs[inputIndex]);
      inputIndex += 1;
    }

    for (const inp of frameInputs) {
      let best = null;
      let bestDelta = Infinity;
      for (const n of simNotes) {
        if (n.resolved || n.lane !== inp.lane) {
          continue;
        }
        const d = Math.abs(inp.time - n.time) * 1000;
        if (d < bestDelta) {
          bestDelta = d;
          best = n;
        }
      }
      if (best && bestDelta <= GREAT_MS) {
        best.resolved = true;
        if (bestDelta <= PERFECT_MS) {
          stats.perfect += 1;
        } else {
          stats.great += 1;
        }
      }
    }

    for (const n of simNotes) {
      if (!n.resolved && (t - n.time) * 1000 > GREAT_MS) {
        n.resolved = true;
        stats.miss += 1;
      }
    }

    t += dt;
  }

  return stats;
}