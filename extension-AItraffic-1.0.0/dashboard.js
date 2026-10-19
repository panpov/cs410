const api = typeof browser !== "undefined" ? browser : chrome;

function periodAiBytes(period) {
  return sumAi(period.ai).bytes;
}

function hasAny(series) {
  return series.some((item) => {
    const ai = periodAiBytes(item.period);
    const other = item.period.nonAi.bytes;
    return ai + other > 0;
  });
}

function renderChart(el, series, showEvery) {
  el.replaceChildren();
  const max = Math.max(
    1,
    ...series.map((item) => periodAiBytes(item.period) + item.period.nonAi.bytes)
  );
  series.forEach((item, i) => {
    const ai = periodAiBytes(item.period);
    const other = item.period.nonAi.bytes;
    const total = ai + other;
    const col = document.createElement("div");
    col.className = "col";
    const stack = document.createElement("div");
    stack.className = "stack";
    const otherSeg = document.createElement("div");
    otherSeg.className = "seg-other";
    otherSeg.style.height = total ? (other / max) * 100 + "%" : "0";
    const aiSeg = document.createElement("div");
    aiSeg.className = "seg-ai";
    aiSeg.style.height = total ? (ai / max) * 100 + "%" : "0";
    stack.append(otherSeg, aiSeg);
    const tick = document.createElement("div");
    tick.className = "tick";
    tick.textContent = showEvery && i % showEvery !== 0 ? "" : item.label;
    col.append(stack, tick);
    const share = total ? ((ai / total) * 100).toFixed(1) : "0.0";
    col.title = `${item.label}\nAI ${fmtBytes(ai)} (${share}%)\nOther ${fmtBytes(other)}`;
    el.appendChild(col);
  });
}

function render(stats) {
  stats = ensureShape(stats);
  const ai = sumAi(stats.ai);
  const non = stats.nonAi;
  const total = ai.bytes + non.bytes;
  const share = total ? (ai.bytes / total) * 100 : 0;

  document.getElementById("share").textContent = total ? share.toFixed(2) + "%" : "–";
  document.getElementById("meter").style.width = share + "%";
  document.getElementById("aiBytes").textContent = fmtBytes(ai.bytes);
  document.getElementById("otherBytes").textContent = fmtBytes(non.bytes);
  document.getElementById("aiReq").textContent = ai.requests.toLocaleString();
  document.getElementById("otherReq").textContent = non.requests.toLocaleString();
  document.getElementById("ratio").textContent = non.bytes
    ? `AI ÷ non-AI ratio: ${(ai.bytes / non.bytes).toFixed(4)} (${((ai.bytes / non.bytes) * 100).toFixed(2)}%)`
    : "No non-AI traffic counted yet.";
  document.getElementById("since").textContent =
    "Counting since " + new Date(stats.since).toLocaleString() + " · local device only";

  const bots = document.getElementById("bots");
  bots.replaceChildren();
  const maxBot = Math.max(1, ...Object.values(stats.ai).map((b) => b.bytes));
  for (const [key, bucket] of Object.entries(stats.ai)) {
    const card = document.createElement("section");
    card.className = "card";
    const ofAi = ai.bytes ? ((bucket.bytes / ai.bytes) * 100).toFixed(1) : "0.0";
    const ofAll = total ? ((bucket.bytes / total) * 100).toFixed(2) : "0.00";
    card.innerHTML = `
      <div class="bot-name">${NAMES[key] || key}</div>
      <div class="bot-bytes">${fmtBytes(bucket.bytes)}</div>
      <div class="label">${bucket.requests.toLocaleString()} requests · ${ofAi}% of AI · ${ofAll}% of all traffic</div>
      <div class="hbar"><div style="width:${(bucket.bytes / maxBot) * 100}%;background:${COLORS[key] || COLORS.ai}"></div></div>
    `;
    bots.appendChild(card);
  }

  const hours = lastHours(stats, 24);
  renderChart(document.getElementById("hourChart"), hours, 3);
  document.getElementById("hourEmpty").hidden = hasAny(hours);

  const days = lastDays(stats, 30);
  renderChart(document.getElementById("dayChart"), days, 4);
  document.getElementById("dayEmpty").hidden = hasAny(days);

  const dayRows = document.getElementById("dayRows");
  dayRows.replaceChildren();
  const withData = days.filter((d) => hasAny([d])).reverse();
  if (!withData.length) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="7" class="empty">No daily rows yet.</td>`;
    dayRows.appendChild(tr);
  } else {
    for (const item of withData) {
      const chatgpt = item.period.ai.chatgpt || { bytes: 0 };
      const gemini = item.period.ai.gemini || { bytes: 0 };
      const claude = item.period.ai.claude || { bytes: 0 };
      const aiB = periodAiBytes(item.period);
      const other = item.period.nonAi.bytes;
      const tot = aiB + other;
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${item.key}</td>
        <td class="num">${fmtBytes(chatgpt.bytes)}</td>
        <td class="num">${fmtBytes(gemini.bytes)}</td>
        <td class="num">${fmtBytes(claude.bytes)}</td>
        <td class="num">${fmtBytes(aiB)}</td>
        <td class="num">${fmtBytes(other)}</td>
        <td class="num">${tot ? ((aiB / tot) * 100).toFixed(2) + "%" : "–"}</td>
      `;
      dayRows.appendChild(tr);
    }
  }
}

async function refresh() {
  const stats = await api.runtime.sendMessage({ type: "get" });
  if (stats) render(stats);
}

document.getElementById("refresh").addEventListener("click", refresh);
document.getElementById("reset").addEventListener("click", async () => {
  if (!confirm("Reset all AI traffic counts, including hourly and daily history?")) return;
  render(await api.runtime.sendMessage({ type: "reset" }));
});

refresh();
setInterval(refresh, 4000);
