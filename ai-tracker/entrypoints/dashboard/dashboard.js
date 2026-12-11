// Full-page dashboard. Reads stats from the background and can post a share.
// The share body is built by utils/share.js. Message text never arrives here.
import * as d3 from 'd3';
import * as MatterPkg from 'matter-js';
import * as animePkg from 'animejs';
import {
  CHATBOTS,
  NAMES,
  COLORS,
  IMPACT_SCENARIOS,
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
} from '@/utils/stats-lib.js';
import {
  submissionBody,
  functionUrl,
  SHARE_MIN_INTERVAL_MS,
  sendButtonState,
  formatShareWait,
  shareStatusMessage,
} from '@/utils/share.js';

const Matter = MatterPkg.default ?? MatterPkg;
const api = browser;

function runAnime(targets, props) {
  try {
    if (typeof animePkg.animate === "function") {
      return animePkg.animate(targets, props);
    }
  } catch {}
  return null;
}

function parseHourFromKey(key, fallbackLabel) {
  if (typeof key === "string" && key.includes("T")) {
    const parsed = parseInt(key.split("T")[1], 10);
    if (!Number.isNaN(parsed) && parsed >= 0 && parsed <= 23) return parsed;
  }
  const fromLabel = parseInt(fallbackLabel, 10);
  return !Number.isNaN(fromLabel) && fromLabel >= 0 && fromLabel <= 23 ? fromLabel : 0;
}

const state = {
  stats: null,
  scenario: "typical",
  range: "day",      // "day" | "week" | "month"
  metric: "prompts", // "prompts" | "tokens"
  hidden: { chatgpt: false, gemini: false, claude: false, other: true },
  isolate: null,
  hovering: false,
  studioScreen: "ecosystem", // "ecosystem" | "pulse" | "tokens"
  simPreset: "live",         // "live" | "thriving" | "healthy" | "stressed" | "withering" | "barren"
};

// Personal-scale limits for the Campus Ecosystem diorama: 72 Wh (six 12 Wh phone batteries).
function ecoLimits() {
  const fullWh = 72;
  return {
    fullWh,
    waterReservoirMl: 72,
    chargesPerPhone: 1,
    carFullRoadCo2g: 20,
    saplingStageWh: {
      thriving: 0.2 * fullWh,
      healthy: 0.4 * fullWh,
      stressed: 0.6 * fullWh,
      withering: 0.8 * fullWh,
    },
  };
}

// Preview states. `health` is the share of the 72 Wh limit not yet used.
// The tree stage, car, phones and water basin all show the same share,
// and everything follows ecoLimits(), so previews work at any ECO_SCALE and in both views.
const SIM_PRESETS = {
  thriving: {
    label: "1. Thriving",
    health: 1.0,
    tokens: { chatgpt: 0, gemini: 0, claude: 0 },
  },
  healthy: {
    label: "2. Healthy",
    health: 0.8,
    tokens: { chatgpt: 48000, gemini: 92000, claude: 48000 },
  },
  stressed: {
    label: "3. Stressed",
    health: 0.6,
    tokens: { chatgpt: 98000, gemini: 98000, claude: 180000 },
  },
  withering: {
    label: "4. Withering",
    health: 0.4,
    tokens: { chatgpt: 350000, gemini: 200000, claude: 200000 },
  },
  barren: {
    label: "5. Barren",
    health: 0.2,
    tokens: { chatgpt: 400000, gemini: 700000, claude: 400000 },
  },
};

// Rough electricity per prompt, used only to show a prompt count for previews.
const PREVIEW_WH_PER_PROMPT = 0.3;

// Prompt counts are always shown as whole numbers.
function fmtPrompts(n) {
  return Math.round(Number(n) || 0).toLocaleString();
}

function getStudioImpact(stats) {
  const real = impactFor(stats, state.scenario);
  if (state.simPreset === "live" || !SIM_PRESETS[state.simPreset]) {
    return { ...real, isSim: false, preset: null };
  }
  const p = SIM_PRESETS[state.simPreset];
  const limits = ecoLimits();
  // Every part uses the same share of its limit, so the tree, car, phones and basin agree.
  // Rounded so 1 - 0.8 is exactly 0.2, not 0.19999…, and lands on the right stage.
  const used = Math.round((1 - p.health) * 1000) / 1000;
  const wh = used * limits.fullWh;
  return {
    wh,
    waterMl: used * limits.waterReservoirMl,
    co2g: used * limits.carFullRoadCo2g,
    prompts: Math.round(wh / PREVIEW_WH_PER_PROMPT),
    byBot: real.byBot,
    isSim: true,
    preset: p,
  };
}

// ============================================================================
// SCREEN 1: MACRO ENVIRONMENTAL ECOSYSTEM DIORAMA (D3 + Anime.js)
// ============================================================================

function getSaplingProfile(wh) {
  const stage = ecoLimits().saplingStageWh;
  if (wh < stage.thriving) {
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
      mood: "happy",
      caution: "Campus forest is thriving! Prompt compute is within a sustainable baseline for this view.",
    };
  }
  if (wh < stage.healthy) {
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
      mood: "calm",
      caution: "Healthy balance. Combining follow-up questions into single prompts saves compute and cooling water.",
    };
  }
  if (wh < stage.stressed) {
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
      mood: "worried",
      caution: "Noticeable resource strain: leaves are yellowing and forestry offset demand is climbing.",
    };
  }
  if (wh < stage.withering) {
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
    mood: "crying",
    caution: "Heavy footprint warning: high cumulative inference energy has stripped the sapling bare.",
  };
}

function renderEcosystemDiorama(stats) {
  const impact = getStudioImpact(stats);
  const eq = equivalents(impact);
  const prof = getSaplingProfile(impact.wh);

  document.getElementById("ecoStatusBadge").textContent =
    `${prof.stage} Ecosystem · ${fmtWh(impact.wh)} (${fmtPrompts(impact.prompts)} prompts)`;

  const svg = d3.select("#ecoSvg");
  svg.selectAll("*").remove();

  const defs = svg.append("defs");
  const skyGrad = defs.append("linearGradient")
    .attr("id", "skyGrad").attr("x1", "0%").attr("y1", "0%").attr("x2", "0%").attr("y2", "100%");
  skyGrad.append("stop").attr("offset", "0%").attr("stop-color", prof.skyTop);
  skyGrad.append("stop").attr("offset", "100%").attr("stop-color", prof.skyBot);

  svg.append("rect").attr("width", 960).attr("height", 360).attr("fill", "url(#skyGrad)");

  svg.append("circle")
    .attr("cx", 110)
    .attr("cy", 62)
    .attr("r", 32)
    .attr("fill", prof.stage === "Barren" ? "#d8dce0" : "#f5e6cc")
    .attr("opacity", 0.9);

  svg.append("path")
    .attr("d", "M 0,198 Q 180,178 380,202 Q 660,218 960,188 L 960,360 L 0,360 Z")
    .attr("fill", prof.hillBack);

  svg.append("path")
    .attr("d", "M 0,256 Q 320,224 640,254 T 960,244 L 960,360 L 0,360 Z")
    .attr("fill", prof.hillFront);

  const forestG = svg.append("g");

  const treeX = [55, 105, 155, 205, 255, 305, 625, 675, 725, 775, 825, 880];
  treeX.forEach((x, idx) => {
    const y = idx < 6
      ? 224 - Math.sin((x / 960) * Math.PI) * 10
      : 230 - Math.cos(((960 - x) / 400) * Math.PI * 0.5) * 10;
    const isStump = idx < prof.stumps;
    const tg = forestG.append("g").attr("transform", `translate(${x}, ${y})`);

    if (isStump) {
      tg.append("rect").attr("x", -6).attr("y", -10).attr("width", 12).attr("height", 12).attr("rx", 2).attr("fill", "#8c6239");
      tg.append("ellipse").attr("cx", 0).attr("cy", -10).attr("rx", 6).attr("ry", 2.5).attr("fill", "#f5e6cc");
    } else {
      tg.append("rect").attr("x", -3.5).attr("y", -14).attr("width", 7).attr("height", 16).attr("fill", "#7c5836");
      tg.append("path")
        .attr("d", "M 0,-50 L -17,-12 L 17,-12 Z")
        .attr("fill", prof.canopy)
        .attr("opacity", 0.9);
      tg.append("path")
        .attr("d", "M 0,-64 L -13,-31 L 13,-31 Z")
        .attr("fill", prof.canopy);
    }
  });

  const roadG = svg.append("g");
  const roadStartX = 70;
  const roadEndX = 870;
  const roadMaxTravel = roadEndX - roadStartX - 38;

  roadG.append("line")
    .attr("x1", roadStartX).attr("y1", 238).attr("x2", roadEndX).attr("y2", 238)
    .attr("stroke", "#8c7a66").attr("stroke-width", 3).attr("stroke-dasharray", "8,6");

  const carGroup = roadG.append("g").attr("id", "ecoCarAvatar").attr("transform", `translate(${roadStartX}, 220)`);
  carGroup.append("rect").attr("x", 0).attr("y", 4).attr("width", 38).attr("height", 12).attr("rx", 4).attr("fill", "#1d3c6a");
  carGroup.append("path").attr("d", "M 6,4 L 12,-4 L 28,-4 L 33,4 Z").attr("fill", "#4b8bf5");
  carGroup.append("circle").attr("cx", 9).attr("cy", 16).attr("r", 4).attr("fill", "#182840");
  carGroup.append("circle").attr("cx", 29).attr("cy", 16).attr("r", 4).attr("fill", "#182840");

  const travelRatio = Math.min(1, Math.max(0, impact.co2g / ecoLimits().carFullRoadCo2g));
  const travelDist = Math.round(travelRatio * roadMaxTravel);
  if (travelDist > 0 && carGroup.node()) {
    runAnime(carGroup.node(), {
      translateX: [roadStartX, roadStartX + travelDist],
      translateY: [220, 220],
      duration: 1600,
      easing: "easeOutCubic",
    });
  }


  const phoneG = svg.append("g").attr("transform", "translate(42, 282)");
  const totalCharges = Math.max(0, eq.phoneCharges);
  const chargesPerPhone = ecoLimits().chargesPerPhone;
  const phoneIcons = totalCharges / chargesPerPhone; // how many of the 6 icons are filled
  const fullBatteries = Math.floor(phoneIcons);
  const partialFraction = phoneIcons - fullBatteries;
  const partialBars = partialFraction > 0 ? Math.max(1, Math.min(4, Math.ceil(partialFraction * 4))) : 0;

  for (let i = 0; i < 6; i++) {
    const px = i * 34;
    phoneG.append("rect")
      .attr("x", px + 8).attr("y", -3).attr("width", 8).attr("height", 3).attr("rx", 1)
      .attr("fill", "#1d3c6a");
    phoneG.append("rect")
      .attr("x", px).attr("y", 0).attr("width", 24).attr("height", 44).attr("rx", 4)
      .attr("fill", "#fbf7f0").attr("stroke", "#1d3c6a").attr("stroke-width", 1.5);

    let activeBars = 0;
    if (i < fullBatteries) activeBars = 4;
    else if (i === fullBatteries) activeBars = partialBars;

    for (let b = 0; b < 4; b++) {
      const filled = b < activeBars;
      const barY = 33 - b * 8.5;
      phoneG.append("rect")
        .attr("x", px + 3.5)
        .attr("y", barY)
        .attr("width", 17)
        .attr("height", 6)
        .attr("rx", 1.2)
        .attr("fill", filled ? "#2f9e44" : "#e2e8f0");
    }
  }

  const reservoirMaxMl = ecoLimits().waterReservoirMl;
  const waterDrawnMl = Math.max(0, impact.waterMl);
  const waterRemainingMl = Math.max(0, reservoirMaxMl - waterDrawnMl);
  const remainingRatio = waterRemainingMl / reservoirMaxMl;

  const basinG = svg.append("g").attr("transform", "translate(690, 276)");

  basinG.append("rect")
    .attr("x", 0).attr("y", 0).attr("width", 224).attr("height", 56).attr("rx", 10)
    .attr("fill", "#d8cfc2").attr("stroke", "#1d3c6a").attr("stroke-width", 1.5);

  const waterHeight = Math.round(48 * remainingRatio);
  if (waterHeight > 0) {
    basinG.append("rect")
      .attr("class", "water-level")
      .attr("x", 4)
      .attr("y", 52 - waterHeight)
      .attr("width", 216)
      .attr("height", waterHeight)
      .attr("rx", 7)
      .attr("fill", "#4b8bf5")
      .attr("opacity", 0.82);
  }

  basinG.append("text")
    .attr("x", 112).attr("y", 32).attr("text-anchor", "middle")
    .attr("font-size", "11px").attr("font-weight", "700").attr("fill", "#182840")
    .text(`Water Remaining: ${waterRemainingMl.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} / ${reservoirMaxMl.toLocaleString()} mL`);

  const saplingG = svg.append("g")
    .attr("id", "macroSapling")
    .attr("transform", "translate(480, 295)");

  saplingG.append("ellipse")
    .attr("cx", 0).attr("cy", 12).attr("rx", 86).attr("ry", 20)
    .attr("fill", "#d8c3a5").attr("stroke", "#1d3c6a").attr("stroke-width", 1.5);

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

  const miles = eq.carMeters / 1609.34;
  const carText = miles >= 0.01 ? `${miles.toFixed(2)} miles` : `${Math.round(eq.carMeters)} meters`;
  const treeHours = (impact.co2g / 2.5).toFixed(1);

  document.getElementById("ecoMetrics").innerHTML = `
    <div class="studio-metric-card">
      <div class="k">Smartphone Charges</div>
      <div class="v">${totalCharges.toFixed(2)}</div>
      <div class="s">Based on 12 Wh battery${chargesPerPhone > 1 ? ` · each icon = ${chargesPerPhone.toLocaleString()} charges` : ` (${partialBars * 25}% on active cell)`}</div>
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
      <div class="v">${fmtWater(waterDrawnMl)}</div>
      <div class="s">${eq.cups.toFixed(2)} cups drawn · ${waterRemainingMl.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mL left</div>
    </div>
  `;
  document.getElementById("ecoCaution").textContent = prof.caution;
}

// ============================================================================
// SCREEN 2: TEMPORAL PULSE (24-Hour Radial Dial + Stream Wave from 00:00)
// ============================================================================

function renderTemporalPulse(stats) {
  const bots = Object.keys(CHATBOTS);

  const hourlyData = Array.from({ length: 24 }, (_, hr) => ({
    label: `${String(hr).padStart(2, "0")}:00`,
    hour: hr,
    chatgpt: 0,
    gemini: 0,
    claude: 0,
    total: 0,
    dominantBot: null,
  }));

  if (state.simPreset !== "live" && SIM_PRESETS[state.simPreset]) {
    for (let hr = 0; hr < 24; hr++) {
      let cgpt = 0;
      let gem = 0;
      let cld = 0;

      if (state.simPreset === "thriving") {
        if (hr === 10) { cgpt = 3; gem = 1; }
        else if (hr === 14) { cld = 2; }
      } else if (state.simPreset === "healthy") {
        if (hr >= 9 && hr <= 17) {
          const wave = Math.max(1, Math.round(Math.sin(((hr - 9) / 8) * Math.PI) * 8));
          cgpt = hr <= 13 ? wave : Math.round(wave * 0.4);
          gem = hr > 13 ? wave : Math.round(wave * 0.3);
          cld = Math.round(wave * 0.25);
        }
      } else if (state.simPreset === "stressed") {
        if (hr === 10) { cgpt = 14; gem = 4; }
        else if (hr === 22) { cld = 15; cgpt = 3; }
        else if (hr > 10 && hr < 22) { gem = 2; cgpt = 2; }
      } else if (state.simPreset === "withering") {
        if (hr >= 13 && hr <= 17) { gem = 22; cgpt = 6; }
        else if (hr === 2 || hr === 3) { cld = 10; }
        else { cgpt = 2; }
      } else if (state.simPreset === "barren") {
        if (hr >= 0 && hr < 5) {
          cld = 28 + (hr % 3) * 10;
          gem = 8;
        } else if (hr > 12 && hr < 18) {
          cgpt = 8;
        } else {
          cgpt = 1;
        }
      }

      const tot = cgpt + gem + cld;
      let dom = null;
      if (tot > 0) {
        if (cld >= cgpt && cld >= gem) dom = "claude";
        else if (gem >= cgpt && gem >= cld) dom = "gemini";
        else dom = "chatgpt";
      }

      hourlyData[hr].chatgpt = cgpt;
      hourlyData[hr].gemini = gem;
      hourlyData[hr].claude = cld;
      hourlyData[hr].total = tot;
      hourlyData[hr].dominantBot = dom;
    }
  } else {
    const rawHours = lastHours(stats, 24);
    for (const item of rawHours) {
      const hr = parseHourFromKey(item.key, item.label);
      if (!hourlyData[hr]) continue;

      for (const b of bots) {
        let v = periodMetric(item.period, b, "prompts", state.scenario);
        if (v === 0) v = periodMetric(item.period, b, "requests", state.scenario);
        hourlyData[hr][b] += v;
        hourlyData[hr].total += v;
      }

      if (hourlyData[hr].total > 0) {
        const ranked = [
          ["chatgpt", hourlyData[hr].chatgpt],
          ["gemini", hourlyData[hr].gemini],
          ["claude", hourlyData[hr].claude],
        ].sort((a, b) => b[1] - a[1]);
        hourlyData[hr].dominantBot = ranked[0][0];
      }
    }
  }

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

  const dialSvg = d3.select("#pulseDialSvg");
  dialSvg.selectAll("*").remove();

  const dialG = dialSvg.append("g").attr("transform", "translate(180, 160)");
  const innerR = 48;
  const outerR = 122;
  const ringR = 152;
  const labelR = (outerR + ringR) / 2;

  dialG.append("circle")
    .attr("r", ringR)
    .attr("fill", "#fbf7f0")
    .attr("stroke", "#dfd5c5")
    .attr("stroke-width", 2);

  dialG.append("circle")
    .attr("r", innerR)
    .attr("fill", nightShare >= 25 ? "#2b1d3d" : "#f5e6cc")
    .attr("stroke", "#1d3c6a")
    .attr("stroke-width", 1.5);

  const angle = d3.scaleLinear().domain([0, 24]).range([0, 2 * Math.PI]);
  const rad = d3.scaleLinear().domain([0, maxTotal]).range([innerR + 6, outerR]);

  const arc = d3.arc()
    .innerRadius(innerR + 3)
    .outerRadius((d) => rad(d.total))
    .startAngle((d) => angle(d.hour))
    .endAngle((d) => angle(d.hour + 1) - 0.03)
    .cornerRadius(3);

  dialG.selectAll(".dial-bar")
    .data(hourlyData)
    .enter()
    .append("path")
    .attr("class", "dial-bar")
    .attr("d", arc)
    .attr("fill", (d) => {
      if (d.total === 0) return "#dbe4ee";
      return COLORS[d.dominantBot] || "#1d3c6a";
    })
    .on("mousemove", (event, d) => {
      setTip(`${d.label}\nTotal activity: ${d.total.toFixed(1)}\nChatGPT: ${d.chatgpt.toFixed(1)} · Gemini: ${d.gemini.toFixed(1)} · Claude: ${d.claude.toFixed(1)}`, event);
    })
    .on("mouseleave", () => setTip(null));

  [
    { h: 0, text: "00" },
    { h: 6, text: "06" },
    { h: 12, text: "12" },
    { h: 18, text: "18" },
  ].forEach((mk) => {
    const a = angle(mk.h) - Math.PI / 2;
    dialG.append("text")
      .attr("x", Math.cos(a) * labelR)
      .attr("y", Math.sin(a) * labelR)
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

  const waveSvg = d3.select("#pulseWaveSvg");
  waveSvg.selectAll("*").remove();

  const margin = { top: 24, right: 20, bottom: 34, left: 38 };
  const w = 540 - margin.left - margin.right;
  const h = 320 - margin.top - margin.bottom;
  const wg = waveSvg.append("g").attr("transform", `translate(${margin.left},${margin.top})`);

  const x = d3.scaleLinear().domain([0, 23]).range([0, w]);
  const y = d3.scaleLinear().domain([0, maxTotal * 1.15]).range([h, 0]);

  const stack = d3.stack().keys(["chatgpt", "gemini", "claude"]);
  const stackedSeries = stack(hourlyData);

  const area = d3.area()
    .x((d) => x(d.data.hour))
    .y0((d) => y(d[0]))
    .y1((d) => y(d[1]))
    .curve(d3.curveCatmullRom.alpha(0.5));

  const streamColors = {
    chatgpt: COLORS.chatgpt,
    gemini: COLORS.gemini,
    claude: COLORS.claude,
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
        .tickValues([0, 3, 6, 9, 12, 15, 18, 21, 23])
        .tickFormat((hr) => `${String(Math.round(hr)).padStart(2, "0")}:00`)
    );

  wg.append("g").call(d3.axisLeft(y).ticks(5));

  document.getElementById("pulseMetrics").innerHTML = `
    <div class="studio-metric-card">
      <div class="k">Peak Activity Hour</div>
      <div class="v">${sumTotal ? peakSlot.label : "None"}</div>
      <div class="s">${peakSlot.total.toFixed(1)} interactions in peak slot</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Late-Night Share (12a–5a)</div>
      <div class="v">${nightShare.toFixed(1)}%</div>
      <div class="s">${nightTotal.toFixed(1)} late-night interactions</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Active Hours (00–23h)</div>
      <div class="v">${hourlyData.filter((d) => d.total > 0).length} / 24h</div>
      <div class="s">Hours with recorded activity</div>
    </div>
    <div class="studio-metric-card">
      <div class="k">Cadence Status</div>
      <div class="v">${nightShare >= 25 ? "Late-Night Peak" : "Balanced"}</div>
      <div class="s">Based on circadian usage window</div>
    </div>
  `;

  document.getElementById("pulseCaution").textContent =
    nightShare >= 25
      ? "Cautionary Alert: Over a quarter of recorded activity occurs between midnight and 5 AM, a window often associated with late-night cramming and sleep loss."
      : "Recorded activity is concentrated during standard daytime study hours.";
}

// ============================================================================
// SCREEN 3: AI DIET & TOKEN ECONOMY (Matter.js 2D Rigid-Body Physics)
// ============================================================================

let physicsEngine = null;
let physicsRender = null;
let physicsRunner = null;
let lastPhysicsTokenKey = null;

function stopPhysics() {
  if (physicsRender && Matter.Render) {
    Matter.Render.stop(physicsRender);
  }
  if (physicsRunner && Matter.Runner) {
    Matter.Runner.stop(physicsRunner);
  }
  physicsEngine = null;
  physicsRender = null;
  physicsRunner = null;
}

function createBotPhysicsBody(x, y, bot) {
  const radius = 12;
  if (bot === "gemini") {
    return Matter.Bodies.circle(x, y, radius, {
      restitution: 0.35,
      friction: 0.18,
      render: { fillStyle: COLORS.gemini, strokeStyle: "#182840", lineWidth: 1.5 },
    });
  }
  if (bot === "claude") {
    return Matter.Bodies.polygon(x, y, 3, radius + 2, {
      restitution: 0.35,
      friction: 0.2,
      render: { fillStyle: COLORS.claude, strokeStyle: "#182840", lineWidth: 1.5 },
    });
  }
  return Matter.Bodies.rectangle(x, y, radius * 2, radius * 2, {
    chamfer: { radius: 4 },
    restitution: 0.3,
    friction: 0.2,
    render: { fillStyle: COLORS.chatgpt, strokeStyle: "#182840", lineWidth: 1.5 },
  });
}

function allocatePhysicsBodies(botTokens, totalTok, tokensPerBlock, maxBodies) {
  if (totalTok <= 0) return [];
  const needed = Math.ceil(totalTok / tokensPerBlock);
  const count = Math.min(maxBodies, needed);
  const entries = Object.entries(botTokens).filter(([, v]) => v > 0);
  if (!entries.length || count <= 0) return [];

  const exacts = entries.map(([bot, tok]) => {
    const exact = (tok / totalTok) * count;
    const base = Math.floor(exact);
    return { bot, rem: exact - base, n: base };
  });

  let assigned = exacts.reduce((s, item) => s + item.n, 0);
  exacts.sort((a, b) => b.rem - a.rem);
  for (let i = 0; i < count - assigned; i++) {
    exacts[i % exacts.length].n += 1;
  }

  exacts.sort((a, b) => a.bot.localeCompare(b.bot));
  const list = [];
  for (const item of exacts) {
    for (let i = 0; i < item.n; i++) {
      list.push(item.bot);
    }
  }
  return list;
}

function renderTokenPhysics(stats, forceRebuild = false) {
  const canvas = document.getElementById("tokenCanvas");
  if (!canvas) return;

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

  const tokensPerBlock = 2000;
  const maxBodies = 180;
  const rawBlocksNeeded = totalTokens > 0 ? Math.ceil(totalTokens / tokensPerBlock) : 0;
  const isSliced = rawBlocksNeeded > maxBodies;
  const overloaded = totalTokens > 100000;
  const maxShownTokens = maxBodies * tokensPerBlock;

  const topBotEntry = Object.entries(tokenByBot).sort((a, b) => b[1] - a[1])[0];
  const topBotLabel = topBotEntry && topBotEntry[1] > 0 ? NAMES[topBotEntry[0]] : "None yet";

  document.getElementById("tokenLoadBadge").textContent =
    `${fmtTokens(totalTokens)} Processed · Top: ${topBotLabel}`;

  document.getElementById("tokenPhysicsNote").textContent = isSliced
    ? `Drag blocks with your mouse · Bucket capped at ${maxBodies} shapes (${fmtTokens(maxShownTokens)} of ${fmtTokens(totalTokens)} shown @ ${fmtTokens(tokensPerBlock)}/shape)`
    : `Drag blocks with your mouse · ${Math.min(maxBodies, rawBlocksNeeded)} / ${maxBodies} shapes shown (${fmtTokens(tokensPerBlock)}/shape · max ${fmtTokens(maxShownTokens)})`;

  const pages = totalTokens / 350;
  const gatsbyPct = Math.min(100, (totalTokens / 64000) * 100);
  const lotrPct = Math.min(100, (totalTokens / 600000) * 100);
  const hpSeriesPct = Math.min(100, (totalTokens / 1450000) * 100);

  document.getElementById("tokenLiteraryBox").innerHTML = `
    <div class="book-card">
      <h3>Printed Book Pages</h3>
      <div style="font-size:21px;font-weight:750">${pages.toLocaleString(undefined, { maximumFractionDigits: 1 })} pages</div>
      <div class="sub">Assuming ~350 tokens per standard printed page</div>
    </div>
    <div class="book-card">
      <h3>The Great Gatsby (~64k tok)</h3>
      <div class="sub">${gatsbyPct.toFixed(1)}% of F. Scott Fitzgerald's novel</div>
      <div class="book-progress"><div style="width:${gatsbyPct}%"></div></div>
    </div>
    <div class="book-card">
      <h3>The Lord of the Rings Trilogy (~600k tok)</h3>
      <div class="sub">${lotrPct.toFixed(1)}% of J.R.R. Tolkien's complete 3-volume epic</div>
      <div class="book-progress"><div style="width:${lotrPct}%"></div></div>
    </div>
    <div class="book-card">
      <h3>Harry Potter Complete 7-Book Series (~1.45M tok)</h3>
      <div class="sub">${hpSeriesPct.toFixed(1)}% of J.K. Rowling's entire 7-volume collection</div>
      <div class="book-progress"><div style="width:${hpSeriesPct}%"></div></div>
    </div>
  `;

  document.getElementById("tokenCaution").textContent = overloaded
    ? `Over 100k tokens in this view (${fmtTokens(totalTokens)} total). Long chat histories re-send context on every turn.`
    : "Token weight represents both prompts and replies (~4 characters per token). Drag shapes or click '+ Drop Reasoning Burst'.";

  const physicsKey = `${state.simPreset}|${Math.round(totalTokens)}|${Math.round(tokenByBot.chatgpt)}|${Math.round(tokenByBot.gemini)}|${Math.round(tokenByBot.claude)}`;
  if (!forceRebuild && physicsEngine && lastPhysicsTokenKey === physicsKey) {
    return;
  }
  lastPhysicsTokenKey = physicsKey;

  stopPhysics();

  const engine = Matter.Engine.create();
  physicsEngine = engine;

  const render = Matter.Render.create({
    canvas,
    engine,
    options: {
      width: 580,
      height: 460,
      wireframes: false,
      background: "#e6f0fa",
    },
  });
  physicsRender = render;

  const wallColor = overloaded ? "#b84a39" : "#1d3c6a";
  const wallOpts = {
    isStatic: true,
    render: { fillStyle: wallColor },
  };
  const floor = Matter.Bodies.rectangle(290, 436, 500, 16, wallOpts);
  const leftWall = Matter.Bodies.rectangle(48, 261, 16, 366, wallOpts);
  const rightWall = Matter.Bodies.rectangle(532, 261, 16, 366, wallOpts);
  // Invisible upper guide walls flush with the bucket sides keep every falling
  // or bouncing token inside the bucket channel (x = 56..524).
  const guideOpts = { isStatic: true, render: { visible: false } };
  const leftGuide = Matter.Bodies.rectangle(48, -600, 16, 1356, guideOpts);
  const rightGuide = Matter.Bodies.rectangle(532, -600, 16, 1356, guideOpts);

  Matter.Composite.add(engine.world, [floor, leftWall, rightWall, leftGuide, rightGuide]);

  const botQueue = allocatePhysicsBodies(tokenByBot, totalTokens, tokensPerBlock, maxBodies);
  const cols = 10;
  const bodies = botQueue.map((bot, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const stagger = (row % 2) * 10 - 5;
    const x = 110 + col * 40 + stagger;
    const y = -16 - row * 32;
    return createBotPhysicsBody(x, y, bot);
  });

  if (bodies.length) {
    Matter.Composite.add(engine.world, bodies);
  }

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
}

function syncStudioHeight() {
  const studio = document.getElementById("interactiveStudio");
  const eco = document.getElementById("pane-ecosystem");
  if (!studio || !eco) return;
  if (window.innerWidth <= 840) {
    studio.style.removeProperty("--studio-pane-h");
    return;
  }
  if (!eco.hidden) {
    studio.style.removeProperty("--studio-pane-h");
    const h = Math.round(eco.getBoundingClientRect().height);
    if (h > 0) studio.style.setProperty("--studio-pane-h", `${h}px`);
  }
}

function renderStudio(stats, forcePhysicsRebuild = false) {
  const panes = {
    ecosystem: document.getElementById("pane-ecosystem"),
    pulse: document.getElementById("pane-pulse"),
    tokens: document.getElementById("pane-tokens"),
  };
  for (const [k, el] of Object.entries(panes)) {
    if (el) el.hidden = k !== state.studioScreen;
  }
  syncSimMenu(panes[state.studioScreen]);

  if (state.studioScreen !== "tokens") {
    stopPhysics();
    lastPhysicsTokenKey = null;
  }

  if (state.studioScreen === "ecosystem") {
    renderEcosystemDiorama(stats);
    syncStudioHeight();
  } else if (state.studioScreen === "pulse") {
    renderTemporalPulse(stats);
  } else if (state.studioScreen === "tokens") {
    renderTokenPhysics(stats, forcePhysicsRebuild);
  }
}

// Preview State menu: one menu shared by all three screens. It sits in the open
// screen's footer, shows the chosen state, and turns gold when not showing live data.
function syncSimMenu(pane) {
  const menu = document.getElementById("simMenu");
  const foot = pane && pane.querySelector(".studio-foot");
  if (foot && menu.parentElement !== foot) foot.appendChild(menu);
  const preset = SIM_PRESETS[state.simPreset];
  document.getElementById("simCurrent").textContent = preset ? preset.label : "Live Data";
  document.getElementById("simBtn").classList.toggle("is-preview", Boolean(preset));
}

function setSimMenuOpen(open, focusButton = false) {
  const btn = document.getElementById("simBtn");
  const pop = document.getElementById("simSeg");
  pop.hidden = !open;
  btn.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) {
    (pop.querySelector('[aria-pressed="true"]') || pop.querySelector("button")).focus();
  } else if (focusButton) {
    btn.focus();
  }
}

function wireSimMenu() {
  const btn = document.getElementById("simBtn");
  const pop = document.getElementById("simSeg");
  btn.addEventListener("click", () => setSimMenuOpen(pop.hidden));
  // Picking a state: wireSeg updates state and redraws; this just closes the menu.
  pop.addEventListener("click", (event) => {
    if (event.target.closest("button")) setSimMenuOpen(false, true);
  });
  pop.addEventListener("keydown", (event) => {
    const items = [...pop.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown") items[(i + 1) % items.length].focus();
    else if (event.key === "ArrowUp") items[(i - 1 + items.length) % items.length].focus();
    else if (event.key === "Escape") setSimMenuOpen(false, true);
    else return;
    event.preventDefault();
  });
  document.addEventListener("click", (event) => {
    if (!pop.hidden && !event.target.closest("#simMenu")) setSimMenuOpen(false);
  });
}

// ============================================================================
// STANDARD DASHBOARD RENDERERS
// ============================================================================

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

// ---------------------------------------------------------------------------
// Usage over time (D / W / M tabs, chatbot chips, stacked bars)
// ---------------------------------------------------------------------------

const BOT_ORDER = ["chatgpt", "gemini", "claude"]; // bottom to top in each stack
const BOT_SHAPE = { chatgpt: "leg-sq", gemini: "leg-ci", claude: "leg-tr" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function dateFromDayKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function fmtShortDate(d) {
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

function fmtHour(h) {
  const hh = ((h % 24) + 24) % 24;
  const n = hh % 12 === 0 ? 12 : hh % 12;
  return `${n} ${hh < 12 ? "AM" : "PM"}`;
}

function fmtHourRange(h) {
  const a = fmtHour(h).split(" ");
  const b = fmtHour(h + 1).split(" ");
  return a[1] === b[1] ? `${a[0]}–${b[0]} ${b[1]}` : `${a.join(" ")}–${b.join(" ")}`;
}

function fmtCompact(v) {
  const n = Number(v) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M";
  if (n >= 1e4) return Math.round(n / 1e3) + "k";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return n.toLocaleString(undefined, { maximumFractionDigits: n >= 10 ? 0 : 1 });
}

function fmtUsage(v) {
  if (state.metric === "tokens") return fmtCompact(v);
  return fmtPrompts(v);
}

function usageUnit() {
  return state.metric === "tokens" ? "tokens" : "prompts";
}

function visibleBots() {
  if (state.isolate) return [state.isolate];
  return BOT_ORDER.filter((k) => !state.hidden[k]);
}

function botValue(period, bot) {
  return periodMetric(period, bot, state.metric, state.scenario);
}

function periodValue(period, bots = visibleBots()) {
  return bots.reduce((sum, bot) => sum + botValue(period, bot), 0);
}

// One entry per bar: { period, tick (axis label or ""), title (tooltip heading) }.
function usageSeries(range = state.range) {
  const stats = state.stats;
  if (range === "day") {
    const today = new Date();
    const prefix = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}T`;
    const out = [];
    for (let h = 0; h < 24; h++) {
      const key = prefix + pad2(h);
      out.push({
        key,
        period: (stats.hours && stats.hours[key]) || null,
        tick: h % 6 === 0 ? fmtHour(h) : "",
        title: fmtHourRange(h),
        hour: h,
        future: h > today.getHours(),
      });
    }
    return out;
  }
  const n = range === "week" ? 7 : 30;
  return lastDays(stats, n).map((item) => {
    const d = dateFromDayKey(item.key);
    let tick = "";
    if (range === "week") tick = WEEKDAYS[d.getDay()];
    else if (d.getDay() === 1) tick = fmtShortDate(d); // label Mondays in the 30-day view
    return {
      key: item.key,
      period: item.period,
      tick,
      title: `${WEEKDAYS[d.getDay()]}, ${fmtShortDate(d)}`,
      date: d,
    };
  });
}

// Round the axis top to 1, 2, 3, 4, 5, 6, 8 or 10 × 10^k so the midpoint is a clean number too.
function niceTop(max) {
  if (!(max > 0)) return state.metric === "tokens" ? 1000 : 10;
  if (state.metric === "prompts" && max <= 2) return 2;
  const pow = Math.pow(10, Math.floor(Math.log10(max)));
  // Under 10 prompts, use even tops so the midpoint label is a whole number.
  const steps = state.metric === "prompts" && pow === 1 ? [2, 4, 6, 8, 10] : [1, 2, 3, 4, 5, 6, 8, 10];
  for (const step of steps) {
    if (step * pow >= max) return step * pow;
  }
  return 10 * pow;
}

// A bar with 4px rounded top corners and a square base.
function roundedTopPath(x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function renderUsageHeader(series) {
  const bots = visibleBots();
  const total = series.reduce((s, item) => s + (item.period ? periodValue(item.period, bots) : 0), 0);
  const isoName = state.isolate ? ` · ${NAMES[state.isolate]}` : "";
  const kicker = document.getElementById("usageKicker");
  const value = document.getElementById("usageValue");
  const unit = document.getElementById("usageUnit");
  const range = document.getElementById("usageRange");
  unit.textContent = usageUnit();

  if (state.range === "day") {
    kicker.textContent = "Total" + isoName;
    value.textContent = fmtUsage(total);
    range.textContent = "Today";
  } else {
    kicker.textContent = "Daily average" + isoName;
    value.textContent = fmtUsage(total / series.length);
    const first = series[0].date;
    const last = series[series.length - 1].date;
    const startYear = first.getFullYear() !== last.getFullYear() ? `, ${first.getFullYear()}` : "";
    range.textContent = `${fmtShortDate(first)}${startYear}–${fmtShortDate(last)}, ${last.getFullYear()}`;
  }
  return total;
}

function renderUsagePill(series, total) {
  const label = document.getElementById("pillLabel");
  const value = document.getElementById("pillValue");
  const bots = visibleBots();
  const values = series.map((item) => (item.period ? periodValue(item.period, bots) : 0));
  const peak = values.indexOf(Math.max(...values));

  if (state.range === "day") {
    label.textContent = "Busiest hour";
    value.textContent = total > 0 ? series[peak].title : "No activity yet today";
    return;
  }

  if (state.range === "week") {
    const prior = lastDays(state.stats, 14).slice(0, 7);
    const before = prior.reduce((s, item) => s + periodValue(item.period, bots), 0);
    if (!before) {
      // No earlier week yet: show the busiest day of this week instead.
      label.textContent = "Busiest day";
      value.textContent = total > 0 ? series[peak].title : "No activity yet";
    } else {
      label.textContent = "Trend";
      const pct = ((total - before) / before) * 100;
      if (Math.abs(pct) < 0.5) value.textContent = "Same as last week";
      else value.textContent = `${pct > 0 ? "Up" : "Down"} ${Math.abs(pct).toFixed(0)}% from last week`;
    }
    return;
  }

  if (state.isolate) {
    const all = series.reduce((s, item) => s + periodValue(item.period, BOT_ORDER), 0);
    label.textContent = `Share of your ${usageUnit()}`;
    value.textContent = all > 0 ? `${((total / all) * 100).toFixed(0)}%` : "–";
    return;
  }
  label.textContent = "Busiest day";
  value.textContent = total > 0 ? series[peak].title : "No activity yet";
}

function renderChart() {
  const el = document.getElementById("chart");
  const empty = document.getElementById("chartEmpty");
  const series = usageSeries();
  const bots = visibleBots();
  const drawBots = BOT_ORDER.filter((b) => bots.includes(b));
  const total = renderUsageHeader(series);
  renderUsagePill(series, total);

  const width = Math.max(280, el.clientWidth || 640);
  const height = 217;
  const m = { top: 10, right: 46, bottom: 24, left: 1 };
  const plotW = width - m.left - m.right;
  const plotH = height - m.top - m.bottom;

  const values = series.map((item) => (item.period ? periodValue(item.period, bots) : 0));
  const top = niceTop(Math.max(0, ...values));
  const y = (v) => m.top + plotH - (v / top) * plotH;
  const band = plotW / series.length;
  const barW = Math.max(3, Math.min(band * 0.7, 56));
  const GAP = 2;

  const svg = d3.create("svg")
    .attr("width", width)
    .attr("height", height)
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("role", "img")
    .attr("aria-label", `Stacked bar chart of ${usageUnit()} by chatbot`);

  // Recessive grid: lines at 0, midpoint and top, labels on the right.
  const grid = svg.append("g").attr("class", "u-grid");
  for (const v of [0, top / 2, top]) {
    grid.append("line")
      .attr("class", v === 0 ? "u-base" : "u-line")
      .attr("x1", m.left).attr("x2", m.left + plotW)
      .attr("y1", y(v)).attr("y2", y(v));
    grid.append("text")
      .attr("class", "u-ylab")
      .attr("x", m.left + plotW + 8).attr("y", y(v))
      .attr("dy", "0.35em")
      .text(state.metric === "tokens" ? fmtCompact(v) : fmtPrompts(v));
  }
  grid.append("line")
    .attr("class", "u-line")
    .attr("x1", m.left).attr("x2", m.left)
    .attr("y1", m.top).attr("y2", m.top + plotH);

  // Dotted guide and label at each tick.
  series.forEach((item, i) => {
    if (!item.tick) return;
    const x = m.left + i * band + (state.range === "week" ? band / 2 - barW / 2 : 0);
    grid.append("line")
      .attr("class", "u-dot")
      .attr("x1", x).attr("x2", x)
      .attr("y1", m.top).attr("y2", m.top + plotH + 16);
    grid.append("text")
      .attr("class", "u-xlab")
      .attr("x", x + 4).attr("y", m.top + plotH + 15)
      .text(item.tick);
  });

  const bars = svg.append("g");
  series.forEach((item, i) => {
    const x = m.left + i * band + (band - barW) / 2;
    const col = bars.append("g").attr("class", "u-col");
    col.append("rect")
      .attr("class", "u-hover")
      .attr("x", m.left + i * band).attr("y", m.top)
      .attr("width", band).attr("height", plotH);

    const parts = drawBots
      .map((bot) => ({ bot, v: item.period ? botValue(item.period, bot) : 0 }))
      .filter((p) => p.v > 0);
    let base = m.top + plotH;
    parts.forEach((p, idx) => {
      const h = (p.v / top) * plotH;
      const isTop = idx === parts.length - 1;
      // Every segment above the first gives up 2px at its base as a surface gap.
      const segH = idx === 0 ? h : Math.max(0, h - GAP);
      const drawY = base - h;
      if (segH > 0) {
        col.append("path")
          .attr("fill", COLORS[p.bot])
          .attr("d", isTop
            ? roundedTopPath(x, drawY, barW, segH, 4)
            : `M${x},${drawY}h${barW}v${segH}h${-barW}Z`);
      }
      base -= h;
    });

    col.on("mousemove", (event) => {
      const lines = [item.title];
      let sum = 0;
      for (const bot of [...drawBots].reverse()) {
        const v = item.period ? botValue(item.period, bot) : 0;
        sum += v;
        lines.push(`${NAMES[bot]}: ${fmtUsage(v)}`);
      }
      if (drawBots.length > 1) lines.push(`Total: ${fmtUsage(sum)} ${usageUnit()}`);
      if (item.future) lines.push("Later today");
      setTip(lines.join("\n"), event);
    });
    col.on("mouseleave", () => setTip(null));
  });

  // Dashed average line when a single chatbot is isolated.
  if (state.isolate && total > 0) {
    const count = state.range === "day" ? new Date().getHours() + 1 : series.length;
    const avg = total / count;
    svg.append("line")
      .attr("class", "u-avg")
      .attr("x1", m.left).attr("x2", m.left + plotW)
      .attr("y1", y(avg)).attr("y2", y(avg))
      .append("title").text(`Average: ${fmtUsage(avg)} ${usageUnit()} per ${state.range === "day" ? "hour" : "day"}`);
  }

  el.replaceChildren(svg.node());

  if (!values.some((v) => v > 0)) {
    empty.hidden = false;
    empty.textContent = "No activity recorded in this time window yet.";
  } else {
    empty.hidden = true;
  }
}

function renderLegend() {
  const el = document.getElementById("legend");
  el.replaceChildren();
  const items = [{ id: null, name: "All" }, ...BOT_ORDER.map((bot) => ({ id: bot, name: NAMES[bot] }))];
  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    btn.setAttribute("aria-pressed", state.isolate === item.id ? "true" : "false");
    if (item.id) {
      const mark = document.createElement("i");
      mark.className = BOT_SHAPE[item.id];
      if (item.id === "claude") mark.style.borderBottomColor = COLORS[item.id];
      else mark.style.background = COLORS[item.id];
      btn.appendChild(mark);
    }
    btn.append(item.name);
    btn.addEventListener("click", () => {
      state.isolate = item.id;
      for (const bot of BOT_ORDER) state.hidden[bot] = false;
      render(state.stats);
    });
    el.appendChild(btn);
  }
}

// "By chatbot" rows inside the summary card, most tokens first.
function renderBots(stats, ai) {
  const el = document.getElementById("bots");
  el.replaceChildren();
  const aiTok = tokensOf(ai);
  const aiTotal = aiTok.in + aiTok.out;
  const rows = BOT_ORDER.map((key) => {
    const bucket = stats.ai[key] || {};
    const t = tokensOf(bucket);
    return { key, in: t.in, out: t.out, tok: t.in + t.out, prompts: bucket.prompts || 0 };
  }).sort((a, b) => b.tok - a.tok);

  for (const r of rows) {
    const share = aiTotal ? (r.tok / aiTotal) * 100 : 0;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "bot-row";
    const isolated = state.isolate === r.key;
    row.setAttribute("aria-pressed", isolated ? "true" : "false");
    row.title = isolated ? `Click to show all chatbots` : `Click to isolate ${NAMES[r.key]}`;
    row.innerHTML = `
      <span class="br-name">
        <i class="dot" style="background:${COLORS[r.key]}"></i>
        <strong>${NAMES[r.key]}</strong>
        <span class="br-sub">${fmtCompact(r.in)} in · ${fmtCompact(r.out)} out</span>
      </span>
      <span class="br-share br-share-col">
        <span class="br-bar"><i style="width:${share}%;background:${COLORS[r.key]}"></i></span>
        <span class="br-pct">${share.toFixed(0)}%</span>
      </span>
      <span class="br-num">${fmtPrompts(r.prompts)}</span>
      <span class="br-num br-tok">${fmtCompact(r.tok)}</span>
    `;
    row.addEventListener("click", () => {
      state.isolate = state.isolate === r.key ? null : r.key;
      render(stats);
    });
    el.appendChild(row);
  }
}

// Fills the "Estimated environmental impact" section with scenario selector, cards, and equivalents.
function renderImpact(stats) {
  const impact = impactFor(stats, state.scenario);
  const scenario = IMPACT_SCENARIOS[state.scenario];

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
  const icons = {
    energy: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M13.3 2.5L5.8 13.1h5.4l-1.1 8.4 8.1-11.2h-5.4l.5-7.8Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
    </svg>`,
    carbon: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M7.5 18.5h9.2a4.3 4.3 0 0 0 .6-8.55A5.5 5.5 0 0 0 6.8 8.3a3.9 3.9 0 0 0 .7 10.2Z" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
      <circle cx="9.8" cy="14.2" r="1.15" fill="currentColor"/>
      <circle cx="14.2" cy="13.2" r="1.45" fill="currentColor" fill-opacity="0.7"/>
      <circle cx="12.5" cy="16" r="0.95" fill="currentColor" fill-opacity="0.55"/>
    </svg>`,
    water: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 2.8C12 2.8 5.8 10 5.8 14.4a6.2 6.2 0 1 0 12.4 0C18.2 10 12 2.8 12 2.8Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
      <path d="M9.4 14.7a2.8 2.8 0 0 0 2.6 2.7" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
    </svg>`,
  };
  const cards = [
    { key: "energy", id: "leadWh", title: "Electricity", value: fmtWh(impact.wh), sub: "Data-center compute & overhead" },
    { key: "carbon", id: "leadCo2", title: "Carbon dioxide", value: fmtCo2(impact.co2g), sub: "CO₂-equivalent, inference only" },
    { key: "water", id: "leadWater", title: "Water", value: fmtWater(impact.waterMl), sub: "Mostly evaporative cooling" },
  ];
  for (const c of cards) {
    const el = document.createElement("div");
    el.className = "env-row";
    el.innerHTML = `<span class="env-icon env-icon--${c.key}">${icons[c.key]}</span>
      <div class="env-meta"><span class="l">${c.title}</span><span class="env-sub">${c.sub}</span></div>
      <span class="n" id="${c.id}">${c.value}</span>`;
    grid.appendChild(el);
  }

  const eq = equivalents(impact);
  const eqEl = document.getElementById("eq");
  eqEl.replaceChildren();

  const fmtDurationMin = (mins) =>
    mins >= 120 ? `${(mins / 60).toFixed(1)} hrs` :
    mins >= 1 ? `${Math.round(mins)} min` :
    mins >= 0.1 ? `${mins.toFixed(1)} min` :
    "< 0.1 min";

  const fmtDurationSec = (secs) =>
    secs >= 7200 ? `${(secs / 3600).toFixed(1)} hrs` :
    secs >= 120 ? `${(secs / 60).toFixed(1)} min` :
    secs >= 1 ? `${Math.round(secs)} sec` :
    secs >= 0.1 ? `${secs.toFixed(1)} sec` :
    "< 0.1 sec";

  // 55 g CO2e / hr (Carbon Trust HD video streaming benchmark)
  const streamMins = (impact.co2g / 55) * 60;
  // EPA WaterSense 7.6 L/min (2.0 gpm) showerhead (~126 mL / sec)
  const showerSecs = impact.waterMl / 126;

  const pills = [
    `${fmtDurationMin(eq.ledMinutes)} of a 10 W LED bulb`,
    `${fmtDurationSec(eq.tvSeconds)} of a 100 W TV`,
    `${fmtDurationMin(streamMins)} of HD streaming`,
    `${fmtDurationSec(showerSecs)} of a 7.6 L/min shower`,
  ];
  if (!impact.prompts) {
    const empty = document.createElement("span");
    empty.className = "eq-empty";
    empty.textContent = "Equivalents will appear once prompts are detected.";
    eqEl.appendChild(empty);
  } else {
    for (const p of pills) {
      const span = document.createElement("span");
      span.textContent = p;
      eqEl.appendChild(span);
    }
  }
}

function renderTable(stats) {
  const days = lastDays(stats, 30);
  const dayRows = document.getElementById("dayRows");
  dayRows.replaceChildren();
  const withData = days.filter((d) => {
    const ai = sumAi(d.period.ai);
    return (ai.prompts || 0) > 0 || (ai.promptInBytes || 0) > 0 || (ai.promptOutBytes || 0) > 0;
  }).reverse();
  if (!withData.length) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="8" class="empty">No daily rows yet.</td>`;
    dayRows.appendChild(tr);
    return;
  }
  for (const item of withData) {
    const ai = sumAi(item.period.ai);
    const tok = (bot) => {
      const t = tokensOf(bot);
      return t.in + t.out;
    };
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${item.key}</td>
      <td class="num">${fmtTokens(tok(item.period.ai.chatgpt))}</td>
      <td class="num">${fmtTokens(tok(item.period.ai.gemini))}</td>
      <td class="num">${fmtTokens(tok(item.period.ai.claude))}</td>
      <td class="num">${fmtPrompts(ai.prompts)}</td>
      <td class="num">${fmtTokens(bytesToTokens(ai.promptInBytes) + bytesToTokens(ai.promptOutBytes))}</td>
      <td class="num">${fmtTokens(bytesToTokens(ai.promptInBytes))}</td>
      <td class="num">${fmtTokens(bytesToTokens(ai.promptOutBytes))}</td>
    `;
    dayRows.appendChild(tr);
  }
}

function render(stats, forcePhysicsRebuild = false) {
  stats = ensureShape(stats);
  state.stats = stats;
  const ai = sumAi(stats.ai);
  const tokIn = bytesToTokens(ai.promptInBytes);
  const tokOut = bytesToTokens(ai.promptOutBytes);
  const tokTotal = tokIn + tokOut;

  document.getElementById("share").textContent = tokTotal ? fmtTokens(tokTotal) : "–";
  document.getElementById("promptTotal").textContent = ai.prompts
    ? fmtPrompts(ai.prompts)
    : "0";
  document.getElementById("tokIn").textContent = fmtCompact(tokIn);
  document.getElementById("tokOut").textContent = fmtCompact(tokOut);
  document.getElementById("since").textContent =
    "Counting since " + new Date(stats.since).toLocaleString() + " · stays on this device unless you share it";
  renderSharePreview(stats);

  renderBots(stats, ai);
  renderImpact(stats);
  renderLegend();
  renderChart();
  renderTable(stats);
  renderStudio(stats, forcePhysicsRebuild);
}

function wireSeg(id, attr, key, forcePhysics = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener("click", (event) => {
    const btn = event.target.closest("button");
    if (!btn || !btn.dataset[attr]) return;
    state[key] = btn.dataset[attr];
    for (const b of event.currentTarget.querySelectorAll("button")) {
      b.setAttribute("aria-pressed", b === btn ? "true" : "false");
    }
    render(state.stats, forcePhysics);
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

let latestShareStatus = null;
let shareAnswer = null;
let showCooldownMessage = false;
let cooldownTimer = null;

function paintSendControl(status) {
  const send = document.getElementById("shareStats");
  if (!status || !send) return { disabled: false, remainingMs: 0 };
  latestShareStatus = status;
  const btnState = sendButtonState(
    status.lastShareAt || null,
    Date.now(),
    shareAnswer ? shareAnswer.retryAfterSec : undefined,
    shareAnswer ? shareAnswer.at : undefined,
    SHARE_MIN_INTERVAL_MS,
  );
  const label = status.autoShare ? "Send now" : "Send my stats";
  send.disabled = btnState.disabled;
  send.textContent = btnState.disabled ? label + " · " + formatShareWait(btnState.remainingMs) : label;
  if (btnState.disabled && !cooldownTimer) cooldownTimer = setInterval(onCooldownTick, 1000);
  if (!btnState.disabled && cooldownTimer) {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }
  return btnState;
}

function onCooldownTick() {
  const status = latestShareStatus;
  if (!status) return;
  const btnState = paintSendControl(status);
  if (showCooldownMessage && btnState.disabled) {
    setShareStatus(shareStatusMessage("rate_limited", btnState.remainingMs), "");
    return;
  }
  if (!btnState.disabled) {
    showCooldownMessage = false;
    if (status.autoShare && status.lastShareAt) {
      setShareStatus(
        "Daily sharing is on. Last sent " + new Date(status.lastShareAt).toLocaleString() + ".",
        "ok"
      );
    }
  }
}

function applyShareStatus(status) {
  const stop = document.getElementById("stopShare");
  if (!status || !stop) return;
  stop.hidden = !status.autoShare;
  const btnState = paintSendControl(status);
  if (btnState.disabled && showCooldownMessage) {
    setShareStatus(shareStatusMessage("rate_limited", btnState.remainingMs), "");
  } else if (status.autoShare && status.lastShareAt) {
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
  if (stats) render(stats, !isPoll);
  await refreshShareStatus();
}

document.getElementById("shareStats").addEventListener("click", async () => {
  if (!functionUrl()) {
    setShareStatus("Sharing is not configured.", "err");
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
      "This includes total number of prompts, token estimates, environmental impact estimates, and an untraceable random install id. " +
      "After this first send, the extension will upload once a day automatically until you press Stop daily sharing. " +
      "It does not include page URLs, prompt text, account info, or any other personal information."
  );
  if (!ok) return;

  const button = document.getElementById("shareStats");
  button.disabled = true;
  setShareStatus("Sending…");
  try {
    const result = await api.runtime.sendMessage({ type: "share" });
    if (result && result.reason === "not_on_network") {
      setShareStatus(
        "Sharing is only available on the Hamilton network. Your data stays on this device until then.",
        "err"
      );
      return;
    }
    if (result && result.reason === "rate_limited") {
      shareAnswer = { at: Date.now(), retryAfterSec: Number(result.retryAfterSec) || 0 };
      showCooldownMessage = true;
      applyShareStatus(await api.runtime.sendMessage({ type: "shareStatus" }));
      return;
    }
    if (result && result.reason === "empty_snapshot") {
      setShareStatus(shareStatusMessage("empty_snapshot"), "err");
      return;
    }
    if (!result || !result.ok) throw new Error((result && result.error) || "unknown error");
    shareAnswer = null;
    showCooldownMessage = false;
    applyShareStatus(result);
    setShareStatus(
      "Sent. Daily sharing is on. Record id " + (result.name || "saved") + ".",
      "ok"
    );
  } catch (error) {
    setShareStatus("Could not send: " + error.message + ". Check the database rules.", "err");
  } finally {
    paintSendControl(latestShareStatus);
  }
});

document.getElementById("stopShare").addEventListener("click", async () => {
  if (!confirm("Stop automatic daily uploads? You can send again later from this page.")) return;
  applyShareStatus(await api.runtime.sendMessage({ type: "stopShare" }));
  setShareStatus("Daily sharing is off. Totals stay on this device.", "ok");
});

document.getElementById("refresh").addEventListener("click", () => refresh(false));

// Redraw the usage chart when its width changes, so bars fill the card.
let lastChartWidth = 0;
new ResizeObserver((entries) => {
  const w = Math.round(entries[0].contentRect.width);
  if (!state.stats || w === lastChartWidth) return;
  lastChartWidth = w;
  renderChart();
}).observe(document.getElementById("chart"));

new ResizeObserver(() => {
  syncStudioHeight();
}).observe(document.getElementById("interactiveStudio"));

wireSeg("rangeSeg", "range", "range", false);
wireSeg("metricSeg", "metric", "metric", false);
wireSeg("studioTabs", "screen", "studioScreen", true);
wireSeg("simSeg", "sim", "simPreset", true);
wireSimMenu();

document.getElementById("dropBurstBtn").addEventListener("click", () => {
  if (!physicsEngine) return;
  const bots = ["chatgpt", "gemini", "claude"];
  const burst = [];
  for (let i = 0; i < 8; i++) {
    const bot = bots[i % bots.length];
    burst.push(createBotPhysicsBody(120 + Math.random() * 340, -16 - i * 32, bot));
  }
  Matter.Composite.add(physicsEngine.world, burst);
});

document.getElementById("restackTokensBtn").addEventListener("click", () => {
  if (state.stats) renderTokenPhysics(state.stats, true);
});

refresh(false);
setInterval(() => refresh(true), 5000);