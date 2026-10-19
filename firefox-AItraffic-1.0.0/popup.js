const api = typeof browser !== "undefined" ? browser : chrome;

const NAMES = { chatgpt: "ChatGPT", gemini: "Gemini", claude: "Claude" };

function fmtBytes(n) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(1)) + " " + units[i];
}

function row(label, bucket, cls = "") {
  const tr = document.createElement("tr");
  if (cls) tr.className = cls;
  const cells = [label, fmtBytes(bucket.bytes), bucket.requests.toLocaleString() + " req"];
  cells.forEach((text, i) => {
    const td = document.createElement("td");
    td.textContent = text;
    if (i > 0) td.className = "num";
    tr.appendChild(td);
  });
  return tr;
}

function render(stats) {
  const ai = { bytes: 0, requests: 0 };
  for (const b of Object.values(stats.ai)) { ai.bytes += b.bytes; ai.requests += b.requests; }
  const non = stats.nonAi;
  const total = ai.bytes + non.bytes;

  // Share of all outgoing traffic: AI / (AI + non-AI)
  const share = total ? (ai.bytes / total) * 100 : 0;
  document.getElementById("share").textContent = total ? share.toFixed(2) + "%" : "–";
  document.getElementById("meter").style.width = share + "%";

  // Ratio: AI / non-AI
  document.getElementById("ratio").textContent = non.bytes
    ? `AI ÷ non-AI ratio: ${(ai.bytes / non.bytes).toFixed(4)} (${((ai.bytes / non.bytes) * 100).toFixed(2)}%)`
    : "";

  const rows = document.getElementById("rows");
  rows.replaceChildren();
  for (const [key, bucket] of Object.entries(stats.ai)) rows.appendChild(row(NAMES[key] || key, bucket));
  rows.appendChild(row("All AI chatbots", ai, "total"));
  rows.appendChild(row("Other websites", non, "total"));

  document.getElementById("since").textContent =
    "Counting since " + new Date(stats.since).toLocaleString() + ". Bytes sent only; header sizes are estimates.";
}

async function refresh() {
  const stats = await api.runtime.sendMessage({ type: "get" });
  if (stats) render(stats);
}

async function checkPermission() {
  const ok = await api.permissions.contains({ origins: ["<all_urls>"] });
  document.getElementById("perm").style.display = ok ? "none" : "block";
}

document.getElementById("grant").addEventListener("click", async () => {
  await api.permissions.request({ origins: ["<all_urls>"] });
  checkPermission();
});

document.getElementById("reset").addEventListener("click", async () => {
  render(await api.runtime.sendMessage({ type: "reset" }));
});

checkPermission();
refresh();
setInterval(refresh, 2000);
