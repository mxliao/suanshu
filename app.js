const LEVELS = {
  easy: { min: 1, max: 5, label: "1–5" },
  medium: { min: 6, max: 9, label: "6–9" },
  hard: { min: 10, max: 12, label: "10–12" },
};

const MIN_SECONDS = 5;
const MAX_SECONDS = 600;
const DEFAULT_SECONDS = 30;
const STORAGE_KEY = "suanshu-progress-v2";
const LEGACY_STATS_KEY = "suanshu-stats-v1";

const emptyStats = () => ({ total: 0, correct: 0, streak: 0, bestStreak: 0 });

function isPlainFactor(token) {
  return /^\d+$/.test(token) || /^0\.\d$/.test(token);
}

function isOralDecimalProblem(problem) {
  if (!problem) return false;
  const body = problem.text.replace(" = ?", "");
  const [left, right] = body.split(` ${problem.op} `);
  if (!left || !right) return false;
  if (problem.op === "×") return isPlainFactor(left) && isPlainFactor(right);
  return isPlainFactor(right);
}

// Decimal division with extra zeros used to store some wrong answers.
function hasWrongAnswer(label, answer) {
  const match = label.match(/^([\d.]+) ([×÷]) ([\d.]+)(?: = \?)?$/);
  if (!match || typeof answer !== "number") return false;
  const left = Number(match[1]);
  const right = Number(match[3]);
  return Math.abs((match[2] === "×" ? left * right : left / right) - answer) > 1e-6;
}

function sanitizeProblem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const a = Number(raw.a);
  const b = Number(raw.b);
  const answer = Number(raw.answer);
  if (![a, b, answer].every(Number.isFinite)) return null;
  if (raw.kind === "convert") return sanitizeConvertProblem(raw);
  if (raw.kind === "simplify") {
    if (raw.op !== "=" || !Number.isInteger(raw.answerNum) || !(raw.answerDen > 0)) return null;
  } else if (!["×", "÷", "+", "−"].includes(raw.op)) {
    return null;
  }
  const problem = {
    a,
    b,
    op: raw.op,
    answer,
    text: typeof raw.text === "string" ? raw.text : `${a} ${raw.op} ${b} = ?`,
    key: typeof raw.key === "string" ? raw.key : `${raw.op}-${a}-${b}`,
    retry: Boolean(raw.retry || raw.showHint),
    padded: Boolean(raw.padded),
    zeroCount: raw.padded ? sanitizeZeros(raw.zeroCount ?? 2) : 0,
    kind: raw.kind,
  };
  if (Number.isInteger(raw.answerNum) && Number.isInteger(raw.answerDen) && raw.answerDen > 0) {
    problem.answerNum = raw.answerNum;
    problem.answerDen = raw.answerDen;
    problem.answerText =
      typeof raw.answerText === "string" ? raw.answerText : formatFraction(raw.answerNum, raw.answerDen);
    problem.sameDen = Boolean(raw.sameDen);
  }
  if (Array.isArray(raw.factors) && raw.factors.length === 2 && raw.factors.every(Number.isInteger)) {
    problem.factors = [...raw.factors];
  }
  if (raw.kind === "multi") {
    if (![raw.digits, raw.places].every((list) => Array.isArray(list) && list.length === 2)) return null;
    problem.digits = raw.digits.map(String);
    problem.places = raw.places.map(String);
  }
  if (hasWrongAnswer(problem.text, answer)) return null;
  problem.kind = problemKind(problem);
  return problem;
}

function sanitizeConvertProblem(raw) {
  const { choices, answerText, text, key } = raw;
  if (![answerText, text, key].every((value) => typeof value === "string")) return null;
  if (!Array.isArray(choices) || choices.length !== 4) return null;
  if (!choices.every((choice) => typeof choice === "string") || !choices.includes(answerText)) return null;
  return {
    a: Number(raw.a),
    b: Number(raw.b),
    op: "=",
    answer: Number(raw.answer),
    answerText,
    choices: [...choices],
    text,
    key,
    retry: Boolean(raw.retry),
    kind: "convert",
  };
}

function defaultSettings() {
  return {
    integers: { op: "mix", level: ["easy"], zeros: 0, seconds: DEFAULT_SECONDS },
    decimals: { op: "mix", level: ["easy"], zeros: 0, seconds: DEFAULT_SECONDS },
    multi: { op: "mix", digitsA: ["2"], digitsB: ["1"], places: ["0"], seconds: 120 },
    fracSame: { op: "mix", numRange: ["easy"], denRange: ["easy"], seconds: DEFAULT_SECONDS },
    fracDiff: { op: "mix", numRange: ["easy"], denRange: ["easy"], seconds: DEFAULT_SECONDS },
    simplify: { level: ["easy"], denRange: ["easy"], seconds: DEFAULT_SECONDS },
    convert: { level: ["easy"], percent: "whole", seconds: DEFAULT_SECONDS },
  };
}

function sanitizeSeconds(value, fallback = DEFAULT_SECONDS) {
  const seconds = Math.round(Number(value));
  if (!(seconds > 0)) return fallback;
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, seconds));
}

function sanitizeZeros(value) {
  if (value === true) return 2;
  const count = Number(value);
  return count === 1 || count === 2 ? count : 0;
}

function sanitizeOp(value) {
  return value === "mul" || value === "div" ? value : "mix";
}

function sanitizeFracOp(value) {
  return value === "add" || value === "sub" ? value : "mix";
}

function sanitizePercent(value) {
  return value === "decimal" ? "decimal" : "whole";
}

// Ranges are lists, so several can be on at once. Older saves hold a single string.
function sanitizeRanges(value, options = Object.keys(LEVELS)) {
  const chosen = Array.isArray(value) ? value : [value];
  const ranges = options.filter((key) => chosen.includes(key));
  return ranges.length ? ranges : [options[0]];
}

const RANGE_FIELDS = {
  level: Object.keys(LEVELS),
  numRange: Object.keys(LEVELS),
  denRange: Object.keys(LEVELS),
  digitsA: ["2", "3", "4"],
  digitsB: ["1", "2", "3", "4"],
  places: ["0", "1", "2", "3"],
};
const MULTI_OPS = { add: "+", sub: "−", mul: "×", div: "÷" };

function rangeNumbers(ranges, lowest = 1) {
  const numbers = [];
  for (const key of ranges) {
    for (let n = Math.max(lowest, LEVELS[key].min); n <= LEVELS[key].max; n += 1) numbers.push(n);
  }
  return numbers;
}

const KINDS = ["integers", "decimals", "multi", "fracSame", "fracDiff", "simplify", "convert"];
const FRACTION_KINDS = ["fracSame", "fracDiff"];

function sanitizeTracks(parsed) {
  if (Array.isArray(parsed.tracks)) {
    // "fractions" was one track with a Same/Different switch before it was split in two.
    const legacy = parsed.settings?.fractions?.denom === "diff" ? "fracDiff" : "fracSame";
    const wanted = parsed.tracks.map((kind) => (kind === "fractions" ? legacy : kind));
    const tracks = KINDS.filter((kind) => wanted.includes(kind));
    if (tracks.length) return tracks;
  }
  if (parsed.track === "both") return ["integers", "decimals"];
  if (parsed.track === "decimals") return ["decimals"];
  return ["integers"];
}

function includedKinds() {
  return state.tracks;
}

function problemKind(problem) {
  if (KINDS.includes(problem.kind)) return problem.kind;
  if (typeof problem.text === "string" && problem.text.includes("/")) {
    return problem.sameDen ? "fracSame" : "fracDiff";
  }
  return /[.]/.test(problem.text) ? "decimals" : "integers";
}

function loadSettings(parsed) {
  const settings = defaultSettings();
  if (parsed.settings?.integers || parsed.settings?.decimals) {
    settings.integers.op = sanitizeOp(parsed.settings.integers?.op);
    settings.integers.level = sanitizeRanges(parsed.settings.integers?.level);
    settings.integers.zeros = sanitizeZeros(parsed.settings.integers?.zeros);
    settings.decimals.op = sanitizeOp(parsed.settings.decimals?.op);
    settings.decimals.level = sanitizeRanges(parsed.settings.decimals?.level);
    settings.decimals.zeros = sanitizeZeros(parsed.settings.decimals?.zeros);
    for (const kind of FRACTION_KINDS) {
      const source = parsed.settings[kind] ?? parsed.settings.fractions;
      settings[kind].op = sanitizeFracOp(source?.op);
      settings[kind].numRange = sanitizeRanges(source?.numRange);
      settings[kind].denRange = sanitizeRanges(source?.denRange);
    }
    settings.simplify.level = sanitizeRanges(parsed.settings.simplify?.level);
    settings.simplify.denRange = sanitizeRanges(parsed.settings.simplify?.denRange);
    settings.convert.level = sanitizeRanges(parsed.settings.convert?.level);
    settings.convert.percent = sanitizePercent(parsed.settings.convert?.percent);
    const multi = parsed.settings.multi;
    settings.multi.op = multi?.op in MULTI_OPS ? multi.op : "mix";
    for (const field of ["digitsA", "digitsB", "places"]) {
      settings.multi[field] = sanitizeRanges(multi?.[field], RANGE_FIELDS[field]);
    }
    for (const kind of KINDS) {
      settings[kind].seconds = sanitizeSeconds(parsed.settings[kind]?.seconds, settings[kind].seconds);
    }
    return { tracks: sanitizeTracks(parsed), settings };
  }
  const level = sanitizeRanges(parsed.level);
  if (parsed.mode === "dec") {
    settings.decimals.level = level;
    return { tracks: ["decimals"], settings };
  }
  settings.integers.op = sanitizeOp(parsed.mode);
  settings.integers.level = level;
  return { tracks: ["integers"], settings };
}

function keepProblem(problem, tracks) {
  if (!problem) return null;
  if (problem.kind === "decimals" && !isOralDecimalProblem(problem)) return null;
  if (!tracks.includes(problem.kind)) return null;
  return problem;
}

function loadProgress() {
  const fallback = {
    tracks: ["integers"],
    settings: defaultSettings(),
    current: null,
    pendingRetries: [],
    lastPrompt: "",
    stats: emptyStats(),
    misses: [],
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const { tracks, settings } = loadSettings(parsed);
      const pendingRetries = Array.isArray(parsed.pendingRetries)
        ? parsed.pendingRetries
            .map((item) => {
              const problem = sanitizeProblem(item?.problem);
              if (!problem) return null;
              if (problem.kind === "decimals" && !isOralDecimalProblem(problem)) return null;
              return { dueIn: Math.max(0, Number(item.dueIn) || 0), problem };
            })
            .filter(Boolean)
        : [];
      return {
        tracks,
        settings,
        current: keepProblem(sanitizeProblem(parsed.current), tracks),
        pendingRetries,
        lastPrompt: typeof parsed.lastPrompt === "string" ? parsed.lastPrompt : "",
        stats: {
          total: Number(parsed.stats?.total) || 0,
          correct: Number(parsed.stats?.correct) || 0,
          streak: Number(parsed.stats?.streak) || 0,
          bestStreak: Number(parsed.stats?.bestStreak) || 0,
        },
        misses: sanitizeMisses(parsed.misses),
      };
    }

    const legacy = localStorage.getItem(LEGACY_STATS_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      fallback.stats = {
        total: Number(parsed.total) || 0,
        correct: Number(parsed.correct) || 0,
        streak: Number(parsed.streak) || 0,
        bestStreak: Number(parsed.bestStreak) || 0,
      };
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function sanitizeMisses(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const answer =
        typeof item?.answer === "string" && item.answer.trim() !== ""
          ? item.answer.trim()
          : Number(item?.answer);
      const at = Number(item?.at);
      const given =
        item?.given == null
          ? null
          : typeof item.given === "string" && item.given.trim() !== ""
            ? item.given.trim()
            : Number(item.given);
      if ((typeof answer !== "string" && !Number.isFinite(answer)) || !Number.isFinite(at)) {
        return null;
      }
      if (given !== null && typeof given !== "string" && !Number.isFinite(given)) return null;
      if (typeof item.label !== "string" || typeof item.key !== "string") return null;
      if (hasWrongAnswer(item.label, answer)) return null;
      return { key: item.key, label: item.label, answer, given, at };
    })
    .filter(Boolean)
    .slice(0, 300);
}

function saveProgress() {
  const payload = {
    tracks: state.tracks,
    settings: state.settings,
    current: state.current,
    pendingRetries: state.pendingRetries,
    lastPrompt: state.lastPrompt,
    stats: state.stats,
    misses: state.misses,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Storage may be unavailable (private mode, quota, blocked cookies).
    // Keep practicing in-memory instead of breaking the game flow.
  }
}

const saved = loadProgress();

const state = {
  tracks: saved.tracks,
  settings: saved.settings,
  current: saved.current,
  pendingRetries: saved.pendingRetries,
  lastPrompt: saved.lastPrompt,
  locked: false,
  nextTimer: 0,
  tickTimer: 0,
  deadline: 0,
  remainingMs: DEFAULT_SECONDS * 1000,
  settingsOpen: false,
  settingsReturn: null,
  stats: saved.stats,
  misses: saved.misses,
};

const els = {
  prompt: document.getElementById("prompt"),
  kicker: document.getElementById("card-kicker"),
  form: document.getElementById("answer-form"),
  answer: document.getElementById("answer"),
  feedback: document.getElementById("feedback"),
  card: document.getElementById("card"),
  total: document.getElementById("stat-total"),
  correct: document.getElementById("stat-correct"),
  streak: document.getElementById("stat-streak"),
  keypad: document.getElementById("keypad"),
  choices: document.getElementById("choices"),
  reset: document.getElementById("reset-stats"),
  openMisses: document.getElementById("open-misses"),
  closeMisses: document.getElementById("close-misses"),
  misses: document.getElementById("misses"),
  missesEmpty: document.getElementById("misses-empty"),
  missSummary: document.getElementById("miss-summary"),
  missesRecentTitle: document.getElementById("misses-recent-title"),
  missLog: document.getElementById("miss-log"),
  timer: document.getElementById("timer"),
  timerFill: document.getElementById("timer-fill"),
  practice: document.getElementById("practice"),
  settings: document.getElementById("settings"),
  openSettings: document.getElementById("open-settings"),
  closeSettings: document.getElementById("close-settings"),
};

function renderStats() {
  els.total.textContent = String(state.stats.total);
  els.correct.textContent = String(state.stats.correct);
  els.streak.textContent = String(state.stats.streak);
  const count = state.misses.length;
  els.openMisses.textContent = count ? `Missed problems (${count})` : "Missed problems";
}

function formatWhen(timestamp) {
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function problemLabel(problem) {
  return problem.text.replace(" = ?", "");
}

function recordMiss(problem, given) {
  state.misses.unshift({
    key: problem.key,
    label: problemLabel(problem),
    answer: problem.answerText ?? problem.answer,
    given,
    at: Date.now(),
  });
  if (state.misses.length > 300) state.misses.length = 300;
}

function summarizeMisses() {
  const groups = new Map();
  for (const miss of state.misses) {
    const group = groups.get(miss.key);
    if (!group) {
      groups.set(miss.key, {
        label: miss.label,
        answer: miss.answer,
        count: 1,
        lastGiven: miss.given,
        lastAt: miss.at,
      });
      continue;
    }
    group.count += 1;
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
}

function renderMisses() {
  const groups = summarizeMisses();
  els.missesEmpty.hidden = groups.length > 0;
  els.missSummary.replaceChildren(
    ...groups.map((group) => {
      const item = document.createElement("li");
      item.className = "miss-item";
      const eq = document.createElement("p");
      eq.className = "miss-eq";
      eq.textContent = `${group.label} = ${group.answer}`;
      const meta = document.createElement("p");
      meta.className = "miss-meta";
      const times = group.count === 1 ? "1 time" : `${group.count} times`;
      const lastAnswer = group.lastGiven == null ? "time's up" : group.lastGiven;
      meta.textContent = `Missed ${times} · last answer ${lastAnswer} · ${formatWhen(group.lastAt)}`;
      item.append(eq, meta);
      return item;
    }),
  );

  const recent = state.misses.slice(0, 40);
  els.missesRecentTitle.hidden = recent.length === 0;
  els.missLog.replaceChildren(
    ...recent.map((miss) => {
      const item = document.createElement("li");
      item.className = "miss-try";
      const line = document.createElement("p");
      const wrote = miss.given == null ? "time's up" : `wrote ${miss.given}`;
      line.textContent = `${miss.label} → ${wrote}, answer ${miss.answer} · ${formatWhen(miss.at)}`;
      item.append(line);
      return item;
    }),
  );
}

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pick(list) {
  return list[randInt(0, list.length - 1)];
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function numbersMatch(left, right) {
  return round2(left) === round2(right);
}

function formatScaled(intValue, places) {
  if (places === 0) return String(intValue);
  const digits = String(intValue).padStart(places + 1, "0");
  const whole = digits.slice(0, -places);
  const frac = digits.slice(-places).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

function decimalShiftChoices(left, right) {
  const choices = [];
  if (left <= 9) choices.push([1, 0]);
  if (right <= 9) choices.push([0, 1]);
  if (left <= 9 && right <= 9) choices.push([1, 1]);
  return choices;
}

function pickOp(kind) {
  const op = state.settings[kind].op;
  if (op === "mul") return "×";
  if (op === "div") return "÷";
  return Math.random() < 0.5 ? "×" : "÷";
}

function singleDigits(numbers) {
  const small = numbers.filter((n) => n <= 9);
  return small.length ? small : [1, 2, 3, 4, 5, 6, 7, 8, 9];
}

function makeDecimalProblem() {
  const numbers = rangeNumbers(state.settings.decimals.level);
  const right = pick(numbers);
  // One side must be a single digit so it can become a tenth.
  const left = pick(right > 9 ? singleDigits(numbers) : numbers);
  const shifts = decimalShiftChoices(left, right);
  const [leftPlaces, rightPlaces] = shifts[randInt(0, shifts.length - 1)];
  const leftText = formatScaled(left, leftPlaces);
  const rightText = formatScaled(right, rightPlaces);
  const productText = formatScaled(left * right, leftPlaces + rightPlaces);
  const multiply = pickOp("decimals") === "×";

  if (multiply) {
    const swap = Math.random() < 0.5;
    const aText = swap ? rightText : leftText;
    const bText = swap ? leftText : rightText;
    return {
      a: Number(aText),
      b: Number(bText),
      op: "×",
      answer: Number(productText),
      factors: [left, right],
      text: `${aText} × ${bText} = ?`,
      key: `×-${aText}-${bText}`,
    };
  }

  const divideByRight = Math.random() < 0.5;
  const divisorText = divideByRight ? rightText : leftText;
  const answerText = divideByRight ? leftText : rightText;
  return {
    a: Number(productText),
    b: Number(divisorText),
    op: "÷",
    answer: Number(answerText),
    factors: [left, right],
    text: `${productText} ÷ ${divisorText} = ?`,
    key: `÷-${productText}-${divisorText}`,
  };
}

function makeIntegerProblem() {
  const numbers = rangeNumbers(state.settings.integers.level);
  const op = pickOp("integers");
  const a = pick(numbers);
  const b = pick(numbers);

  if (op === "×") {
    return {
      a,
      b,
      op,
      answer: a * b,
      factors: [a, b],
      text: `${a} × ${b} = ?`,
      key: `×-${a}-${b}`,
    };
  }

  const product = a * b;
  return {
    a: product,
    b,
    op,
    answer: a,
    factors: [a, b],
    text: `${product} ÷ ${b} = ?`,
    key: `÷-${product}-${b}`,
  };
}

function appendZeros(text, count) {
  if (count === 0) return { text, multiplier: 1 };
  if (text.includes(".")) {
    const places = text.length - text.indexOf(".") - 1;
    const digits = text.replace(".", "").replace(/^0+/, "");
    return { text: digits + "0".repeat(count), multiplier: 10 ** (places + count) };
  }
  return { text: text + "0".repeat(count), multiplier: 10 ** count };
}

function answerIsNice(value) {
  const cents = Math.round(value * 100);
  return Math.abs(value * 100 - cents) < 1e-4;
}

function padProblem(problem, kind) {
  problem.padded = false;
  problem.zeroCount = 0;
  const maxZeros = state.settings[kind].zeros;
  if (!maxZeros) return problem;
  const body = problem.text.replace(" = ?", "");
  const [leftText, rightText] = body.split(` ${problem.op} `);
  const leftDec = leftText.includes(".");
  const rightDec = rightText.includes(".");

  for (let attempt = 0; attempt < 8; attempt += 1) {
    let z1 = 0;
    let z2 = 0;
    if (kind === "decimals" && leftDec && rightDec) {
      if (Math.random() < 0.5) z1 = randInt(1, maxZeros);
      else z2 = randInt(1, maxZeros);
    } else if (kind === "decimals" && leftDec) {
      z2 = randInt(1, maxZeros);
    } else if (kind === "decimals" && rightDec) {
      z1 = randInt(1, maxZeros);
    } else {
      z1 = randInt(0, maxZeros);
      z2 = randInt(0, maxZeros);
      if (z1 + z2 === 0) {
        if (Math.random() < 0.5) z1 = randInt(1, maxZeros);
        else z2 = randInt(1, maxZeros);
      }
    }
    const left = appendZeros(leftText, z1);
    const right = appendZeros(rightText, z2);
    const scale = problem.op === "×" ? left.multiplier * right.multiplier : left.multiplier / right.multiplier;
    const exact = problem.answer * scale;
    if (!answerIsNice(exact)) continue;
    const answer = round2(exact);
    if (kind === "integers" && !Number.isInteger(answer)) continue;
    return {
      ...problem,
      a: Number(left.text),
      b: Number(right.text),
      answer,
      text: `${left.text} ${problem.op} ${right.text} = ?`,
      key: `${problem.op}-${left.text}-${right.text}`,
      padded: true,
      zeroCount: Math.max(z1, z2),
    };
  }
  return problem;
}

function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function lcm(a, b) {
  return (a * b) / gcd(a, b);
}

function formatFraction(num, den) {
  if (num === 0) return "0";
  const g = gcd(num, den);
  const n = num / g;
  const d = den / g;
  return d === 1 ? String(n) : `${n}/${d}`;
}

function makeFractionProblem(kind) {
  const setup = state.settings[kind];
  const op =
    setup.op === "add" ? "+" : setup.op === "sub" ? "−" : Math.random() < 0.5 ? "+" : "−";
  const nums = rangeNumbers(setup.numRange);
  const dens = rangeNumbers(setup.denRange, 2);

  let d1 = pick(dens);
  let d2 = kind === "fracDiff" ? pick(dens.filter((den) => den !== d1)) : d1;
  let n1 = pick(nums);
  let n2 = pick(nums);
  if (op === "−") {
    let subGuard = 0;
    while (n1 * d2 === n2 * d1 && subGuard < 20) {
      n1 = pick(nums);
      n2 = pick(nums);
      subGuard += 1;
    }
    if (n1 * d2 < n2 * d1) {
      [n1, d1, n2, d2] = [n2, d2, n1, d1];
    }
  }

  const rawNum = op === "+" ? n1 * d2 + n2 * d1 : n1 * d2 - n2 * d1;
  const rawDen = d1 * d2;
  const g = gcd(rawNum, rawDen);
  const answerNum = rawNum / g;
  const answerDen = rawDen / g;
  const answerText = formatFraction(answerNum, answerDen);

  return {
    a: n1 / d1,
    b: n2 / d2,
    op,
    answer: answerNum / answerDen,
    answerNum,
    answerDen,
    answerText,
    sameDen: d1 === d2,
    text: `${n1}/${d1} ${op} ${n2}/${d2} = ?`,
    key: `${op}-${n1}/${d1}-${n2}/${d2}`,
  };
}

const CONVERT_DENOMS = { easy: [2, 4, 5], medium: [8, 10], hard: [20, 25, 40, 50] };
const CONVERT_FORMS = ["fraction", "percent", "division"];

function shuffled(items) {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = randInt(0, i);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function formatConversion(form, num, den) {
  if (form === "percent") return `${(num * 100) / den}%`;
  return form === "division" ? `${num} ÷ ${den}` : `${num}/${den}`;
}

function properFractions(denoms) {
  const list = [];
  for (const den of denoms) {
    for (let num = 1; num < den; num += 1) {
      if (gcd(num, den) === 1) list.push([num, den]);
    }
  }
  return list;
}

function convertForm(text) {
  if (text.includes("%")) return "percent";
  return text.includes("÷") ? "division" : "fraction";
}

function parseConversion(text) {
  if (text.includes("%")) return [parseFloat(text), 100];
  return text.split(/ ÷ |\//).map(Number);
}

function convertFacts(level, from, to) {
  const wholeOnly = state.settings.convert.percent === "whole" && (from === "percent" || to === "percent");
  return properFractions(CONVERT_DENOMS[level]).filter(([n, d]) => !wholeOnly || (n * 100) % d === 0);
}

function convertTraps(num, den, to) {
  // Common mistakes: 3/4 read as 34% or 4%, or flipped to 4/3.
  const traps = [];
  if (to === "percent") {
    traps.push([den, 100], [num, 100]);
    if (den < 10) traps.push([num * 10 + den, 100]);
  } else if (num > 1) {
    traps.push([den, num]);
  }
  const near = [num - 2, num - 1, num + 1, num + 2]
    .filter((n) => n > 0 && n < den)
    .map((n) => [n, den]);
  return { traps, near };
}

// Every option has a different value, so exactly one is right.
function pickChoices(num, den, to, candidates) {
  const picked = [[num, den]];
  for (const [n, d] of candidates) {
    if (picked.length === 4) break;
    if (picked.every(([pn, pd]) => pn * d !== n * pd)) picked.push([n, d]);
  }
  return picked.map(([n, d]) => formatConversion(to, n, d));
}

// A returning question gets new wrong options. One old wrong option stays, so the
// right answer is not simply the only one that did not change.
function refreshChoices(problem) {
  const { a: num, b: den } = problem;
  const to = convertForm(problem.answerText);
  const level = Object.keys(CONVERT_DENOMS).find((key) => CONVERT_DENOMS[key].includes(den));
  const facts = convertFacts(level, convertForm(problem.text), to);
  const { traps, near } = convertTraps(num, den, to);
  const old = shuffled(problem.choices.filter((choice) => choice !== problem.answerText)).map(parseConversion);
  const isNew = ([n, d]) => old.every(([on, od]) => on * d !== n * od);
  const fresh = shuffled([...traps, ...near, ...facts]).filter(isNew);
  return { ...problem, choices: pickChoices(num, den, to, [old[0], ...fresh, ...old.slice(1)]) };
}

function makeConvertProblem() {
  const [from, to] = shuffled(CONVERT_FORMS);
  const facts = convertFacts(pick(state.settings.convert.level), from, to);
  const [num, den] = pick(facts);
  const { traps, near } = convertTraps(num, den, to);
  const candidates = [
    ...shuffled(traps).slice(0, 1),
    ...shuffled(near).slice(0, 2),
    ...shuffled(facts),
  ];
  const fromText = formatConversion(from, num, den);
  return {
    a: num,
    b: den,
    op: "=",
    answer: num / den,
    answerText: formatConversion(to, num, den),
    choices: pickChoices(num, den, to, candidates),
    text: `${fromText} = ?`,
    key: `convert-${to}-${fromText}`,
  };
}

function makeSimplifyProblem() {
  const { level, denRange } = state.settings.simplify;
  const facts = properFractions(rangeNumbers(denRange, 2));
  const [num, den] = facts[randInt(0, facts.length - 1)];
  const factor = pick(rangeNumbers(level, 2));
  const shown = `${num * factor}/${den * factor}`;
  return {
    a: num * factor,
    b: den * factor,
    op: "=",
    answer: num / den,
    answerNum: num,
    answerDen: den,
    answerText: `${num}/${den}`,
    text: `Simplify ${shown}`,
    key: `simplify-${shown}`,
  };
}

function randomDigits(count, lowest = 1) {
  return randInt(Math.max(lowest, count === 1 ? 1 : 10 ** (count - 1)), 10 ** count - 1);
}

// Draws two whole numbers with the chosen digit counts, then places the decimal points.
function drawMultiPair(op, digits) {
  if (op !== "÷") {
    const lowest = op === "×" ? 2 : 1;
    return [randomDigits(digits[0], lowest), randomDigits(digits[1], lowest)];
  }
  // Division always comes out exactly: pick the divisor, then a multiple of it.
  const [short, long] = [...digits].sort((x, y) => x - y);
  const divisor = randomDigits(short, 2);
  const lowest = Math.max(2, Math.ceil(10 ** (long - 1) / divisor));
  const highest = Math.floor((10 ** long - 1) / divisor);
  return highest < lowest ? null : [divisor * randInt(lowest, highest), divisor];
}

function makeMultiProblem() {
  const setup = state.settings.multi;
  const op = setup.op === "mix" ? pick(Object.values(MULTI_OPS)) : MULTI_OPS[setup.op];
  const digits = [Number(pick(setup.digitsA)), Number(pick(setup.digitsB))];
  const places = [Number(pick(setup.places)), Number(pick(setup.places))];

  let left;
  let right;
  for (;;) {
    const pair = drawMultiPair(op, digits);
    if (!pair) continue;
    // 12.30 would lose its last place, so numbers with decimals never end in 0.
    if (pair.some((n, i) => places[i] > 0 && n % 10 === 0)) continue;
    [left, right] = pair.map((n, i) => ({ n, places: places[i] }));
    if (op !== "−") break;
    const gap = left.n * 10 ** right.places - right.n * 10 ** left.places;
    if (gap === 0) continue;
    if (gap < 0) [left, right] = [right, left];
    break;
  }

  // Work in whole numbers so the answer has no rounding error.
  let whole;
  let answerPlaces;
  if (op === "×") {
    whole = left.n * right.n;
    answerPlaces = left.places + right.places;
  } else if (op === "÷") {
    whole = (left.n / right.n) * 10 ** right.places;
    answerPlaces = left.places;
  } else {
    answerPlaces = Math.max(left.places, right.places);
    const a = left.n * 10 ** (answerPlaces - left.places);
    const b = right.n * 10 ** (answerPlaces - right.places);
    whole = op === "+" ? a + b : a - b;
  }

  const leftText = formatScaled(left.n, left.places);
  const rightText = formatScaled(right.n, right.places);
  return {
    a: Number(leftText),
    b: Number(rightText),
    op,
    answer: Number(formatScaled(whole, answerPlaces)),
    digits: digits.map(String),
    places: places.map(String),
    text: `${leftText} ${op} ${rightText} = ?`,
    key: `multi-${op}-${leftText}-${rightText}`,
  };
}

function makeProblem() {
  const kinds = includedKinds();
  const kind = kinds[randInt(0, kinds.length - 1)];
  if (kind === "multi") return { ...makeMultiProblem(), kind };
  if (FRACTION_KINDS.includes(kind) || kind === "convert" || kind === "simplify") {
    const problem =
      kind === "convert"
        ? makeConvertProblem()
        : kind === "simplify"
          ? makeSimplifyProblem()
          : makeFractionProblem(kind);
    problem.kind = kind;
    return problem;
  }
  const problem = kind === "decimals" ? makeDecimalProblem() : makeIntegerProblem();
  problem.kind = kind;
  return padProblem(problem, kind);
}

function tokenInRange(token, maxZeros, numbers) {
  const text = String(token);
  const tenth = text.match(/^0\.(\d)$/);
  if (tenth) return numbers.includes(Number(tenth[1]));
  if (!/^\d+$/.test(text)) return false;
  let value = Number(text);
  for (let k = 0; k <= maxZeros; k += 1) {
    if (numbers.includes(value)) return true;
    if (value % 10 !== 0) break;
    value /= 10;
  }
  return false;
}

function matchesActiveSetup(problem) {
  if (!problem || !includedKinds().includes(problem.kind)) return false;
  const setup = state.settings[problem.kind];
  if (!setup) return false;
  if (problem.kind === "multi") {
    return (
      (setup.op === "mix" || MULTI_OPS[setup.op] === problem.op) &&
      setup.digitsA.includes(problem.digits[0]) &&
      setup.digitsB.includes(problem.digits[1]) &&
      problem.places.every((count) => setup.places.includes(count))
    );
  }
  if (problem.kind === "simplify") {
    return (
      rangeNumbers(setup.level, 2).includes(problem.b / problem.answerDen) &&
      rangeNumbers(setup.denRange, 2).includes(problem.answerDen)
    );
  }
  if (problem.kind === "convert") {
    if (setup.percent === "whole" && [problem.text, ...problem.choices].some((item) => item.includes("."))) {
      return false;
    }
    return setup.level.some((key) => CONVERT_DENOMS[key].includes(problem.b));
  }
  if (FRACTION_KINDS.includes(problem.kind)) {
    if (setup.op === "add" && problem.op !== "+") return false;
    if (setup.op === "sub" && problem.op !== "−") return false;
    const match = problem.text.match(/^(\d+)\/(\d+) [+\u2212] (\d+)\/(\d+) = \?$/);
    if (!match) return false;
    const [, n1, d1, n2, d2] = match.map(Number);
    const nums = rangeNumbers(setup.numRange);
    const dens = rangeNumbers(setup.denRange, 2);
    return nums.includes(n1) && nums.includes(n2) && dens.includes(d1) && dens.includes(d2);
  }
  if (problem.padded && (problem.zeroCount || 2) > setup.zeros) return false;
  if (setup.op === "mul" && problem.op !== "×") return false;
  if (setup.op === "div" && problem.op !== "÷") return false;
  const numbers = rangeNumbers(setup.level);
  if (problem.factors) {
    const [x, y] = problem.factors;
    if (problem.kind === "decimals" && numbers.every((n) => n > 9)) {
      return (x <= 9 && numbers.includes(y)) || (y <= 9 && numbers.includes(x));
    }
    return numbers.includes(x) && numbers.includes(y);
  }
  const maxZeros = problem.padded ? problem.zeroCount || 2 : 0;
  const body = problem.text.replace(" = ?", "");
  const [left, right] = body.split(` ${problem.op} `);
  const first = problem.op === "×" ? left : right;
  const second = problem.op === "×" ? right : problem.answer;
  const fits = (token, list) => tokenInRange(token, maxZeros, list);
  if (problem.kind === "decimals" && numbers.every((n) => n > 9)) {
    const small = singleDigits(numbers);
    return (fits(first, small) && fits(second, numbers)) || (fits(first, numbers) && fits(second, small));
  }
  return fits(first, numbers) && fits(second, numbers);
}

function nextDueRetry() {
  const ready = state.pendingRetries.find((item) => item.dueIn <= 0 && matchesActiveSetup(item.problem));
  if (!ready) return null;
  state.pendingRetries = state.pendingRetries.filter((item) => item !== ready);
  return ready.problem.kind === "convert" ? refreshChoices(ready.problem) : ready.problem;
}

function tickRetries() {
  for (const item of state.pendingRetries) {
    if (includedKinds().includes(item.problem.kind)) item.dueIn -= 1;
  }
}

function enqueueRetry(problem) {
  const existing = state.pendingRetries.find((item) => item.problem.key === problem.key);
  if (existing) {
    existing.dueIn = 2;
    existing.problem.retry = true;
    return;
  }
  state.pendingRetries.push({
    dueIn: 2,
    problem: { ...problem, retry: true },
  });
}

function freshProblem() {
  for (let i = 0; i < 12; i += 1) {
    const problem = makeProblem();
    if (problem.text !== state.lastPrompt) return problem;
  }
  return makeProblem();
}

function clearQuestionTimer() {
  window.clearInterval(state.tickTimer);
  state.tickTimer = 0;
}

function questionMs(problem) {
  return state.settings[problem.kind].seconds * 1000;
}

function renderTimer() {
  const limitMs = questionMs(state.current);
  const remainingMs = Math.max(0, state.deadline - Date.now());
  const seconds = Math.ceil(remainingMs / 1000);
  const low = remainingMs <= Math.min(10000, limitMs / 3);
  els.timer.textContent = String(seconds);
  els.timer.classList.toggle("is-low", low);
  els.timer.setAttribute("aria-label", `${seconds} seconds left`);
  els.timerFill.style.transform = `scaleX(${remainingMs / limitMs})`;
  els.timerFill.classList.toggle("is-low", low);
}

function startQuestionTimer(remainingMs = questionMs(state.current)) {
  clearQuestionTimer();
  state.remainingMs = remainingMs;
  state.deadline = Date.now() + remainingMs;
  renderTimer();
  state.tickTimer = window.setInterval(() => {
    if (Date.now() >= state.deadline) {
      timeUp();
      return;
    }
    renderTimer();
  }, 200);
}

function pauseQuestionTimer() {
  state.remainingMs = Math.max(0, state.deadline - Date.now());
  clearQuestionTimer();
}

function renderChoices(problem) {
  const isChoice = problem.kind === "convert";
  els.form.hidden = isChoice;
  els.keypad.hidden = isChoice;
  els.choices.hidden = !isChoice;
  els.choices.replaceChildren(
    ...(isChoice ? shuffled(problem.choices) : []).map((choice) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "choice";
      btn.dataset.choice = choice;
      btn.textContent = choice;
      return btn;
    }),
  );
}

// Marks only the tapped option, so a miss does not give the answer away.
function markChoices(problem, given) {
  for (const btn of els.choices.children) {
    btn.disabled = true;
    if (btn.dataset.choice !== given) continue;
    btn.classList.add(given === problem.answerText ? "is-right" : "is-wrong");
  }
}

function showProblem(problem) {
  window.clearTimeout(state.nextTimer);
  state.locked = false;
  state.current = problem;
  state.lastPrompt = problem.text;
  els.prompt.textContent = problem.text;
  els.prompt.classList.toggle("is-long", problem.text.length > 13);
  els.answer.classList.toggle("is-wide", problem.kind === "multi");
  els.kicker.textContent = problem.retry ? "Try again" : "New";
  els.feedback.textContent = "";
  els.feedback.className = "feedback";
  els.card.classList.remove("is-good", "is-bad");
  els.answer.value = "";
  renderChoices(problem);
  suppressSystemKeyboard();
  startQuestionTimer();
  saveProgress();
}

function pickNextProblem() {
  tickRetries();
  const retry = nextDueRetry();
  return retry || freshProblem();
}

function nextCard() {
  showProblem(pickNextProblem());
}

function celebrate() {
  els.card.classList.add("is-good");
  els.feedback.className = "feedback good";
  els.feedback.textContent = "You got it!";
}

function markWrong(message) {
  els.card.classList.remove("is-bad");
  void els.card.offsetWidth;
  els.card.classList.add("is-bad");
  els.feedback.className = "feedback bad";
  els.feedback.textContent = message;
}

function finishRound(ok, given) {
  state.locked = true;
  clearQuestionTimer();
  window.clearTimeout(state.nextTimer);

  const problem = state.current;
  if (problem.kind === "convert") markChoices(problem, given);
  state.stats.total += 1;
  if (ok) {
    state.stats.correct += 1;
    state.stats.streak += 1;
    state.stats.bestStreak = Math.max(state.stats.bestStreak, state.stats.streak);
    celebrate();
  } else {
    state.stats.streak = 0;
    enqueueRetry(problem);
    recordMiss(problem, given);
    markWrong(
      given == null
        ? "Time's up — this one will come back soon"
        : "Not yet — this one will come back soon",
    );
  }

  let upcoming;
  try {
    upcoming = pickNextProblem();
  } catch {
    try {
      upcoming = freshProblem();
    } catch {
      upcoming = problem;
    }
  }
  state.current = upcoming;
  state.lastPrompt = upcoming.text;
  saveProgress();
  renderStats();

  state.nextTimer = window.setTimeout(() => showProblem(upcoming), ok ? 650 : 900);
}

function timeUp() {
  if (state.locked || !state.current) return;
  finishRound(false, null);
}

// Shows a message without ending the round, so the child can fix the answer.
function nudge(message) {
  els.feedback.className = "feedback";
  els.feedback.textContent = message;
  els.answer.value = "";
}

function submitAnswer() {
  if (state.locked || state.current?.kind === "convert") return;
  const raw = els.answer.value.trim();
  if (raw === "") return;
  const problem = state.current;
  if (raw.includes("/")) {
    const parts = raw.split("/");
    if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) return;
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den === 0) return;
    const ok =
      problem.answerNum != null && problem.answerDen != null
        ? num * problem.answerDen === problem.answerNum * den
        : numbersMatch(num / den, problem.answer);
    if (ok && problem.kind === "simplify" && gcd(num, den) > 1) {
      nudge(`${raw} is equal, but it can be simplified more`);
      return;
    }
    finishRound(ok, raw);
    return;
  }
  if (problem.kind === "simplify" && raw.includes(".")) {
    nudge("Type a fraction, like 3/4");
    return;
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) return;
  if (FRACTION_KINDS.includes(problem.kind) && problem.answerNum != null && problem.answerDen != null) {
    const ok = Number.isInteger(value)
      ? value * problem.answerDen === problem.answerNum
      : numbersMatch(value, problem.answer);
    finishRound(ok, raw);
    return;
  }
  // Multi-digit answers can have several decimal places, so they must match exactly.
  const ok = problem.kind === "multi" ? value === problem.answer : numbersMatch(value, problem.answer);
  finishRound(ok, value);
}

function rangePills(field) {
  return [...document.querySelectorAll("[data-setting]")].filter((el) => field in el.dataset);
}

function syncPills() {
  document.querySelectorAll("[data-track]").forEach((el) => {
    const on = state.tracks.includes(el.dataset.track);
    el.classList.toggle("is-on", on);
    el.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll("[data-panel]").forEach((el) => {
    el.classList.toggle("is-active", state.tracks.includes(el.dataset.panel));
  });
  document.querySelectorAll("[data-op]").forEach((el) => {
    el.classList.toggle("is-on", state.settings[el.dataset.setting].op === el.dataset.op);
  });
  for (const field of Object.keys(RANGE_FIELDS)) {
    rangePills(field).forEach((el) => {
      const on = state.settings[el.dataset.setting][field].includes(el.dataset[field]);
      el.classList.toggle("is-on", on);
      el.setAttribute("aria-pressed", String(on));
    });
  }
  document.querySelectorAll("[data-zeros]").forEach((el) => {
    el.classList.toggle("is-on", Number(el.dataset.zeros) === state.settings[el.dataset.setting].zeros);
  });
  document.querySelectorAll("[data-seconds]").forEach((el) => {
    el.value = String(state.settings[el.dataset.setting].seconds);
  });
  document.querySelectorAll("[data-percent]").forEach((el) => {
    el.classList.toggle("is-on", state.settings[el.dataset.setting].percent === el.dataset.percent);
  });
}

document.querySelectorAll("[data-track]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const kind = btn.dataset.track;
    if (state.tracks.includes(kind)) {
      if (state.tracks.length === 1) return;
      state.tracks = state.tracks.filter((item) => item !== kind);
    } else {
      state.tracks = KINDS.filter((item) => item === kind || state.tracks.includes(item));
    }
    syncPills();
    saveProgress();
  });
});

document.querySelectorAll("[data-op]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.settings[btn.dataset.setting].op = btn.dataset.op;
    syncPills();
    saveProgress();
  });
});

for (const field of Object.keys(RANGE_FIELDS)) {
  rangePills(field).forEach((btn) => {
    btn.addEventListener("click", () => {
      const setup = state.settings[btn.dataset.setting];
      const key = btn.dataset[field];
      const next = setup[field].includes(key)
        ? setup[field].filter((item) => item !== key)
        : [...setup[field], key];
      if (next.length === 0) return;
      setup[field] = sanitizeRanges(next, RANGE_FIELDS[field]);
      syncPills();
      saveProgress();
    });
  });
}

document.querySelectorAll("[data-zeros]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.settings[btn.dataset.setting].zeros = sanitizeZeros(btn.dataset.zeros);
    syncPills();
    saveProgress();
  });
});

document.querySelectorAll("[data-seconds]").forEach((input) => {
  // Empty or invalid text goes back to the last value; the rest is kept within the limits.
  input.addEventListener("change", () => {
    const setup = state.settings[input.dataset.setting];
    setup.seconds = sanitizeSeconds(input.value, setup.seconds);
    input.value = String(setup.seconds);
    saveProgress();
  });
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") input.blur();
  });
});

document.querySelectorAll("[data-percent]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.settings[btn.dataset.setting].percent = sanitizePercent(btn.dataset.percent);
    syncPills();
    saveProgress();
  });
});

function activeSetupKey() {
  return JSON.stringify(includedKinds().map((kind) => [kind, state.settings[kind]]));
}

function openSettings() {
  if (state.settingsOpen) return;
  state.settingsOpen = true;
  state.settingsReturn = { setup: activeSetupKey(), fresh: state.locked };
  if (state.locked) {
    window.clearTimeout(state.nextTimer);
  } else {
    pauseQuestionTimer();
  }
  els.practice.hidden = true;
  els.settings.hidden = false;
  els.openSettings.hidden = true;
}

function closeSettings() {
  // iPad does not blur a field when a button is tapped, so finish any typing first.
  document.querySelectorAll("[data-seconds]").forEach((input) => {
    if (input.value !== String(state.settings[input.dataset.setting].seconds)) {
      input.dispatchEvent(new Event("change"));
    }
  });
  if (document.activeElement?.matches("[data-seconds]")) document.activeElement.blur();
  const previous = state.settingsReturn;
  const changed = previous && previous.setup !== activeSetupKey();
  state.settingsOpen = false;
  state.settingsReturn = null;
  els.settings.hidden = true;
  els.practice.hidden = false;
  els.openSettings.hidden = false;

  if (changed) {
    nextCard();
    return;
  }
  if (previous?.fresh) {
    showProblem(state.current);
    return;
  }
  if (state.remainingMs <= 0) {
    timeUp();
    return;
  }
  startQuestionTimer(state.remainingMs);
  suppressSystemKeyboard();
}

els.openSettings.addEventListener("click", openSettings);
els.closeSettings.addEventListener("click", closeSettings);

els.form.addEventListener("submit", (event) => {
  event.preventDefault();
  submitAnswer();
});

els.keypad.addEventListener("click", (event) => {
  const btn = event.target.closest("button");
  if (!btn) return;
  const key = btn.dataset.key;
  if (key === "clear") {
    els.answer.value = "";
  } else if (key === "back") {
    els.answer.value = els.answer.value.slice(0, -1);
  } else if (key === ".") {
    if (!els.answer.value.includes(".") && !els.answer.value.includes("/")) {
      els.answer.value = els.answer.value === "" ? "0." : `${els.answer.value}.`;
    }
  } else if (key === "/") {
    if (
      els.answer.value !== "" &&
      !els.answer.value.includes("/") &&
      !els.answer.value.includes(".") &&
      els.answer.value.length < 7
    ) {
      els.answer.value += "/";
    }
  } else if (els.answer.value.length < (state.current?.kind === "multi" ? 10 : 8)) {
    els.answer.value += key;
  }
  suppressSystemKeyboard();
});

els.choices.addEventListener("click", (event) => {
  const btn = event.target.closest("button");
  if (!btn || state.locked || state.current?.kind !== "convert") return;
  finishRound(btn.dataset.choice === state.current.answerText, btn.dataset.choice);
});

function suppressSystemKeyboard() {
  els.answer.setAttribute("readonly", "readonly");
  els.answer.setAttribute("inputmode", "none");
  if (document.activeElement === els.answer) els.answer.blur();
}

els.answer.addEventListener("pointerdown", (event) => {
  event.preventDefault();
});
els.answer.addEventListener("focus", suppressSystemKeyboard);

els.openMisses.addEventListener("click", () => {
  renderMisses();
  els.misses.showModal();
});

els.closeMisses.addEventListener("click", () => {
  els.misses.close();
});

els.misses.addEventListener("click", (event) => {
  if (event.target === els.misses) els.misses.close();
});

els.reset.addEventListener("click", () => {
  clearQuestionTimer();
  window.clearTimeout(state.nextTimer);
  state.stats = emptyStats();
  state.pendingRetries = [];
  state.misses = [];
  state.current = null;
  state.lastPrompt = "";
  if (els.misses.open) els.misses.close();
  saveProgress();
  renderStats();
  nextCard();
});

window.addEventListener("pagehide", saveProgress);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveProgress();
});

syncPills();
renderStats();
if (state.current && !matchesActiveSetup(state.current)) state.current = null;
if (state.current) {
  showProblem(state.current);
} else {
  nextCard();
}
