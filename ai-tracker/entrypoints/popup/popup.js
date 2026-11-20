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
let activeTab = "stats"; // "stats" | "visuals"
let activeScreen = 0;    // 0: Ecosystem, 1: Temporal Pulse, 2: Token Economy
let testOverrideIndex = 0; // 0 = Live Data, 1-5 = Synthetic Previews

// Synthetic profiles mirroring the dashboard's SIM_PRESETS
const SIM_PRESETS = [
  null, // Live Data
  { label: "Thriving", wh: 0.8, waterMl: 0.9, co2g: 0.31, prompts: 3, lateNightShare: 4, tokens: { chatgpt: 650, gemini: 420, claude: 350 } },
  { label: "Healthy", wh: 2.4, waterMl: 2.6, co2g: 0.95, prompts: 8, lateNightShare: 10, tokens: { chatgpt: 1800, gemini: 1200, claude: 900 } },
  { label: "Stressed", wh: 4.2, waterMl: 18.0, co2g: 1.65, prompts: 14, lateNightShare: 20, tokens: { chatgpt: 4200, gemini: 2500, claude: 3100 } },
  { label: "Withering", wh: 6.8, waterMl: 48.0, co2g: 2.70, prompts: 23, lateNightShare: 32, tokens: { chatgpt: 8400, gemini: 4100, claude: 6200 } },
  { label: "Barren", wh: 12.0, waterMl: 110.0, co2g: 4.80, prompts: 40, lateNightShare: 54, tokens: { chatgpt: 16500, gemini: 9200, claude: 14800 } },
];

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

// ---- Micro-Screen 1: Pet Sapling Ecosystem (5-State Machine) --------------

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
  if (wh <= 5.0) {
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
  if (wh <= 8.0) {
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
  const testPreset = SIM_PRESETS[testOverrideIndex];
  const activeWh = testPreset ? testPreset.wh : realImpact.wh;
  const activeCo2 = testPreset ? testPreset.co2g : realImpact.co2g;

  const eq = equivalents({ ...realImpact, wh: activeWh, co2g: activeCo2 });
  const st = saplingState(activeWh);

  document.getElementById("stageBadge").textContent = (testPreset ? "[Test] " : "") + st.label;
  document.getElementById("microStage").style.background = st.sky;

  // Background mound
  svg.append("ellipse")
    .attr("cx", 153)
    .attr("cy", 160)
    .attr("rx", 95)
    .attr("ry", 26)
    .attr("fill", st.ground);

  // Sapling group with gentle sway if healthy
  const tree = svg.append("g").attr("transform", "translate(153, 142)");

  // Trunk & branches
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

  // Canopy leaves (hidden when Barren)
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

  // Fallen leaves on the ground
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

  // Pet Face on Trunk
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

  // Animated tears when crying (Barren state)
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

  // Relatable forestry, car, and phone metrics
  const miles = (eq.carMeters / 1609.34);
  const carStr = miles >= 0.01 ? `${miles.toFixed(2)} mi` : `${Math.round(eq.carMeters)} m`;
  const treeHours = (activeCo2 / 2.5).toFixed(1);

  const cardsEl = document.getElementById("microCards");
  cardsEl.innerHTML = `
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

// ---- Micro-Screen 2: Temporal Pulse (24-Hour Dial) ------------------------

function renderMicroPulse(svg, stats) {
  const bots = Object.keys(CHATBOTS);
  const preset = SIM_PRESETS[testOverrideIndex];
  
  const values = [];
  const hoursData = lastHours(stats, 24);

  // Generate synthetic curve if testing, otherwise parse real data
  for (let i = 0; i < 24; i++) {
    const raw = hoursData[i];
    const dt = new Date(raw.key.replace("T", ":00:00"));
    const hr = Number.isNaN(dt.getHours()) ? parseInt(raw.label, 10) || 0 : dt.getHours();

    if (preset) {
      const isNight = hr >= 0 && hr < 5;
      const base = isNight 
        ? (testOverrideIndex === 5 ? 4 + (hr % 3) * 2 : 1) 
        : Math.max(1, Math.round(Math.sin(((hr - 8) / 14) * Math.PI) * (preset.prompts / 3)));
      values.push({ label: `${String(hr).padStart(2, "0")}:00`, hour: hr, value: Math.max(0, base) });
    } else {
      let count = 0;
      for (const b of bots) count += periodMetric(raw.period, b, "prompts", "typical");
      if (count === 0) {
        for (const b of bots) count += periodMetric(raw.period, b, "requests", "typical");
      }
      values.push({ label: raw.label, hour: hr, value: count });
    }
  }

  const maxVal = Math.max(1, ...values.map((v) => v.value));
  const lateNight = values.filter((v) => v.hour >= 0 && v.hour < 5).reduce((s, v) => s + v.value, 0);
  const totalAct = values.reduce((s, v) => s + v.value, 0);
  const lateShare = totalAct ? (lateNight / totalAct) * 100 : 0;

  let peak = values.reduce((best, cur) => (cur.value > best.value ? cur : best), values[0]);
  const isBurnout = lateShare >= 25 && lateNight > 0;

  document.getElementById("stageBadge").textContent = (preset ? "[Test] " : "") + (isBurnout ? "Night Owl Alert" : "24h Rhythm");
  document.getElementById("microStage").style.background = isBurnout ? "#231934" : "#e6f0fa";

  const g = svg.append("g").attr("transform", "translate(153, 88)");
  const innerR = 26;
  const outerR = 68;

  const angleScale = d3.scaleLinear().domain([0, 24]).range([0, 2 * Math.PI]);
  const radiusScale = d3.scaleLinear().domain([0, maxVal]).range([innerR + 6, outerR]);

  // Base ring
  g.append("circle")
    .attr("r", innerR)
    .attr("fill", "#f5e6cc")
    .attr("stroke", "#1d3c6a")
    .attr("stroke-width", 1.2);

  const arcGen = d3.arc()
    .innerRadius(innerR + 2)
    .outerRadius((d) => radiusScale(d.value))
    .startAngle((d, i) => angleScale(i))
    .endAngle((d, i) => angleScale(i + 1) - 0.03)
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
      if (d.hour >= 0 && d.hour < 5) return "#c4552d";
      return "#1d3c6a";
    })
    .attr("opacity", (d) => (d.value === 0 ? 0.35 : 0.88));

  g.append("text")
    .attr("text-anchor", "middle")
    .attr("dy", "0.35em")
    .attr("font-size", "10px")
    .attr("font-weight", "700")
    .attr("fill", "#182840")
    .text(totalAct ? peak.label : "Quiet");

  const cardsEl = document.getElementById("microCards");
  cardsEl.innerHTML = `
    <div class="buff-card">
      <div class="k">Peak Hour (24h)</div>
      <div class="v">${totalAct ? peak.label : "No activity"}</div>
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

function renderMicroTokens(svg, stats) {
  const bots = Object.keys(CHATBOTS);
  const blocks = [];
  let totalTok = 0;
  const preset = SIM_PRESETS[testOverrideIndex];

  let topBotName = "None yet";
  let maxBotTok = 0;

  for (const bot of bots) {
    let botTok = 0;
    if (preset) {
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

    // 1 block per 250 tokens (minimum 1 if any tokens exist)
    const count = botTok > 0 ? Math.min(24, Math.max(1, Math.ceil(botTok / 250))) : 0;
    for (let i = 0; i < count; i++) {
      blocks.push({ bot, color: COLORS[bot] || "#1d3c6a" });
    }
  }

  const overloaded = totalTok > 10000;
  document.getElementById("stageBadge").textContent = (preset ? "[Test] " : "") + `${fmtTokens(totalTok)} Load`;
  document.getElementById("microStage").style.background = "#e6f0fa";

  // Draw vessel container
  const vessel = svg.append("g").attr("transform", "translate(93, 24)");
  vessel.append("path")
    .attr("d", "M 0,10 L 8,128 L 112,128 L 120,10")
    .attr("fill", "#fbf7f0")
    .attr("stroke", overloaded ? "#b84a39" : "#1d3c6a")
    .attr("stroke-width", 2.5);

  // Strain warning line
  vessel.append("line")
    .attr("x1", 4).attr("y1", 34).attr("x2", 116).attr("y2", 34)
    .attr("stroke", "#b84a39")
    .attr("stroke-dasharray", "3,3");

  const cols = 6;
  const size = 15;
  vessel.selectAll(".tok-block")
    .data(blocks.slice(0, 36))
    .enter()
    .append("rect")
    .attr("class", "tok-block")
    .attr("x", (d, i) => 12 + (i % cols) * (size + 2))
    .attr("y", -20)
    .attr("width", size)
    .attr("height", size)
    .attr("rx", 3)
    .attr("fill", (d) => d.color)
    .transition()
    .duration(380)
    .delay((d, i) => i * 18)
    .attr("y", (d, i) => 110 - Math.floor(i / cols) * (size + 2));

  // ~350 tokens per standard printed book page
  const pages = (totalTok / 350).toFixed(1);

  const cardsEl = document.getElementById("microCards");
  cardsEl.innerHTML = `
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
    ? "Container straining: long context windows multiply compute & energy per reply."
    : "Keep prompts concise and start fresh chats to avoid re-sending long histories.";
}

function renderInteractive(stats) {
  const svg = d3.select("#microSvg");
  svg.selectAll("*").remove();

  document.querySelectorAll(".nav-pill").forEach((btn) => {
    btn.setAttribute("aria-current", Number(btn.dataset.screen) === activeScreen ? "true" : "false");
  });

  if (activeScreen === 0) renderMicroEcosystem(svg, stats);
  else if (activeScreen === 1) renderMicroPulse(svg, stats);
  else renderMicroTokens(svg, stats);
}

// ---- Main Render & Event Wiring -------------------------------------------

function render(stats) {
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
    renderInteractive(currentStats);
  }
}

document.getElementById("tabBtnStats").addEventListener("click", () => setTab("stats"));
document.getElementById("tabBtnVisuals").addEventListener("click", () => setTab("visuals"));

document.getElementById("devTestBtn").addEventListener("click", () => {
  // Cycle 0 to 5. 0 = Live Data, 1-5 = SIM_PRESETS
  testOverrideIndex = (testOverrideIndex + 1) % 6;
  console.log(`Manual Test Mode: ${testOverrideIndex === 0 ? "Live Data" : SIM_PRESETS[testOverrideIndex].label}`);
  if (currentStats) renderInteractive(currentStats);
});

document.getElementById("prevScreen").addEventListener("click", () => {
  activeScreen = (activeScreen + 2) % 3;
  if (currentStats) renderInteractive(currentStats);
});
document.getElementById("nextScreen").addEventListener("click", () => {
  activeScreen = (activeScreen + 1) % 3;
  if (currentStats) renderInteractive(currentStats);
});
document.querySelectorAll(".nav-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeScreen = Number(btn.dataset.screen);
    if (currentStats) renderInteractive(currentStats);
  });
});

async function refresh() {
  const stats = await api.runtime.sendMessage({ type: "get" });
  if (stats) render(stats);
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
  render(await api.runtime.sendMessage({ type: "reset" }));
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
refresh();
setInterval(refresh, 2000);