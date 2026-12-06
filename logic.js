const Study = (() => {
  const intervals = Object.freeze([1, 2, 4, 7, 15, 30]);
  const thresholds = Object.freeze({ off: 0, low: 60, medium: 80, high: 95 });

  function dateKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return [year, month, day].join("-");
  }

  function addDays(key, days) {
    const [year, month, day] = key.split("-").map(Number);
    return dateKey(new Date(year, month - 1, day + days, 12));
  }

  function defaultState(categories) {
    return {
      version: 1,
      settings: { newLimit: 8, reviewLimit: 5, level: "medium", order: "random", categories: [...categories] },
      progress: {},
      notes: {},
      days: {}
    };
  }

  function emptyDay() {
    return { new: [], review: [], passedNew: [], passedReview: [], attempts: 0, correct: 0, blanks: 0 };
  }

  function progressOf(state, id) {
    return state.progress[id] || { attempts: 0, score: 0, stage: 0, due: null, last: null };
  }

  function shuffle(items, rng = Math.random) {
    const order = items.slice();
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
  }

  function tieBreak(day, id) {
    let hash = 2166136261;
    for (const char of [day, id].join("-")) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x45d9f3b);
    hash ^= hash >>> 16;
    return hash >>> 0;
  }

  function buildPlan(state, formulas, day, deferred = new Map()) {
    const logged = state.days[day] || emptyDay();
    const scope = new Set(state.settings.categories);
    const available = formulas.filter(formula => formula.song && scope.has(formula.category));
    const order = state.settings.order;
    const newCandidates = [];
    const dueCandidates = [];
    const completed = new Set([...logged.passedNew, ...logged.passedReview]);
    for (const formula of available) {
      const item = progressOf(state, formula.id);
      if (completed.has(formula.id)) continue;
      if (item.stage === 0) newCandidates.push(formula);
      else if (item.due && item.due <= day) dueCandidates.push(formula);
    }

    const orderNew = newCandidates.slice();
    const orderDue = dueCandidates.slice();
    if (order === "random") {
      orderNew.sort((a, b) => {
        const priority = Number(progressOf(state, a.id).score > 0) - Number(progressOf(state, b.id).score > 0);
        return priority || tieBreak(day, a.id) - tieBreak(day, b.id);
      });
      orderDue.sort((a, b) => {
        const wait = progressOf(state, a.id).due.localeCompare(progressOf(state, b.id).due);
        return wait || tieBreak(day, a.id) - tieBreak(day, b.id);
      });
    }

    function select(candidates, kind, limit) {
      const seen = new Set(logged[kind]);
      const retry = candidates.filter(item => seen.has(item.id));
      const slots = Math.max(0, limit - seen.size);
      const unstarted = candidates.filter(item => !seen.has(item.id))
        .sort((a, b) => (deferred.get(a.id) || 0) - (deferred.get(b.id) || 0))
        .slice(0, slots);
      return [...unstarted, ...retry].map(formula => ({ formula, kind }));
    }
    const fresh = select(orderNew, "new", state.settings.newLimit);
    const review = select(orderDue, "review", state.settings.reviewLimit);
    const queue = [...review, ...fresh];
    if (order === "sequential") queue.sort((a, b) => a.formula.index - b.formula.index);
    return { queue, available, fresh, review, dueCount: dueCandidates.length, newCount: newCandidates.length, logged };
  }

  function record(state, { id, kind, correct, blanks, day }) {
    const entry = { ...progressOf(state, id) };
    const score = Math.round(correct * 100 / blanks);
    const pass = kind !== "free" && score >= thresholds[state.settings.level];
    const logged = state.days[day] || emptyDay();
    entry.attempts += 1;
    entry.score = score;
    entry.last = day;
    logged.attempts += 1;
    logged.correct += correct;
    logged.blanks += blanks;

    if (kind !== "free") {
      if (!logged[kind].includes(id)) logged[kind].push(id);
      if (pass) {
        const passedList = kind === "new" ? logged.passedNew : logged.passedReview;
        if (!passedList.includes(id)) passedList.push(id);
        const delay = intervals[entry.stage];
        entry.stage += 1;
        entry.due = delay ? addDays(day, delay) : null;
      }
    }
    state.progress[id] = entry;
    state.days[day] = logged;
    return { correct, blanks, score, pass, kind, due: entry.due, stage: entry.stage };
  }

  function verseLines(song) {
    return song.trim().split(/(?<=[，,。；！？;!?])|\n/u).map(line => line.trim()).filter(Boolean);
  }

  function createQuestion(song, previous = "", rng = Math.random) {
    const lines = verseLines(song);
    const ideograph = /\p{Unified_Ideograph}/u;
    const positions = [];
    let charCount = 0;
    const characters = lines.map((line, lineNumber) => {
      const chars = Array.from(line);
      const indices = chars.flatMap((char, index) => ideograph.test(char) ? [index] : []);
      const limit = Math.max(1, Math.ceil(indices.length * .63));
      charCount += indices.length;
      for (const index of indices) {
        for (let length = 1; length <= 3; length += 1) {
          if (length > limit || index + length > chars.length) break;
          const text = chars.slice(index, index + length).join("");
          if (/^\p{Unified_Ideograph}+$/u.test(text)) positions.push({ lineNumber, index, length, text });
        }
      }
      return { chars, limit };
    });

    function draw() {
      const hidden = characters.map(() => new Set());
      const chunks = [];
      const targets = Math.max(1, Math.round(charCount * .48));
      let count = 0;
      const random = shuffle(positions, rng);
      for (const part of random) {
        if (count >= targets) break;
        const occupied = hidden[part.lineNumber];
        const span = Array.from({ length: part.length }, (_, i) => part.index + i);
        if (occupied.size + span.length > characters[part.lineNumber].limit) continue;
        if (span.some(index => occupied.has(index))) continue;
        if (occupied.has(part.index - 1) || occupied.has(part.index + part.length)) continue;
        chunks.push(part);
        for (const index of span) occupied.add(index);
        count += span.length;
      }
      return chunks.sort((a, b) => a.lineNumber - b.lineNumber || a.index - b.index);
    }

    let chosen = draw();
    const signature = parts => parts.map(part => [part.lineNumber, part.index, part.length].join(".")).join("|");
    for (let attempt = 0; attempt < 8 && signature(chosen) === previous; attempt += 1) chosen = draw();

    const tokenTexts = chosen.map(part => part.text);
    const forbidden = new Set(tokenTexts);
    const lengths = new Set(chosen.map(part => part.length));
    const options = shuffle([...new Set(positions
      .filter(part => lengths.has(part.length) && !forbidden.has(part.text))
      .map(part => part.text))], rng);
    tokenTexts.push(...options.slice(0, Math.min(8, Math.max(3, Math.ceil(chosen.length * .6)))));
    const words = shuffle(tokenTexts, rng).map((text, index) => ({ text, index }));
    const chunksByLine = characters.map(() => []);
    chosen.forEach((part, index) => chunksByLine[part.lineNumber].push({ ...part, blank: index }));
    const display = characters.map(({ chars }, index) => {
      let offset = 0;
      const parts = [];
      for (const part of chunksByLine[index]) {
        if (part.index > offset) parts.push(chars.slice(offset, part.index).join(""));
        parts.push(part.blank);
        offset = part.index + part.length;
      }
      if (offset < chars.length) parts.push(chars.slice(offset).join(""));
      return parts;
    });
    return { lines: display, answers: chosen.map(part => part.text), words, signature: signature(chosen) };
  }

  return Object.freeze({ intervals, thresholds, dateKey, addDays, defaultState, emptyDay, progressOf, shuffle, buildPlan, record, verseLines, createQuestion });
})();
