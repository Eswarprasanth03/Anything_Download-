const urlInput = document.getElementById("urlInput");
const pasteBtn = document.getElementById("pasteBtn");
const analyzeBtn = document.getElementById("analyzeBtn");
const downloadBtn = document.getElementById("downloadBtn");
const downloadForm = document.getElementById("downloadForm");
const qualitySelect = document.getElementById("qualitySelect");
const containerSelect = document.getElementById("containerSelect");
const qualityGroup = document.getElementById("qualityGroup");
const containerGroup = document.getElementById("containerGroup");
const contentTypePills = document.getElementById("contentTypePills");
const contentTypeHint = document.getElementById("contentTypeHint");
const cookiesGroup = document.getElementById("cookiesGroup");
const cookiesSelect = document.getElementById("cookiesSelect");
const filenameInput = document.getElementById("filenameInput");
const statusBanner = document.getElementById("statusBanner");
const previewCard = document.getElementById("previewCard");
const engineStatus = document.getElementById("engineStatus");
const jobsList = document.getElementById("jobsList");
const jobCount = document.getElementById("jobCount");
const filesList = document.getElementById("filesList");
const downloadsDirLabel = document.getElementById("downloadsDirLabel");
const refreshFilesBtn = document.getElementById("refreshFilesBtn");
const previewModal = document.getElementById("previewModal");
const previewModalTitle = document.getElementById("previewModalTitle");
const previewModalMeta = document.getElementById("previewModalMeta");
const previewModalBody = document.getElementById("previewModalBody");
const previewModalOpenTab = document.getElementById("previewModalOpenTab");
const previewModalSaveBtn = document.getElementById("previewModalSaveBtn");
const closePreviewModalBtn = document.getElementById("closePreviewModalBtn");
const tabUniversalBtn = document.getElementById("tabUniversalBtn");
const tabYoutubeBtn = document.getElementById("tabYoutubeBtn");
const universalSection = document.getElementById("universalSection");
const youtubeSection = document.getElementById("youtubeSection");
const ytInspectForm = document.getElementById("ytInspectForm");
const ytUrlInput = document.getElementById("ytUrlInput");
const ytPasteBtn = document.getElementById("ytPasteBtn");
const ytInspectBtn = document.getElementById("ytInspectBtn");
const ytFilenameInput = document.getElementById("ytFilenameInput");
const ytStatusBanner = document.getElementById("ytStatusBanner");
const ytPreviewCard = document.getElementById("ytPreviewCard");

const jobsMap = new Map();
let selectedContentType = "auto";
let localBrowserCookiesAllowed = false;
const MAX_SHARE_BYTES = 50 * 1024 * 1024;
const canNativeFileShare =
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function";

function getApiBase() {
    if (typeof window.API_BASE_URL === "string" && window.API_BASE_URL.trim()) {
        return window.API_BASE_URL.trim().replace(/\/+$/, "");
    }
    const meta = document.querySelector('meta[name="api-base-url"]');
    const content = meta?.getAttribute("content") || "";
    return content.trim().replace(/\/+$/, "");
}

function apiUrl(endpointPath) {
    return `${getApiBase()}${endpointPath}`;
}

function apiFetch(endpointPath, options = {}) {
    return fetch(apiUrl(endpointPath), {
        credentials: "include",
        ...options,
    });
}

function supportsFileShare(file) {
    if (!canNativeFileShare || !file || file.size > MAX_SHARE_BYTES) return false;
    try {
        const probe = new File([""], file.name || "file", {
            type: file.mimeType || "application/octet-stream",
        });
        return navigator.canShare({ files: [probe] });
    } catch {
        return false;
    }
}

async function shareFileToDevice(filename, mimeType, triggerBtn) {
    const originalText = triggerBtn?.textContent || "Share / Photos";
    if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = "Preparing...";
    }
    try {
        const res = await apiFetch(`/api/files/${encodeURIComponent(filename)}`);
        if (!res.ok) throw new Error("Unable to fetch file for sharing");
        const blob = await res.blob();
        const fileObj = new File([blob], filename, {
            type: mimeType || blob.type || "application/octet-stream",
        });
        await navigator.share({ files: [fileObj], title: filename });
    } catch (err) {
        if (err && err.name !== "AbortError") {
            showBanner(err.message || "Share not supported for this file — tap Save to Device instead.", "info");
        }
    } finally {
        if (triggerBtn) {
            triggerBtn.disabled = false;
            triggerBtn.textContent = originalText;
        }
    }
}

const CONTENT_TYPE_HINTS = {
    auto: "Automatically detects video, image, audio, or direct file",
    video: "Downloads video in 4K / 1080p+ from YouTube, Instagram, X, TikTok, or direct MP4/MKV",
    image: "Downloads original-resolution images & carousels from Instagram, X, Pinterest, Reddit, or direct image URLs",
    audio: "Extracts high-quality MP3 audio from videos or downloads direct audio files",
    document: "Downloads direct files of any type (PDF, ZIP, DOCX, DMG, EXE, APK, CSV, JSON, etc.)",
    webpage: "Inspect extracts all images, videos & files on the page; Download Now saves the HTML page",
};

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "Unknown size";
    if (bytes === 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    if (hrs > 0) {
        return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${mins}:${String(secs).padStart(2, "0")}`;
}

function showBanner(message, type = "info") {
    statusBanner.textContent = message;
    statusBanner.className = `status-banner ${type}`;
    statusBanner.classList.remove("hidden");
}

function hideBanner() {
    statusBanner.classList.add("hidden");
}

function showYtBanner(message, type = "info") {
    ytStatusBanner.textContent = message;
    ytStatusBanner.className = `status-banner ${type}`;
    ytStatusBanner.classList.remove("hidden");
}

function hideYtBanner() {
    ytStatusBanner.classList.add("hidden");
}

function switchDownloaderMode(mode) {
    const isYoutube = mode === "youtube";
    tabUniversalBtn.classList.toggle("active", !isYoutube);
    tabUniversalBtn.setAttribute("aria-selected", String(!isYoutube));
    tabYoutubeBtn.classList.toggle("active", isYoutube);
    tabYoutubeBtn.setAttribute("aria-selected", String(isYoutube));
    universalSection.classList.toggle("hidden", isYoutube);
    youtubeSection.classList.toggle("hidden", !isYoutube);
}

function safeExternalUrl(rawUrl) {
    try {
        const parsed = new URL(String(rawUrl || ""));
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            return parsed.toString();
        }
    } catch {
        // Invalid URL
    }
    return null;
}

function parseClientYouTubeUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || "").trim());
    } catch {
        return { valid: false, error: "Please enter a valid http:// or https:// YouTube URL." };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { valid: false, error: "Only http:// and https:// YouTube URLs are supported." };
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    const allowedHosts = new Set([
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
    ]);
    if (!allowedHosts.has(host)) {
        return {
            valid: false,
            error: "Unsupported link. Please paste a youtube.com, youtu.be, or music.youtube.com video or Shorts URL.",
        };
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    let videoId = null;
    if (host === "youtu.be") {
        videoId = segments[0] || null;
    } else if (segments[0] === "watch" || parsed.pathname === "/" || parsed.searchParams.has("v")) {
        videoId = parsed.searchParams.get("v");
    } else if (
        segments.length >= 2 &&
        (segments[0] === "shorts" || segments[0] === "live" || segments[0] === "embed" || segments[0] === "v")
    ) {
        videoId = segments[1];
    }
    if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
        return {
            valid: false,
            error: "Please paste a direct YouTube video or YouTube Shorts link containing a video ID.",
        };
    }
    return { valid: true, videoId };
}

async function inspectYouTubeLink(e) {
    if (e) e.preventDefault();
    const rawUrl = ytUrlInput.value.trim();
    if (!rawUrl) {
        showYtBanner("Please paste a YouTube video or Shorts URL first.", "error");
        return;
    }
    const check = parseClientYouTubeUrl(rawUrl);
    if (!check.valid) {
        ytPreviewCard.classList.add("hidden");
        showYtBanner(check.error, "error");
        return;
    }

    hideYtBanner();
    ytInspectBtn.disabled = true;
    ytInspectBtn.textContent = "Inspecting...";
    ytPreviewCard.classList.add("hidden");

    try {
        const res = await apiFetch("/api/youtube/inspect", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                url: rawUrl,
                ...(localBrowserCookiesAllowed && cookiesSelect.value
                    ? { cookiesBrowser: cookiesSelect.value }
                    : {}),
            }),
        });
        const data = await res.json();
        if (!res.ok) {
            throw new Error(data.error || "Unable to inspect this YouTube link.");
        }
        renderYouTubePreview(data);
    } catch (err) {
        showYtBanner(err.message, "error");
    } finally {
        ytInspectBtn.disabled = false;
        ytInspectBtn.textContent = "Inspect Video";
    }
}

function renderYouTubeFormatRows(options, canonicalUrl) {
    if (!Array.isArray(options) || options.length === 0) {
        return `<div class="empty-state">No formats available in this category.</div>`;
    }
    return options
        .map((opt) => {
            const metaBits = [];
            if (opt.kind === "video") {
                if (opt.resolution) metaBits.push(opt.resolution);
                if (opt.fps) metaBits.push(`${opt.fps}fps`);
                if (opt.requiresMerge) metaBits.push("Merged A/V");
            } else {
                if (opt.abr) metaBits.push(`${opt.abr} kbps`);
                if (opt.extractMp3) metaBits.push("FFmpeg MP3");
            }
            metaBits.push(opt.filesize ? formatBytes(opt.filesize) : "Size unknown");

            return `
                <div class="yt-format-row">
                    <div class="yt-format-meta">
                        <span class="yt-format-title">${escapeHtml(opt.label)}</span>
                        <span class="yt-format-sub">${escapeHtml(metaBits.join(" · "))}</span>
                    </div>
                    <button
                        type="button"
                        class="btn ${opt.exceedsMaxSize ? "btn-ghost" : "btn-primary"} btn-sm"
                        data-yt-url="${escapeHtml(canonicalUrl)}"
                        data-yt-selector="${escapeHtml(opt.formatSelector)}"
                        data-yt-kind="${escapeHtml(opt.kind)}"
                        data-yt-container="${escapeHtml(opt.container)}"
                        data-yt-mp3="${opt.extractMp3 ? "1" : "0"}"
                        ${opt.exceedsMaxSize ? "disabled" : ""}
                    >
                        ${opt.exceedsMaxSize ? "Too Large" : "Download"}
                    </button>
                </div>
            `;
        })
        .join("");
}

function renderYouTubePreview(data) {
    const thumb = safeExternalUrl(data.thumbnail);
    const channelHref = safeExternalUrl(data.channelUrl);
    const duration = formatDuration(data.duration);
    const videoRows = renderYouTubeFormatRows(data.formats?.video || [], data.url);
    const audioRows = renderYouTubeFormatRows(data.formats?.audio || [], data.url);

    const channelBadge = data.channel
        ? channelHref
            ? `<span class="pill pill-muted"><a class="yt-channel-link" href="${escapeHtml(channelHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(data.channel)}</a></span>`
            : `<span class="pill pill-muted">${escapeHtml(data.channel)}</span>`
        : "";

    ytPreviewCard.innerHTML = `
        <div>
            <div class="preview-layout">
                ${thumb ? `<img class="preview-thumb" src="${escapeHtml(thumb)}" alt="${escapeHtml(data.title)}" referrerpolicy="no-referrer" onerror="this.style.display='none'" />` : ""}
                <div class="preview-info">
                    <h3>${escapeHtml(data.title)}</h3>
                    <div class="preview-meta">
                        <span class="pill pill-ok">${data.isShort ? "YouTube Shorts" : "YouTube Video"}</span>
                        <span class="pill pill-muted">ID: ${escapeHtml(data.videoId)}</span>
                        ${channelBadge}
                        ${duration ? `<span class="pill pill-muted">${duration}</span>` : ""}
                    </div>
                </div>
            </div>
            <div class="yt-format-groups">
                <div class="yt-format-group">
                    <h4><span>Video Formats</span><span class="pill pill-muted">${(data.formats?.video || []).length}</span></h4>
                    <div class="yt-format-list">${videoRows}</div>
                </div>
                <div class="yt-format-group">
                    <h4><span>Audio Formats</span><span class="pill pill-muted">${(data.formats?.audio || []).length}</span></h4>
                    <div class="yt-format-list">${audioRows}</div>
                </div>
            </div>
        </div>
    `;
    ytPreviewCard.classList.remove("hidden");

    ytPreviewCard.querySelectorAll("[data-yt-selector]").forEach((btn) => {
        btn.addEventListener("click", () => {
            startYouTubeFormatDownload(
                {
                    url: btn.getAttribute("data-yt-url"),
                    formatSelector: btn.getAttribute("data-yt-selector"),
                    kind: btn.getAttribute("data-yt-kind"),
                    container: btn.getAttribute("data-yt-container"),
                    extractMp3: btn.getAttribute("data-yt-mp3") === "1",
                },
                btn
            );
        });
    });
}

async function startYouTubeFormatDownload(opt, triggerBtn) {
    hideYtBanner();
    const originalText = triggerBtn?.textContent || "Download";
    if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = "Queuing...";
    }

    try {
        const res = await apiFetch("/api/youtube/downloads", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                url: opt.url,
                formatSelector: opt.formatSelector,
                kind: opt.kind,
                container: opt.container,
                extractMp3: opt.extractMp3,
                customFilename: ytFilenameInput.value.trim(),
                ...(localBrowserCookiesAllowed && cookiesSelect.value
                    ? { cookiesBrowser: cookiesSelect.value }
                    : {}),
            }),
        });
        const data = await res.json();
        if (!res.ok) {
            throw new Error(data.error || "Unable to start YouTube download.");
        }
        jobsMap.set(data.id, data);
        renderJobs();
        showYtBanner("Download queued below under Active & Recent Downloads.", "info");
    } catch (err) {
        showYtBanner(err.message, "error");
    } finally {
        if (triggerBtn) {
            triggerBtn.disabled = false;
            triggerBtn.textContent = originalText;
        }
    }
}

async function loadHealth() {
    try {
        const res = await apiFetch("/api/health");
        const data = await res.json();

        localBrowserCookiesAllowed = Boolean(data.mode?.localBrowserCookiesAllowed);
        cookiesGroup.classList.toggle("hidden", !localBrowserCookiesAllowed);
        if (!localBrowserCookiesAllowed) {
            cookiesSelect.value = "";
        }

        const ttlMins = data.limits?.fileTtlMs ? Math.round(data.limits.fileTtlMs / 60000) : 60;
        const maxMb = data.limits?.maxDownloadBytes
            ? Math.round(data.limits.maxDownloadBytes / (1024 * 1024))
            : 200;
        downloadsDirLabel.textContent = data.downloadsDir
            ? `Folder: ${data.downloadsDir} · Auto-cleanup: ${ttlMins}m · Max file: ${maxMb} MB · Tap Save to Device to store locally`
            : `Isolated guest storage (${ttlMins}m TTL · Max ${maxMb} MB) · Tap Save to Device to store in your device Downloads/Files`;

        const ytdlpPill = data.binaries.ytdlp.available
            ? `<span class="pill pill-ok">yt-dlp ready</span>`
            : `<span class="pill pill-warn">yt-dlp missing</span>`;
        const ffmpegPill = data.binaries.ffmpeg.available
            ? `<span class="pill pill-ok">ffmpeg ready (4K/1080p)</span>`
            : `<span class="pill pill-warn">ffmpeg missing</span>`;
        const galleryPill = data.binaries.galleryDl?.available
            ? `<span class="pill pill-ok">gallery-dl ready (images)</span>`
            : `<span class="pill pill-warn">gallery-dl missing</span>`;
        const modePill = data.mode?.publicHosted
            ? `<span class="pill pill-muted">Public guest mode</span>`
            : `<span class="pill pill-muted">Local dev mode</span>`;

        engineStatus.innerHTML = `${ytdlpPill}${ffmpegPill}${galleryPill}${modePill}`;
    } catch {
        engineStatus.innerHTML = `<span class="pill pill-warn">Server status unavailable</span>`;
    }
}

async function inspectCurrentUrl() {
    const url = urlInput.value.trim();
    if (!url) {
        showBanner("Please paste a link first.", "error");
        return;
    }

    hideBanner();
    analyzeBtn.disabled = true;
    analyzeBtn.textContent = "Inspecting...";
    previewCard.classList.add("hidden");

    try {
        const res = await apiFetch("/api/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                url,
                ...(localBrowserCookiesAllowed && cookiesSelect.value
                    ? { cookiesBrowser: cookiesSelect.value }
                    : {}),
                contentType: selectedContentType,
            }),
        });
        const data = await res.json();
        if (!res.ok) {
            throw new Error(data.error || "Failed to inspect link");
        }
        renderPreview(data);
    } catch (err) {
        showBanner(err.message, "error");
    } finally {
        analyzeBtn.disabled = false;
        analyzeBtn.textContent = "Inspect Link";
    }
}

function renderPreview(info) {
    previewCard.classList.remove("hidden");

    if (info.kind === "direct") {
        const isImage = info.category === "image" || (info.mimeType || "").startsWith("image/");
        previewCard.innerHTML = `
            <div class="preview-layout">
                ${isImage ? `<img class="direct-image-preview" src="${escapeHtml(info.url)}" alt="${escapeHtml(info.filename)}" referrerpolicy="no-referrer" onerror="this.style.display='none'" />` : ""}
                <div class="preview-info">
                    <h3>Direct ${escapeHtml((info.category || "file").toUpperCase())}: ${escapeHtml(info.filename)}</h3>
                    <div class="preview-meta">
                        <span class="pill pill-ok">${escapeHtml(info.mimeType)}</span>
                        <span class="pill pill-muted">${formatBytes(info.fileSize)}</span>
                        <span class="pill pill-muted">${escapeHtml(info.platform)}</span>
                    </div>
                    <div class="preset-actions">
                        <button type="button" class="btn btn-primary" data-quick-url="${escapeHtml(info.url)}" data-quick-direct="1">
                            Download ${isImage ? "Image" : "File"}
                        </button>
                    </div>
                </div>
            </div>
        `;
        bindPreviewButtons();
        return;
    }

    if (info.kind === "gallery") {
        const cardsHtml = (info.items || [])
            .map(
                (item, idx) => `
                <div class="gallery-card">
                    ${item.category === "image" ? `<img src="${escapeHtml(item.url)}" alt="Item ${idx + 1}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'" />` : ""}
                    <div class="file-meta">${escapeHtml(item.ext.toUpperCase())}${item.width && item.height ? ` · ${item.width}×${item.height}` : ""}</div>
                    <button type="button" class="btn btn-secondary btn-sm" data-quick-url="${escapeHtml(item.url)}" data-quick-direct="1">
                        Download #${idx + 1}
                    </button>
                </div>
            `
            )
            .join("");

        previewCard.innerHTML = `
            <div>
                <div class="section-header">
                    <div>
                        <h3>${escapeHtml(info.title)}</h3>
                        <div class="preview-meta">
                            <span class="pill pill-ok">${escapeHtml(info.platform)}</span>
                            ${info.uploader ? `<span class="pill pill-muted">${escapeHtml(info.uploader)}</span>` : ""}
                            <span class="pill pill-muted">${info.itemCount} item(s)</span>
                        </div>
                    </div>
                    <button type="button" class="btn btn-primary" data-quick-url="${escapeHtml(info.url)}">
                        Download All (${info.itemCount})
                    </button>
                </div>
                <div class="gallery-grid">${cardsHtml}</div>
            </div>
        `;
        bindPreviewButtons();
        return;
    }

    if (info.kind === "webpage") {
        const itemsHtml = (info.assets || [])
            .map(
                (asset) => `
                <div class="asset-item">
                    <div class="asset-left">
                        ${asset.category === "image" ? `<img class="asset-thumb" src="${escapeHtml(asset.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'" />` : ""}
                        <div>
                            <div class="file-name">${escapeHtml(asset.filename)}</div>
                            <div class="file-meta">${escapeHtml((asset.category || "file").toUpperCase())} · ${escapeHtml(asset.ext.toUpperCase())} · ${escapeHtml(asset.url)}</div>
                        </div>
                    </div>
                    <button type="button" class="btn btn-primary btn-sm" data-quick-url="${escapeHtml(asset.url)}" data-quick-direct="1">
                        Download
                    </button>
                </div>
            `
            )
            .join("");

        previewCard.innerHTML = `
            <div>
                <div class="section-header">
                    <div>
                        <h3>${escapeHtml(info.title)} (${info.assets.length} assets found)</h3>
                        <p class="subtitle">${escapeHtml(info.note || "")}</p>
                    </div>
                    ${
                        info.allowHtmlSave
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-quick-url="${escapeHtml(info.url)}" data-quick-direct="1">Save Webpage (.html)</button>`
                            : ""
                    }
                </div>
                ${itemsHtml ? `<div class="assets-list">${itemsHtml}</div>` : ""}
            </div>
        `;
        bindPreviewButtons();
        return;
    }

    const duration = formatDuration(info.duration);
    const qualitySummary = info.has4K
        ? `<span class="pill pill-ok">4K Available (${info.maxHeight}p)</span>`
        : info.has1080p
            ? `<span class="pill pill-ok">1080p Available (${info.maxHeight}p max)</span>`
            : info.maxHeight
                ? `<span class="pill pill-warn">Source max: ${info.maxHeight}p</span>`
                : "";

    const presetButtons = (info.presets || [])
        .map(
            (preset) => `
            <button
                type="button"
                class="btn ${preset.id === "4k" || preset.id === "max" ? "btn-primary" : "btn-secondary"} btn-sm"
                data-quick-url="${escapeHtml(info.url)}"
                data-quick-quality="${escapeHtml(preset.id)}"
            >
                Download ${escapeHtml(preset.label)}
            </button>
        `
        )
        .join("");

    previewCard.innerHTML = `
        <div class="preview-layout">
            ${info.thumbnail ? `<img class="preview-thumb" src="${escapeHtml(info.thumbnail)}" alt="Thumbnail" referrerpolicy="no-referrer" onerror="this.style.display='none'" />` : ""}
            <div class="preview-info">
                <h3>${escapeHtml(info.title)}</h3>
                <div class="preview-meta">
                    <span class="pill pill-muted">${escapeHtml(info.platform)}</span>
                    ${info.uploader ? `<span class="pill pill-muted">${escapeHtml(info.uploader)}</span>` : ""}
                    ${duration ? `<span class="pill pill-muted">${duration}</span>` : ""}
                    ${qualitySummary}
                </div>
                <div class="preset-actions">${presetButtons}</div>
            </div>
        </div>
    `;
    bindPreviewButtons();
}

function bindPreviewButtons() {
    previewCard.querySelectorAll("[data-quick-url]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const targetUrl = btn.getAttribute("data-quick-url");
            const quality = btn.getAttribute("data-quick-quality");
            const forceDirect = btn.getAttribute("data-quick-direct") === "1";
            if (quality && Array.from(qualitySelect.options).some((opt) => opt.value === quality)) {
                qualitySelect.value = quality;
                syncContainerForQuality();
            }
            startDownload(targetUrl, quality || qualitySelect.value, forceDirect);
        });
    });
}

async function startDownload(overrideUrl, overrideQuality, forceDirect = false) {
    const url = (overrideUrl || urlInput.value).trim();
    if (!url) {
        showBanner("Please enter a valid URL.", "error");
        return;
    }

    hideBanner();
    downloadBtn.disabled = true;

    try {
        const res = await apiFetch("/api/downloads", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                url,
                quality: overrideQuality || qualitySelect.value,
                container: containerSelect.value,
                ...(localBrowserCookiesAllowed && cookiesSelect.value
                    ? { cookiesBrowser: cookiesSelect.value }
                    : {}),
                customFilename: filenameInput.value.trim(),
                forceDirect,
                contentType: forceDirect ? "auto" : selectedContentType,
            }),
        });
        const data = await res.json();
        if (!res.ok) {
            throw new Error(data.error || "Failed to start download");
        }
        jobsMap.set(data.id, data);
        renderJobs();
    } catch (err) {
        showBanner(err.message, "error");
    } finally {
        downloadBtn.disabled = false;
    }
}

async function cancelJob(id) {
    await apiFetch(`/api/downloads/${encodeURIComponent(id)}/cancel`, { method: "POST" });
}

function renderJobs() {
    const jobs = Array.from(jobsMap.values()).sort(
        (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    jobCount.textContent = String(jobs.length);

    if (jobs.length === 0) {
        jobsList.innerHTML = `<div class="empty-state">No downloads yet. Paste any link above to begin.</div>`;
        return;
    }

    jobsList.innerHTML = jobs
        .map((job) => {
            const pct = Number.isFinite(job.progress) ? job.progress : 0;
            const fillClass =
                job.status === "completed" ? "done" : job.status === "error" || job.status === "cancelled" ? "err" : "";

            const statsParts = [];
            if (job.resolution) statsParts.push(job.resolution);
            if (job.mode) statsParts.push(job.mode.toUpperCase());
            if (job.totalBytes) statsParts.push(formatBytes(job.totalBytes));
            if (typeof job.speed === "number") statsParts.push(`${formatBytes(job.speed)}/s`);
            else if (typeof job.speed === "string" && job.speed) statsParts.push(job.speed);
            if (job.eta && job.status === "downloading") statsParts.push(`ETA ${job.eta}`);

            const active =
                job.status === "queued" ||
                job.status === "analyzing" ||
                job.status === "downloading" ||
                job.status === "merging";

            const savedFiles =
                Array.isArray(job.files) && job.files.length > 0
                    ? job.files
                    : job.filename
                        ? [job.filename]
                        : [];

            return `
                <div class="job-item">
                    <div class="job-top">
                        <div>
                            <div class="job-title">${escapeHtml(job.filename || job.title || job.url)}</div>
                            <div class="job-sub">${escapeHtml(job.message || job.status)} ${statsParts.length ? `· ${escapeHtml(statsParts.join(" · "))}` : ""}</div>
                        </div>
                        <div class="job-actions">
                            ${
                                active
                                    ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-id="${escapeHtml(job.id)}">Cancel</button>`
                                    : ""
                            }
                            ${
                                job.status === "completed" && savedFiles.length === 1
                                    ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(apiUrl(`/api/files/${encodeURIComponent(savedFiles[0])}`))}" download="${escapeHtml(savedFiles[0])}">Save to Device</a>`
                                    : job.status === "completed" && savedFiles.length > 1
                                        ? `<span class="pill pill-ok">${savedFiles.length} files saved below</span>`
                                        : ""
                            }
                        </div>
                    </div>
                    <div class="progress-track">
                        <div class="progress-fill ${fillClass}" style="width: ${job.status === "completed" ? 100 : pct}%"></div>
                    </div>
                </div>
            `;
        })
        .join("");

    jobsList.querySelectorAll("[data-cancel-id]").forEach((btn) => {
        btn.addEventListener("click", () => cancelJob(btn.getAttribute("data-cancel-id")));
    });
}

async function syncJobs() {
    try {
        const res = await apiFetch("/api/downloads");
        if (!res.ok) return;
        const data = await res.json();
        jobsMap.clear();
        for (const job of data.jobs || []) {
            jobsMap.set(job.id, job);
        }
        renderJobs();
    } catch {
        // Ignore transient sync errors
    }
}

async function loadFiles() {
    try {
        const res = await apiFetch("/api/files");
        const data = await res.json();
        const files = data.files || [];

        if (files.length === 0) {
            filesList.innerHTML = `<div class="empty-state">Your downloaded files will appear here.</div>`;
            return;
        }

        filesList.innerHTML = files
            .map((file) => {
                const isImg = (file.mimeType || "").startsWith("image/");
                const downloadUrl = apiUrl(`/api/files/${encodeURIComponent(file.name)}`);
                const inlineUrl = apiUrl(`/api/files/${encodeURIComponent(file.name)}?inline=1`);
                const shareBtn = supportsFileShare(file)
                    ? `<button type="button" class="btn btn-secondary btn-sm" data-share-file="${escapeHtml(file.name)}" data-share-mime="${escapeHtml(file.mimeType)}">Share / Photos</button>`
                    : "";
                return `
                <div class="file-item">
                    <div class="file-left">
                        ${isImg ? `<img class="file-thumb" src="${escapeHtml(inlineUrl)}" alt="" loading="lazy" />` : ""}
                        <div>
                            <div class="file-name">${escapeHtml(file.name)}</div>
                            <div class="file-meta">${formatBytes(file.size)} · ${escapeHtml(file.mimeType)}</div>
                        </div>
                    </div>
                    <div class="file-actions">
                        <button type="button" class="btn btn-secondary btn-sm" data-preview-file="${escapeHtml(file.name)}" data-preview-mime="${escapeHtml(file.mimeType)}" data-preview-size="${escapeHtml(file.size)}">Preview</button>
                        <a class="btn btn-primary btn-sm" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(file.name)}">Save to Device</a>
                        ${shareBtn}
                        <button type="button" class="btn btn-danger btn-sm" data-delete-file="${escapeHtml(file.name)}">Delete</button>
                    </div>
                </div>
            `;
            })
            .join("");

        filesList.querySelectorAll("[data-preview-file]").forEach((btn) => {
            btn.addEventListener("click", () => {
                openFilePreviewModal({
                    name: btn.getAttribute("data-preview-file"),
                    mimeType: btn.getAttribute("data-preview-mime"),
                    size: Number(btn.getAttribute("data-preview-size")),
                });
            });
        });

        filesList.querySelectorAll("[data-share-file]").forEach((btn) => {
            btn.addEventListener("click", () => {
                shareFileToDevice(
                    btn.getAttribute("data-share-file"),
                    btn.getAttribute("data-share-mime"),
                    btn
                );
            });
        });

        filesList.querySelectorAll("[data-delete-file]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const name = btn.getAttribute("data-delete-file");
                await apiFetch(`/api/files/${encodeURIComponent(name)}`, { method: "DELETE" });
                loadFiles();
            });
        });
    } catch {
        // Ignore transient fetch errors
    }
}

function connectEvents() {
    const evtSource = new EventSource(apiUrl("/api/events"), { withCredentials: true });
    evtSource.addEventListener("open", () => {
        syncJobs();
        loadFiles();
    });
    evtSource.addEventListener("init", (event) => {
        const payload = JSON.parse(event.data);
        jobsMap.clear();
        for (const job of payload.jobs || []) {
            jobsMap.set(job.id, job);
        }
        renderJobs();
    });

    evtSource.addEventListener("job", (event) => {
        const job = JSON.parse(event.data);
        jobsMap.set(job.id, job);
        renderJobs();
        if (job.status === "completed") {
            loadFiles();
        }
    });
}

document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
        syncJobs();
        loadFiles();
    }
});

window.addEventListener("pageshow", () => {
    syncJobs();
    loadFiles();
});

window.addEventListener("online", () => {
    syncJobs();
    loadFiles();
});

function syncContainerForQuality() {
    const needsVideoQuality = selectedContentType === "auto" || selectedContentType === "video";
    const isAudioQuality = qualitySelect.value === "audio";
    const disableContainer = !needsVideoQuality || isAudioQuality;
    containerSelect.disabled = disableContainer;
    containerGroup.classList.toggle("dimmed", disableContainer);
}

function setContentType(type) {
    selectedContentType = type;
    contentTypePills.querySelectorAll("[data-content-type]").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-content-type") === type);
    });
    contentTypeHint.textContent = CONTENT_TYPE_HINTS[type] || "";

    const needsVideoQuality = type === "auto" || type === "video";
    const isAudio = type === "audio";

    if (isAudio) {
        qualitySelect.value = "audio";
    } else if (needsVideoQuality && qualitySelect.value === "audio" && type === "video") {
        qualitySelect.value = "4k";
    }

    qualitySelect.disabled = !needsVideoQuality;
    qualityGroup.classList.toggle("dimmed", !needsVideoQuality);
    syncContainerForQuality();
}

qualitySelect.addEventListener("change", syncContainerForQuality);

contentTypePills.querySelectorAll("[data-content-type]").forEach((btn) => {
    btn.addEventListener("click", () => {
        setContentType(btn.getAttribute("data-content-type"));
    });
});

pasteBtn.addEventListener("click", async () => {
    try {
        const text = await navigator.clipboard.readText();
        if (text) urlInput.value = text.trim();
    } catch {
        showBanner("Clipboard read was blocked by your browser — paste manually.", "info");
    }
});

analyzeBtn.addEventListener("click", inspectCurrentUrl);
refreshFilesBtn.addEventListener("click", loadFiles);

downloadForm.addEventListener("submit", (e) => {
    e.preventDefault();
    startDownload();
});

tabUniversalBtn.addEventListener("click", () => switchDownloaderMode("universal"));
tabYoutubeBtn.addEventListener("click", () => switchDownloaderMode("youtube"));
ytPasteBtn.addEventListener("click", async () => {
    try {
        const text = await navigator.clipboard.readText();
        if (text) ytUrlInput.value = text.trim();
    } catch {
        showYtBanner("Clipboard read was blocked by your browser — paste manually.", "info");
    }
});
ytInspectForm.addEventListener("submit", inspectYouTubeLink);

function closeFilePreviewModal() {
    previewModalBody.innerHTML = "";
    previewModal.classList.add("hidden");
}

async function openFilePreviewModal(file) {
    const inlineUrl = apiUrl(`/api/files/${encodeURIComponent(file.name)}?inline=1`);
    const downloadUrl = apiUrl(`/api/files/${encodeURIComponent(file.name)}`);
    const mimeType = (file.mimeType || "application/octet-stream").toLowerCase();

    previewModalTitle.textContent = file.name;
    previewModalMeta.textContent = `${formatBytes(file.size)} · ${mimeType}`;
    previewModalOpenTab.href = inlineUrl;
    previewModalSaveBtn.href = downloadUrl;
    previewModalSaveBtn.setAttribute("download", file.name);
    previewModalBody.innerHTML = `<div class="empty-state">Loading preview...</div>`;
    previewModal.classList.remove("hidden");

    if (mimeType.startsWith("image/") && mimeType !== "image/svg+xml") {
        const img = document.createElement("img");
        img.className = "modal-preview-image";
        img.src = inlineUrl;
        img.alt = file.name;
        img.onerror = () => {
            previewModalBody.innerHTML = `<div class="empty-state">Image preview failed to load. Tap "Save to Device" to view locally.</div>`;
        };
        previewModalBody.innerHTML = "";
        previewModalBody.appendChild(img);
        return;
    }

    if (mimeType.startsWith("video/")) {
        const video = document.createElement("video");
        video.className = "modal-preview-video";
        video.src = inlineUrl;
        video.controls = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.onerror = () => {
            previewModalBody.innerHTML = `<div class="empty-state">This video codec cannot be played in-browser. Tap "Save to Device" to play locally.</div>`;
        };
        previewModalBody.innerHTML = "";
        previewModalBody.appendChild(video);
        return;
    }

    if (mimeType.startsWith("audio/")) {
        const audio = document.createElement("audio");
        audio.className = "modal-preview-audio";
        audio.src = inlineUrl;
        audio.controls = true;
        previewModalBody.innerHTML = "";
        previewModalBody.appendChild(audio);
        return;
    }

    if (mimeType === "application/pdf") {
        const frame = document.createElement("iframe");
        frame.className = "modal-preview-pdf";
        frame.src = inlineUrl;
        frame.title = file.name;
        previewModalBody.innerHTML = "";
        previewModalBody.appendChild(frame);
        return;
    }

    if (mimeType === "text/plain" || mimeType === "text/csv" || mimeType === "application/json") {
        try {
            const res = await apiFetch(`/api/files/${encodeURIComponent(file.name)}?inline=1`);
            if (!res.ok) throw new Error("Unable to load file preview");
            const text = (await res.text()).slice(0, 128 * 1024);
            const pre = document.createElement("pre");
            pre.className = "modal-preview-text";
            pre.textContent = text;
            previewModalBody.innerHTML = "";
            previewModalBody.appendChild(pre);
        } catch {
            previewModalBody.innerHTML = `<div class="empty-state">Preview unavailable. Tap "Save to Device" to open locally.</div>`;
        }
        return;
    }

    previewModalBody.innerHTML = `<div class="empty-state">In-browser preview is not available for ${escapeHtml(mimeType)}. Tap "Save to Device" to download it.</div>`;
}

closePreviewModalBtn.addEventListener("click", closeFilePreviewModal);
previewModal.addEventListener("click", (e) => {
    if (e.target === previewModal) closeFilePreviewModal();
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !previewModal.classList.contains("hidden")) {
        closeFilePreviewModal();
    }
});

loadHealth().then(() => {
    loadFiles();
    connectEvents();
});
