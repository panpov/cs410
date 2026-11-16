import {
  CHATBOTS,
  NAMES,
  COLORS,
  IMPACT_SCENARIOS,
  fmtBytes,
  fmtWh,
  fmtCo2,
  fmtWater,
  fmtTokens,
  lastHours,
  lastDays,
  periodMetric,
  impactFor,
  equivalents,
  sumAi,
  bytesToTokens,
  tokensOf,
  ensureShape,
  trafficBytes,
} from '@/utils/stats-lib.js';
import { submissionBody, databaseUrl } from '@/utils/share.js';

const api = browser;

const state = {
  stats: null,
  scenario: "typical",
  range: "hours",
  metric: "bytes",
  hidden: { chatgpt: false, gemini: false, claude: false, other: true },
  isolate: null,
  hovering: false,
};

function fmtMetric(metric, value) {
  if (metric === "bytes" || metric === "sent" || metric === "received") return fmtBytes(value);
  if (metric === "energy") return fmtWh(value);
  if (metric === "water") return fmtWater(value);
  if (metric === "co2") return fmtCo2(value);
  if (metric === "tokens") return fmtTokens(value);
  return Math.round(value).toLocaleString();
}

function seriesFor() {
  const stats = state.stats;
  if (state.range === "hours") return lastHours(stats, 24);
  if (state.range === "days7") return lastDays(stats, 7);
  return lastDays(stats, 30);
}

function tickEvery(n) {
  if (state.range === "hours") return 3;
  if (state.range === "days7") return 1;
  return 4;
}

function visibleBots() {
  const keys = Object.keys(CHATBOTS);
  if (state.isolate) return keys.filter((k) => k === state.isolate);
  return keys.filter((k) => !state.hidden[k]);
}

function showOther() {
  return (
    !state.isolate &&
    !state.hidden.other &&
    (state.metric === "bytes" ||
      state.metric === "sent" ||
      state.metric === "received" ||
      state.metric === "requests")
  );
}

function colTotal(period) {
  let n = 0;
  for (const bot of visibleBots()) n += periodMetric(period, bot, state.metric, state.scenario);
  if (showOther()) {
    if (state.metric === "requests") n += period.nonAi.requests || 0;
    else if (state.metric === "sent") n += period.nonAi.bytes || 0;
    else if (state.metric === "received") n += period.nonAi.bytesIn || 0;
    else n += trafficBytes(period.nonAi);
  }
  return n;
}

function hasAny(series) {
  return series.some((item) => colTotal(item.period) > 0);
}

function setTip(html, event) {
  const tip = document.getElementById("tip");
  if (!html) {
    tip.hidden = true;
    state.hovering = false;
    return;
  }
  state.hovering = true;
  tip.hidden = false;
  tip.textContent = html;
  const pad = 14;
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  const rect = tip.getBoundingClientRect();
  if (x + rect.width > window.innerWidth - 8) x = event.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 8) y = event.clientY - rect.height - pad;
  tip.style.left = x + "px";
  tip.style.top = y + "px";
}

function renderChart() {
  const el = document.getElementById("chart");
  const empty = document.getElementById("chartEmpty");
  const series = seriesFor();
  el.replaceChildren();
  const max = Math.max(1, ...series.map((item) => colTotal(item.period)));
  const every = tickEvery();
  const bots = visibleBots();

  series.forEach((item, i) => {
    const col = document.createElement("div");
    col.className = "col";
    const stack = document.createElement("div");
    stack.className = "stack";
    const parts = [];
    for (const bot of bots) {
      const v = periodMetric(item.period, bot, state.metric, state.scenario);
      parts.push({ bot, v, color: COLORS[bot] });
    }
    if (showOther()) {
      let v = trafficBytes(item.period.nonAi);
      if (state.metric === "requests") v = item.period.nonAi.requests || 0;
      else if (state.metric === "sent") v = item.period.nonAi.bytes || 0;
      else if (state.metric === "received") v = item.period.nonAi.bytesIn || 0;
      parts.push({ bot: "other", v, color: COLORS.other });
    }
    for (const part of parts) {
      const seg = document.createElement("div");
      seg.className = "seg-bar";
      seg.style.background = part.color;
      seg.style.height = (part.v / max) * 100 + "%";
      stack.appendChild(seg);
    }
    const tick = document.createElement("div");
    tick.className = "tick";
    tick.textContent = i % every === 0 ? item.label : "";
    col.append(stack, tick);
    col.addEventListener("mousemove", (event) => {
      const lines = [item.label];
      for (const part of parts) {
        if (!part.v) continue;
        const name = part.bot === "other" ? "Other sites" : NAMES[part.bot];
        lines.push(`${name}: ${fmtMetric(state.metric, part.v)}`);
      }
      if (lines.length === 1) lines.push("No traffic in this bucket");
      setTip(lines.join("\n"), event);
    });
    col.addEventListener("mouseleave", () => setTip(null));
    el.appendChild(col);
  });

  if (!hasAny(series)) {
    empty.hidden = false;
    empty.textContent =
      state.metric === "prompts" || state.metric === "energy" || state.metric === "water" || state.metric === "co2" || state.metric === "tokens"
        ? "No prompts detected yet. Ask ChatGPT, Gemini, or Claude something, then refresh. Hourly history starts after this update."
        : "No traffic in this range yet. Browse as usual; bars fill in as requests are counted.";
  } else {
    empty.hidden = true;
  }
}

function renderLegend() {
  const el = document.getElementById("legend");
  el.replaceChildren();
  const items = [
    ...Object.keys(CHATBOTS).map((bot) => ({ id: bot, name: NAMES[bot], color: COLORS[bot] })),
    { id: "other", name: "Other sites", color: COLORS.other },
  ];
  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    const pressed = item.id === "other" ? showOther() : visibleBots().includes(item.id);
    btn.setAttribute("aria-pressed", pressed ? "true" : "false");
    btn.innerHTML = `<i class="swatch" style="background:${item.color}"></i>${item.name}`;
    btn.addEventListener("click", () => {
      if (
        item.id === "other" &&
        state.metric !== "bytes" &&
        state.metric !== "sent" &&
        state.metric !== "received" &&
        state.metric !== "requests"
      )
        return;
      state.hidden[item.id] = !state.hidden[item.id];
      if (item.id !== "other") state.isolate = null;
      render(state.stats);
    });
    el.appendChild(btn);
  }
}

function renderBots(stats, total, ai) {
  const bots = document.getElementById("bots");
  bots.replaceChildren();
  const maxBot = Math.max(1, ...Object.values(stats.ai).map((b) => trafficBytes(b)));
  const aiTraffic = trafficBytes(ai);
  const impact = impactFor(stats, state.scenario);
  for (const [key, bucket] of Object.entries(stats.ai)) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "card bot";
    card.setAttribute("aria-pressed", state.isolate === key ? "true" : "false");
    const ofAi = aiTraffic ? ((trafficBytes(bucket) / aiTraffic) * 100).toFixed(1) : "0.0";
    card.innerHTML = `
      <div class="bot-name"><span class="dot" style="background:${COLORS[key]}"></span>${NAMES[key] || key}</div>
      <div class="bot-bytes">${fmtBytes(trafficBytes(bucket))}</div>
      <div class="l" style="color:var(--muted);font-size:12px">
        ${fmtBytes(bucket.bytes)} sent · ${fmtBytes(bucket.bytesIn)} received · ${bucket.requests.toLocaleString()} requests · ${(bucket.prompts || 0).toLocaleString()} prompts · ${ofAi}% of AI traffic
      </div>
      <div class="l" style="color:var(--muted);font-size:12px;margin-top:4px">
        ${fmtWh(impact.byBot[key].wh)} · ${fmtCo2(impact.byBot[key].co2g)} · ${fmtWater(impact.byBot[key].waterMl)}
      </div>
      <div class="hbar"><div style="width:${(trafficBytes(bucket) / maxBot) * 100}%;background:${COLORS[key]}"></div></div>
    `;
    card.addEventListener("click", () => {
      state.isolate = state.isolate === key ? null : key;
      render(stats);
    });
    bots.appendChild(card);
  }
}

function renderImpact(stats) {
  const impact = impactFor(stats, state.scenario);
  const scenario = IMPACT_SCENARIOS[state.scenario];
  document.getElementById("leadWh").textContent = fmtWh(impact.wh);
  document.getElementById("leadCo2").textContent = fmtCo2(impact.co2g);
  document.getElementById("leadWater").textContent = fmtWater(impact.waterMl);
  document.getElementById("leadNote").textContent = impact.prompts
    ? `${impact.prompts.toLocaleString()} detected prompts · ${scenario.label}`
    : "No prompts detected yet — estimates appear after you send chatbot messages.";

  const seg = document.getElementById("scenarioSeg");
  if (!seg.dataset.ready) {
    for (const s of Object.values(IMPACT_SCENARIOS)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.scenario = s.id;
      btn.textContent = s.label;
      btn.addEventListener("click", () => {
        state.scenario = s.id;
        render(state.stats);
      });
      seg.appendChild(btn);
    }
    seg.dataset.ready = "1";
  }
  for (const btn of seg.querySelectorAll("button")) {
    btn.setAttribute("aria-pressed", btn.dataset.scenario === state.scenario ? "true" : "false");
  }

  document.getElementById("scenarioBlurb").textContent = scenario.blurb;

  const grid = document.getElementById("impactGrid");
  grid.replaceChildren();
  const cards = [
    { title: "Electricity", value: fmtWh(impact.wh), sub: "Data-center compute and overhead", art: "images/icon-energy.jpg" },
    { title: "Carbon dioxide", value: fmtCo2(impact.co2g), sub: "CO₂-equivalent, inference only", art: "images/icon-carbon.jpg" },
    { title: "Water", value: fmtWater(impact.waterMl), sub: "Mostly evaporative cooling", art: "images/icon-water.jpg" },
  ];
  for (const c of cards) {
    const el = document.createElement("section");
    el.className = "card impact";
    el.innerHTML = `<img class="art" src="${c.art}" alt="">
      <div class="l" style="color:var(--muted);font-size:12px">${c.title}</div>
      <div class="big">${c.value}</div><div class="mini">${c.sub}</div>`;
    grid.appendChild(el);
  }

  const eq = equivalents(impact);
  const eqEl = document.getElementById("eq");
  const car = eq.carMeters;
  const carLabel =
    car >= 1000 ? (car / 1000).toFixed(1) + " km of average car travel" :
    car >= 1 ? Math.round(car) + " m of average car travel" :
    "less than a meter of average car travel";
  eqEl.replaceChildren();
  const pills = [
    `${eq.phoneCharges.toFixed(1)} smartphone charges`,
    `${eq.ledMinutes.toFixed(0)} min of a 10 W LED bulb`,
    `${eq.tvSeconds.toFixed(0)} sec of a 100 W TV`,
    `${eq.cups < 0.05 ? eq.cups.toFixed(3) : eq.cups.toFixed(2)} cups of water`,
    carLabel,
  ];
  if (!impact.prompts) {
    eqEl.innerHTML = `<span>Equivalents will appear once prompts are detected.</span>`;
  } else {
    for (const p of pills) {
      const span = document.createElement("span");
      span.textContent = p;
      eqEl.appendChild(span);
    }
  }
}

function renderMix(stats, ai, total) {
  const mix = document.getElementById("mix");
  const legend = document.getElementById("mixLegend");
  mix.replaceChildren();
  legend.replaceChildren();
  const parts = [
    ...Object.keys(CHATBOTS).map((bot) => ({
      name: NAMES[bot],
      color: COLORS[bot],
      v: trafficBytes(stats.ai[bot]),
    })),
    { name: "Other sites", color: COLORS.other, v: trafficBytes(stats.nonAi) },
  ];
  for (const p of parts) {
    const span = document.createElement("span");
    span.style.background = p.color;
    span.style.width = total ? (p.v / total) * 100 + "%" : "0";
    mix.appendChild(span);
    const lab = document.createElement("span");
    lab.innerHTML = `<i class="swatch" style="background:${p.color}"></i>${p.name} ${total ? ((p.v / total) * 100).toFixed(1) : "0.0"}%`;
    legend.appendChild(lab);
  }
}

function renderTokens(stats) {
  const ai = sumAi(stats.ai);
  const inn = bytesToTokens(ai.promptInBytes);
  const out = bytesToTokens(ai.promptOutBytes);
  const total = inn + out;
  document.getElementById("tokenHeadline").textContent = total ? fmtTokens(total) : "–";
  document.getElementById("tokenSub").textContent = total
    ? `${fmtTokens(inn)} estimated in prompts · ${fmtTokens(out)} estimated in replies`
    : "Reload the chatbot tab, then send a message. Tokens are estimated from the message text, about 4 characters each.";

  const split = document.getElementById("tokenSplit");
  split.replaceChildren();
  const inSeg = document.createElement("span");
  inSeg.className = "split-in";
  inSeg.style.width = total ? (inn / total) * 100 + "%" : "0";
  const outSeg = document.createElement("span");
  outSeg.className = "split-out";
  outSeg.style.width = total ? (out / total) * 100 + "%" : "0";
  split.append(inSeg, outSeg);

  const legend = document.getElementById("tokenLegend");
  legend.innerHTML = `
    <span><i class="swatch" style="background:#2f6f62"></i>Input (prompt bodies)</span>
    <span><i class="swatch" style="background:#c4552d"></i>Output (response length, if visible)</span>
  `;

  const rows = document.getElementById("tokenBots");
  rows.replaceChildren();
  const maxTok = Math.max(1, ...Object.values(stats.ai).map((b) => tokensOf(b).in + tokensOf(b).out));
  for (const [key, bucket] of Object.entries(stats.ai)) {
    const t = tokensOf(bucket);
    const row = document.createElement("div");
    row.className = "token-row";
    const barIn = maxTok ? (t.in / maxTok) * 100 : 0;
    const barOut = maxTok ? (t.out / maxTok) * 100 : 0;
    row.innerHTML = `
      <span>${NAMES[key]}</span>
      <span class="bar"><i style="width:${barIn}%;background:#2f6f62"></i><i style="width:${barOut}%;background:${COLORS[key]}"></i></span>
      <span class="num">${fmtTokens(t.in + t.out)}</span>
    `;
    rows.appendChild(row);
  }
}

function renderTable(stats) {
  const days = lastDays(stats, 30);
  const dayRows = document.getElementById("dayRows");
  dayRows.replaceChildren();
  const withData = days.filter((d) => {
    const aiB = trafficBytes(sumAi(d.period.ai));
    return aiB + trafficBytes(d.period.nonAi) > 0;
  }).reverse();
  if (!withData.length) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="8" class="empty">No daily rows yet.</td>`;
    dayRows.appendChild(tr);
    return;
  }
  for (const item of withData) {
    const ai = sumAi(item.period.ai);
    const other = trafficBytes(item.period.nonAi);
    const tot = trafficBytes(ai) + other;
    const tr = document.createElement("tr");
    tr.innerHTML = `
        <td>${item.key}</td>
        <td class="num">${fmtBytes(trafficBytes(item.period.ai.chatgpt))}</td>
        <td class="num">${fmtBytes(trafficBytes(item.period.ai.gemini))}</td>
        <td class="num">${fmtBytes(trafficBytes(item.period.ai.claude))}</td>
      <td class="num">${ai.prompts.toLocaleString()}</td>
      <td class="num">${fmtTokens(bytesToTokens(ai.promptInBytes) + bytesToTokens(ai.promptOutBytes))}</td>
      <td class="num">${fmtBytes(other)}</td>
      <td class="num">${tot ? ((ai.bytes / tot) * 100).toFixed(2) + "%" : "–"}</td>
    `;
    dayRows.appendChild(tr);
  }
}

function render(stats) {
  stats = ensureShape(stats);
  state.stats = stats;
  const ai = sumAi(stats.ai);
  const non = stats.nonAi;
  const total = trafficBytes(ai) + trafficBytes(non);
  const share = total ? (trafficBytes(ai) / total) * 100 : 0;

  document.getElementById("share").textContent = total ? share.toFixed(1) + "%" : "–";
  document.getElementById("aiBytes").textContent = fmtBytes(ai.bytes);
  document.getElementById("aiBytesIn").textContent = fmtBytes(ai.bytesIn);
  document.getElementById("otherBytes").textContent = fmtBytes(non.bytes);
  document.getElementById("otherBytesIn").textContent = fmtBytes(non.bytesIn);
  document.getElementById("prompts").textContent = ai.prompts.toLocaleString();
  document.getElementById("tokTotal").textContent = fmtTokens(
    bytesToTokens(ai.promptInBytes) + bytesToTokens(ai.promptOutBytes)
  );
  document.getElementById("since").textContent =
    "Counting since " + new Date(stats.since).toLocaleString() + " · stays on this device unless you share it";
  renderSharePreview(stats);

  renderMix(stats, ai, total);
  renderBots(stats, total, ai);
  renderImpact(stats);
  renderTokens(stats);
  renderLegend();
  renderChart();
  renderTable(stats);
}

function wireSeg(id, attr, key) {
  document.getElementById(id).addEventListener("click", (event) => {
    const btn = event.target.closest("button");
    if (!btn || !btn.dataset[attr]) return;
    state[key] = btn.dataset[attr];
    for (const b of event.currentTarget.querySelectorAll("button")) {
      b.setAttribute("aria-pressed", b === btn ? "true" : "false");
    }
    if (
      key === "metric" &&
      state.metric !== "bytes" &&
      state.metric !== "sent" &&
      state.metric !== "received" &&
      state.metric !== "requests"
    ) {
      state.hidden.other = true;
    }
    render(state.stats);
  });
}

function renderSharePreview(stats) {
  const el = document.getElementById("sharePreview");
  if (!el || !stats) return;
  el.textContent = JSON.stringify(
    submissionBody(stats, "assigned-when-you-send", {
      version: api.runtime.getManifest().version,
      reason: "manual",
    }),
    null,
    2
  );
}

function setShareStatus(text, kind) {
  const el = document.getElementById("shareStatus");
  el.textContent = text;
  el.className = "share-status" + (kind ? " " + kind : "");
}

function applyShareStatus(status) {
  const stop = document.getElementById("stopShare");
  const send = document.getElementById("shareStats");
  if (!status) return;
  stop.hidden = !status.autoShare;
  send.textContent = status.autoShare ? "Send now" : "Send my stats";
  if (status.autoShare && status.lastShareAt) {
    setShareStatus(
      "Daily sharing is on. Last sent " + new Date(status.lastShareAt).toLocaleString() + ".",
      "ok"
    );
  }
}

async function refreshShareStatus() {
  try {
    applyShareStatus(await api.runtime.sendMessage({ type: "shareStatus" }));
  } catch {}
}

async function refresh() {
  if (state.hovering) return;
  const stats = await api.runtime.sendMessage({ type: "get" });
  if (stats) render(stats);
  await refreshShareStatus();
}

document.getElementById("shareStats").addEventListener("click", async () => {
  if (!databaseUrl()) {
    setShareStatus("Sharing is not configured. Add the database URL to share-config.js.", "err");
    return;
  }
  // Ask Firefox during the click, before any await, so the browser still
  // counts this as the user's action and shows its consent prompt.
  const isFirefox = typeof browser !== "undefined" && typeof browser.runtime?.getBrowserInfo === "function";
  const firefoxConsent = isFirefox ? browser.permissions.request({ data_collection: ["browsingActivity"] }) : null;
  const firefoxPerms = isFirefox ? browser.permissions.getAll() : null;
  if (firefoxConsent) {
    let granted = false;
    let managed = false;
    try {
      const [answer, current] = await Promise.all([firefoxConsent, firefoxPerms]);
      granted = answer;
      managed = Boolean(current && Object.prototype.hasOwnProperty.call(current, "data_collection"));
    } catch {
      granted = false;
      managed = false;
    }
    if (managed && !granted) {
      setShareStatus("Firefox needs permission to transmit optional browsing totals before this can send.", "err");
      return;
    }
  }
  if (!state.stats) {
    setShareStatus("Stats are still loading. Try again in a moment.", "err");
    return;
  }
  const ok = confirm(
    "Send anonymous aggregate totals to the study database?\n\n" +
      "This includes sent and received bytes, requests, prompts, and token estimates, plus a random install id. " +
      "After this first send, the extension will upload once a day automatically until you press Stop daily sharing. " +
      "It does not include page URLs or message text."
  );
  if (!ok) return;

  const button = document.getElementById("shareStats");
  button.disabled = true;
  setShareStatus("Sending…");
  try {
    const result = await api.runtime.sendMessage({ type: "share" });
    if (!result || !result.ok) throw new Error((result && result.error) || "unknown error");
    applyShareStatus(result);
    setShareStatus(
      "Sent. Daily sharing is on. Record id " + (result.name || "saved") + ".",
      "ok"
    );
  } catch (error) {
    setShareStatus("Could not send: " + error.message + ". Check the database rules.", "err");
  } finally {
    button.disabled = false;
  }
});

document.getElementById("stopShare").addEventListener("click", async () => {
  if (!confirm("Stop automatic daily uploads? You can send again later from this page.")) return;
  applyShareStatus(await api.runtime.sendMessage({ type: "stopShare" }));
  setShareStatus("Daily sharing is off. Totals stay on this device.", "ok");
});

document.getElementById("refresh").addEventListener("click", refresh);
document.getElementById("reset").addEventListener("click", async () => {
  if (!confirm("Reset all AI traffic counts, prompts, and hourly/daily history?")) return;
  render(await api.runtime.sendMessage({ type: "reset" }));
});
wireSeg("rangeSeg", "range", "range");
wireSeg("metricSeg", "metric", "metric");

refresh();
setInterval(refresh, 5000);
