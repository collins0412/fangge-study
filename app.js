"use strict";

const formulas = JSON.parse(document.getElementById("formula-data").textContent);
const formulaIndex = new Map(formulas.map(formula => [formula.id, formula]));
const categories = [...new Set(formulas.map(formula => formula.category))];
const initialSettings = Study.defaultState(categories).settings;
const storageKey = "fangge-study-v1";
const main = document.getElementById("main");
const settingsDialog = document.getElementById("settings-dialog");
const formulaDialog = document.getElementById("formula-dialog");
const backupInput = document.getElementById("backup-input");
const toastOutput = document.getElementById("toast");
const thresholdName = { off: "关", low: "低", medium: "中", high: "高" };
const query = { text: "", category: "", level: "" };
const previousQuestions = new Map();
const deferred = new Map();
const dateFormatter = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short" });

let state = readState() || Study.defaultState(categories);
let view = "study";
let question = null;
let toastTimer = 0;
let settingSelection = new Set();
let selectedFormula = null;
let deferredDay = "";
let deferredOrder = 0;

function todayPlan(day = Study.dateKey()) {
  if (day !== deferredDay) {
    deferred.clear();
    deferredDay = day;
    deferredOrder = 0;
  }
  return Study.buildPlan(state, formulas, day, deferred);
}

function escapeHTML(value) {
  const substitutions = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value ?? "").replace(/[&<>"']/g, char => substitutions[char]);
}

function integer(value, min, max, fallback) {
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function knownIds(value) {
  return Array.isArray(value) ? [...new Set(value.filter(id => formulaIndex.has(id)))] : [];
}

function isDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Study.addDays(value, 0) === value;
}

function cleanState(value) {
  if (!value || value.version !== 1 || typeof value.settings !== "object" || !value.settings) return null;
  const fresh = Study.defaultState(categories);
  const settings = value.settings;
  fresh.settings.newLimit = integer(settings.newLimit, 0, formulas.length, initialSettings.newLimit);
  fresh.settings.reviewLimit = integer(settings.reviewLimit, 0, formulas.length, initialSettings.reviewLimit);
  if (Object.hasOwn(Study.thresholds, settings.level)) fresh.settings.level = settings.level;
  if (settings.order === "sequential") fresh.settings.order = "sequential";
  const range = Array.isArray(settings.categories) ? categories.filter(category => settings.categories.includes(category)) : [];
  if (range.length) fresh.settings.categories = range;

  for (const [id, progress] of Object.entries(value.progress || {})) {
    if (!formulaIndex.has(id) || !progress || typeof progress !== "object") continue;
    fresh.progress[id] = {
      attempts: integer(progress.attempts, 0, 100_000_000, 0),
      score: integer(progress.score, 0, 100, 0),
      stage: integer(progress.stage, 0, Study.intervals.length + 1, 0),
      due: isDate(progress.due) ? progress.due : null,
      last: isDate(progress.last) ? progress.last : null
    };
  }
  for (const [id, text] of Object.entries(value.notes || {})) {
    if (formulaIndex.has(id) && typeof text === "string" && text.trim()) fresh.notes[id] = text.slice(0, 2000);
  }
  for (const [key, log] of Object.entries(value.days || {})) {
    if (!isDate(key) || !log || typeof log !== "object") continue;
    const blanks = integer(log.blanks, 0, 100_000_000, 0);
    const newIds = knownIds(log.new);
    const reviewIds = knownIds(log.review).filter(id => !newIds.includes(id));
    fresh.days[key] = {
      new: newIds,
      review: reviewIds,
      passedNew: knownIds(log.passedNew).filter(id => newIds.includes(id)),
      passedReview: knownIds(log.passedReview).filter(id => reviewIds.includes(id)),
      attempts: integer(log.attempts, 0, 100_000_000, 0),
      correct: integer(log.correct, 0, blanks, 0),
      blanks
    };
  }
  return fresh;
}

function readState() {
  try {
    return cleanState(JSON.parse(localStorage.getItem(storageKey)));
  } catch {
    return null;
  }
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    return true;
  } catch {
    toast("浏览器未能保存学习记录，可在我的信息中导出备份");
    return false;
  }
}

function toast(message) {
  clearTimeout(toastTimer);
  toastOutput.textContent = message;
  toastOutput.hidden = false;
  toastTimer = setTimeout(() => { toastOutput.hidden = true; }, 2700);
}

function settingsButton(label = "练习设置") {
  return `<button type="button" class="button" data-action="settings"><span class="gear" aria-hidden="true">⚙</span>${label}</button>`;
}

function pageHead(title, subtitle = "", action = "") {
  return `<div class="page-head"><div><h1>${title}</h1>${subtitle ? `<p>${subtitle}</p>` : ""}</div>${action}</div>`;
}

function tags(formula) {
  return `<span class="tag blue">${escapeHTML(formula.category)}</span><span class="tag">${escapeHTML(formula.level)}</span>`;
}

function scopeDescription() {
  const range = state.settings.categories;
  if (range.length === categories.length) return "全部分类";
  if (range.length <= 3) return range.join("、");
  return `${range.slice(0, 2).join("、")}等 ${range.length} 类`;
}

function draw(item) {
  const formula = item.formula;
  const puzzle = Study.createQuestion(formula.song, previousQuestions.get(formula.id));
  previousQuestions.set(formula.id, puzzle.signature);
  return {
    formula,
    kind: item.kind,
    puzzle,
    fills: Array(puzzle.answers.length).fill(null),
    selected: 0,
    result: null
  };
}

function pickItem(items, afterIndex = -1) {
  if (!items.length) return null;
  if (state.settings.order === "random") return items[Math.floor(Math.random() * items.length)];
  return items.find(item => item.formula.index > afterIndex) || items[0];
}

function nextQuestion(skip = false) {
  const oldQuestion = question;
  const priorIndex = oldQuestion?.formula.index ?? -1;
  const priorId = oldQuestion?.formula.id;
  const isFree = oldQuestion?.kind === "free";
  todayPlan();
  if (skip && priorId && !isFree) deferred.set(priorId, ++deferredOrder);
  const plan = todayPlan();
  let items = isFree
    ? plan.available.map(formula => ({ formula, kind: "free" }))
    : plan.queue;
  const alternatives = items.filter(item => item.formula.id !== priorId);
  if (alternatives.length) {
    items = alternatives;
  } else if (skip || isFree) {
    const otherCards = plan.available.filter(formula => formula.id !== priorId);
    if (!otherCards.length) {
      toast("当前练习范围只有这一张卡");
      return;
    }
    items = otherCards.map(formula => ({ formula, kind: "free" }));
  }
  const item = pickItem(items, priorIndex);
  question = item ? draw(item) : null;
  render();
  window.scrollTo(0, 0);
}

function startFree(formula = null) {
  const scope = todayPlan().available;
  const item = formula ? { formula, kind: "free" } : pickItem(scope.map(entry => ({ formula: entry, kind: "free" })));
  if (!item || !item.formula.song) {
    toast("当前练习范围没有可填空的方剂");
    return;
  }
  question = draw(item);
  if (formulaDialog.open) formulaDialog.close();
  goTo("study");
}

function progressBar(pct, label, extraClass = "") {
  const bounded = Math.min(100, Math.max(0, pct));
  return `<div class="progress ${extraClass}" role="progressbar" aria-label="${escapeHTML(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${bounded}"><i style="--pct:${bounded}%"></i></div>`;
}

function planMeter(label, done, pending, extraClass = "") {
  const target = done + pending;
  const pct = target ? Math.round(done * 100 / target) : 0;
  return `<div class="metric-line"><div class="layout-row"><span>${label}</span><strong>${done} / ${target}</strong></div>${progressBar(pct, label, extraClass)}</div>`;
}

function renderSidebar(plan) {
  const titles = plan.available.map(item => Study.progressOf(state, item.id).due).filter(due => due && due > Study.dateKey()).sort();
  const future = titles[0];
  const waiting = plan.dueCount - plan.review.length;
  const details = waiting > 0
    ? `还有 ${waiting} 方到期，受每日复习额度限制。`
    : future && !plan.dueCount ? `最近复习日 ${future.slice(5)}` : "";
  return `<aside class="sidebar" aria-label="今日进度">
    <section class="card pad">
      <h2 class="card-title">今日计划</h2>
      ${planMeter("新学", plan.logged.passedNew.length, plan.fresh.length)}
      ${planMeter("到期复习", plan.logged.passedReview.length, plan.review.length, "review")}
      ${details ? `<p class="help-text plan-caption">${details}</p>` : ""}
    </section>
    <section class="card pad">
      <h2 class="card-title">当前练习范围</h2>
      <p class="study-scope">${escapeHTML(scopeDescription())}<br>${plan.available.length} 方 · ${state.settings.order === "random" ? "随机题序" : "顺序出题"}</p>
      <button type="button" class="button tiny ghost" data-action="settings">调整范围和题序</button>
    </section>
  </aside>`;
}

function verseMarkup(card) {
  return card.puzzle.lines.map(line => `<p class="verse-line">${line.map(part => {
    if (typeof part === "string") return `<span class="verse-text">${escapeHTML(part)}</span>`;
    const chosen = card.fills[part];
    const filled = chosen !== null;
    const supply = filled ? card.puzzle.words[chosen].text : "";
    const answer = card.puzzle.answers[part];
    const active = card.selected === part;
    const resultClass = card.result
      ? filled ? supply === answer ? "correct" : "wrong" : "emptyed"
      : active ? "active" : filled ? "filled" : "";
    const label = `第 ${part + 1} 空，${Array.from(answer).length} 字${filled ? `，已填 ${supply}` : ""}`;
    if (card.result) {
      const visible = card.result.revealed ? answer : supply || "·";
      return `<span class="blank ${resultClass}" style="--chars:${Array.from(answer).length};display:inline-grid;place-items:center" aria-label="${escapeHTML(label)}">${escapeHTML(visible)}</span>`;
    }
    return `<button type="button" class="blank ${resultClass}" style="--chars:${Array.from(answer).length}" data-action="blank" data-index="${part}" aria-label="${escapeHTML(label)}" aria-pressed="${active}">${escapeHTML(supply || "　")}</button>`;
  }).join("")}</p>`).join("");
}

function questionBody(card) {
  const filled = card.fills.filter(token => token !== null).length;
  const kind = card.formula.passage ? "教材节选填空" : "方歌填空";
  return `<div id="question-body">
    <div class="exercise">
      <p class="subtitle">${kind}</p>
      <div class="verse-box">${verseMarkup(card)}</div>
      <div class="word-section">
        <h3>选择词块填入空格</h3>
        <div class="word-bank">${card.puzzle.words.map(word =>
          `<button type="button" class="token" data-action="word" data-index="${word.index}"${card.fills.includes(word.index) ? " disabled" : ""}>${escapeHTML(word.text)}</button>`
        ).join("")}</div>
      </div>
    </div>
    <div class="practice-foot">
      <span class="step-label" aria-live="polite">已填 ${filled} / ${card.fills.length} 空</span>
      <div class="action-row">
        <button type="button" class="button ghost" data-action="clear"${filled ? "" : " disabled"}>清空</button>
        <button type="button" class="button ghost" data-action="reveal">查看答案</button>
        <button type="button" class="button primary" data-action="submit-answer"${filled === card.fills.length ? "" : " disabled"}>提交答案</button>
      </div>
    </div>
  </div>`;
}

function feedback(card) {
  const result = card.result;
  if (result.revealed) return '<div class="feedback"><strong>已显示答案</strong>本次仅查看解析</div>';
  const right = card.puzzle.answers;
  const wrong = right.flatMap((answer, i) => card.puzzle.words[card.fills[i]]?.text === answer
    ? [] : [`<span class="tag amber">第 ${i + 1} 空 · ${escapeHTML(answer)}</span>`]);
  let outcome = "自由练习已记录";
  if (result.kind !== "free") {
    outcome = result.pass
      ? result.due ? `今日已通过，${result.due.slice(5)} 复习` : "已完成全部间隔复习"
      : "未达熟悉度门槛，稍后可重练";
  }
  return `<div class="feedback ${result.pass ? "good" : wrong.length ? "again" : ""}" aria-live="polite">
    <strong>答对 ${result.correct} / ${result.blanks} 空</strong><span>${outcome}</span>
    ${wrong.length ? `<div class="error-review">正确词块 ${wrong.join("")}</div>` : ""}
  </div>`;
}

const pdfRequests = new Map();

function sourceMarkup(formula) {
  if (!formula.sources?.length) return "";
  return `<details class="source-block" data-sources data-pdf-bundle="${escapeHTML(formula.sourceBundle)}">
    <summary>查看 PDF 原文</summary>
    <p class="help-text scan-message" role="status" hidden></p>
    ${formula.sources.map(source => `<figure>
      <figcaption>PDF 第 ${source.page} 页</figcaption>
      <div class="scan-wrap" hidden>
        <img data-source-key="${escapeHTML(source.image)}" alt="${escapeHTML(formula.name)}在 PDF 第 ${source.page} 页的扫描原文" decoding="async">
      </div>
      <button type="button" class="button tiny ghost" data-action="zoom-source" aria-pressed="false" hidden>放大原文</button>
    </figure>`).join("")}
  </details>`;
}

async function showOriginals(details) {
  if (details.dataset.sourceState === "loading" || details.dataset.sourceState === "ready") return;
  const url = details.dataset.pdfBundle;
  const notice = details.querySelector(".scan-message");
  details.dataset.sourceState = "loading";
  notice.hidden = false;
  notice.textContent = "正在加载原图";
  if (!pdfRequests.has(url)) {
    const request = fetch(url).then(response => {
      if (!response.ok) throw new Error("Source image bundle could not be loaded");
      return response.json();
    });
    pdfRequests.set(url, request);
  }

  try {
    const bundle = await pdfRequests.get(url);
    const images = [...details.querySelectorAll("img[data-source-key]")];
    if (images.some(image => typeof bundle?.[image.dataset.sourceKey] !== "string")) {
      throw new Error("Source image bundle is incomplete");
    }
    for (const image of images) {
      image.src = "data:image/webp;base64," + bundle[image.dataset.sourceKey];
      image.parentElement.hidden = false;
      image.closest("figure").querySelector("[data-action=zoom-source]").hidden = false;
    }
    details.dataset.sourceState = "ready";
    notice.hidden = true;
  } catch {
    pdfRequests.delete(url);
    details.dataset.sourceState = "error";
    notice.textContent = "原图加载失败。收起后再次展开可重试。";
  }
}

const copyTimers = new WeakMap();

async function copyDetails(formula, button) {
  if (!formula) return;
  const label = formula.passage ? "教材节选" : "方歌";
  const blocks = [formula.name, label + "\n" + Study.verseLines(formula.song).join("\n")];
  for (const field of formula.fields) blocks.push(field.label + "\n" + field.text);
  clearTimeout(copyTimers.get(button));
  try {
    await navigator.clipboard.writeText(blocks.join("\n\n"));
    button.textContent = "已复制";
  } catch {
    button.textContent = "可长按选择文字";
  }
  copyTimers.set(button, setTimeout(() => { button.textContent = "复制详情"; }, 2200));
}

function noteMarkup(formulaId, editing = false) {
  const value = state.notes[formulaId] || "";
  if (editing) return `<div class="layout-row"><h3 class="card-title">我的备注</h3></div>
    <form data-form="note" data-id="${formulaId}">
      <textarea class="note-input" name="note" rows="3" maxlength="2000" aria-label="我的备注" placeholder="写下易混点或自己的记忆方法">${escapeHTML(value)}</textarea>
      <div class="action-row">
        <button type="submit" class="button tiny primary">保存备注</button>
        <button type="button" class="button tiny ghost" data-action="cancel-note" data-id="${formulaId}">取消</button>
      </div>
    </form>`;
  return `<div class="layout-row"><h3 class="card-title">我的备注</h3>
    <button type="button" class="button tiny ghost" data-action="edit-note" data-id="${formulaId}">${value ? "编辑" : "添加备注"}</button></div>
    <p>${value ? escapeHTML(value) : "暂无备注"}</p>`;
}

function detailsMarkup(formula, options = {}) {
  const fields = formula.fields || [];
  const primary = [];
  const secondary = [];
  for (const field of fields) {
    const label = escapeHTML(field.label);
    const row = `<div class="field"><h3>${label}</h3><p>${escapeHTML(field.text)}</p></div>`;
    if (["组成", "组成与用量", "用法", "功效", "功用", "主治"].includes(field.label)) primary.push(row);
    else secondary.push(row);
  }
  const pageNumbers = [...new Set((formula.sources || []).map(source => source.page))];
  const song = `<div>
      <h3 class="section-title">${formula.passage ? "教材节选" : "方歌"}</h3>
      <div class="detail-song">${Study.verseLines(formula.song).map(escapeHTML).join("\n")}</div>
    </div>`;
  const note = `<section class="note" data-note-id="${formula.id}">${noteMarkup(formula.id)}</section>`;
  return `<div class="detail-main">
    <div class="detail-tools">
      <button type="button" class="button tiny soft" data-action="copy-details" data-id="${formula.id}" aria-live="polite">复制详情</button>
    </div>
    ${options.result ? note + (options.showSong ? song : "") : song + note}
    <div class="detail-fields">${primary.join("")}</div>
    ${secondary.length ? `<details class="source-block"><summary>查看方解与其他内容</summary><div class="detail-fields">${secondary.join("")}</div></details>` : ""}
    ${sourceMarkup(formula)}
    ${pageNumbers.length ? `<p class="source-label">《学霸笔记·方剂》PDF 第 ${pageNumbers.join("、")} 页</p>` : ""}
  </div>`;
}

function studyCard(card) {
  const stageName = { new: "今日新学", review: "间隔复习", free: "自由练习" };
  const familiar = Study.progressOf(state, card.formula.id).score;
  return `<section class="card practice-card" aria-labelledby="practice-name">
    <div class="practice-head">
      <div><div class="tag-row">${tags(card.formula)}<span class="tag ${card.kind === "review" ? "green" : ""}">${stageName[card.kind]}</span></div>
      <h2 id="practice-name">${escapeHTML(card.formula.name)}</h2></div>
      <div class="familiar">熟悉度 <strong>${familiar}%</strong></div>
    </div>
    ${card.result ? `<div class="exercise"><div class="verse-box">${verseMarkup(card)}</div></div>${feedback(card)}
      <div class="practice-foot"><button type="button" class="button" data-action="reroll">再练此方</button><button type="button" class="button primary" data-action="next">下一题</button></div>`
      : questionBody(card)}
  </section>`;
}

function renderStudy() {
  const day = Study.dateKey();
  const plan = todayPlan(day);
  if (!question && plan.queue.length) question = draw(plan.queue[0]);
  const hasAnswer = Boolean(question?.result);
  const actions = `<div class="action-row study-actions">${question && !hasAnswer
    ? '<button type="button" class="button soft" data-action="skip">换一题</button>' : ""}
    ${settingsButton()}</div>`;
  let content;
  if (question) {
    const showSong = hasAnswer && !question.result.revealed && question.result.correct < question.result.blanks;
    content = `${studyCard(question)}${hasAnswer ? `<article class="card detail" aria-label="方剂解析">${detailsMarkup(question.formula, { result: true, showSong })}</article>` : ""}
      ${question.kind === "free" ? '<button type="button" class="button ghost return-plan" data-action="plan">回到今日计划</button>' : ""}`;
  } else {
    const heading = plan.available.length ? "今日计划已完成" : "当前范围没有可练习的方剂";
    const line = plan.available.length ? "可以继续自由练习，按间隔回来复习。" : "调整练习范围后开始背诵。";
    content = `<section class="card empty-card"><h2 class="card-title">${heading}</h2><p class="help-text">${line}</p>
      ${plan.available.length ? '<button type="button" class="button primary" data-action="free">自由练习</button>' : settingsButton()}</section>`;
  }
  main.innerHTML = `${pageHead("方剂背诵", "", actions)}
    <div class="study-grid"><div class="study-column">${content}</div>${renderSidebar(plan)}</div>`;
}

function renderCatalogResults() {
  const output = document.getElementById("catalog-output");
  if (!output) return;
  const needle = query.text.trim().normalize("NFKC").toLowerCase();
  const matches = formulas.filter(formula => {
    const title = [formula.name, ...(formula.aliases || [])].join(" ").normalize("NFKC").toLowerCase();
    return (!query.category || formula.category === query.category)
      && (!query.level || formula.level === query.level) && (!needle || title.includes(needle));
  });
  output.innerHTML = `<p class="results-label" aria-live="polite">共 ${matches.length} 个方剂</p>
    ${matches.length ? `<ul class="catalog-grid">${matches.map(formula => `<li><button type="button" class="catalog-entry" data-action="open-formula" data-id="${formula.id}">
      <span><span class="catalog-name">${escapeHTML(formula.name)}</span><span class="catalog-meta">${tags(formula)}</span></span>
      ${state.notes[formula.id] ? '<span class="catalog-state">有备注</span>' : ""}
    </button></li>`).join("")}</ul>` : '<p class="card no-results">没有匹配的方剂。可以换个方名或筛选条件。</p>'}`;
}

function renderLibrary() {
  main.innerHTML = `${pageHead("方剂查询", "按方名、分类或方剂等级查找。")}
    <div class="card filter-card">
      <div class="controls" role="search">
        <input id="catalog-search" class="text-input" type="search" aria-label="搜索方名" placeholder="搜索方名或别名" value="${escapeHTML(query.text)}">
        <select id="catalog-category" class="select" aria-label="按分类筛选">
          <option value="">全部分类</option>
          ${categories.map(category => `<option value="${escapeHTML(category)}"${query.category === category ? " selected" : ""}>${escapeHTML(category)}</option>`).join("")}
        </select>
        <select id="catalog-level" class="select" aria-label="按等级筛选">
          <option value="">全部等级</option>
          ${["一类", "二类", "附方"].map(level => `<option value="${level}"${query.level === level ? " selected" : ""}>${level}</option>`).join("")}
        </select>
      </div>
    </div>
    <div id="catalog-output"></div>`;
  renderCatalogResults();
}

function metric(label, value, subline) {
  return `<div class="card metric"><span>${label}</span><strong>${value}</strong><small>${subline}</small></div>`;
}

function renderProfile() {
  const day = Study.dateKey();
  const practices = formulas.map(formula => Study.progressOf(state, formula.id));
  const practiced = practices.filter(item => item.attempts > 0).length;
  const mastered = practices.filter(item => item.stage > Study.intervals.length).length;
  const due = practices.filter(item => item.due && item.due <= day).length;
  const totals = Object.values(state.days).reduce((sum, item) => ({
    correct: sum.correct + item.correct, blanks: sum.blanks + item.blanks
  }), { correct: 0, blanks: 0 });
  const accuracy = totals.blanks ? `${Math.round(totals.correct * 100 / totals.blanks)}%` : "—";
  const activity = Array.from({ length: 7 }, (_, i) => Study.addDays(day, i - 6))
    .map(date => ({ date, count: state.days[date]?.attempts || 0 }));
  const maxCount = Math.max(1, ...activity.map(item => item.count));
  const groups = categories.map(category => {
    const entries = formulas.filter(formula => formula.category === category);
    const learned = entries.filter(formula => Study.progressOf(state, formula.id).stage > 0).length;
    return `<div class="group-stat"><span>${escapeHTML(category)}</span>${progressBar(Math.round(learned * 100 / entries.length), category)}<span>${learned} / ${entries.length}</span></div>`;
  });
  const reviewLevel = state.settings.level === "off" ? "熟悉度门槛已关闭"
    : `${thresholdName[state.settings.level]}档 ${Study.thresholds[state.settings.level]}%`;
  main.innerHTML = `${pageHead("我的信息", "", settingsButton("设置练习"))}
    <div class="metrics-grid">
      ${metric("已练习", practiced, `题库  ${formulas.length} 方`)}
      ${metric("巩固完成", mastered, "完成全部间隔复习")}
      ${metric("今日待复习", due, "含前期未完成的到期方剂")}
      ${metric("填空正确率", accuracy, totals.blanks ? `答对 ${totals.correct} / ${totals.blanks} 空` : "完成答题后统计")}
    </div>
    <div class="profile-grid">
      <section class="card pad"><h2 class="section-title">最近 7 天答题次数</h2>
        <div class="activity" role="list">${activity.map(item => `<div class="activity-day" role="listitem" aria-label="${item.date}，${item.count} 次">
          <strong>${item.count}</strong><div class="activity-bar"><i style="--pct:${Math.round(item.count * 100 / maxCount)}%"></i></div>
          <span>${item.date === day ? "今天" : item.date.slice(5).replace("-", "/")}</span></div>`).join("")}</div>
      </section>
      <section class="card pad"><h2 class="section-title">各类学习进度</h2><div class="category-stats">${groups.join("")}</div></section>
    </div>
    <section class="card pad stack backups">
      <h2 class="card-title">我的练习设置</h2>
      <p class="help-text">${escapeHTML(scopeDescription())} · ${state.settings.order === "random" ? "随机题序" : "顺序出题"} · ${reviewLevel}
      <br>每日新学 ${state.settings.newLimit} 方 · 每日复习 ${state.settings.reviewLimit} 方</p>
      <div class="action-row">${settingsButton("调整设置")}</div>
    </section>
    <section class="card pad stack backups">
      <h2 class="card-title">学习记录备份</h2>
      <p class="help-text">学习记录、备注和设置保存在当前浏览器。换设备时可导出后导入。</p>
      <div class="action-row"><button type="button" class="button tiny" data-action="export">导出备份</button>
      <button type="button" class="button tiny" data-action="import">导入备份</button></div>
    </section>`;
}

function render() {
  document.getElementById("today-label").textContent = dateFormatter.format(new Date());
  for (const button of document.querySelectorAll(".nav-inner button")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (view === "study") renderStudy();
  else if (view === "library") renderLibrary();
  else renderProfile();
}

function goTo(next) {
  if (!["study", "library", "profile"].includes(next)) return;
  view = next;
  render();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
}

function openFormula(id) {
  const formula = formulaIndex.get(id);
  if (!formula) return;
  selectedFormula = formula.id;
  formulaDialog.innerHTML = `<div class="dialog-head"><div><h2 id="formula-dialog-title">${escapeHTML(formula.name)}</h2><div class="tag-row" style="margin-top:5px">${tags(formula)}</div></div>
    <button class="close" type="button" data-action="close-dialog" aria-label="关闭方剂详情">×</button></div>
    <div class="detail">${detailsMarkup(formula)}</div>
    <div class="dialog-foot"><button type="button" class="button primary" data-action="practice-formula">练习此方</button></div>`;
  formulaDialog.showModal();
}

function updateScopeButtons() {
  const allSelected = settingSelection.size === categories.length;
  for (const chip of settingsDialog.querySelectorAll("[data-action=scope]")) {
    const checked = chip.dataset.category ? !allSelected && settingSelection.has(chip.dataset.category) : allSelected;
    chip.setAttribute("aria-pressed", String(checked));
  }
  settingsDialog.querySelector("[data-scope-summary]").textContent = `已选 ${settingSelection.size} / ${categories.length} 类`;
  settingsDialog.querySelector("[data-settings-save]").disabled = settingSelection.size === 0;
}

function updateThresholdText() {
  const choice = settingsDialog.querySelector("[name=level]:checked").value;
  settingsDialog.querySelector("[data-threshold-text]").textContent = choice === "off"
    ? "填完提交即通过当天练习，后续仍安排间隔复习。"
    : `按本次填空正确率判定。达到 ${Study.thresholds[choice]}% 即通过，未达标当天可以重练。`;
}

function openSettings() {
  const settings = state.settings;
  settingSelection = new Set(settings.categories);
  const numbers = [["newLimit", "每日记忆数量", settings.newLimit], ["reviewLimit", "每日复习数量", settings.reviewLimit]];
  settingsDialog.innerHTML = `<form data-form="settings">
    <div class="dialog-head"><h2 id="settings-title">练习设置</h2><button type="button" class="close" data-action="close-dialog" aria-label="关闭练习设置">×</button></div>
    <div class="settings-body">
      <fieldset><legend>艾宾浩斯复习</legend>
        <div class="setting-numbers">${numbers.map(([key, label, amount]) => `<label class="setting-number">${label}<input name="${key}" type="number" class="text-input" min="0" max="${formulas.length}" step="1" value="${amount}" required inputmode="numeric"></label>`).join("")}</div>
        <p class="help-text setting-note">每日新学和到期复习各有独立额度。每次通过后按 ${Study.intervals.join("、")} 天的间隔复习。</p>
      </fieldset>
      <fieldset><legend>通过熟悉度</legend>
        <div class="option-grid">${Object.keys(thresholdName).map(level => `<label><input type="radio" name="level" value="${level}"${settings.level === level ? " checked" : ""}>
          <span>${thresholdName[level]}${level === "off" ? "<small>关闭门槛</small>" : `<small>${Study.thresholds[level]}%</small>`}</span></label>`).join("")}</div>
        <p class="help-text setting-note" data-threshold-text></p>
      </fieldset>
      <fieldset><legend>练习范围</legend>
        <div class="chips"><button type="button" class="chip" data-action="scope" data-category="">全部</button>
        ${categories.map(category => `<button type="button" class="chip" data-action="scope" data-category="${escapeHTML(category)}">${escapeHTML(category)}</button>`).join("")}</div>
        <p class="help-text setting-note" data-scope-summary></p>
      </fieldset>
      <fieldset><legend>题序</legend><div class="option-grid">
        <label><input type="radio" name="order" value="random"${settings.order === "random" ? " checked" : ""}><span>随机</span></label>
        <label><input type="radio" name="order" value="sequential"${settings.order === "sequential" ? " checked" : ""}><span>顺序</span></label>
      </div></fieldset>
    </div>
    <div class="dialog-foot"><button type="button" class="button" data-action="close-dialog">取消</button>
      <button type="submit" class="button primary" data-settings-save>保存设置</button></div>
  </form>`;
  updateScopeButtons();
  updateThresholdText();
  settingsDialog.showModal();
}

function saveSettings(form) {
  if (!settingSelection.size || !form.reportValidity()) return;
  const formData = new FormData(form);
  const prior = state.settings;
  state = readState() || state;
  state.settings = {
    newLimit: Number(formData.get("newLimit")),
    reviewLimit: Number(formData.get("reviewLimit")),
    level: formData.get("level"),
    order: formData.get("order"),
    categories: categories.filter(category => settingSelection.has(category))
  };
  const saved = persist();
  const plan = todayPlan();
  if (question && (
    (question.kind === "free" && !state.settings.categories.includes(question.formula.category))
    || (question.kind !== "free" && !question.result && !plan.queue.some(item => item.formula.id === question.formula.id))
    || (!question.result && prior.order !== state.settings.order)
  )) question = null;
  settingsDialog.close();
  render();
  if (saved) toast("已保存练习设置");
}

function updateQuestion(focusTarget = "") {
  const element = document.getElementById("question-body");
  if (!element || !question || question.result) return;
  element.outerHTML = questionBody(question);
  if (focusTarget) main.querySelector(focusTarget)?.focus({ preventScroll: true });
}

function selectWord(index, keyboard) {
  if (!question || question.result || !question.puzzle.words[index] || question.fills.includes(index)) return;
  const selected = question.selected;
  if (selected < 0) return;
  const requiredLength = Array.from(question.puzzle.answers[selected]).length;
  if (Array.from(question.puzzle.words[index].text).length !== requiredLength) {
    toast(`这一空需要 ${requiredLength} 个字`);
    return;
  }
  question.fills[selected] = index;
  const next = question.fills.findIndex((item, i) => item === null && i > selected);
  question.selected = next >= 0 ? next : question.fills.indexOf(null);
  const target = question.selected < 0 ? '[data-action="submit-answer"]' : `[data-action="blank"][data-index="${question.selected}"]`;
  updateQuestion(keyboard ? target : "");
}

function selectBlank(index, keyboard) {
  if (!question || question.result || index < 0 || index >= question.fills.length) return;
  question.fills[index] = null;
  question.selected = index;
  updateQuestion(keyboard ? `[data-action="blank"][data-index="${index}"]` : "");
}

function submitAnswer() {
  if (!question || question.result || question.fills.some(item => item === null)) return;
  state = readState() || state;
  const day = Study.dateKey();
  const stillInPlan = todayPlan(day).queue.find(item => item.formula.id === question.formula.id);
  const kind = question.kind === "free" ? "free" : stillInPlan?.kind || "free";
  const correct = question.puzzle.answers.reduce((sum, answer, i) =>
    sum + Number(question.puzzle.words[question.fills[i]]?.text === answer), 0);
  question.result = Study.record(state, {
    id: question.formula.id, kind, correct, blanks: question.puzzle.answers.length, day
  });
  persist();
  render();
}

function noteArea(id, editing) {
  for (const area of document.querySelectorAll("[data-note-id]")) {
    if (area.dataset.noteId !== id) continue;
    area.innerHTML = noteMarkup(id, editing);
    if (editing) area.querySelector("textarea").focus();
  }
}

function saveNote(form) {
  const id = form.dataset.id;
  if (!formulaIndex.has(id)) return;
  state = readState() || state;
  const note = String(new FormData(form).get("note") || "").trim().slice(0, 2000);
  if (note) state.notes[id] = note;
  else delete state.notes[id];
  const saved = persist();
  noteArea(id, false);
  if (view === "library") renderCatalogResults();
  if (saved) toast(note ? "备注已保存" : "备注已清空");
}

function exportState() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `方歌研习-学习记录-${Study.dateKey()}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

document.addEventListener("click", event => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  const id = target.dataset.id;
  const keyboard = event.detail === 0;
  switch (action) {
    case "view": event.preventDefault(); goTo(target.dataset.view); break;
    case "settings": openSettings(); break;
    case "close-dialog": target.closest("dialog")?.close(); break;
    case "scope": {
      const category = target.dataset.category;
      if (!category) settingSelection = new Set(categories);
      else if (settingSelection.size === categories.length) settingSelection = new Set([category]);
      else if (settingSelection.has(category)) settingSelection.delete(category);
      else settingSelection.add(category);
      updateScopeButtons();
      break;
    }
    case "skip": nextQuestion(true); break;
    case "next": nextQuestion(); break;
    case "free": startFree(); break;
    case "plan": question = null; goTo("study"); break;
    case "word": selectWord(Number(target.dataset.index), keyboard); break;
    case "blank": selectBlank(Number(target.dataset.index), keyboard); break;
    case "clear":
      if (question && !question.result) {
        question.fills.fill(null);
        question.selected = 0;
        updateQuestion(keyboard ? '[data-action="blank"][data-index="0"]' : "");
      }
      break;
    case "reveal":
      if (question && !question.result) {
        question.result = { revealed: true };
        render();
      }
      break;
    case "submit-answer": submitAnswer(); break;
    case "reroll":
      if (question) {
        const plan = todayPlan();
        const planned = plan.queue.find(item => item.formula.id === question.formula.id);
        question = draw(planned || { formula: question.formula, kind: "free" });
        render();
        window.scrollTo(0, 0);
      }
      break;
    case "open-formula": openFormula(id); break;
    case "practice-formula": startFree(formulaIndex.get(selectedFormula)); break;
    case "edit-note": noteArea(id, true); break;
    case "cancel-note": noteArea(id, false); break;
    case "copy-details": copyDetails(formulaIndex.get(id), target); break;
    case "zoom-source": {
      const image = target.closest("figure").querySelector("img");
      const enlarged = image.classList.toggle("expanded");
      target.setAttribute("aria-pressed", String(enlarged));
      target.textContent = enlarged ? "缩小原文" : "放大原文";
      break;
    }
    case "export": exportState(); break;
    case "import": backupInput.click(); break;
  }
});

document.addEventListener("input", event => {
  if (event.target.id === "catalog-search") {
    query.text = event.target.value;
    renderCatalogResults();
  }
});

document.addEventListener("change", event => {
  if (event.target.name === "level" && settingsDialog.contains(event.target)) updateThresholdText();
  if (event.target.id === "catalog-category") {
    query.category = event.target.value;
    renderCatalogResults();
  }
  if (event.target.id === "catalog-level") {
    query.level = event.target.value;
    renderCatalogResults();
  }
});

document.addEventListener("submit", event => {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  if (form.dataset.form === "settings") saveSettings(form);
  if (form.dataset.form === "note") saveNote(form);
});

document.addEventListener("toggle", event => {
  if (event.target.matches("details[data-sources][open]")) showOriginals(event.target);
}, true);

backupInput.addEventListener("change", async () => {
  const file = backupInput.files[0];
  backupInput.value = "";
  if (!file) return;
  let restored;
  try {
    if (file.size > 8 * 1024 * 1024) throw new Error("file size");
    restored = cleanState(JSON.parse(await file.text()));
  } catch {
    restored = null;
  }
  if (!restored) {
    toast("无法读取这份学习记录备份");
    return;
  }
  if (!confirm("导入备份将替换当前浏览器的学习记录、备注和设置。继续导入吗？")) return;
  state = restored;
  const saved = persist();
  question = null;
  render();
  if (saved) toast("已恢复备份");
});

window.addEventListener("storage", event => {
  if (event.key !== storageKey) return;
  state = readState() || state;
  if (view === "profile") renderProfile();
  if (view === "library") renderCatalogResults();
});

render();
