import * as d3 from 'd3';
import {
  CHATBOTS,
  NAMES,
  COLORS,
  fmtBytes,
  fmtWh,
  fmtTokens,
  ensureShape,
  sumAi,
  trafficBytes,
  impactFor,
  equivalents,
  lastHours,
  periodMetric,
  tokensOf,
} from '@/utils/stats-lib.js';

const api = browser;

let currentStats = null;
let activeTab = "stats";
let activeScreen = "ecosystem";
let hasRenderedTokens = false;
let testOverrideIndex = 0;

const SIM_ORDER = ["live", "thriving", "healthy", "stressed", "withering", "barren"];

const SIM_PRESETS = {
  thriving: { label: "Thriving", wh: 0.8, waterMl: 0.9, co2g: 0.31, prompts: 3, lateNightShare: 4, tokens: { chatgpt: 250, gemini: 420, claude: 500 } },
  healthy:  { label: "Healthy", wh: 2.4, waterMl: 2.6, co2g: 0.95, prompts: 8, lateNightShare: 10, tokens: { chatgpt: 6000, gemini: 8000, claude: 3000 } },
  stressed: { label: "Stressed", wh: 12.0, waterMl: 11.5, co2g: 4.70, prompts: 35, lateNightShare: 20, tokens: { chatgpt: 12000, gemini: 10000, claude: 5600 } },
  withering:{ label: "Withering", wh: 28.0, waterMl: 25.8, co2g: 10.90, prompts: 80, lateNightShare: 32, tokens: { chatgpt: 14000, gemini: 98000, claude: 18200 } },
  barren:   { label: "Barren", wh: 175.0, waterMl: 150.0, co2g: 67.55, prompts: 500, lateNightShare: 54, tokens: { chatgpt: 705000, gemini: 625000, claude: 880000 } },
};

function row(label, bucket, cls = "") {
  const tr = document.createElement("tr");
  if (cls) tr.className = cls;
  const cells = [
    label,
    fmtBytes(trafficBytes(bucket)),
    fmtBytes(bucket.bytes || 0) + "↑ / " + fmtBytes(bucket.bytesIn || 0) + "↓",
  ];
  cells.forEach((text, i) => {
    const td = document.createElement("td");
    td.textContent = text;
    if (i > 0) td.className = "num";
    tr.appendChild(td);
  });
  return tr;
}

function saplingState(wh) {
  if (wh <= 1.5) {
    return {
      label: "Thriving · " + fmtWh(wh),
      sky: "#e6f0fa",
      ground: "#e8d5b5",
      trunk: "#8c6239",
      leafColor: "#52b788",
      leafScale: 1,
      droop: 0,
      fallenCount: 0,
      mood: "happy",
      caution: "Your campus sapling is thriving! Low AI footprint today.",
    };
  }
  if (wh <= 3.0) {
    return {
      label: "Healthy · " + fmtWh(wh),
      sky: "#e1ecf7",
      ground: "#e6d2b2",
      trunk: "#8c6239",
      leafColor: "#74c69d",
      leafScale: 0.92,
      droop: 3,
      fallenCount: 0,
      mood: "calm",
      caution: "Steady usage. Batching questions helps keep energy costs low.",
    };
  }
  if (wh <= 15.0) {
    return {
      label: "Stressed · " + fmtWh(wh),
      sky: "#dde3ea",
      ground: "#dfd0b8",
      trunk: "#7f5f43",
      leafColor: "#d9ae61",
      leafScale: 0.8,
      droop: 10,
      fallenCount: 2,
      mood: "worried",
      caution: "Leaves are yellowing. Consider lighter searches for quick facts.",
    };
  }
  if (wh <= 35.0) {
    return {
      label: "Withering · " + fmtWh(wh),
      sky: "#cfd5dc",
      ground: "#d5c7b2",
      trunk: "#6e5644",
      leafColor: "#b88b4a",
      leafScale: 0.6,
      droop: 18,
      fallenCount: 4,
      mood: "sad",
      caution: "Heavy energy draw—your sapling is losing leaves.",
    };
  }
  return {
    label: "Barren · " + fmtWh(wh),
    sky: "#bfc5cc",
    ground: "#c7bdb0",
    trunk: "#5e4b56",
    leafColor: "#8c6d53",
    leafScale: 0,
    droop: 24,
    fallenCount: 6,
    mood: "crying",
    caution: "Overuse alert: high energy & cooling footprint has stripped the sapling.",
  };
}

function renderMicroEcosystem(svg, stats) {
  const realImpact = impactFor(stats, "typical");
  const testSimKey = SIM_ORDER[testOverrideIndex];
  const testPreset = SIM_PRESETS[testSimKey];
  const activeWh = testPreset ? testPreset.wh : realImpact.wh;
  const activeCo2 = testPreset ? testPreset.co2g : realImpact.co2g;

  const eq = equivalents({ ...realImpact, wh: activeWh, co2g: activeCo2 });
  const st = saplingState(activeWh);

  const testLabel = testOverrideIndex > 0 ? `[Test ${testOverrideIndex}] ` : "";
  document.getElementById("stageBadge").textContent = testLabel + st.label;
  document.getElementById("microStage").style.background = st.sky;

  svg.append("ellipse")
    .attr("cx", 153)
    .attr("cy", 160)
    .attr("rx", 95)
    .attr("ry", 26)
    .attr("fill", st.ground);

  const tree = svg.append("g").attr("transform", "translate(153, 142)");

  tree.append("path")
    .attr("d", "M -7,5 Q -5,-35 0,-68 Q 5,-35 7,5 Z")
    .attr("fill", st.trunk);
  tree.append("path")
    .attr("d", `M -2,-42 Q -22,${-56 + st.droop * 0.4} -34,${-52 + st.droop}`)
    .attr("stroke", st.trunk)
    .attr("stroke-width", 4.5)
    .attr("stroke-linecap", "round")
    .attr("fill", "none");
  tree.append("path")
    .attr("d", `M 2,-46 Q 22,${-60 + st.droop * 0.4} 34,${-55 + st.droop}`)
    .attr("stroke", st.trunk)
    .attr("stroke-width", 4.5)
    .attr("stroke-linecap", "round")
    .attr("fill", "none");

  const leafSpots = [
    { x: 0, y: -78, r: -10 },
    { x: -16, y: -66 + st.droop * 0.4, r: -35 },
    { x: 16, y: -66 + st.droop * 0.4, r: 35 },
    { x: -35, y: -52 + st.droop, r: -50 },
    { x: 35, y: -55 + st.droop, r: 50 },
  ];

  if (st.leafScale > 0) {
    const leaves = tree.selectAll(".canopy-leaf")
      .data(leafSpots.slice(0, Math.max(1, 5 - Math.floor(st.fallenCount / 2))))
      .enter()
      .append("path")
      .attr("class", "canopy-leaf")
      .attr("d", "M 0,0 C -10,-10 -10,-24 0,-32 C 10,-24 10,-10 0,0 Z")
      .attr("fill", st.leafColor)
      .attr("stroke", "#182840")
      .attr("stroke-width", 1)
      .attr("stroke-opacity", 0.25)
      .attr("transform", (d) => `translate(${d.x},${d.y}) rotate(${d.r}) scale(0.1)`);

    leaves.transition()
      .duration(450)
      .attr("transform", (d) => `translate(${d.x},${d.y}) rotate(${d.r + st.droop}) scale(${st.leafScale})`);
  }

  const fallenSpots = [-52, -32, -18, 20, 38, 55].slice(0, st.fallenCount);
  tree.selectAll(".fallen-leaf")
    .data(fallenSpots)
    .enter()
    .append("ellipse")
    .attr("cx", (d) => d)
    .attr("cy", (d, i) => 6 + (i % 2) * 4)
    .attr("rx", 7)
    .attr("ry", 3.2)
    .attr("fill", st.leafColor)
    .attr("opacity", 0.85);

  const face = tree.append("g").attr("transform", "translate(0, -24)");
  face.append("circle").attr("cx", -4.5).attr("cy", 0).attr("r", 1.6).attr("fill", "#182840");
  face.append("circle").attr("cx", 4.5).attr("cy", 0).attr("r", 1.6).attr("fill", "#182840");

  if (st.mood === "happy" || st.mood === "calm") {
    face.append("path")
      .attr("d", "M -4,4 Q 0,8 4,4")
      .attr("stroke", "#182840")
      .attr("stroke-width", 1.4)
      .attr("fill", "none");
  } else if (st.mood === "worried") {
    face.append("line")
      .attr("x1", -4).attr("y1", 5.5).attr("x2", 4).attr("y2", 4.5)
      .attr("stroke", "#182840").attr("stroke-width", 1.4);
  } else {
    face.append("path")
      .attr("d", "M -4,7 Q 0,3 4,7")
      .attr("stroke", "#182840")
      .attr("stroke-width", 1.4)
      .attr("fill", "none");
  }

  if (st.mood === "crying") {
    [-5, 5].forEach((xOffset, idx) => {
      const tear = face.append("circle")
        .attr("cx", xOffset)
        .attr("cy", 3)
        .attr("r", 1.8)
        .attr("fill", "#4b8bf5");
      tear.append("animate")
        .attr("attributeName", "cy")
        .attr("values", "3;16;3")
        .attr("dur", `${1.2 + idx * 0.25}s`)
        .attr("repeatCount", "indefinite");
      tear.append("animate")
        .attr("attributeName", "opacity")
        .attr("values", "1;0.1;1")
        .attr("dur", `${1.2 + idx * 0.25}s`)
        .attr("repeatCount", "indefinite");
    });
  }

  const miles = (eq.carMeters / 1609.34);
  const carStr = miles >= 0.01 ? `${miles.toFixed(2)} mi` : `${Math.round(eq.carMeters)} m`;
  const treeHours = (activeCo2 / 2.5).toFixed(1);

  document.getElementById("microCards").innerHTML = `
    <div class="buff-card">
      <div class="k">Phone Charges</div>
      <div class="v">${eq.phoneCharges.toFixed(2)} charges</div>
    </div>
    <div class="buff-card">
      <div class="k">Car Travel Eq.</div>
      <div class="v">${carStr} driven</div>
    </div>
    <div class="buff-card full">
      <div class="k">Campus Forestry Offset</div>
      <div class="v">${treeHours} tree-hours of CO₂ absorption (${activeCo2.toFixed(2)} g CO₂e)</div>
    </div>
  `;
  document.getElementById("microCaution").textContent = st.caution;
}

function renderMicroPulse(svg, stats) {
  const bots = Object.keys(CHATBOTS);
  const testSimKey = SIM_ORDER[testOverrideIndex];
  const preset = SIM_PRESETS[testSimKey];

  const values = Array.from({ length: 24 }, (_, i) => ({
    label: `${String(i).padStart(2, "0")}:00`,
    hour: i,
    value: 0,
    dominantBot: null,
  }));

  if (testSimKey !== "live" && preset) {
    for (let hr = 0; hr < 24; hr++) {
      let base = 0;
      let dom = "chatgpt";
      if (testSimKey === "thriving") {
        base = hr === 10 ? 4 : (hr === 14 ? 2 : 0);
        dom = hr === 14 ? "claude" : "chatgpt";
      } else if (testSimKey === "healthy") {
        base = (hr >= 9 && hr <= 17) ? Math.max(1, Math.round(Math.sin(((hr - 9) / 8) * Math.PI) * 8)) : 0;
        dom = hr > 13 ? "gemini" : "chatgpt";
      } else if (testSimKey === "stressed") {
        base = (hr === 10 || hr === 22) ? 18 : ((hr > 10 && hr < 22) ? 4 : 0);
        dom = hr > 18 ? "claude" : "chatgpt";
      } else if (testSimKey === "withering") {
        base = (hr >= 13 && hr <= 17) ? 28 : ((hr === 2 || hr === 3) ? 10 : 2);
        dom = hr < 6 ? "claude" : "gemini";
      } else if (testSimKey === "barren") {
        base = (hr >= 0 && hr < 5) ? 35 + (hr % 3) * 12 : ((hr > 12 && hr < 18) ? 8 : 1);
        dom = hr < 6 ? "claude" : "chatgpt";
      }
      values[hr].value = base;
      values[hr].dominantBot = base > 0 ? dom : null;
    }
  } else {
    const hoursData = lastHours(stats, 24);
    for (const raw of hoursData) {
      const dt = new Date(raw.key.replace("T", ":00:00"));
      const hr = Number.isNaN(dt.getHours()) ? parseInt(raw.label, 10) || 0 : dt.getHours();

      let count = 0;
      let maxBot = null;
      let maxBotVal = -1;

      for (const b of bots) {
        let v = periodMetric(raw.period, b, "prompts", "typical");
        if (v === 0) v = periodMetric(raw.period, b, "requests", "typical");
        count += v;
        if (v > maxBotVal) { maxBotVal = v; maxBot = b; }
      }
      if (values[hr]) {
        values[hr].value = count;
        values[hr].dominantBot = count > 0 ? maxBot : null;
      }
    }
  }

  const maxVal = Math.max(1, ...values.map((v) => v.value));
  const lateNight = values.filter((v) => v.hour >= 0 && v.hour < 5).reduce((s, v) => s + v.value, 0);
  const totalAct = values.reduce((s, v) => s + v.value, 0);
  const lateShare = totalAct ? (lateNight / totalAct) * 100 : 0;
  const peakSlot = values.reduce((best, cur) => (cur.value > best.value ? cur : best), values[0]);

  let persona = "Mindful Day Planner";
  if (lateShare >= 25 && lateNight > 0) persona = "Midnight Oil Burner (Sleep Alert)";
  else if (peakSlot.hour >= 18) persona = "Evening Deep-Diver";
  else if (totalAct === 0) persona = "Quiet Observer";

  const isBurnout = persona.includes("Sleep Alert");

  const testLabel = testOverrideIndex > 0 ? `[Test ${testOverrideIndex}] ` : "";
  document.getElementById("stageBadge").textContent = testLabel + persona;
  document.getElementById("microStage").style.background = isBurnout ? "#231934" : "#e6f0fa";

  const g = svg.append("g").attr("transform", "translate(153, 88)");
  const innerR = 26;
  const outerR = 68;

  const angleScale = d3.scaleLinear().domain([0, 24]).range([0, 2 * Math.PI]);
  const radiusScale = d3.scaleLinear().domain([0, maxVal]).range([innerR + 6, outerR]);

  g.append("circle")
    .attr("r", innerR)
    .attr("fill", "#f5e6cc")
    .attr("stroke", "#1d3c6a")
    .attr("stroke-width", 1.2);

  const arcGen = d3.arc()
    .innerRadius(innerR + 2)
    .outerRadius((d) => radiusScale(d.value))
    .startAngle((d) => angleScale(d.hour))
    .endAngle((d) => angleScale(d.hour + 1) - 0.04)
    .padAngle(0.01)
    .cornerRadius(2);

  g.selectAll(".pulse-arc")
    .data(values)
    .enter()
    .append("path")
    .attr("class", "pulse-arc")
    .attr("d", arcGen)
    .attr("fill", (d) => {
      if (d.value === 0) return "#cfdceb";
      return COLORS[d.dominantBot] || "#1d3c6a";
    })
    .attr("opacity", (d) => (d.value === 0 ? 0.35 : 0.88));

  g.append("text")
    .attr("text-anchor", "middle")
    .attr("dy", "0.35em")
    .attr("font-size", "10px")
    .attr("font-weight", "700")
    .attr("fill", "#182840")
    .text(totalAct ? peakSlot.label : "Quiet");

  document.getElementById("microCards").innerHTML = `
    <div class="buff-card">
      <div class="k">Peak Hour (24h)</div>
      <div class="v">${totalAct ? peakSlot.label : "No activity"}</div>
    </div>
    <div class="buff-card">
      <div class="k">Late-Night Share</div>
      <div class="v">${lateShare.toFixed(0)}% (12a–5a)</div>
    </div>
  `;
  document.getElementById("microCaution").textContent = isBurnout
    ? "Caution: High late-night AI activity detected. Protect your sleep schedule!"
    : "Healthy daytime cadence. Pacing queries prevents cognitive fatigue.";
}

// ---- Micro-Screen 3: AI Diet & Token Economy ------------------------------

function getBlockPath(bot, size) {
  if (bot === "chatgpt") return `M 0,0 L ${size},0 L ${size},${size} L 0,${size} Z`;
  if (bot === "claude") return `M ${size / 2},0 L ${size},${size} L 0,${size} Z`;
  return "";
}

function renderMicroTokens(svg, stats) {
  const bots = Object.keys(CHATBOTS);
  const blocks = [];
  let totalTok = 0;
  const testSimKey = SIM_ORDER[testOverrideIndex];
  const preset = SIM_PRESETS[testSimKey];

  let topBotName = "None yet";
  let maxBotTok = 0;

  const isBarrenTest = testOverrideIndex === 5;
  const blockVal = isBarrenTest ? 4000 : 1500;
  const maxVisualBlocks = 126; // 21 cols × 6 rows cleanly inside the tapered bucket

  for (const bot of bots) {
    let botTok = 0;
    if (testSimKey !== "live" && preset) {
      botTok = preset.tokens[bot] || 0;
    } else {
      const t = tokensOf(stats.ai[bot] || {});
      botTok = t.in + t.out;
    }
    totalTok += botTok;

    if (botTok > maxBotTok) {
      maxBotTok = botTok;
      topBotName = NAMES[bot];
    }

    const count = botTok > 0 ? Math.min(60, Math.max(1, Math.ceil(botTok / blockVal))) : 0;
    for (let i = 0; i < count; i++) {
      blocks.push({ bot, color: COLORS[bot] || "#1d3c6a" });
    }
  }

  blocks.sort((a, b) => a.bot.localeCompare(b.bot));
  const visibleBlocks = blocks.slice(0, maxVisualBlocks);

  const overloaded = totalTok > 100000;
  const maxCapacityTok = maxVisualBlocks * blockVal;
  const testLabel = testOverrideIndex > 0 ? `[Test ${testOverrideIndex}] ` : "";
  document.getElementById("stageBadge").textContent = testLabel + `${fmtTokens(totalTok)} Load`;
  document.getElementById("microStage").style.background = "#e6f0fa";

  const capNoteEl = document.getElementById("tokenCapacityNote");
  capNoteEl.textContent =
    `Bucket holds up to ${maxVisualBlocks} blocks (${fmtTokens(maxCapacityTok)} at ${fmtTokens(blockVal)}/block) · Totals above max still update`;

  const vessel = svg.append("g").attr("transform", "translate(43, 16)");

  vessel.append("path")
    .attr("d", "M 0,10 L 10,140 L 208,140 L 218,10")
    .attr("fill", "#fbf7f0")
    .attr("stroke", overloaded ? "#b84a39" : "#1d3c6a")
    .attr("stroke-width", 2.5);

  vessel.append("line")
    .attr("x1", 6).attr("y1", 34).attr("x2", 214).attr("y2", 34)
    .attr("stroke", "#b84a39")
    .attr("stroke-dasharray", "3,3");

  const cols = 21;
  const size = 7;
  const gap = 1.5;

  const drawShape = (el, d) => {
    if (d.bot === "gemini") {
      el.append("circle")
        .attr("cx", size / 2)
        .attr("cy", size / 2)
        .attr("r", size / 2)
        .attr("fill", d.color);
    } else {
      el.append("path")
        .attr("d", getBlockPath(d.bot, size))
        .attr("fill", d.color);
    }
  };

  if (!hasRenderedTokens) {
    const elements = vessel.selectAll(".tok-block")
      .data(visibleBlocks)
      .enter()
      .append("g")
      .attr("class", "tok-block")
      .attr("transform", (d, i) => `translate(${20 + (i % cols) * (size + gap)}, -20)`);

    elements.each(function (d) {
      drawShape(d3.select(this), d);
    });

    elements.transition()
      .duration(380)
      .delay((d, i) => i * 6)
      .attr("transform", (d, i) => `translate(${20 + (i % cols) * (size + gap)}, ${128 - Math.floor(i / cols) * (size + gap)})`);

    hasRenderedTokens = true;
  } else {
    const elements = vessel.selectAll(".tok-block")
      .data(visibleBlocks)
      .enter()
      .append("g")
      .attr("class", "tok-block")
      .attr("transform", (d, i) => `translate(${20 + (i % cols) * (size + gap)}, ${128 - Math.floor(i / cols) * (size + gap)})`);

    elements.each(function (d) {
      drawShape(d3.select(this), d);
    });
  }

  const pages = (totalTok / 350).toFixed(1);

  document.getElementById("microCards").innerHTML = `
    <div class="buff-card">
      <div class="k">Book Equivalent</div>
      <div class="v">~${pages} pages</div>
    </div>
    <div class="buff-card">
      <div class="k">Heaviest Model</div>
      <div class="v">${topBotName}</div>
    </div>
  `;
  document.getElementById("microCaution").textContent = overloaded
    ? `Over 100k tokens: bucket outline warns of heavy context load (max ${maxVisualBlocks} blocks shown; counter tracks full total).`
    : "Keep prompts concise and start fresh chats to avoid re-sending long histories.";
}

function renderInteractive(stats) {
  const svg = d3.select("#microSvg");
  svg.selectAll("*").remove();

  const showTokenExtras = activeScreen === "tokens";
  document.getElementById("tokenLegendRow").style.display = (activeScreen === "tokens" || activeScreen === "pulse") ? "flex" : "none";
  document.getElementById("tokenCapacityNote").style.display = showTokenExtras ? "block" : "none";

  document.querySelectorAll(".nav-pill").forEach((btn) => {
    btn.setAttribute("aria-current", btn.dataset.screen === activeScreen ? "true" : "false");
  });

  if (activeScreen === "ecosystem") renderMicroEcosystem(svg, stats);
  else if (activeScreen === "pulse") renderMicroPulse(svg, stats);
  else renderMicroTokens(svg, stats);
}

// ---- Main Render & Event Wiring -------------------------------------------

function render(stats, isPoll = false) {
  stats = ensureShape(stats);
  currentStats = stats;
  const ai = sumAi(stats.ai);
  const non = stats.nonAi;
  const total = trafficBytes(ai) + trafficBytes(non);

  const share = total ? (trafficBytes(ai) / total) * 100 : 0;
  document.getElementById("share").textContent = total ? share.toFixed(2) + "%" : "–";
  document.getElementById("meter").style.width = share + "%";

  document.getElementById("ratio").textContent = trafficBytes(non)
    ? `AI ÷ non-AI ratio: ${(trafficBytes(ai) / trafficBytes(non)).toFixed(4)} (${((trafficBytes(ai) / trafficBytes(non)) * 100).toFixed(2)}%)`
    : "";

  const rows = document.getElementById("rows");
  rows.replaceChildren();
  for (const [key, bucket] of Object.entries(stats.ai)) rows.appendChild(row(NAMES[key] || key, bucket));
  rows.appendChild(row("All AI chatbots", ai, "total"));
  rows.appendChild(row("Other websites", non, "total"));

  document.getElementById("since").textContent =
    "Counting since " + new Date(stats.since).toLocaleString() + ". Sent ↑ and received ↓; header sizes are estimates.";

  if (activeTab === "visuals") {
    renderInteractive(stats);
  }
}

function setTab(tab) {
  activeTab = tab;
  const isStats = tab === "stats";
  document.getElementById("tab-stats").hidden = !isStats;
  document.getElementById("tab-interactive").hidden = isStats;
  document.getElementById("tabBtnStats").setAttribute("aria-selected", isStats ? "true" : "false");
  document.getElementById("tabBtnVisuals").setAttribute("aria-selected", isStats ? "false" : "true");
  if (!isStats && currentStats) {
    hasRenderedTokens = false;
    renderInteractive(currentStats);
  }
}

document.getElementById("tabBtnStats").addEventListener("click", () => setTab("stats"));
document.getElementById("tabBtnVisuals").addEventListener("click", () => setTab("visuals"));

document.getElementById("devTestBtn").addEventListener("click", () => {
  testOverrideIndex = (testOverrideIndex + 1) % SIM_ORDER.length;
  const key = SIM_ORDER[testOverrideIndex];
  console.log(`Manual Test Mode: ${key === "live" ? "Live Data" : SIM_PRESETS[key].label}`);
  hasRenderedTokens = false;
  if (currentStats) renderInteractive(currentStats);
});

document.getElementById("prevScreen").addEventListener("click", () => {
  const screens = ["ecosystem", "pulse", "tokens"];
  const currentIdx = screens.indexOf(activeScreen);
  activeScreen = screens[(currentIdx + 2) % 3];
  hasRenderedTokens = false;
  if (currentStats) renderInteractive(currentStats);
});

document.getElementById("nextScreen").addEventListener("click", () => {
  const screens = ["ecosystem", "pulse", "tokens"];
  const currentIdx = screens.indexOf(activeScreen);
  activeScreen = screens[(currentIdx + 1) % 3];
  hasRenderedTokens = false;
  if (currentStats) renderInteractive(currentStats);
});

document.querySelectorAll(".nav-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeScreen = btn.dataset.screen;
    hasRenderedTokens = false;
    if (currentStats) renderInteractive(currentStats);
  });
});

async function refresh(isPoll = false) {
  const stats = await api.runtime.sendMessage({ type: "get" });
  if (stats) render(stats, isPoll);
}

async function checkPermission() {
  const ok = await api.permissions.contains({ origins: ["<all_urls>"] });
  document.getElementById("perm").style.display = ok ? "none" : "block";
}

async function openDashboard(event) {
  if (event) event.preventDefault();
  await api.runtime.sendMessage({ type: "openDashboard" });
  window.close();
}

document.getElementById("grant").addEventListener("click", async (event) => {
  event.stopPropagation();
  await api.permissions.request({ origins: ["<all_urls>"] });
  checkPermission();
});

document.getElementById("reset").addEventListener("click", async (event) => {
  event.stopPropagation();
  render(await api.runtime.sendMessage({ type: "reset" }), false);
});

document.getElementById("open").addEventListener("click", openDashboard);
document.getElementById("summary").addEventListener("click", openDashboard);
document.getElementById("summary").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    openDashboard(event);
  }
});

checkPermission();
refresh(false);
setInterval(() => refresh(true), 2000);
