const $ = (s) => document.querySelector(s);
let me = null;
let questions = [];
let ws = null;
let running = false;
let unlocked = false;
let exam_finished = false;
let lastScore = 0;
let timerId = null;
let securityBound = false;
let teacherStudents = [];

// Task 1: Per-(questionId_language) code store
// Code typed for each question+language combo is saved and restored when switching.
// Keys: "qid_lang", e.g. "5_python", "5_java", "12_c"
const codeStore = {};

async function api(url, options = {}) {
  const headers = options.body instanceof FormData ? {} : {"Content-Type": "application/json"};
  const response = await fetch(url, {headers, ...options});
  const data = await response.json();
  if (!response.ok) {
    // Task 4: Handle session expiry (another device logged in)
    if (response.status === 401 && data.session_expired) {
      exam_finished = true;
      unlocked = false;
      alert('You have been logged out because this account was logged in on another device.');
      location.reload();
      throw new Error(data.error);
    }
    throw new Error(data.error || "Request failed");
  }
  return data;
}
function show(id) {
  ["#login", "#student", "#teacher", "#admin", "#student-mcq"].forEach((s) => $(s)?.classList.add("hidden"));
  $(id).classList.remove("hidden");
}
function esc(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"}[c]));
}

window.showTab = (tabId) => {
  document.querySelectorAll('.portal-tab-content').forEach(el => el.style.display = 'none');
  const target = document.getElementById(tabId);
  if (target) target.style.display = 'block';
  
  document.querySelectorAll('.tab-btn').forEach(el => {
    if (el.dataset.target === tabId) el.classList.add('active');
    else el.classList.remove('active');
  });
};

function fmt(seconds) {
  const m = Math.floor(seconds / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return `${m}:${s}`;
}
$("#fsResumeBtn")?.addEventListener("click", async () => {
  try { await document.documentElement.requestFullscreen(); } catch (_) {}
  if (document.fullscreenElement) $("#fsPrompt")?.classList.add("hidden");
});
async function boot() {
  me = await api("/api/me");
  if (!me.logged_in) return show("#login");
  if (me.role === "admin") return admin();
  if (me.role === "teacher") return teacher();
  return student();
}
$("#loginForm").onsubmit = async (event) => {
  event.preventDefault();
  $("#loginError").textContent = "";
  try {
    me = await api("/api/login", {method: "POST", body: JSON.stringify({username: $("#username").value, password: $("#password").value})});
    if (me.role === "admin") return admin();
    if (me.role === "teacher") return teacher();
    return student();
  } catch (error) {
    $("#loginError").textContent = error.message;
  }
};
async function logout() {
  exam_finished = true;
  await api("/api/logout", {method: "POST"});
  location.reload();
}
function toggleTheme() {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
}

const code = $("#code");
const gutter = $("#gutter");
const highlight = $("#highlight");
// Two-layer syntax highlighting: a colored <pre> sits exactly behind the
// textarea, and the textarea's own text is made invisible so only its
// caret/selection shows. This is the standard technique used by most
// browser-based code editors (CodeMirror-style editors all use a variant
// of it). The earlier version of this file used the same idea but the two
// layers could drift out of pixel-perfect alignment on some browsers,
// which looked like duplicated characters. To prevent that:
//   1. #code and #highlight share the exact same font/padding/line-height/
//      white-space/box-sizing (enforced in style.css from one shared rule).
//   2. #highlight is pointer-events:none and user-select:none, so it can
//      NEVER receive clicks, focus, or typing - #code is the only element
//      the browser ever writes a character into.
//   3. #code's own glyphs are hidden with the standard, broadly supported
//      color:transparent (not a vendor-prefixed trick), so there is only
//      ever one visible rendering of any character at a time.
const KEYWORDS = {
  python: new Set("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield".split(" ")),
  java: new Set("abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null".split(" ")),
  c: new Set("auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while true false NULL".split(" "))
};
const BUILTINS = {
  python: new Set("print input int float str bool list dict set tuple range len super self type isinstance enumerate zip map filter sorted sum min max abs open".split(" ")),
  java: new Set("System String Integer Boolean Double Float Long Character Object Math Arrays Collections List ArrayList Map HashMap Set HashSet Scanner StringBuilder Exception Override out println print".split(" ")),
  c: new Set("printf scanf malloc calloc realloc free memset memcpy strlen strcpy strcmp strcat NULL size_t FILE".split(" "))
};
// Token order matters: well-formed strings/chars are tried before the
// "unterminated" fallback, so a properly closed literal is never
// mis-flagged as an error.
const TOKEN_PATTERN = /\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*$|'(?:\\.|[^'\\\n])*$|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[lLfFdD]?\b|\b[A-Za-z_]\w*\b|[+\-*/%=!<>|&~^]+/gm;
function classify(token, offsetEnd, source, language) {
  if (token.startsWith("//") || token.startsWith("#") || token.startsWith("/*")) return "tok-comment";
  if (token[0] === '"') return (token.length >= 2 && token.endsWith('"')) ? "tok-string" : "tok-error";
  if (token[0] === "'") return (token.length >= 2 && token.endsWith("'")) ? "tok-character" : "tok-error";
  if (/^\d/.test(token)) return "tok-number";
  if (/^[A-Za-z_]/.test(token)) {
    if ((KEYWORDS[language] || KEYWORDS.python).has(token)) return "tok-keyword";
    const after = source.slice(offsetEnd);
    if (/^\s*\(/.test(after)) return "tok-function";
    if ((BUILTINS[language] || BUILTINS.python).has(token)) return "tok-function";
    return "tok-identifier";
  }
  return "tok-operator";
}
function highlightCode() {
  if (!highlight) return;
  const language = $("#language")?.value || "python";
  const source = code.value;
  TOKEN_PATTERN.lastIndex = 0;
  let cursor = 0;
  let out = "";
  let m;
  while ((m = TOKEN_PATTERN.exec(source))) {
    out += esc(source.slice(cursor, m.index));
    const cls = classify(m[0], m.index + m[0].length, source, language);
    out += `<span class="${cls}">${esc(m[0])}</span>`;
    cursor = m.index + m[0].length;
    if (m[0].length === 0) TOKEN_PATTERN.lastIndex++;
  }
  out += esc(source.slice(cursor));
  // A trailing newline keeps the highlight layer's last line the same
  // height as the textarea's, so the two never drift apart vertically.
  highlight.innerHTML = out + "\n";
}
function lines() {
  gutter.innerHTML = Array.from({length: Math.max(1, code.value.split("\n").length)}, (_, i) => i + 1).join("<br>");
  highlightCode();
}
function replaceSelection(text, cursorOffset = text.length) {
  const start = code.selectionStart;
  const end = code.selectionEnd;
  code.setRangeText(text, start, end, "end");
  code.selectionStart = code.selectionEnd = start + cursorOffset;
  lines();
}
function currentLineIndent() {
  const lineStart = code.value.lastIndexOf("\n", code.selectionStart - 1) + 1;
  const line = code.value.slice(lineStart, code.selectionStart);
  return (line.match(/^\s*/) || [""])[0];
}
function setEditorLock(locked, reason = "") {
  code.readOnly = locked;
  $("#runButton").disabled = locked;
  $("#verifyButton").disabled = locked;
  $("#submitButton").disabled = locked;
  $("#saveState").textContent = locked ? (reason || "Locked") : "Ready";
}
code.addEventListener("input", lines);
code.addEventListener("scroll", () => { gutter.scrollTop = code.scrollTop; highlight.scrollTop = code.scrollTop; highlight.scrollLeft = code.scrollLeft; });
$("#language").addEventListener("change", (e) => {
  // Task 1: Language select is disabled during exam (locked to question language by loadQ).
  // This listener only fires when NOT in an exam (teacher preview / non-exam view).
  // Save old code, restore new language's code for the same question.
  if (_currentQuestionId !== null && _currentLang !== null) {
    const oldKey = _currentQuestionId + '_' + _currentLang;
    codeStore[oldKey] = code.value;
    _currentLang = e.target.value;
    const newKey = _currentQuestionId + '_' + _currentLang;
    code.value = codeStore[newKey] || '';
    lines();
  }
  highlightCode();
});
// Initialize _prevValue on load
$("#language")._prevValue = $("#language").value;
code.addEventListener("paste", (event) => {
  event.preventDefault();
});
// Character handling lives in exactly ONE listener (keydown), and nowhere else.
// Earlier this was split across a "beforeinput" listener (auto-pairing) and a
// separate "keydown" listener (Tab/Enter/closer-skip). On browsers where
// beforeinput's preventDefault() does not fully cancel native insertion
// (older embedded WebViews and some locked-down kiosk browsers used on
// school lab machines are the common offenders), BOTH listeners could act on
// the same keystroke: the browser inserted the raw character AND our code
// inserted its own pair, producing the duplicated "((", "{{", etc. that was
// reported. Keeping a single keydown+preventDefault handler is the
// universally reliable pattern (this is also what plain text editors use)
// and removes any chance of two handlers double-inserting the same key.
const OPEN_PAIRS = {"(": ")", "[": "]", "{": "}", "\"": "\"", "'": "'"};
const CLOSERS = new Set([")", "]", "}", "\"", "'"]);
code.addEventListener("keydown", (event) => {
  if (event.defaultPrevented) return;
  // Let IME composition (accented/CJK input) finish; do not intercept mid-composition.
  if (event.isComposing || event.keyCode === 229) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === "b") {
    event.preventDefault();
    return;
  }
  // The capture-phase security listener records Ctrl+B/Ctrl+V only once.
  // Copy is blocked during an exam but is not counted as a tab switch.
  if ((event.ctrlKey || event.metaKey) && ["v", "x", "t", "s", "p", "u", "r"].includes(key)) {
    event.preventDefault();
    return;
  }
  if (/^f[1-3]$/i.test(event.key)) {
    event.preventDefault();
    return;
  }
  if (event.key === "Tab") {
    event.preventDefault();
    replaceSelection("    ");
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    const beforeText = code.value.slice(0, code.selectionStart);
    const afterText = code.value.slice(code.selectionEnd);
    const before = beforeText.trimEnd();
    const language = $("#language")?.value || "python";
    let extra = "";
    if (language === "python" && /:\s*$/.test(before)) extra = "    ";
    if ((language === "java" || language === "c") && /\{\s*$/.test(before)) extra = "    ";
    
    if (beforeText.endsWith("{") && afterText.startsWith("}")) {
      const base = currentLineIndent();
      const insertExtra = extra || "    ";
      replaceSelection("\n" + base + insertExtra + "\n" + base, 1 + base.length + insertExtra.length);
      return;
    }
    
    replaceSelection("\n" + currentLineIndent() + extra);
    return;
  }
  // Typing a closing character right before an auto-inserted matching
  // closer just skips over it, instead of inserting a second one.
  if (event.key.length === 1 && CLOSERS.has(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey &&
      code.selectionStart === code.selectionEnd && code.value[code.selectionStart] === event.key) {
    event.preventDefault();
    code.selectionStart = code.selectionEnd = code.selectionStart + 1;
    return;
  }
  // Auto-pair an opening bracket/quote. This is the ONLY place that inserts
  // a pair - exactly one open + one close character, never more.
  if (event.key.length === 1 && OPEN_PAIRS[event.key] && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    const a = code.selectionStart;
    const b = code.selectionEnd;
    const selected = code.value.slice(a, b);
    if (selected) {
      // Wrap the current selection instead of collapsing it.
      code.setRangeText(event.key + selected + OPEN_PAIRS[event.key], a, b, "end");
      code.selectionStart = a + 1;
      code.selectionEnd = a + 1 + selected.length;
      lines();
    } else {
      replaceSelection(event.key + OPEN_PAIRS[event.key], 1);
    }
    return;
  }
  // Every other key (letters, digits, @ # + = ; : etc.) is left completely
  // alone here and falls through to the browser's normal single-character
  // insertion and normal Backspace/Delete behavior.
});
lines();

async function student() {
  show("#student");
  $("#studentName").textContent = me.name;
  questions = await api("/api/questions");
  fillQuestionSelect();
  $("#questionSelect").onchange = loadQ;
  loadQ();
  $("#joinExam").onclick = joinExam;
  $("#examKey").addEventListener("keydown", (e) => {
    if (e.key === "Enter") joinExam();
  });
  security();
  await refreshExam(true);
}
function fillQuestionSelect() {
  $("#questionSelect").innerHTML = questions.length ? questions.map((q) => `<option value="${q.id}">${esc(q.title)}</option>`).join("") : "<option>No question available</option>";
  $("#caseQuestion") && ($("#caseQuestion").innerHTML = questions.map((q) => `<option value="${q.id}">${esc(q.title)}</option>`).join(""));
}
let _currentQuestionId = null;
let _currentLang = null;
function loadQ() {
  const q = questions.find((item) => String(item.id) === $("#questionSelect").value);
  if (!q) return;
  const lang = $("#language");

  // Task 1+8: Determine the "new" question language (locked to question's language)
  const newQid = String(q.id);
  const allowedLangs = (q.language || "python").split(",");
  lang.innerHTML = allowedLangs.map(l => `<option value="${l}">${l.charAt(0).toUpperCase() + l.slice(1)}</option>`).join('');
  let newLang = allowedLangs.includes(lang.value) ? lang.value : allowedLangs[0];
  lang.value = newLang;

  // Task 1: Save current editor code into codeStore under old (question+language) key
  if (_currentQuestionId !== null && _currentLang !== null) {
    const oldKey = _currentQuestionId + '_' + _currentLang;
    codeStore[oldKey] = code.value;
  }

  // Task 8: Always lock language to question's required language
  lang.value = newLang;
  lang._prevValue = newLang;
  lang.disabled = (allowedLangs.length <= 1) && !!unlocked;  // Disable only if 1 language available or not unlocked

  // Task 1: Restore code for new question+language key
  const newKey = newQid + '_' + newLang;
  const isDifferentQuestion = newQid !== _currentQuestionId;
  const isDifferentLang = newLang !== _currentLang;

  if (isDifferentQuestion || isDifferentLang) {
    // Switching question or language — restore saved code (or empty if first visit)
    code.value = codeStore[newKey] || '';
    if (isDifferentQuestion) {
      // Clear scores/results only when switching questions, not language
      lastScore = 0;
      $("#testResults").innerHTML = '';
      $("#saveState").textContent = 'Ready';
    }
    lines();
  }

  _currentQuestionId = newQid;
  _currentLang = newLang;
  $("#questionText").textContent = q.prompt;
  highlightCode();
}
async function joinExam() {
  try {
    const res = await api("/api/exam/join", {method: "POST", body: JSON.stringify({access_code: $("#examKey").value})});
    try { await document.documentElement.requestFullscreen(); } catch (_) {}
    $("#gateMessage").textContent = "Exam unlocked.";
    // Task 4: Warning modal OK button - suppress violations and re-enter fullscreen
    const warnModal = $("#warningModal");
    const warnOkBtn = $("#warningOkBtn");
    if (warnModal) warnModal.classList.remove("hidden");
    if (warnOkBtn) {
      const handler = async () => {
        warnOkBtn.removeEventListener("click", handler);
        if (warnModal) warnModal.classList.add("hidden");
        // Suppress violations while re-entering fullscreen from the warning modal
        window._suppressViolations = true;
        try { await document.documentElement.requestFullscreen(); } catch (_) {}
        setTimeout(() => { window._suppressViolations = false; }, 2000);
      };
      warnOkBtn.addEventListener("click", handler);
    }
    if (res.exam_type === 'mcq') {
      window.isMcqExam = true;
      window._examType = 'mcq';
      show("#student-mcq");
      $("#studentMcqName").textContent = me.name;
      unlocked = true;
      await loadMcqQuestions();
      refreshMcqExam();
      return;
    }
    window._examType = 'coding';
    // Task 1+8: reset question tracking on new coding exam join
    _currentQuestionId = null;
    _currentLang = null;
    // Unlock language select (will be re-locked per question by loadQ)
    $("#language").disabled = false;
    await refreshExam(true);
  } catch (error) {
    $("#gateMessage").textContent = error.message;
  }
}
async function refreshExam(force = false) {
  const state = await api("/api/exam-state");
  if (me.role === "student") {
    // Task 2: For coding exam, require remaining>0. For MCQ-only, active is enough.
    const isCodingExam = (window._examType === 'coding');
    unlocked = isCodingExam
      ? Boolean(state.active && state.joined && !state.locked && state.remaining > 0)
      : Boolean(state.active && state.joined && !state.locked);
    if (!unlocked) $("#fsPrompt")?.classList.add("hidden");
    // Task 2: Show timer only for coding exam
    $("#examTimer").textContent = (state.active && isCodingExam) ? `Time left ${fmt(state.remaining)}` : (state.active ? "Exam active" : "Waiting");
    $("#illegalCount").textContent = `Tab switches: ${state.illegal_count || 0}`;
    $("#examGate").style.display = unlocked ? "none" : "grid";
    $(".exam-shell").classList.toggle("exam-key-only", !unlocked);
    $("#student").classList.toggle("exam-running", unlocked);
    if (state.locked) {
      setEditorLock(true, "Locked by supervisor");
      $("#output").textContent = "Exam locked because illegal activity crossed the allowed limit.";
    } else if (!state.active) {
      setEditorLock(true, "Exam not started");
    } else if (!state.joined) {
      setEditorLock(true, state.allowed === false ? "Not selected for this exam" : "Enter exam key");
    } else if (isCodingExam && state.remaining <= 0) {
      setEditorLock(true, "Time over");
      $("#output").textContent = "Exam time is over.";
    } else {
      setEditorLock(false);
      // Task 8: Re-lock language to current question
      if (_currentQuestionId) loadQ();
    }
    if (!refreshExam._questionTick) refreshExam._questionTick = 0;
    refreshExam._questionTick++;
    if (refreshExam._questionTick >= 5 && unlocked) {
      refreshExam._questionTick = 0;
      try {
        const newQuestions = await api("/api/questions");
        if (JSON.stringify(newQuestions) !== JSON.stringify(questions)) {
          questions = newQuestions;
          const currentVal = $("#questionSelect").value;
          fillQuestionSelect();
          if (currentVal && questions.find(q => String(q.id) === currentVal)) {
            $("#questionSelect").value = currentVal;
          }
          loadQ();
        }
      } catch(_) {}
    }
    clearTimeout(timerId);
    timerId = setTimeout(refreshExam, 1000);
  }
}
function security() {
  if (securityBound) return;
  securityBound = true;
  let lastSignalAt = 0;
  // Task 4: _suppressViolations flag prevents double-counting when returning from alert/fullscreen
  const record = (event, details = "") => {
    if (exam_finished || !unlocked) return;
    if (window._leavingExam) return;  // suppress violations while leaving
    if (window._suppressViolations) return;  // suppress while restoring fullscreen after warning
    const now = Date.now();
    // A tab change may produce visibilitychange + blur + fullscreenchange.
    // Treat the group as a single violation — 1500ms debounce.
    if (now - lastSignalAt < 1500) return;
    lastSignalAt = now;
    sendActivity(event, details);
  };
  document.addEventListener("visibilitychange", () => { if (document.hidden) record("tab_hidden"); });
  window.addEventListener("blur", () => record("window_blur"));
  window.addEventListener("resize", () => { if (innerWidth < 900 || innerHeight < 600) record("screen_resize"); });
  document.addEventListener("fullscreenchange", () => {
    if (document.fullscreenElement) { $("#fsPrompt")?.classList.add("hidden"); return; }
    if (!unlocked) return;
    record("fullscreen_exit");
    // Browsers only allow requestFullscreen() from a direct user gesture, so we
    // cannot silently re-enter fullscreen here. Show a blocking prompt instead;
    // the student's click on the resume button is the required gesture.
    $("#fsPrompt")?.classList.remove("hidden");
  });
  // Task 4: Extended key blocking - F1-F12, Alt, PrintScreen, Insert, Alt+Tab, Copilot, Escape
  // Keys that are BLOCKED (prevent default) but do NOT count as violations:
  //   Pure F keys that don't switch context (F1-F4, F6-F10) — just blocked, silent.
  // Keys that are BLOCKED and DO count as violations:
  //   Alt alone, Alt+Tab, PrintScreen, Escape, Meta/Win/Copilot, Fn, devtools combos, paste
  document.addEventListener("keydown", (event) => {
    if (!unlocked) return;
    const key = event.key;
    const keyL = key.toLowerCase();
    // F1-F12: always block, but only count dangerous ones (F5=refresh, F11=fullscreen toggle, F12=devtools)
    const isFKey = /^f([1-9]|1[0-2])$/i.test(key);
    // Alt alone or Alt+anything (could open browser/OS menus)
    const isAltAlone = key === 'Alt';
    const isAltCombo = event.altKey && key !== 'Alt';  // alt held with another key
    // PrintScreen
    const isPrtSc = key === 'PrintScreen';
    // Windows/Meta/Copilot key
    const isMeta = key === 'Meta' || key === 'OS' || key === 'Win' || key === 'Copilot';
    // Escape
    const isEsc = key === 'Escape';
    // Alt+Tab specifically
    const isAltTab = event.altKey && key === 'Tab';

    if (isFKey || isAltAlone || isAltCombo || isPrtSc || isMeta || isEsc) {
      event.preventDefault();
      event.stopPropagation();
      // Decide if this is a countable violation:
      // F1-F4, F6-F10 are just blocked silently (they mostly open help/browser chrome, low risk)
      // F5 (refresh), F11 (fullscreen toggle), F12 (devtools) ARE violations
      // Alt alone is a violation (could open OS task bar)
      // Alt+combo is a violation
      // PrintScreen is a violation
      // Escape is a violation (exits fullscreen)
      // Meta/Copilot is a violation
      const silentFKeys = new Set(['f1','f2','f3','f4','f6','f7','f8','f9','f10']);
      const isSilentF = isFKey && silentFKeys.has(keyL);
      if (!isSilentF) {
        record('blocked_key', key);
      }
    }
    // Block Ctrl+V (paste=violation), Ctrl+C/U/S/P/B/T/R (prevent copy/source/print etc.)
    if ((event.ctrlKey || event.metaKey) && ['v','c','u','s','p','b','t','r'].includes(keyL)) {
      event.preventDefault();
      event.stopPropagation();
      if (keyL === 'v') record('blocked_paste', 'ctrl_v');
    }
    // Block Ctrl+Shift+I/J/C (DevTools)
    if (event.ctrlKey && event.shiftKey && ['i','j','c'].includes(keyL)) {
      event.preventDefault();
      event.stopPropagation();
      record('blocked_key', 'devtools');
    }
  }, true);
  // Task 4: Three-finger touchpad swipe detection with proper gesture thresholds
  let touchStartPositions = [];
  let gestureInProgress = false;
  let lastGestureAt = 0;

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length === 3) {
      touchStartPositions = Array.from(e.touches).map(t => ({ x: t.clientX, y: t.clientY }));
      gestureInProgress = false;
    } else {
      touchStartPositions = [];
    }
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 3 || touchStartPositions.length !== 3 || gestureInProgress) return;
    const now = Date.now();
    if (now - lastGestureAt < 2000) return;
    let totalDx = 0, totalDy = 0;
    let allMoved = true;
    const MIN_DISTANCE = 30;
    Array.from(e.touches).forEach((t, i) => {
      const dx = t.clientX - touchStartPositions[i].x;
      const dy = t.clientY - touchStartPositions[i].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 10) allMoved = false;
      totalDx += dx;
      totalDy += dy;
    });
    if (!allMoved) return;
    const avgDist = Math.sqrt((totalDx/3) ** 2 + (totalDy/3) ** 2);
    if (avgDist >= MIN_DISTANCE) {
      gestureInProgress = true;
      lastGestureAt = now;
      record('three_finger_gesture', 'touchpad_swipe');
    }
  }, { passive: true });

  document.addEventListener('touchend', () => {
    touchStartPositions = [];
    gestureInProgress = false;
  }, { passive: true });

  document.addEventListener("contextmenu", (event) => { if (unlocked) event.preventDefault(); });
  document.addEventListener("copy", (event) => { if (unlocked) event.preventDefault(); });
  window.addEventListener("beforeunload", () => { if (unlocked) navigator.sendBeacon("/api/activity", new Blob([JSON.stringify({event:"attempt_close"})], {type:"application/json"})); });
}
async function sendActivity(event, details = "") {
  if (!unlocked) return;
  try {
    const data = await api("/api/activity", {method: "POST", body: JSON.stringify({event, details})});
    $("#illegalCount").textContent = `Tab switches: ${data.illegal_count || 0}`;
    if (data.ignored) return;
    if (data.locked) {
      // 5th violation: lock message, no fullscreen needed
      alert("Fifth violation: the exam has been submitted/locked by the security policy.");
      await refreshExam(true);
      return;
    }
    // Task 4: Before showing warning alert, suppress further violations to prevent
    // the alert dismiss + focus-return from triggering a new blur/visibilitychange event.
    window._suppressViolations = true;
    const warning = ["", "First warning", "Second warning", "Third warning", "Fourth warning"][data.illegal_count] || "Warning";
    $("#fsPrompt")?.classList.add("hidden");  // hide the fs prompt if shown
    alert(`${warning}: Violation detected (${data.illegal_count}/5). Return to fullscreen to continue.`);
    // After alert dismissed — immediately re-enter fullscreen (alert OK = user gesture)
    try { await document.documentElement.requestFullscreen(); } catch(_) {}
    // Keep suppressing for 2s to absorb the focus-return blur/visibilitychange event
    setTimeout(() => { window._suppressViolations = false; }, 2000);
    if (document.fullscreenElement) {
      $("#fsPrompt")?.classList.add("hidden");
    } else {
      // Auto fullscreen failed — show the Return to Fullscreen button
      $("#fsPrompt")?.classList.remove("hidden");
    }
  } catch {}
}

let live = null;
function bindTerminal() {
  live = $("#termLive");
  live.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !ws || !running) return;
    event.preventDefault();
    const value = live.textContent;
    live.textContent = "";
    $("#output").insertBefore(document.createTextNode(value + "\n"), live);
    ws.send(JSON.stringify({action: "input", data: value}));
  });
  live.focus();
}
function writeTerminal(text) {
  $("#output").insertBefore(document.createTextNode(text), live);
  $("#output").scrollTop = $("#output").scrollHeight;
}
function runCode() {
  if (running || !unlocked) return;
  running = true;
  $("#status").textContent = "RUNNING";
  $("#output").innerHTML = '<span id="termLive" class="term-live" contenteditable="true" spellcheck="false"></span>';
  bindTerminal();
  const socket = new WebSocket((location.protocol === "https:" ? "wss" : "ws") + "://" + location.host + "/ws/run");
  ws = socket;
  socket.onopen = () => socket.send(JSON.stringify({action: "start", language: $("#language").value, code: code.value}));
  socket.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.data) writeTerminal(msg.data);
    if (msg.type === "compile_error") {
      running = false;
      $("#status").textContent = "COMPILE ERROR";
      writeTerminal(msg.data);
      live.contentEditable = "false";
      ws = null;
      socket.close();
    }
    if (msg.type === "exit") {
      running = false;
      $("#status").textContent = `EXIT ${msg.code} - ${msg.time_ms} ms`;
      live.contentEditable = "false";
      ws = null;
      socket.close();
    }
  };
  socket.onerror = () => {
    if (ws !== socket || !running) return;
    running = false;
    $("#status").textContent = "RUNNER ERROR";
    writeTerminal("\nUnable to reach the local runner. Check that the server is running.");
    if (live) live.contentEditable = "false";
  };
}
async function verifyCode() {
  const q = questions.find((item) => String(item.id) === $("#questionSelect").value);
  if (!q || !unlocked) return false;
  lastScore = 0;
  try {
    const data = await api("/api/verify", {method: "POST", body: JSON.stringify({question_id: q.id, code: code.value, language: $("#language").value})});
    lastScore = data.score;
    $("#testResults").innerHTML = `<b>Score: ${data.score}</b>` + data.results.map((r) => `<div class="${r.passed ? "ok" : "bad"}"><span>${esc(r.name)}</span><span>${r.passed ? "Accepted" : "Failed"}</span><span>${r.visible ? `${esc(r.output)} / ${esc(r.expected)}` : "Hidden test case"}</span><span>${r.marks} marks</span></div>`).join("");
    return true;
  } catch (error) {
    $("#testResults").innerHTML = `<div class="bad">${esc(error.message)}</div>`;
    return false;
  }
}
async function submitCode() {
  const q = questions.find((item) => String(item.id) === $("#questionSelect").value);
  if (!q || !unlocked) return;
  const verified = await verifyCode();
  if (!verified) return;
  const res = await api("/api/submit", {method: "POST", body: JSON.stringify({question_id: q.id, code: code.value, language: $("#language").value, score: lastScore})});
  $("#saveState").textContent = "Submitted";
  // Task 1: Show live score feedback so student knows their score was saved
  if (res.live_score !== undefined) {
    $("#testResults").innerHTML = `<div class="ok"><b>Submitted! Live score: ${res.live_score} / ${lastScore}</b></div>` + ($("#testResults").innerHTML || '');
  }
}
async function leaveExam() {
  if (!unlocked) return;
  window._leavingExam = true;  // suppress tab-switch counting while leaving prompt is open
  const promptEl = document.getElementById("leavePrompt");
  if (promptEl) promptEl.classList.remove("hidden");
}

document.getElementById("leaveNoBtn")?.addEventListener("click", () => {
  document.getElementById("leavePrompt")?.classList.add("hidden");
  window._leavingExam = false;  // re-enable tracking if student cancels
});

document.getElementById("leaveYesBtn")?.addEventListener("click", async () => {
  document.getElementById("leavePrompt")?.classList.add("hidden");
  exam_finished = true;
  try {
    await api("/api/exam/student-exit", {method: "POST"});
    unlocked = false;
    setEditorLock(true, "Exam ended");
    document.getElementById("output").textContent = "Your exam session has ended.";
    try { await document.exitFullscreen(); } catch (_) {}
    await refreshExam(true);
  } catch (error) {
    alert(error.message);
  }
});

async function teacher() {
  show("#teacher");
  showTab("tab-exam");
  $("#teacherName").textContent = me.name;
  await loadTeacherQuestions();
  $("#questionForm").onsubmit = async (event) => {
    event.preventDefault();
    const getLangs = () => Array.from(document.querySelectorAll('input[name="qlang"]:checked')).map(c => c.value).join(',') || 'python';
    const payload = {title: $("#qtitle").value, prompt: $("#qprompt").value, language: getLangs()};
    const editId = $("#questionEditId").value;
    if (editId) {
      await api(`/api/questions/${editId}`, {method: "PUT", body: JSON.stringify(payload)});
    } else {
      await api("/api/questions", {method: "POST", body: JSON.stringify(payload)});
    }
    event.target.reset();
    $("#questionEditId").value = "";
    $("#questionSaveButton").textContent = "Publish / Update";
    await loadTeacherQuestions();
  };
  $("#questionCancelEdit").onclick = () => {
    $("#questionForm").reset();
    $("#questionEditId").value = "";
    $("#questionSaveButton").textContent = "Publish / Update";
  };
  // Task 2: Wire up question CSV/Excel import
  if ($("#questionImportForm")) {
    $("#questionImportForm").onsubmit = async (event) => {
      event.preventDefault();
      const file = $("#questionFile").files[0];
      if (!file) return;
      const form = new FormData(); form.append("file", file);
      const response = await fetch("/api/questions/import", {method: "POST", body: form});
      const data = await response.json();
      alert(response.ok ? `${data.imported} questions imported with test cases.` : data.error);
      if (response.ok) { event.target.reset(); await loadTeacherQuestions(); }
    };
  }
  $("#testCaseForm").onsubmit = async (event) => {
    event.preventDefault();
    const payload = {question_id: $("#caseQuestion").value, input_data: $("#caseInput").value, expected_output: $("#caseOutput").value, marks: $("#caseMarks").value, visible: $("#caseVisible").checked};
    const editId = $("#caseEditId").value;
    await api(editId ? `/api/test-cases/${editId}` : "/api/test-cases", {method: editId ? "PUT" : "POST", body: JSON.stringify(payload)});
    event.target.reset();
    $("#caseEditId").value = "";
    $("#caseSaveButton").textContent = "Add test case";
    $("#caseCancelEdit").classList.add("hidden");
    await loadCases();
  };
  $("#caseCancelEdit").onclick = () => { $("#testCaseForm").reset(); $("#caseEditId").value = ""; $("#caseSaveButton").textContent = "Add test case"; $("#caseCancelEdit").classList.add("hidden"); };
  $("#caseQuestion").onchange = loadCases;
  
  $("#mcqForm").onsubmit = async (event) => {
    event.preventDefault();
    const payload = {question: $("#mcqQuestion").value, option_a: $("#mcqOptionA").value, option_b: $("#mcqOptionB").value, option_c: $("#mcqOptionC").value, option_d: $("#mcqOptionD").value, correct_option: $("#mcqCorrectOption").value, marks: $("#mcqMarks").value, time_limit: $("#mcqTimeLimit").value};
    const editId = $("#mcqEditId").value;
    await api(editId ? `/api/mcqs/${editId}` : "/api/mcqs", {method: editId ? "PUT" : "POST", body: JSON.stringify(payload)});
    event.target.reset();
    $("#mcqEditId").value = "";
    $("#mcqSaveButton").textContent = "Add MCQ";
    $("#mcqCancelEdit").classList.add("hidden");
    await loadMCQs();
  };
  $("#mcqCancelEdit").onclick = () => { $("#mcqForm").reset(); $("#mcqEditId").value = ""; $("#mcqSaveButton").textContent = "Add MCQ"; $("#mcqCancelEdit").classList.add("hidden"); };
  await loadMCQs();

  // Two separate buttons for Coding and MCQ exams
  $("#startCodingBtn").onclick = async () => {
    const mins = $("#minutes").value || 60;
    try {
      const data = await api("/api/exam/start_coding", {method: "POST", body: JSON.stringify({minutes: parseInt(mins)})});
      $("#codingCodeDisplay").style.display = "block";
      $("#codingCodeValue").textContent = data.access_code;
      $("#examCode").textContent = "Coding exam is now active.";
    } catch(e) { alert(e.message); }
  };
  $("#startMcqBtn").onclick = async () => {
    try {
      const data = await api("/api/exam/start_mcq", {method: "POST", body: JSON.stringify({})});
      $("#mcqCodeDisplay").style.display = "block";
      $("#mcqCodeValue").textContent = data.mcq_access_code;
      $("#examCode").textContent = "MCQ exam is now active.";
    } catch(e) { alert(e.message); }
  };
  $("#stopExam").onclick = async () => {
    await api("/api/exam/stop", {method: "POST", body: JSON.stringify({})});
    $("#examCode").textContent = "Exam stopped.";
  };
  $("#clearKeysBtn").onclick = async () => {
    if (!confirm("Clear previously generated exam keys?")) return;
    await api("/api/exam/clear_keys", {method: "POST", body: JSON.stringify({})});
    $("#codingCodeDisplay").style.display = "none";
    $("#mcqCodeDisplay").style.display = "none";
    $("#codingCodeValue").textContent = "-";
    $("#mcqCodeValue").textContent = "-";
    $("#examCode").textContent = "Exam keys cleared.";
  };
  $("#importForm").onsubmit = async (event) => {
    event.preventDefault();
    const form = new FormData();
    form.append("file", $("#studentFile").files[0]);
    const response = await fetch("/api/students/import", {method: "POST", body: form});
    const data = await response.json();
    alert(response.ok ? `${data.imported} students imported.` : data.error);
    if (response.ok) { event.target.reset(); await loadStudents(); }
    dashboard();
  };
  if ($("#mcqImportForm")) {
    $("#mcqImportForm").onsubmit = async (event) => {
      event.preventDefault();
      const form = new FormData();
      form.append("file", $("#mcqFile").files[0]);
      const response = await fetch("/api/mcqs/import", {method: "POST", body: form});
      const data = await response.json();
      alert(response.ok ? `${data.imported} MCQs imported.` : data.error);
      if (response.ok) { event.target.reset(); await loadMCQs(); }
    };
  }
  $("#studentManualForm").onsubmit = async (event) => {
    event.preventDefault();
    await api("/api/students", {method: "POST", body: JSON.stringify({name: $("#studentFullName").value, username: $("#studentRegisterNumber").value, register_number: $("#studentRegisterNumber").value, department: $("#studentDepartment").value, year: $("#studentYear").value, semester: $("#studentSemester").value, section: $("#studentSection").value, password: $("#studentPassword").value})});
    event.target.reset();
    alert("Student saved.");
    await loadStudents();
    dashboard();
  };
  $("#studentSearch").oninput = renderStudents;
  await loadStudents();
  dashboard();
  // Auto-refresh activity every 5 seconds
  setInterval(() => {
    if (!document.hidden && !document.getElementById("teacher").classList.contains("hidden")) {
      dashboard();
    }
  }, 5000);
  const state = await api("/api/exam-state");
  if (state.active) {
    if (state.access_code) { $("#codingCodeDisplay").style.display="block"; $("#codingCodeValue").textContent=state.access_code; }
    if (state.mcq_access_code) { $("#mcqCodeDisplay").style.display="block"; $("#mcqCodeValue").textContent=state.mcq_access_code; }
    $("#examCode").textContent = "Exam is active.";
  }
}
async function loadTeacherQuestions() {
  questions = await api("/api/questions");
  fillQuestionSelect();
  renderTeacherQuestions();
  await loadCases();
}
function renderTeacherQuestions() {
  const target = $("#teacherQuestionList");
  if (!target) return;
  // Task 2: Add Delete button to each question
  target.innerHTML = questions.length ? questions.map((q) => `<div class="question-row"><span><b>${esc(q.title)}</b><small>${esc(q.language)}</small></span><div style="display:flex;gap:6px;"><button type="button" onclick="editQuestion(${q.id})">Edit</button><button type="button" style="color:var(--danger);" onclick="deleteQuestion(${q.id})">Delete</button></div></div>`).join("") : "No questions published yet.";
}
// Task 2: Delete question
window.deleteQuestion = async (id) => {
  if (!confirm('Delete this question and its test cases?')) return;
  await fetch(`/api/questions/${id}`, {method:'DELETE'});
  await loadTeacherQuestions();
};
function editQuestion(id) {
  const q = questions.find((item) => item.id === id);
  if (!q) return;
  $("#questionEditId").value = q.id;
  $("#qtitle").value = q.title;
  const arr = (q.language || "python").split(',');
  document.querySelectorAll('input[name="qlang"]').forEach(c => c.checked = arr.includes(c.value));
  $("#qprompt").value = q.prompt;
  $("#questionSaveButton").textContent = "Update question";
}
async function loadCases() {
  const id = $("#caseQuestion").value;
  if (!id) return $("#caseList").innerHTML = "No question selected.";
  const cases = await api(`/api/test-cases/${id}`);
  // Task 6: Add Delete button to each test case
  $("#caseList").innerHTML = cases.length ? cases.map((c, i) =>
    `<div class="case-row">
      <b>Case ${i + 1}</b>
      <span>${c.visible ? "Visible" : "Hidden"}</span>
      <span>${c.marks} marks</span>
      <span style="font-size:0.8em;color:var(--muted)">In: ${esc(String(c.input_data||'').slice(0,30))} | Out: ${esc(String(c.expected_output||'').slice(0,30))}</span>
      <div style="display:flex;gap:6px">
        <button type="button" onclick="editCase(${c.id})">Edit</button>
        <button type="button" style="color:var(--danger)" onclick="deleteCase(${c.id})">Delete</button>
      </div>
    </div>`
  ).join("") : "No test cases yet.";
}
// Task 6: Delete test case
window.deleteCase = async (id) => {
  if (!confirm('Delete this test case?')) return;
  await api(`/api/test-cases/${id}`, {method: 'DELETE'});
  await loadCases();
};
function editCase(id) {
  api(`/api/test-cases/${$("#caseQuestion").value}`).then((cases) => {
    const c = cases.find((item) => item.id === id); if (!c) return;
    $("#caseEditId").value = c.id; $("#caseInput").value = c.input_data || ""; $("#caseOutput").value = c.expected_output || ""; $("#caseMarks").value = c.marks; $("#caseVisible").checked = Boolean(c.visible); $("#caseSaveButton").textContent = "Update test case"; $("#caseCancelEdit").classList.remove("hidden");
  });
}
async function loadMCQs() {
  const mcqs = await api("/api/mcqs");
  $("#mcqList").innerHTML = mcqs.length ? mcqs.map(m => `<div class="case-row"><b>${esc(m.question)}</b><span>Answer: ${m.correct_option.toUpperCase()}</span><div><button type="button" onclick="editMCQ(${m.id})">Edit</button><button type="button" style="margin-left:6px; color:var(--danger);" onclick="deleteMCQ(${m.id})">Delete</button></div></div>`).join("") : "No MCQs added.";
}
window.deleteMCQ = async (id) => {
  if (!confirm("Are you sure you want to delete this MCQ?")) return;
  const res = await fetch(`/api/mcqs/${id}`, { method: "DELETE" });
  if (res.ok) { alert("MCQ deleted."); await loadMCQs(); }
  else { const data = await res.json(); alert(data.error || "Error deleting."); }
};
window.editMCQ = (id) => {
  api("/api/mcqs").then(mcqs => {
    const m = mcqs.find(item => item.id === id); if (!m) return;
    $("#mcqEditId").value = m.id;
    $("#mcqQuestion").value = m.question;
    $("#mcqOptionA").value = m.option_a; $("#mcqOptionB").value = m.option_b;
    $("#mcqOptionC").value = m.option_c; $("#mcqOptionD").value = m.option_d;
    $("#mcqCorrectOption").value = m.correct_option;
    $("#mcqMarks").value = m.marks || 1;
    $("#mcqTimeLimit").value = m.time_limit || 30;
    $("#mcqSaveButton").textContent = "Update MCQ";
    $("#mcqCancelEdit").classList.remove("hidden");
  });
};
let teacherDashboardData = [];
// Shared dashboard fetch — works for both teacher and admin
async function dashboard() {
  teacherDashboardData = await api("/api/dashboard");
  renderDashboard();
}
function renderDashboard() {
  const data = teacherDashboardData;
  // Task 1: Build activity table — always show real score values, never stuck on 'Pending'
  // A student is only 'Pending' if they have ZERO submissions AND no final_score recorded.
  const activityHtml = `<table><tr><th>Student</th><th>Submissions</th><th>Coding Score</th><th>MCQ Score</th><th>Violations</th><th>Latest activity</th></tr>${data.map((s) => {
    // Show actual coding score; only show 'Pending' if truly no data yet
    const codingDisplay = (s.submissions === 0 && s.score === 0 && s.pending) ? 'Pending' : s.score;
    return `<tr><td>${esc(s.name)}<br><small>${esc(s.username)}</small></td><td>${s.submissions}</td><td>${codingDisplay}</td><td>${s.mcq_score !== undefined && s.mcq_score !== null ? s.mcq_score : 0}</td><td>${s.illegal_count}</td><td>${s.activity.map((a) => `${esc(a.event)} - ${esc(a.created_at)}`).join("<br>") || "-"}</td></tr>`;
  }).join("")}</table>`;
  if ($("#activity")) $("#activity").innerHTML = activityHtml;
  if ($("#adminActivity")) $("#adminActivity").innerHTML = activityHtml;
  // Render leaderboard — support both teacher and admin panels
  const panels = [
    {searchId:'#leaderboardClassSearch', tbodyId:'#leaderboardTableBody'},
    {searchId:'#adminLeaderboardClassSearch', tbodyId:'#adminLeaderboardTableBody'}
  ];
  panels.forEach(({searchId, tbodyId}) => {
    const tbody = $(tbodyId);
    if (!tbody) return;
    const searchVal = ($(searchId)?.value || '').trim().toLowerCase();
    // Task 5: Dynamic partial filter — match dept, section, combined class_name, or register number
    const filtered = searchVal ? data.filter(s => {
      const dept = (s.department || '').toLowerCase();
      const sec = (s.section || '').toLowerCase();
      const cls = (s.class_name || '').toLowerCase();
      const reg = (s.register_number || s.username || '').toLowerCase();
      return cls.includes(searchVal) || dept.includes(searchVal) || sec.includes(searchVal) || reg.includes(searchVal);
    }) : data;
    const sorted = [...filtered].sort((a,b) => {
      const sA = (a.score||0) + (a.mcq_score||0);
      const sB = (b.score||0) + (b.mcq_score||0);
      if (sB !== sA) return sB - sA;
      return (a.total_time||0) - (b.total_time||0);
    });
    // Task 1: Show real scores in leaderboard; only show 'Pending' when truly no data
    tbody.innerHTML = sorted.map((s, i) => {
      const trulyPending = s.submissions === 0 && s.score === 0 && s.pending;
      const cs = trulyPending ? 'Pending' : `${s.score} / ${s.coding_total ?? '?'}`;
      const ms = `${s.mcq_score||0} / ${s.mcq_total ?? '?'}`;
      return `<tr><td>${i+1}</td><td>${esc(s.name)}</td><td>${esc(s.register_number || s.username)}</td><td>${esc(s.department || '-')}</td><td>${esc(s.section || '-')}</td><td>${s.total_time||0}s</td><td>${cs}</td><td>${ms}</td></tr>`;
    }).join("");
  });
}
if ($("#leaderboardClassSelect")) $("#leaderboardClassSelect").addEventListener("change", renderDashboard);
if ($("#adminLeaderboardClassSelect")) $("#adminLeaderboardClassSelect").addEventListener("change", renderDashboard);
// Download leaderboard - format: 'csv' or 'xlsx', works for both teacher and admin
window.downloadLeaderboard = (format = 'csv', isAdmin = false) => {
  const searchId = isAdmin ? '#adminLeaderboardClassSearch' : '#leaderboardClassSearch';
  const cls = $(searchId)?.value || '';
  const url = `/api/leaderboard/download?class=${encodeURIComponent(cls)}&sort=desc&format=${format}`;
  const ext = format === 'xlsx' ? 'xlsx' : 'csv';
  const safe = cls.replace(/[^a-zA-Z0-9_-]/g,'_') || 'overall';
  const a = document.createElement('a'); a.href = url; a.download = `${safe}_leaderboard.${ext}`; a.click();
};

async function loadStudents() {
  const target = $("#studentList");
  if (!target) return;
  teacherStudents = await api("/api/students");
  renderStudents();
}
function renderStudents() {
  const target = $("#studentList");
  if (!target) return;
  const query = ($("#studentSearch")?.value || "").toLowerCase();
  const list = teacherStudents.filter((s) => `${s.name} ${s.username} ${s.register_number} ${s.department}`.toLowerCase().includes(query));
  target.innerHTML = list.length ? list.map((s) => `<div class="student-row"><div><b>${esc(s.name)}</b><small>${esc(s.register_number || s.username)} · ${esc(s.department || "No department")}</small><small>${esc(s.year || "")} ${esc(s.semester || "")} ${esc(s.section || "")}</small></div><div class="row-actions"><button data-edit="${s.id}">Edit</button><button data-access="${s.id}">${s.allowed ? "Allowed" : "Blocked"}</button><button data-reset="${s.id}">Reset</button><button data-delete="${s.id}">Delete</button></div></div>`).join("") : "No matching students.";
  target.querySelectorAll("button[data-edit]").forEach((b) => b.onclick = () => editStudent(Number(b.dataset.edit)));
  target.querySelectorAll("button[data-access]").forEach((b) => b.onclick = () => toggleStudentAccess(Number(b.dataset.access)));
  target.querySelectorAll("button[data-reset]").forEach((b) => b.onclick = () => resetStudentPassword(Number(b.dataset.reset)));
  target.querySelectorAll("button[data-delete]").forEach((b) => b.onclick = () => removeStudent(Number(b.dataset.delete)));
}
async function editStudent(id) {
  const s = teacherStudents.find((item) => item.id === id); if (!s) return;
  const name = prompt("Student name", s.name); if (name === null) return;
  const username = prompt("Username / register number", s.username); if (username === null) return;
  const department = prompt("Department", s.department || ""); if (department === null) return;
  const year = prompt("Year", s.year || ""); if (year === null) return;
  const semester = prompt("Semester", s.semester || ""); if (semester === null) return;
  const section = prompt("Section", s.section || ""); if (section === null) return;
  await api(`/api/students/${id}`, {method:"PUT", body:JSON.stringify({name,username,register_number:username,department,year,semester,section})});
  await loadStudents();
}
async function toggleStudentAccess(id) {
  const s = teacherStudents.find((item) => item.id === id); if (!s) return;
  await api(`/api/students/${id}/access`, {method:"POST",body:JSON.stringify({allowed:!s.allowed})}); await loadStudents();
}
async function resetStudentPassword(id) {
  const password = prompt("New password (minimum 4 characters)"); if (!password) return;
  await api(`/api/students/${id}/reset-password`, {method:"POST",body:JSON.stringify({password})}); alert("Password reset.");
}
async function removeStudent(id) {
  if (!confirm("Delete this student account?")) return;
  await api(`/api/students/${id}`, {method:"DELETE"}); await loadStudents();
}

async function admin() {
  show("#admin");
  showTab("tab-admin-teachers");
  $("#adminName").textContent = me.name;
  $("#teacherAccessForm").onsubmit = async (event) => {
    event.preventDefault();
    await api("/api/admin/teachers", {method: "POST", body: JSON.stringify({name: $("#teacherFullName").value, username: $("#teacherUserName").value, password: $("#teacherPassword").value})});
    event.target.reset();
    await loadAdminUsers();
  };
  $("#teacherImportForm").onsubmit = async (event) => {
    event.preventDefault();
    const file = $("#teacherFile").files[0];
    if (!file) return;
    const form = new FormData(); form.append("file", file);
    const response = await fetch("/api/admin/teachers/import", {method: "POST", body: form});
    const data = await response.json();
    alert(response.ok ? `${data.imported} teachers imported or updated.` : data.error);
    if (response.ok) { event.target.reset(); await loadAdminUsers(); }
  };
  await loadAdminUsers();
  // Task 6: Load activity + leaderboard data for admin (same as teacher dashboard)
  await dashboard();
  // Auto-refresh admin panel every 5 seconds
  setInterval(() => {
    if (!document.hidden && !document.getElementById("admin").classList.contains("hidden")) {
      loadAdminUsers();
      dashboard();
    }
  }, 5000);
}
async function loadAdminUsers() {
  const users = await api("/api/admin/users");
  $("#adminUsers").innerHTML = `<table><tr><th>Name</th><th>Username</th><th>Role</th><th>Actions</th></tr>${users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.username)}</td><td>${esc(u.role)}</td><td>${u.role==='teacher' ? `<div class="row-actions"><button onclick="editTeacher(${u.id}, '${esc(u.name).replace(/'/g, "\\'")}', '${esc(u.username).replace(/'/g, "\\'")}')">Edit</button> <button style="color:var(--danger);border-color:var(--danger);" onclick="deleteTeacher(${u.id})">Delete</button></div>` : ''}</td></tr>`).join("")}</table>`;
}
window.editTeacher = async (id, oldName, oldUsername) => {
  const name = prompt("Teacher name", oldName); if (!name) return;
  const username = prompt("Teacher username", oldUsername); if (!username) return;
  const password = prompt("New password (leave blank to keep current)");
  await api(`/api/admin/teachers/${id}`, {method: "POST", body: JSON.stringify({name, username, password: password || ""})});
  await loadAdminUsers();
};
window.deleteTeacher = async (id) => {
  if (!confirm("Are you sure you want to delete this teacher?")) return;
  await api(`/api/teachers/${id}`, {method: "DELETE"});
  await loadAdminUsers();
};

setTimeout(() => $("#intro")?.remove(), 3000);

// Task 2: MCQ done - go back to student coding exam gate page
window.mcqDone = () => {
  unlocked = false;
  window.isMcqExam = false;
  clearInterval(mcqInterval);
  show("#student");
  $("#examGate").style.display = "grid";
  $("#examKey").value = "";
  $("#gateMessage").textContent = "MCQ completed! Enter a coding exam key if available.";
  $("#examTimer").textContent = "Waiting";
};

// Password settings modal
window.showPasswordModal = () => {
  const m = document.getElementById("passwordModal");
  if (m) m.classList.remove("hidden");
};
window.savePassword = async () => {
  const pw = document.getElementById("newPassword")?.value;
  if (!pw || pw.length < 4) { alert("Password must be at least 4 characters."); return; }
  try {
    await api("/api/change_password", {method: "POST", body: JSON.stringify({password: pw})});
    alert("Password updated successfully!");
    document.getElementById("passwordModal").classList.add("hidden");
    document.getElementById("newPassword").value = "";
  } catch(e) { alert("Failed: " + e.message); }
};

function initSlider() {
  const slider = $("#collegeSlider");
  if (!slider) return;
  let images = [];
  for (let i = 1; i <= 7; i++) {
    let img = document.createElement("img");
    img.src = `/static/img/college/campus-${i}.jpg`;
    img.onerror = () => { img.remove(); };
    img.onload = () => {
      images.push(img);
      slider.appendChild(img);
      if (images.length === 1) img.classList.add("active");
    };
  }
  let currentIdx = 0;
  setInterval(() => {
    if (images.length <= 1) return;
    images[currentIdx].classList.remove("active");
    currentIdx = (currentIdx + 1) % images.length;
    images[currentIdx].classList.add("active");
  }, 5000);
}

(function particles() {
  const canvas = $("#bg-canvas");
  const ctx = canvas.getContext("2d");
  let stars = [];
  let mx = -999, my = -999;
  function resize() {
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    stars = Array.from({length: 150}, () => ({
      x: (Math.random() - 0.5) * canvas.width * 2,
      y: (Math.random() - 0.5) * canvas.height * 2,
      z: Math.random() * 1000
    }));
  }
  addEventListener("resize", resize);
  addEventListener("pointermove", (event) => { mx = event.clientX; my = event.clientY; });
  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    stars.forEach((star) => {
      star.z -= 1.5;
      if (star.z <= 0) {
        star.z = 1000;
        star.x = (Math.random() - 0.5) * canvas.width * 2;
        star.y = (Math.random() - 0.5) * canvas.height * 2;
      }
      const scale = 500 / star.z;
      const px = cx + (star.x - (mx - cx) * 0.5) * scale;
      const py = cy + (star.y - (my - cy) * 0.5) * scale;
      if (px >= 0 && px <= canvas.width && py >= 0 && py <= canvas.height) {
        const size = Math.max(0.1, 2 * scale);
        const alpha = Math.min(1, Math.max(0.1, 1 - star.z / 1000));
        ctx.fillStyle = `rgba(100, 200, 255, ${alpha})`;
        ctx.beginPath();
        ctx.arc(px, py, size, 0, 7);
        ctx.fill();
      }
    });
    requestAnimationFrame(tick);
  }
  resize();
  tick();
})();
let adminStudents = [];
async function loadAdminStudents() {
  try { adminStudents = await api("/api/students"); } catch (e) {}
}
function renderAdminStudents() {
  const query = $("#adminStudentSearch").value.toLowerCase();
  if (query.length < 2) return;
  const s = adminStudents.find(x => x.username.toLowerCase() === query || (x.register_number && x.register_number.toLowerCase() === query));
  if (s) {
    $("#adminStudentEditFields").style.display = "block";
    $("#adminEditId").value = s.id;
    $("#adminEditName").value = s.name;
    $("#adminEditUsername").value = s.username;
    $("#adminEditRegNo").value = s.register_number || s.username;
    $("#adminEditDept").value = s.department || "";
    $("#adminEditYear").value = s.year || "";
    $("#adminEditSem").value = s.semester || "";
    $("#adminEditSec").value = s.section || "";
    $("#adminEditPassword").value = "";
  } else {
    $("#adminStudentEditFields").style.display = "none";
  }
}

if ($("#adminStudentSearch")) {
    $("#adminStudentSearch").oninput = renderAdminStudents;
    $("#adminCancelEditBtn").onclick = () => { $("#adminStudentEditFields").style.display = "none"; $("#adminStudentSearch").value = ""; };
    $("#adminSaveStudentBtn").onclick = async () => {
        const id = $("#adminEditId").value;
        const data = {
            name: $("#adminEditName").value,
            username: $("#adminEditUsername").value,
            register_number: $("#adminEditRegNo").value,
            department: $("#adminEditDept").value,
            year: $("#adminEditYear").value,
            semester: $("#adminEditSem").value,
            section: $("#adminEditSec").value,
            password: $("#adminEditPassword").value
        };
        await api(`/api/admin/students/${id}`, {method: "PUT", body: JSON.stringify(data)});
        alert("Student updated.");
        $("#adminStudentEditFields").style.display = "none";
        $("#adminStudentSearch").value = "";
        await loadAdminStudents();
    };
}

let mcqQuestions = [];
let currentMcqIndex = 0;
let mcqTimeRemaining = 0;
let mcqInterval = null;

async function loadMcqQuestions() {
    mcqQuestions = await api("/api/mcqs");
    currentMcqIndex = 0;
    if (mcqQuestions.length > 0) {
        $("#mcqContainer").style.display = "block";
        $("#mcqFinished").style.display = "none";
        renderMcqQuestion();
    } else {
        $("#mcqContainer").style.display = "none";
        $("#mcqFinished").style.display = "block";
    }
}

function renderMcqQuestion() {
    if (currentMcqIndex >= mcqQuestions.length) {
        $("#mcqContainer").style.display = "none";
        $("#mcqFinished").style.display = "block";
        clearInterval(mcqInterval);
        return;
    }
    const q = mcqQuestions[currentMcqIndex];
    $("#mcqQuestionText").textContent = q.question;
    $("#mcqTextA").textContent = q.option_a;
    $("#mcqTextB").textContent = q.option_b;
    $("#mcqTextC").textContent = q.option_c;
    $("#mcqTextD").textContent = q.option_d;
    mcqTimeRemaining = q.time_limit || 30;
    
    clearInterval(mcqInterval);
    updateMcqTimerDisplay();
    mcqInterval = setInterval(() => {
        mcqTimeRemaining--;
        updateMcqTimerDisplay();
        if (mcqTimeRemaining <= 0) {
            clearInterval(mcqInterval);
            submitMcqAnswer(''); // Timeout
        }
    }, 1000);
}

function updateMcqTimerDisplay() {
    $("#mcqTimer").textContent = `Time left: ${mcqTimeRemaining}s`;
}

window.submitMcqAnswer = async (selected) => {
    clearInterval(mcqInterval);
    const q = mcqQuestions[currentMcqIndex];
    try {
        await api("/api/mcqs/submit", {method: "POST", body: JSON.stringify({mcq_id: q.id, selected_option: selected})});
    } catch(e) {}
    currentMcqIndex++;
    renderMcqQuestion();
};

function refreshMcqExam() {
    // Liveness check every 5s
    api("/api/exam-state").then(state => {
        if (!state.active) {
            unlocked = false;
            clearInterval(mcqInterval);
            window.isMcqExam = false;
            window._examType = null;
            $("#mcqContainer").style.display = "none";
            $("#mcqFinished").style.display = "block";
            $("#gateMessage").textContent = "Exam ended. Enter a new exam key if available.";
        }
    }).catch(e => {});
    // Task 3: Re-fetch MCQ questions to pick up any teacher edits mid-exam
    if (unlocked && window.isMcqExam) {
        api("/api/mcqs").then(newMcqs => {
            if (!newMcqs || !newMcqs.length) return;
            // Only update questions not yet answered (from currentMcqIndex onwards)
            let changed = false;
            for (let i = currentMcqIndex; i < Math.max(mcqQuestions.length, newMcqs.length); i++) {
                const oldQ = mcqQuestions[i];
                const newQ = newMcqs[i];
                if (!oldQ || !newQ) { changed = true; break; }
                if (oldQ.question !== newQ.question || oldQ.option_a !== newQ.option_a ||
                    oldQ.option_b !== newQ.option_b || oldQ.option_c !== newQ.option_c ||
                    oldQ.option_d !== newQ.option_d) {
                    changed = true;
                    break;
                }
            }
            if (changed) {
                // Merge: keep already-answered questions, update remaining ones
                const answeredPart = mcqQuestions.slice(0, currentMcqIndex);
                const updatedRemaining = newMcqs.slice(currentMcqIndex);
                mcqQuestions = [...answeredPart, ...updatedRemaining];
                // Refresh current question display (do NOT reset timer, just update text)
                if (currentMcqIndex < mcqQuestions.length) {
                    const q = mcqQuestions[currentMcqIndex];
                    $("#mcqQuestionText").textContent = q.question;
                    $("#mcqTextA").textContent = q.option_a;
                    $("#mcqTextB").textContent = q.option_b;
                    $("#mcqTextC").textContent = q.option_c;
                    $("#mcqTextD").textContent = q.option_d;
                }
            }
        }).catch(() => {});
    }
    if (unlocked && window.isMcqExam) setTimeout(refreshMcqExam, 5000);
}

const origAdmin = admin;
admin = async function() {
    await origAdmin();
    await loadAdminStudents();
};

// Task 2: mcqDone — go back to key entry page (student can then enter coding key if available)
window.mcqDone = function() {
  unlocked = false;
  clearInterval(mcqInterval);
  window.isMcqExam = false;
  window._examType = null;
  show("#student");
  $("#examGate").style.display = "grid";
  $("#examKey").value = "";
  $("#gateMessage").textContent = "MCQ finished. Enter a coding exam key if available, or wait for the teacher.";
  // Re-enable language select for coding exam
  if ($("#language")) $("#language").disabled = false;
};

// Task 5: Draggable console height
(function initResizableConsole() {
  const handle = document.getElementById('consoleDragHandle');
  const terminal = document.getElementById('terminalPanel');
  if (!handle || !terminal) return;
  let dragging = false, startY = 0, startH = 0;
  handle.style.cursor = 'ns-resize';
  handle.addEventListener('mousedown', (e) => {
    dragging = true;
    startY = e.clientY;
    startH = terminal.offsetHeight;
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const dy = startY - e.clientY;
    const newH = Math.max(80, Math.min(600, startH + dy));
    const workContainer = document.querySelector('.work');
    if (workContainer) workContainer.style.gridTemplateRows = `54px 1fr ${newH}px`;
    terminal.style.height = '100%';
  });
  document.addEventListener('mouseup', () => {
    if (dragging) { dragging = false; document.body.style.userSelect = ''; }
  });

  // Task 5: Draggable test results height
  const trHandle = document.getElementById('testResultsDragHandle');
  const tr = document.getElementById('testResults');
  if (trHandle && tr) {
    let trDragging = false, trStartY = 0, trStartH = 0;
    trHandle.style.cursor = 'ns-resize';
    trHandle.style.padding = '4px 8px';
    trHandle.style.background = 'var(--surface-2, rgba(255,255,255,.06))';
    trHandle.style.borderTop = '1px solid var(--border, rgba(255,255,255,.1))';
    trHandle.style.fontSize = '0.75rem';
    trHandle.style.color = 'var(--text-2)';
    trHandle.style.textAlign = 'center';
    trHandle.addEventListener('mousedown', (e) => {
      trDragging = true;
      trStartY = e.clientY;
      trStartH = tr.offsetHeight;
      document.body.style.userSelect = 'none';
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!trDragging) return;
      const dy = trStartY - e.clientY;
      const newH = Math.max(40, Math.min(500, trStartH + dy));
      tr.style.height = newH + 'px';
      tr.style.maxHeight = newH + 'px';
      tr.style.overflow = 'auto';
    });
    document.addEventListener('mouseup', () => {
      if (trDragging) { trDragging = false; document.body.style.userSelect = ''; }
    });
  }
})();

initSlider();
boot().catch(() => show("#login"));
