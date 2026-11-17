import {
  fmtBytes,
  ensureShape,
  sumAi,
  NAMES,
  trafficBytes,
} from '@/utils/stats-lib.js';

const api = browser;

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

function render(stats) {
  stats = ensureShape(stats);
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
}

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
