const config = require("./config");
const { resolveFfmpegPath } = require("./binaries");
const { assertSafePublicUrl, validatePublicHttpUrl } = require("./ssrf");
const { runYtDlpJson, validateCookieOptions } = require("./analyzer");
const {
    isYouTubeUrl,
    extractYouTubeVideoId,
    youtubeCircuitBreaker,
    youtubeAnalysisSingleflight,
} = require("./youtubeProtection");

const ALLOWED_VIDEO_CONTAINERS = new Set(["mp4", "webm", "mkv"]);
const ALLOWED_AUDIO_CONTAINERS = new Set(["mp3", "m4a", "webm", "opus", "ogg"]);
const FORMAT_SELECTOR_RE = /^[A-Za-z0-9_.-]{1,32}(\+[A-Za-z0-9_.-]{1,32})?$/;

function getComplianceGuidance() {
    return {
        authorizedOnly:
            "Download only publicly accessible videos that you own, have permission to save, or are licensed for reuse. This module does not bypass YouTube login walls, private/members-only restrictions, DRM, signature protections, or anti-bot checks.",
        apiLimitation:
            "The official YouTube Data API v3 provides metadata only and does not provide downloadable video or audio media files.",
        officialOwnVideoExport: [
            {
                name: "YouTube Studio",
                url: "https://studio.youtube.com/",
                description: "Download your own uploaded videos directly from Content → Options → Download.",
            },
            {
                name: "Google Takeout",
                url: "https://takeout.google.com/",
                description: "Export an official archive of your own YouTube videos and channel data.",
            },
        ],
    };
}

function validateYouTubeInputSync(rawUrl) {
    const allowPrivateForTests =
        process.env.NODE_ENV === "test" && process.env.ALLOW_TEST_LOCALHOST === "1";
    const cleanUrl = validatePublicHttpUrl(rawUrl, { allowPrivateForTests });

    if (!isYouTubeUrl(cleanUrl)) {
        const err = new Error(
            "Unsupported link. Please enter a valid YouTube video or YouTube Shorts URL (youtube.com, youtu.be, or music.youtube.com)."
        );
        err.statusCode = 400;
        throw err;
    }

    const videoId = extractYouTubeVideoId(cleanUrl);
    if (!videoId) {
        const err = new Error(
            "Please paste a direct YouTube video or YouTube Shorts link containing a video ID."
        );
        err.statusCode = 400;
        throw err;
    }

    const parsed = new URL(cleanUrl);
    const isShort = /^\/shorts\//i.test(parsed.pathname);
    const canonicalUrl = isShort
        ? `https://www.youtube.com/shorts/${videoId}`
        : `https://www.youtube.com/watch?v=${videoId}`;

    return {
        videoId,
        isShort,
        canonicalUrl,
        originalUrl: cleanUrl,
    };
}

async function parseAndValidateYouTubeUrl(rawUrl) {
    const parsed = validateYouTubeInputSync(rawUrl);
    await assertSafePublicUrl(parsed.canonicalUrl);
    return parsed;
}

function getStreamSize(fmt) {
    if (!fmt) return null;
    if (Number.isFinite(fmt.filesize) && fmt.filesize > 0) return fmt.filesize;
    if (Number.isFinite(fmt.filesize_approx) && fmt.filesize_approx > 0) {
        return fmt.filesize_approx;
    }
    return null;
}

function isPlayableMediaFormat(fmt) {
    if (!fmt || !fmt.format_id) return false;
    if (fmt.has_drm) return false;
    const ext = String(fmt.ext || "").toLowerCase();
    if (!ext || ext === "mhtml") return false;
    const hasVideo = Boolean(fmt.vcodec && fmt.vcodec !== "none");
    const hasAudio = Boolean(fmt.acodec && fmt.acodec !== "none");
    return hasVideo || hasAudio;
}

function pickBestAudioPerExt(audioFormats) {
    const sorted = [...audioFormats].sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));
    const bestOverall = sorted[0] || null;
    const bestM4a = sorted.find((f) => String(f.ext || "").toLowerCase() === "m4a") || null;
    const bestWebm = sorted.find((f) => String(f.ext || "").toLowerCase() === "webm") || null;
    return { bestOverall, bestM4a, bestWebm };
}

function buildGenuineYouTubeFormats(info, { hasFfmpeg = Boolean(resolveFfmpegPath()) } = {}) {
    const rawFormats = Array.isArray(info?.formats) ? info.formats : [];
    const drmOnly = rawFormats.length > 0 && rawFormats.every((f) => Boolean(f?.has_drm));
    if (drmOnly) {
        const err = new Error(
            "This YouTube video is DRM-protected and cannot be downloaded."
        );
        err.statusCode = 403;
        throw err;
    }

    const usable = rawFormats.filter(isPlayableMediaFormat);
    const audioOnlyFormats = usable.filter(
        (f) => (!f.vcodec || f.vcodec === "none") && f.acodec && f.acodec !== "none"
    );
    const { bestOverall, bestM4a, bestWebm } = pickBestAudioPerExt(audioOnlyFormats);

    const videoCandidates = usable.filter(
        (f) => f.vcodec && f.vcodec !== "none" && Number.isFinite(f.height) && f.height > 0
    );

    const videoMap = new Map();
    for (const fmt of videoCandidates) {
        const ext = String(fmt.ext || "").toLowerCase();
        if (!ALLOWED_VIDEO_CONTAINERS.has(ext)) continue;

        const hasAudio = Boolean(fmt.acodec && fmt.acodec !== "none");
        const matchingAudio = hasAudio
            ? null
            : ext === "mp4"
                ? bestM4a || bestOverall
                : ext === "webm"
                    ? bestWebm || bestOverall
                    : bestOverall;

        // Without ffmpeg we only expose progressive formats that already include audio
        if (!hasAudio && (!hasFfmpeg || !matchingAudio)) {
            continue;
        }

        const shortSide =
            Number.isFinite(fmt.width) && fmt.width > 0
                ? Math.min(fmt.width, fmt.height)
                : fmt.height;
        const key = `${shortSide}:${ext}`;
        const existing = videoMap.get(key);
        const candidateScore = (hasAudio ? 1_000_000 : 0) + (fmt.tbr || 0);
        const existingScore = existing
            ? (!existing.requiresMerge ? 1_000_000 : 0) + (existing._tbr || 0)
            : -1;

        if (!existing || candidateScore > existingScore) {
            const vSize = getStreamSize(fmt);
            const aSize = hasAudio ? 0 : getStreamSize(matchingAudio);
            const combinedSize = hasAudio
                ? vSize
                : vSize !== null && aSize !== null
                    ? vSize + aSize
                    : null;

            videoMap.set(key, {
                id: `video:${shortSide}:${ext}`,
                kind: "video",
                container: ext,
                label: `${ext.toUpperCase()} ${shortSide}p`,
                height: shortSide,
                resolution:
                    Number.isFinite(fmt.width) && Number.isFinite(fmt.height)
                        ? `${fmt.width}x${fmt.height}`
                        : `${shortSide}p`,
                fps: Number.isFinite(fmt.fps) ? Math.round(fmt.fps) : null,
                vcodec: fmt.vcodec || null,
                acodec: hasAudio ? fmt.acodec : matchingAudio?.acodec || null,
                requiresMerge: !hasAudio,
                filesize: combinedSize,
                exceedsMaxSize: Boolean(
                    combinedSize !== null && combinedSize > config.MAX_DOWNLOAD_BYTES
                ),
                formatSelector: hasAudio
                    ? String(fmt.format_id)
                    : `${fmt.format_id}+${matchingAudio.format_id}`,
                _tbr: fmt.tbr || 0,
            });
        }
    }

    const videoOptions = Array.from(videoMap.values())
        .sort((a, b) => {
            if (b.height !== a.height) return b.height - a.height;
            if (a.container === "mp4" && b.container !== "mp4") return -1;
            if (b.container === "mp4" && a.container !== "mp4") return 1;
            return a.container.localeCompare(b.container);
        })
        .map(({ _tbr, ...option }) => option);

    const audioMap = new Map();
    for (const fmt of audioOnlyFormats) {
        const ext = String(fmt.ext || "").toLowerCase();
        if (!ALLOWED_AUDIO_CONTAINERS.has(ext)) continue;
        const abr = Number.isFinite(fmt.abr) && fmt.abr > 0 ? Math.round(fmt.abr) : null;
        const key = `${ext}:${abr || fmt.format_id}`;
        const size = getStreamSize(fmt);
        const existing = audioMap.get(key);
        if (!existing || (fmt.abr || 0) > (existing.abr || 0)) {
            audioMap.set(key, {
                id: `audio:${fmt.format_id}`,
                kind: "audio",
                container: ext,
                label: abr ? `${ext.toUpperCase()} ${abr} kbps` : `${ext.toUpperCase()} Audio`,
                abr,
                acodec: fmt.acodec || null,
                extractMp3: false,
                filesize: size,
                exceedsMaxSize: Boolean(size !== null && size > config.MAX_DOWNLOAD_BYTES),
                formatSelector: String(fmt.format_id),
            });
        }
    }

    const audioOptions = Array.from(audioMap.values()).sort(
        (a, b) => (b.abr || 0) - (a.abr || 0)
    );

    if (hasFfmpeg && audioOnlyFormats.length > 0) {
        audioOptions.unshift({
            id: "audio:mp3",
            kind: "audio",
            container: "mp3",
            label: "MP3 Audio (Converted)",
            abr: bestOverall?.abr ? Math.round(bestOverall.abr) : null,
            acodec: "mp3",
            extractMp3: true,
            filesize: null,
            exceedsMaxSize: false,
            formatSelector: "bestaudio/best",
        });
    }

    if (videoOptions.length === 0 && audioOptions.length === 0) {
        const err = new Error(
            "No authorized downloadable formats are currently available for this video."
        );
        err.statusCode = 400;
        throw err;
    }

    return { video: videoOptions, audio: audioOptions };
}

function buildYouTubePreviewPayload(info, parsedUrl, { hasFfmpeg = Boolean(resolveFfmpegPath()) } = {}) {
    const primary =
        info?._type === "playlist" && Array.isArray(info.entries)
            ? info.entries[0] || info
            : info;

    const availability = String(primary?.availability || "").toLowerCase();
    if (
        availability === "private" ||
        availability === "needs_auth" ||
        availability === "subscriber_only"
    ) {
        const err = new Error(
            config.PUBLIC_HOSTED_MODE
                ? "This YouTube video is private, members-only, or requires sign-in. Only publicly accessible videos can be inspected here. For your own videos, use YouTube Studio or Google Takeout."
                : "This YouTube video requires authorization. For your own videos, use YouTube Studio or Google Takeout."
        );
        err.statusCode = 403;
        throw err;
    }

    const formats = buildGenuineYouTubeFormats(primary, { hasFfmpeg });

    return {
        kind: "youtube",
        videoId: parsedUrl.videoId,
        isShort: parsedUrl.isShort,
        url: parsedUrl.canonicalUrl,
        title: primary.title || "YouTube Video",
        thumbnail: primary.thumbnail || null,
        channel: primary.channel || primary.uploader || null,
        channelUrl: primary.channel_url || primary.uploader_url || null,
        duration: Number.isFinite(primary.duration) ? primary.duration : null,
        uploadDate: primary.upload_date || null,
        viewCount: Number.isFinite(primary.view_count) ? primary.view_count : null,
        formats,
        compliance: getComplianceGuidance(),
    };
}

async function inspectYouTubeVideo(rawUrl, options = {}) {
    validateCookieOptions(options);
    const parsed = await parseAndValidateYouTubeUrl(rawUrl);
    youtubeCircuitBreaker.assertAllowed();

    const singleflightKey = youtubeAnalysisSingleflight.buildKey(
        parsed.canonicalUrl,
        options.cookiesBrowser
    );

    const info = await youtubeAnalysisSingleflight.run(singleflightKey, () =>
        runYtDlpJson(parsed.canonicalUrl, { cookiesBrowser: options.cookiesBrowser })
    );

    return buildYouTubePreviewPayload(info, parsed);
}

function validateRequestedYouTubeFormat({
    formatSelector = "",
    kind = "video",
    container = "mp4",
    extractMp3 = false,
} = {}) {
    const normalizedKind = kind === "audio" ? "audio" : "video";
    const normalizedContainer = String(container || (normalizedKind === "audio" ? "mp3" : "mp4"))
        .trim()
        .toLowerCase();

    if (normalizedKind === "audio") {
        if (!ALLOWED_AUDIO_CONTAINERS.has(normalizedContainer)) {
            throw new Error("Unsupported audio container requested.");
        }
        const selector = String(formatSelector || "bestaudio/best").trim();
        const isBestAudio = selector === "bestaudio/best";
        if (!isBestAudio && !FORMAT_SELECTOR_RE.test(selector)) {
            throw new Error("Invalid audio format selector.");
        }
        const wantMp3 = Boolean(extractMp3 || normalizedContainer === "mp3");
        if (wantMp3 && !resolveFfmpegPath()) {
            throw new Error("MP3 conversion requires ffmpeg, which is unavailable.");
        }
        return {
            kind: "audio",
            quality: wantMp3 ? "audio" : "audio-stream",
            container: normalizedContainer,
            explicitFormat: {
                kind: "audio",
                formatSelector: selector,
                extractMp3: wantMp3,
                isAudioOnly: true,
            },
        };
    }

    if (!ALLOWED_VIDEO_CONTAINERS.has(normalizedContainer)) {
        throw new Error("Unsupported video container requested.");
    }

    const selector = String(formatSelector || "").trim();
    if (!selector) {
        return {
            kind: "video",
            quality: "max",
            container: normalizedContainer,
            explicitFormat: null,
        };
    }

    if (!FORMAT_SELECTOR_RE.test(selector)) {
        throw new Error("Invalid video format selector.");
    }
    if (selector.includes("+") && !resolveFfmpegPath()) {
        throw new Error("Selected merged video format requires ffmpeg, which is unavailable.");
    }

    return {
        kind: "video",
        quality: "custom",
        container: normalizedContainer,
        explicitFormat: {
            kind: "video",
            formatSelector: selector,
            extractMp3: false,
            isAudioOnly: false,
        },
    };
}

async function startYouTubeDownload(
    jobManager,
    {
        guestId,
        url,
        formatSelector = "",
        kind = "video",
        container = "mp4",
        extractMp3 = false,
        cookiesBrowser = "",
        cookiesTxt = "",
        customFilename = "",
    }
) {
    validateCookieOptions({ cookiesBrowser, cookiesTxt });
    const parsed = await parseAndValidateYouTubeUrl(url);
    youtubeCircuitBreaker.assertAllowed();

    const formatSpec = validateRequestedYouTubeFormat({
        formatSelector,
        kind,
        container,
        extractMp3,
    });

    return jobManager.startDownload({
        guestId,
        url: parsed.canonicalUrl,
        quality: formatSpec.quality,
        container: formatSpec.container,
        cookiesBrowser,
        cookiesTxt,
        customFilename,
        forceDirect: false,
        contentType: formatSpec.kind === "audio" ? "audio" : "video",
        explicitFormat: formatSpec.explicitFormat,
    });
}

module.exports = {
    getComplianceGuidance,
    validateYouTubeInputSync,
    parseAndValidateYouTubeUrl,
    buildGenuineYouTubeFormats,
    buildYouTubePreviewPayload,
    inspectYouTubeVideo,
    validateRequestedYouTubeFormat,
    startYouTubeDownload,
};
