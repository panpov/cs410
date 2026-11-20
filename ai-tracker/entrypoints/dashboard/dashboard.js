import * as d3 from 'd3';
import * as MatterPkg from 'matter-js';
import * as animePkg from 'animejs';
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

const Matter = MatterPkg.default ?? MatterPkg;
const api = browser;

// Cross-version helper for animejs (supports both v3 default export & v4 .animate)
function runAnime(targets, props) {
  try {
    if (typeof animePkg.animate === "function") {
      return animePkg.animate(targets, props);
    }
    const fn = animePkg.default || animePkg;
    if (typeof fn === "function") {
      return fn({ targets, ...props });
    }
  } catch {}
  return null;
}

const state = {
  stats: null,
  scenario: "typical",
  range: "hours",
  metric: "bytes",
  hidden: { chatgpt: false, gemini: false, claude: false, other: true },
  isolate: null,
  hovering: false,
  // Interactive Studio state
  studioScreen: "ecosystem", // "ecosystem" | "pulse" | "tokens"
  simPreset: "live",         // "live" | "thriving" | "healthy" | "stressed" | "withering" | "barren"
  ecoFocus: "all",           // "all" | "forestry" | "car" | "phone"
};

// Preset overrides so users/developers can test all 5 animation states anytime
const SIM_PRESETS = {
  thriving: { wh: 0.8, waterMl: 0.9, co2g: 0.31, prompts: 3, lateNightShare: 4, tokens: { chatgpt: 650, gemini: 420, claude: 350 } },
  healthy:  { wh: 2.4, waterMl: 2.6, co2g: 0.95, prompts: 8, lateNightShare: 10, tokens: { chatgpt: 1800, gemini: 1200, claude: 900 } },
  stressed: { wh: 4.2, waterMl: 18.0, co2g: 1.65, prompts: 14, lateNightShare: 20, tokens: { chatgpt: 4200, gemini: 2500, claude: 3100 } },
  withering:{ wh: 6.8, waterMl: 48.0, co2g: 2.70, prompts: 23, lateNightShare: 32, tokens: { chatgpt: 8400, gemini: 4100, claude: 6200 } },
  barren:   { wh: 12.0, waterMl: 110.0, co2g: 4.80, prompts: 40, lateNightShare: 54, tokens: { chatgpt: 16500, gemini: 9200, claude: 14800 } },
};

function getStudioImpact(stats) {
  const real = impactFor(stats, state.scenario);
  if (state.simPreset === "live" || !SIM_PRESETS[state.simPreset]) {
    return { ...real, isSim: false, preset: null };
  }
  const p = SIM_PRESETS[state.simPreset];
  return {
    wh: p.wh,
    waterMl: p.waterMl,
    co2g: p.co2g,
    prompts: p.prompts,
    byBot: real.byBot,
    isSim: true,
    preset: p,
  };
}

// ============================================================================
// SCREEN 1: MACRO ENVIRONMENTAL ECOSYSTEM DIORAMA (D3 + Anime.js)
// ============================================================================

function getSaplingProfile(wh) {
  if (wh <= 1.5) {
    return {
      stage: "Thriving",
      skyTop: "#cfe4fa",
      skyBot: "#eaf4fc",
      hillBack: "#b7dfc5",
      hillFront: "#e9d8b8",
      trunk: "#7c5836",
      canopy: "#40916c",
      leafScale: 1,
      droop: 0,
      fallen: 0,
      stumps: 0,
      waterRatio: 0.92,
      mood: "happy",
      caution: "Campus forest is thriving! Your AI queries are well within a sustainable daily footprint.",
    };
  }
  if (wh <= 3.0) {
    return {
      stage: "Healthy",
      skyTop: "#d5e5f6",
      skyBot: "#edf3f9",
      hillBack: "#c5dfca",
      hillFront: "#e6d4b4",
      trunk: "#7c5836",
      canopy: "#52b788",
      leafScale: 0.92,
      droop: 4,
      fallen: 1,
      stumps: 2,
      waterRatio: 0.78,
      mood: "calm",
      caution: "Healthy balance. Combining follow-up questions into single prompts saves compute and cooling water.",
    };
  }
  if (wh <= 5.0) {
    return {
      stage: "Stressed",
      skyTop: "#d7dee6",
      skyBot: "#e9ecef",
      hillBack: "#d4d6b8",
      hillFront: "#dfd0b6",
      trunk: "#70533b",
      canopy: "#d9ae61",
      leafScale: 0.78,
      droop: 11,
      fallen: 4,
      stumps: 5,
      waterRatio: 0.55,
      mood: "worried",
      caution: "Noticeable resource strain: leaves are yellowing and campus forestry offset demand is climbing.",
    };
  }
  if (wh <= 8.0) {
    return {
      stage: "Withering",
      skyTop: "#c5ccd3",
      skyBot: "#dde1e5",
      hillBack: "#c9c5b1",
      hillFront: "#d4c6b0",
      trunk: "#634c3d",
      canopy: "#b58342",
      leafScale: 0.55,
      droop: 19,
      fallen: 7,
      stumps: 9,
      waterRatio: 0.32,
      mood: "sad",
      caution: "High environmental cost: data-center evaporative cooling and power draw are withering the grove.",
    };
  }
  return {
    stage: "Barren",
    skyTop: "#b2b8c0",
    skyBot: "#cfd4d9",
    hillBack: "#b8b4a6",
    hillFront: "#c5bcb0",
    trunk: "#594652",
    canopy: "#8c6d53",
    leafScale: 0,
    droop: 26,
    fallen: 10,
    stumps: 12,
    waterRatio: 0.12,
    mood: "crying",
    caution: "Overuse warning: heavy AI footprint has stripped the sapling bare and depleted the cooling reservoir.",
  };
}

function renderEcosystemDiorama(stats) {
  const impact = getStudioImpact(stats);
  const eq = equivalents(impact);
  const prof = getSaplingProfile(impact.wh);

  document.getElementById("ecoStatusBadge").textContent =
    `${prof.stage} Ecosystem · ${fmtWh(impact.wh)} (${impact.prompts} prompts)`;

  const svg = d3.select("#ecoSvg");
  svg.selectAll("*").remove();

  // Gradient Definitions
  const defs = svg.append("defs");
  const skyGrad = defs.append("linearGradient")
    .attr("id", "skyGrad").attr("x1", "0%").attr("y1", "0%").attr("x2", "0%").attr("y2", "100%");
  skyGrad.append("stop").attr("offset", "0%").attr("stop-color", prof.skyTop);
  skyGrad.append("stop").attr("offset", "100%").attr("stop-color", prof.skyBot);

  // Sky Background
  svg.append("rect").attr("width", 960).attr("height", 340).attr("fill", "url(#skyGrad)");

  // Sun / Overcast disc
  svg.append("circle")
    .attr("cx", 120)
    .attr("cy", 68)
    .attr("r", 34)
    .attr("fill", prof.stage === "Barren" ? "#d8dce0" : "#f5e6cc")
    .attr("opacity", 0.9);

  // Back Campus Forestry Hills
  svg.append("path")
    .attr("d", "M 0,220 Q 240,145 520,210 T 960,195 L 960,340 L 0,340 Z")
    .attr("fill", prof.hillBack);

  // Foreground Buff Terrarium Hill
  svg.append("path")
    .attr("d", "M 0,255 Q 320,210 640,250 T 960,240 L 960,340 L 0,340 Z")
    .attr("fill", prof.hillFront);

  // ---- 1. Campus Forestry Grove (12 trees that turn into stumps) -----------
  const forestOp = state.ecoFocus === "all" || state.ecoFocus === "forestry" ? 1 : 0.25;
  const forestG = svg.append("g").attr("opacity", forestOp);

  const treeX = [55, 105, 155, 205, 255, 305, 625, 675, 725, 775, 825, 880];
  treeX.forEach((x, idx) => {
    const y = idx < 6 ? 215 - Math.sin(idx * 0.6) * 18 : 225 - Math.cos(idx * 0.6) * 14;
    const isStump = idx < prof.stumps;
    const tg = forestG.append("g").attr("transform", `translate(${x}, ${y})`);

    if (isStump) {
      // Logged tree stump in Buff/Brown
      tg.append("rect").attr("x", -6).attr("y", -10).attr("width", 12).attr("height", 12).attr("rx", 2).attr("fill", "#8c6239");
      tg.append("ellipse").attr("cx", 0).attr("cy", -10).attr("rx", 6).attr("ry", 2.5).attr("fill", "#f5e6cc");
    } else {
      // Standing pine/deciduous campus tree
      tg.append("rect").attr("x", -3.5).attr("y", -14).attr("width", 7).attr("height", 16).attr("fill", "#7c5836");
      tg.append("path")
        .attr("d", "M 0,-52 L -18,-12 L 18,-12 Z")
        .attr("fill", prof.canopy)
        .attr("opacity", 0.9);
      tg.append("path")
        .attr("d", "M 0,-66 L -14,-32 L 14,-32 Z")
        .attr("fill", prof.canopy);
    }
  });

  // ---- 2. Data Center Water Cooling Basin (Right side) ---------------------
  const waterOp = state.ecoFocus === "all" || state.ecoFocus === "phone" ? 1 : 0.25;
  const basinG = svg.append("g").attr("transform", "translate(700, 252)").attr("opacity", waterOp);

  basinG.append("rect")
    .attr("x", 0).attr("y", 0).attr("width", 210).attr("height", 56).attr("rx", 10)
    .attr("fill", "#d8cfc2").attr("stroke", "#1d3c6a").attr("stroke-width", 1.5);

  const waterHeight = Math.round(48 * prof.waterRatio);
  basinG.append("rect")
    .attr("class", "water-level")
    .attr("x", 4)
    .attr("y", 52 - waterHeight)
    .attr("width", 202)
    .attr("height", waterHeight)
    .attr("rx", 7)
    .attr("fill", "#4b8bf5")
    .attr("opacity", 0.82);

  basinG.append("text")
    .attr("x", 105).attr("y", 32).attr("text-anchor", "middle")
    .attr("font-size", "11px").attr("font-weight", "700").attr("fill", "#182840")
    .text(`Cooling Basin · ${fmtWater(impact.waterMl)}`);

  // Smartphone battery icons on the left
  const phoneG = svg.append("g").attr("transform", "translate(42, 254)").attr("opacity", waterOp);
  const chargeCount = Math.min(6, Math.max(1, Math.ceil(eq.phoneCharges)));
  for (let i = 0; i < 6; i++) {
    const px = i * 34;
    const active = i < chargeCount && impact.wh > 0;
    phoneG.append("rect")
      .attr("x", px).attr("y", 0).attr("width", 24).attr("height", 42).attr("rx", 4)
      .attr("fill", "#fbf7f0").attr("stroke", "#1d3c6a").attr("stroke-width", 1.5);
    phoneG.append("rect")
      .attr("x", px + 4).attr("y", active ? 8 : 30)
      .attr("width", 16).attr("height", active ? 28 : 6).attr("rx", 2)
      .attr("fill", active ? "#c8964b" : "#cfdceb");
  }
  phoneG.append("text")
    .attr("x", 0).attr("y", 56).attr("font-size", "11px").attr("font-weight", "700").attr("fill", "#182840")
    .text(`${eq.phoneCharges.toFixed(2)} smartphone charges`);

  // ---- 3. EV Car Miles Track across the Midground --------------------------
  const carOp = state.ecoFocus === "all" || state.ecoFocus === "car" ? 1 : 0.25;
  const roadG = svg.append("g").attr("opacity", carOp);
  roadG.append("line")
    .attr("x1", 60).attr("y1", 242).attr("x2", 900).attr("y2", 242)
    .attr("stroke", "#8c7a66").attr("stroke-width", 3).attr("stroke-dasharray", "8,6");

  const carGroup = roadG.append("g").attr("id", "ecoCarAvatar").attr("transform", "translate(90, 224)");
  carGroup.append("rect").attr("x", 0).attr("y", 4).attr("width", 38).attr("height", 12).attr("rx", 4).attr("fill", "#1d3c6a");
  carGroup.append("path").attr("d", "M 6,4 L 12,-4 L 28,-4 L 33,4 Z").attr("fill", "#4b8bf5");
  carGroup.append("circle").attr("cx", 9).attr("cy", 16).attr("r", 4).attr("fill", "#182840");
  carGroup.append("circle").attr("cx", 29).attr("cy", 16).attr("r", 4).attr("fill", "#182840");

  const travelDist = Math.min(720, Math.max(0, Math.round(eq.carMeters * 2.5)));
  if (travelDist > 2 && carGroup.node()) {
    runAnime(carGroup.node(), {
      translateX: [90, 90 + travelDist],
      translateY: [224, 224],
      duration: 1800,
      easing: "easeOutCubic",
    });
  }

  // ---- 4. Centerpiece Digital Pet Sapling Mascot ---------------------------
  const saplingG = svg.append("g")
    .attr("id", "macroSapling")
    .attr("transform", "translate(480, 285)");

  // Terrarium Glass Dome Pedestal
  saplingG.append("ellipse")
    .attr("cx", 0).attr("cy", 12).attr("rx", 86).attr("ry", 20)
    .attr("fill", "#d8c3a5").attr("stroke", "#1d3c6a").attr("stroke-width", 1.5);

  // Trunk & Branches
  saplingG.append("path")
    .attr("d", "M -11,8 Q -8,-58 0,-118 Q 8,-58 11,8 Z")
    .attr("fill", prof.trunk);
  saplingG.append("path")
    .attr("d", `M -4,-68 Q -38,${-92 + prof.droop * 0.5} -58,${-84 + prof.droop}`)
    .attr("stroke", prof.trunk).attr("stroke-width", 7).attr("stroke-linecap", "round").attr("fill", "none");
  saplingG.append("path")
    .attr("d", `M 4,-74 Q 38,${-98 + prof.droop * 0.5} 58,${-88 + prof.droop}`)
    .attr("stroke", prof.trunk).attr("stroke-width", 7).attr("stroke-linecap", "round").attr("fill", "none");

  const canopyLeaves = [
    { x: 0, y: -130, r: 0 },
    { x: -24, y: -112 + prof.droop * 0.3, r: -30 },
    { x: 24, y: -112 + prof.droop * 0.3, r: 30 },
    { x: -46, y: -92 + prof.droop * 0.7, r: -48 },
    { x: 46, y: -95 + prof.droop * 0.7, r: 48 },
    { x: -62, y: -82 + prof.droop, r: -65 },
    { x: 62, y: -85 + prof.droop, r: 65 },
  ];

  if (prof.leafScale > 0) {
    const visibleLeaves = canopyLeaves.slice(0, Math.max(1, 7 - Math.floor(prof.fallen / 2)));
    saplingG.selectAll(".macro-leaf")
      .data(visibleLeaves)
      .enter()
      .append("path")
      .attr("class", "macro-leaf")
      .attr("d", "M 0,0 C -15,-14 -15,-36 0,-48 C 15,-36 15,-14 0,0 Z")
      .attr("fill", prof.canopy)
      .attr("stroke", "#182840")
      .attr("stroke-width", 1.2)
      .attr("stroke-opacity", 0.25)
      .attr("transform", (d) => `translate(${d.x},${d.y}) rotate(${d.r + prof.droop}) scale(${prof.leafScale})`);
  }

  // Fallen leaves around pedestal
  const fallenX = [-68, -52, -36, -20, -8, 14, 28, 44, 60, 74].slice(0, prof.fallen);
  saplingG.selectAll(".fallen-macro")
    .data(fallenX)
    .enter()
    .append("ellipse")
    .attr("cx", (d) => d)
    .attr("cy", (d, i) => 10 + (i % 3) * 4)
    .attr("rx", 9)
    .attr("ry", 4)
    .attr("fill", prof.canopy);

  // Expressive Pet Face
  const face = saplingG.append("g").attr("transform", "translate(0, -42)");
  face.append("circle").attr("cx", -7).attr("cy", 0).attr("r", 2.5).attr("fill", "#182840");
  face.append("circle").attr("cx", 7).attr("cy", 0).attr("r", 2.5).attr("fill", "#182840");

  if (prof.mood === "happy" || prof.mood === "calm") {
    face.append("path")
      .attr("d", "M -6,6 Q 0,13 6,6")
      .attr("stroke", "#182840").attr("stroke-width", 2).attr("fill", "none");
  } else if (prof.mood === "worried") {
    face.append("line")
      .attr("x1", -6).attr("y1", 9).attr("x2", 6).attr("y2", 7)
      .attr("stroke", "#182840").attr("stroke-width", 2);
  } else {
    face.append("path")
      .attr("d", "M -6,11 Q 0,4 6,11")
      .attr("stroke", "#182840").attr("stroke-width", 2).attr("fill", "none");
  }

  if (prof.mood === "crying") {
    [-8, 8].forEach((ox, idx) => {
      const tear = face.append("circle").attr("cx", ox).attr("cy", 5).attr("r", 2.8).attr("fill", "#4b8bf5");
      tear.append("animate")
        .attr("attributeName", "cy").attr("values", "5;24;5")
        .attr("dur", `${1.1 + idx * 0.25}s`).attr("repeatCount", "indefinite");
    });
  }

  // Metric summary cards below the diorama
  const miles = eq.carMeters / 1609.34;
  const carText = miles >= 0.01 ? `${miles.toFixed(2)} miles` : `${Math.round(eq.carMeters)} meters`;
  const treeHours = (impact.co2g / 2.5).toFixed(1);

  document.getElementById("ecoMetrics").innerHTML = `
    <div class="studio-metric-card">
      <div class="k">Smartphone Charges</div>
      <div class="v">${eq.phoneCharges.toFixed(2)}</div>
      <div class="s">Based on 12 Wh battery</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Car Travel Equivalent</div>
      <div class="v">${carText}</div>
      <div class="s">EPA average passenger vehicle</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Campus Forestry Demand</div>
      <div class="v">${treeHours} tree-hrs</div>
      <div class="s">${prof.stumps} / 12 virtual grove trees impacted</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Cooling Water Drawn</div>
      <div class="v">${fmtWater(impact.waterMl)}</div>
      <div class="s">${eq.cups.toFixed(2)} cups of water</div>
    </div>
  `;
  document.getElementById("ecoCaution").textContent = prof.caution;
}

// ============================================================================
// SCREEN 2: TEMPORAL PULSE (24-Hour Radial Dial + Stream Wave)
// ============================================================================

function renderTemporalPulse(stats) {
  const rawHours = lastHours(stats, 24);
  const bots = Object.keys(CHATBOTS);
  const preset = SIM_PRESETS[state.simPreset];

  const hourlyData = rawHours.map((item, idx) => {
    const dt = new Date(item.key.replace("T", ":00:00"));
    const hr = Number.isNaN(dt.getHours()) ? idx % 24 : dt.getHours();

    if (state.simPreset !== "live" && preset) {
      // Synthetic curve for preset previews
      const isNight = hr >= 0 && hr < 5;
      const base = isNight
        ? (state.simPreset === "barren" ? 6 + (hr % 3) * 3 : 1)
        : Math.max(1, Math.round(Math.sin(((hr - 8) / 14) * Math.PI) * (preset.prompts / 3)));
      return {
        label: `${String(hr).padStart(2, "0")}:00`,
        hour: hr,
        chatgpt: Math.max(0, Math.round(base * 0.5)),
        gemini: Math.max(0, Math.round(base * 0.3)),
        claude: Math.max(0, Math.round(base * 0.2)),
        total: Math.max(0, base),
      };
    }

    const row = { label: item.label, hour: hr, chatgpt: 0, gemini: 0, claude: 0, total: 0 };
    for (const b of bots) {
      let v = periodMetric(item.period, b, "prompts", state.scenario);
      if (v === 0) v = periodMetric(item.period, b, "requests", state.scenario);
      row[b] = v;
      row.total += v;
    }
    return row;
  });

  const maxTotal = Math.max(1, ...hourlyData.map((d) => d.total));
  const sumTotal = hourlyData.reduce((s, d) => s + d.total, 0);
  const nightTotal = hourlyData.filter((d) => d.hour >= 0 && d.hour < 5).reduce((s, d) => s + d.total, 0);
  const nightShare = sumTotal ? (nightTotal / sumTotal) * 100 : 0;
  const peakSlot = hourlyData.reduce((best, cur) => (cur.total > best.total ? cur : best), hourlyData[0]);

  let persona = "Mindful Day Planner";
  if (nightShare >= 25 && nightTotal > 0) persona = "Midnight Oil Burner (Sleep Alert)";
  else if (peakSlot.hour >= 18) persona = "Evening Deep-Diver";
  else if (sumTotal === 0) persona = "Quiet Observer";

  document.getElementById("pulsePersonaBadge").textContent = `Persona: ${persona}`;

  // ---- Left SVG: 24-Hour Circular Dial -------------------------------------
  const dialSvg = d3.select("#pulseDialSvg");
  dialSvg.selectAll("*").remove();

  const dialG = dialSvg.append("g").attr("transform", "translate(180, 160)");
  const innerR = 48;
  const outerR = 128;

  // Outer bezel in Buff
  dialG.append("circle")
    .attr("r", outerR + 12)
    .attr("fill", "#fbf7f0")
    .attr("stroke", "#dfd5c5")
    .attr("stroke-width", 2);

  // Day/Night inner ring
  dialG.append("circle")
    .attr("r", innerR)
    .attr("fill", nightShare >= 25 ? "#2b1d3d" : "#f5e6cc")
    .attr("stroke", "#1d3c6a")
    .attr("stroke-width", 1.5);

  const angle = d3.scaleLinear().domain([0, 24]).range([0, 2 * Math.PI]);
  const rad = d3.scaleLinear().domain([0, maxTotal]).range([innerR + 8, outerR]);

  const arc = d3.arc()
    .innerRadius(innerR + 4)
    .outerRadius((d) => rad(d.total))
    .startAngle((d, i) => angle(i))
    .endAngle((d, i) => angle(i + 1) - 0.03)
    .cornerRadius(3);

  dialG.selectAll(".dial-bar")
    .data(hourlyData)
    .enter()
    .append("path")
    .attr("class", "dial-bar")
    .attr("d", arc)
    .attr("fill", (d) => {
      if (d.total === 0) return "#dbe4ee";
      if (d.hour >= 0 && d.hour < 5) return "#c4552d";
      return "#1d3c6a";
    })
    .on("mousemove", (event, d) => {
      setTip(`${d.label}\nTotal activity: ${d.total}\nChatGPT: ${d.chatgpt} · Gemini: ${d.gemini} · Claude: ${d.claude}`, event);
    })
    .on("mouseleave", () => setTip(null));

  // Clock hour labels (00, 06, 12, 18)
  [
    { h: 0, text: "24" },
    { h: 6, text: "06" },
    { h: 12, text: "12" },
    { h: 18, text: "18" },
  ].forEach((mk) => {
    const a = angle(mk.h) - Math.PI / 2;
    dialG.append("text")
      .attr("x", Math.cos(a) * (outerR + 2))
      .attr("y", Math.sin(a) * (outerR + 2))
      .attr("text-anchor", "middle")
      .attr("dy", "0.35em")
      .attr("font-size", "11px")
      .attr("font-weight", "700")
      .attr("fill", "#182840")
      .text(mk.text);
  });

  dialG.append("text")
    .attr("text-anchor", "middle")
    .attr("dy", "-0.2em")
    .attr("font-size", "11px")
    .attr("fill", nightShare >= 25 ? "#f5e6cc" : "#5c6b7c")
    .text("PEAK");

  dialG.append("text")
    .attr("text-anchor", "middle")
    .attr("dy", "1.0em")
    .attr("font-size", "14px")
    .attr("font-weight", "700")
    .attr("fill", nightShare >= 25 ? "#ffffff" : "#182840")
    .text(sumTotal ? peakSlot.label : "–");

  // ---- Right SVG: Smooth Layered Area Stream -------------------------------
  const waveSvg = d3.select("#pulseWaveSvg");
  waveSvg.selectAll("*").remove();

  const margin = { top: 24, right: 20, bottom: 34, left: 36 };
  const w = 540 - margin.left - margin.right;
  const h = 320 - margin.top - margin.bottom;
  const wg = waveSvg.append("g").attr("transform", `translate(${margin.left},${margin.top})`);

  const x = d3.scaleLinear().domain([0, 23]).range([0, w]);
  const y = d3.scaleLinear().domain([0, maxTotal * 1.15]).range([h, 0]);

  const stack = d3.stack().keys(["chatgpt", "gemini", "claude"]);
  const stackedSeries = stack(hourlyData);

  const area = d3.area()
    .x((d, i) => x(i))
    .y0((d) => y(d[0]))
    .y1((d) => y(d[1]))
    .curve(d3.curveCatmullRom.alpha(0.5));

  const streamColors = {
    chatgpt: "#0f9d76",
    gemini: "#4b8bf5",
    claude: "#c8964b",
  };

  wg.selectAll(".stream-layer")
    .data(stackedSeries)
    .enter()
    .append("path")
    .attr("class", "stream-layer")
    .attr("d", area)
    .attr("fill", (d) => streamColors[d.key])
    .attr("opacity", 0.82);

  wg.append("g")
    .attr("transform", `translate(0,${h})`)
    .call(
      d3.axisBottom(x)
        .ticks(8)
        .tickFormat((i) => (hourlyData[i] ? hourlyData[i].label : ""))
    );

  wg.append("g").call(d3.axisLeft(y).ticks(5));

  document.getElementById("pulseMetrics").innerHTML = `
    <div class="studio-metric-card">
      <div class="k">Peak Activity Hour</div>
      <div class="v">${sumTotal ? peakSlot.label : "None"}</div>
      <div class="s">${peakSlot.total} interactions in peak slot</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Late-Night Share (12a–5a)</div>
      <div class="v">${nightShare.toFixed(1)}%</div>
      <div class="s">${nightTotal} late-night interactions</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Active Hours (Last 24h)</div>
      <div class="v">${hourlyData.filter((d) => d.total > 0).length} / 24h</div>
      <div class="s">Hours with at least 1 query</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Cadence Status</div>
      <div class="v">${nightShare >= 25 ? "Burnout Risk" : "Balanced"}</div>
      <div class="s">Based on circadian usage window</div>
    </div>
  `;

  document.getElementById("pulseCaution").textContent =
    nightShare >= 25
      ? "Cautionary Alert: Over a quarter of your AI usage occurs between midnight and 5 AM. Late-night cognitive offloading often correlates with academic burnout."
      : "Your AI usage is concentrated during standard daytime study hours. Maintaining clear offline boundaries at night supports retention.";
}

// ============================================================================
// SCREEN 3: AI DIET & TOKEN ECONOMY (Matter.js 2D Rigid-Body Physics)
// ============================================================================

let physicsEngine = null;
let physicsRender = null;
let physicsRunner = null;

function stopPhysics() {
  if (physicsRender && Matter.Render) {
    Matter.Render.stop(physicsRender);
  }
  if (physicsRunner && Matter.Runner) {
    Matter.Runner.stop(physicsRunner);
  }
}

function spawnTokenBody(x, y, bot) {
  const palette = {
    chatgpt: "#0f9d76",
    gemini: "#4b8bf5",
    claude: "#d97757",
  };
  const fill = palette[bot] || "#c8964b";
  const isCircle = bot === "gemini";
  if (isCircle) {
    return Matter.Bodies.circle(x, y, 16, {
      restitution: 0.45,
      friction: 0.1,
      render: { fillStyle: fill, strokeStyle: "#182840", lineWidth: 1.5 },
    });
  }
  return Matter.Bodies.rectangle(x, y, 30, 30, {
    chamfer: { radius: 6 },
    restitution: 0.35,
    friction: 0.15,
    render: { fillStyle: fill, strokeStyle: "#182840", lineWidth: 1.5 },
  });
}

function renderTokenPhysics(stats) {
  const canvas = document.getElementById("tokenCanvas");
  if (!canvas) return;

  stopPhysics();

  const preset = SIM_PRESETS[state.simPreset];
  const tokenByBot = {};
  let totalTokens = 0;

  for (const bot of Object.keys(CHATBOTS)) {
    if (state.simPreset !== "live" && preset) {
      tokenByBot[bot] = preset.tokens[bot] || 0;
    } else {
      const t = tokensOf(stats.ai[bot] || {});
      tokenByBot[bot] = t.in + t.out;
    }
    totalTokens += tokenByBot[bot];
  }

  const overloaded = totalTokens > 12000;
  document.getElementById("tokenLoadBadge").textContent =
    `${fmtTokens(totalTokens)} Processed · ${overloaded ? "Container Overflowing!" : "Within Capacity"}`;

  // Setup Matter.js Engine
  const engine = Matter.Engine.create();
  physicsEngine = engine;

  const render = Matter.Render.create({
    canvas,
    engine,
    options: {
      width: 560,
      height: 320,
      wireframes: false,
      background: "#e6f0fa",
    },
  });
  physicsRender = render;

  // Container Bin Walls (U-shaped vessel in the center of canvas)
  const wallOpts = {
    isStatic: true,
    render: { fillStyle: overloaded ? "#b84a39" : "#1d3c6a" },
  };
  const ground = Matter.Bodies.rectangle(280, 296, 320, 16, wallOpts);
  const leftWall = Matter.Bodies.rectangle(126, 200, 14, 190, wallOpts);
  const rightWall = Matter.Bodies.rectangle(434, 200, 14, 190, wallOpts);

  Matter.Composite.add(engine.world, [ground, leftWall, rightWall]);

  // Spawn blocks proportional to tokens (~1 block per 250 tokens, up to 55 blocks)
  const bodies = [];
  for (const bot of Object.keys(CHATBOTS)) {
    const count = tokenByBot[bot] > 0 ? Math.min(22, Math.max(1, Math.ceil(tokenByBot[bot] / 250))) : 0;
    for (let i = 0; i < count; i++) {
      const x = 165 + Math.random() * 230;
      const y = -20 - i * 28 - Math.random() * 20;
      bodies.push(spawnTokenBody(x, y, bot));
    }
  }
  Matter.Composite.add(engine.world, bodies);

  // Mouse drag interaction
  const mouse = Matter.Mouse.create(canvas);
  const mouseConstraint = Matter.MouseConstraint.create(engine, {
    mouse,
    constraint: { stiffness: 0.2, render: { visible: false } },
  });
  Matter.Composite.add(engine.world, mouseConstraint);
  render.mouse = mouse;

  Matter.Render.run(render);
  const runner = Matter.Runner.create();
  physicsRunner = runner;
  Matter.Runner.run(runner, engine);

  // Literary & Cognitive Load Comparisons on the right
  const pages = totalTokens / 350;
  const gatsbyPct = Math.min(100, (totalTokens / 64000) * 100);
  const thesisPct = Math.min(100, (totalTokens / 15000) * 100);

  document.getElementById("tokenLiteraryBox").innerHTML = `
    <div class="book-card">
      <h3>Printed Book Pages</h3>
      <div style="font-size:22px;font-weight:750">${pages.toFixed(1)} pages</div>
      <div class="sub">Assuming ~350 tokens per standard novel page</div>
    </div>
    <div class="book-card">
      <h3>Senior Thesis Equivalent (~15k tok)</h3>
      <div class="sub">${thesisPct.toFixed(1)}% of a 40-page campus honors thesis</div>
      <div class="book-progress"><div style="width:${thesisPct}%"></div></div>
    </div>
    <div class="book-card">
      <h3>The Great Gatsby (~64k tok)</h3>
      <div class="sub">${gatsbyPct.toFixed(1)}% of F. Scott Fitzgerald's novel</div>
      <div class="book-progress"><div style="width:${gatsbyPct}%"></div></div>
    </div>
  `;

  document.getElementById("tokenCaution").textContent = overloaded
    ? "High Token Volume: Every message in a long chat thread re-transmits the entire conversation history. Start fresh threads to cut redundant token weight."
    : "Token weight represents both your prompts and the model's replies. Drag the blocks in the container or click '+ Drop Reasoning Burst' to see how long contexts pile up.";
}

function renderStudio(stats) {
  const panes = {
    ecosystem: document.getElementById("pane-ecosystem"),
    pulse: document.getElementById("pane-pulse"),
    tokens: document.getElementById("pane-tokens"),
  };
  for (const [k, el] of Object.entries(panes)) {
    if (el) el.hidden = k !== state.studioScreen;
  }

  if (state.studioScreen !== "tokens") {
    stopPhysics();
  }

  if (state.studioScreen === "ecosystem") renderEcosystemDiorama(stats);
  else if (state.studioScreen === "pulse") renderTemporalPulse(stats);
  else if (state.studioScreen === "tokens") renderTokenPhysics(stats);
}

// ============================================================================
// EXISTING DASHBOARD RENDERERS (Preserved for E2E & Full Analytics)
// ============================================================================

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

function tickEvery() {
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
    <span><i class="swatch" style="background:#1d3c6a"></i>Input (prompt bodies)</span>
    <span><i class="swatch" style="background:#c8964b"></i>Output (response length, if visible)</span>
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
      <span class="bar"><i style="width:${barIn}%;background:#1d3c6a"></i><i style="width:${barOut}%;background:${COLORS[key]}"></i></span>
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

function render(stats, skipPhysicsRebuild = false) {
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

  // Avoid resetting the active 2D physics world every 5s background poll
  if (!(skipPhysicsRebuild && state.studioScreen === "tokens" && physicsEngine)) {
    renderStudio(stats);
  }
}

function wireSeg(id, attr, key) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener("click", (event) => {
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

async function refresh(isPoll = false) {
  if (state.hovering) return;
  const stats = await api.runtime.sendMessage({ type: "get" });
  if (stats) render(stats, isPoll);
  await refreshShareStatus();
}

document.getElementById("shareStats").addEventListener("click", async () => {
  if (!databaseUrl()) {
    setShareStatus("Sharing is not configured. Add the database URL to share-config.js.", "err");
    return;
  }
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

document.getElementById("refresh").addEventListener("click", () => refresh(false));
document.getElementById("reset").addEventListener("click", async () => {
  if (!confirm("Reset all AI traffic counts, prompts, and hourly/daily history?")) return;
  render(await api.runtime.sendMessage({ type: "reset" }), false);
});

// Wire segmented controls (including the new Interactive Studio tabs & Simulation bar)
wireSeg("rangeSeg", "range", "range");
wireSeg("metricSeg", "metric", "metric");
wireSeg("studioTabs", "screen", "studioScreen");
wireSeg("simSeg", "sim", "simPreset");
wireSeg("ecoFocusSeg", "focus", "ecoFocus");

// Physics interactive buttons
document.getElementById("dropBurstBtn").addEventListener("click", () => {
  if (!physicsEngine) return;
  const bots = ["chatgpt", "gemini", "claude"];
  const burst = [];
  for (let i = 0; i < 8; i++) {
    const bot = bots[i % bots.length];
    burst.push(spawnTokenBody(180 + Math.random() * 200, -10 - i * 25, bot));
  }
  Matter.Composite.add(physicsEngine.world, burst);
});

document.getElementById("restackTokensBtn").addEventListener("click", () => {
  if (state.stats) renderTokenPhysics(state.stats);
});

refresh(false);
setInterval(() => refresh(true), 5000);