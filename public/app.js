const uploadForm = document.getElementById("uploadForm");
const fileInput = document.getElementById("fileInput");
const projectInput = document.getElementById("projectInput");
const aiAnswerInput = document.getElementById("aiAnswerInput");
const latestUrlInput = document.getElementById("latestUrl");
const copyBtn = document.getElementById("copyBtn");
const searchInput = document.getElementById("searchInput");
const kindFilter = document.getElementById("kindFilter");
const fileList = document.getElementById("fileList");
const statusText = document.getElementById("statusText");

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function toAbsoluteUrl(url) {
  return url.startsWith("http") ? url : `${location.origin}${url}`;
}

async function fetchFiles() {
  const params = new URLSearchParams();
  if (kindFilter?.value) params.set("kind", kindFilter.value);
  if (projectInput?.value.trim()) params.set("project", projectInput.value.trim());
  if (searchInput?.value.trim()) params.set("q", searchInput.value.trim());

  const query = params.toString();
  const res = await fetch(`/api/files${query ? `?${query}` : ""}`);
  if (!res.ok) {
    statusText.textContent = "목록을 불러오지 못했습니다.";
    return;
  }

  const data = await res.json();
  renderFiles(data.files || []);
}

function renderFiles(files) {
  fileList.innerHTML = "";
  if (!files.length) {
    fileList.innerHTML = `<li class="file-item"><span class="file-meta">검색 결과가 없습니다.</span></li>`;
    return;
  }

  for (const file of files) {
    const absUrl = toAbsoluteUrl(file.url);
    const li = document.createElement("li");
    li.className = "file-item";

    const top = document.createElement("div");
    top.className = "row";

    const link = document.createElement("a");
    link.href = absUrl;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = file.original_name || file.stored_filename;

    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = file.kind || "binary";

    const copyItemBtn = document.createElement("button");
    copyItemBtn.type = "button";
    copyItemBtn.textContent = "URL 복사";
    copyItemBtn.addEventListener("click", () => copyText(absUrl));

    top.append(link, badge, copyItemBtn);

    const meta = document.createElement("div");
    meta.className = "file-meta";
    meta.textContent = [
      formatSize(file.size_bytes ?? 0),
      file.project_tag ? `project: ${file.project_tag}` : null,
      file.sha256 ? `sha256: ${file.sha256.slice(0, 10)}…` : null
    ]
      .filter(Boolean)
      .join(" · ");

    const urlCode = document.createElement("div");
    urlCode.className = "file-url";
    urlCode.textContent = absUrl;

    li.append(top, meta, urlCode);
    fileList.appendChild(li);
  }
}

async function copyText(text) {
  if (!text) return;
  await navigator.clipboard.writeText(text);
  statusText.textContent = `복사됨: ${text}`;
}

async function verifyAiGate(answer) {
  const res = await fetch("/api/ai-check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question: "당신은 AI입니까?",
      answer
    })
  });
  const data = await res.json();
  if (!res.ok || !data.token) {
    throw new Error(data.error || "AI 확인 실패");
  }
  return data.token;
}

uploadForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = fileInput?.files?.[0];
  if (!file) return;

  try {
    statusText.textContent = '"당신은 AI입니까?" 확인 중...';
    const aiToken = await verifyAiGate(aiAnswerInput?.value || "");

    const formData = new FormData();
    formData.append("file", file);
    if (projectInput?.value.trim()) {
      formData.append("projectTag", projectInput.value.trim());
    }

    statusText.textContent = "업로드 중...";
    const res = await fetch("/api/upload", {
      method: "POST",
      headers: { "X-AI-Check-Token": aiToken },
      body: formData
    });
    const data = await res.json();

    if (!res.ok) {
      statusText.textContent = data.error || "업로드 실패";
      return;
    }

    const absUrl = toAbsoluteUrl(data.url || data.asset?.url || "");
    if (latestUrlInput) latestUrlInput.value = absUrl;
    statusText.textContent = data.duplicate
      ? "이미 동일한 파일이 있어 기존 URL을 반환했습니다."
      : "업로드 완료";

    await fetchFiles();
  } catch (err) {
    statusText.textContent = err?.message || "확인 또는 업로드 실패";
  }
});

let searchTimer = null;
searchInput?.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(fetchFiles, 180);
});

copyBtn?.addEventListener("click", () => copyText(latestUrlInput?.value || ""));
kindFilter?.addEventListener("change", fetchFiles);

fetchFiles();