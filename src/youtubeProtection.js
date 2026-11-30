const config = require("./config");

const YOUTUBE_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
]);

const COOLDOWN_STEPS_MS = [
    15 * 60 * 1000,
    30 * 60 * 1000,
    60 * 60 * 1000,
];

function isYouTubeUrl(rawUrl) {
    try {
        const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "");
        return YOUTUBE_HOSTS.has(hostname);
    } catch {
        return false;
    }
}

function extractYouTubeVideoId(rawUrl) {
    try {
        const parsed = new URL(rawUrl);
        const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
        if (!YOUTUBE_HOSTS.has(hostname)) return null;

        let candidate = null;
        const segments = parsed.pathname.split("/").filter(Boolean);
        if (hostname === "youtu.be") {
            candidate = segments[0] || null;
        } else if (segments[0] === "watch" || parsed.pathname === "/" || parsed.searchParams.has("v")) {
            candidate = parsed.searchParams.get("v");
        } else if (
            segments.length >= 2 &&
            (segments[0] === "shorts" ||
                segments[0] === "live" ||
                segments[0] === "embed" ||
                segments[0] === "v")
        ) {
            candidate = segments[1];
        }

        if (candidate && /^[A-Za-z0-9_-]{6,20}$/.test(candidate)) {
            return candidate;
        }
        return null;
    } catch {
        return null;
    }
}

function formatRemainingCooldown(remainingMs) {
    const totalSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes >= 1 && seconds > 0) {
        return `${minutes}m ${seconds}s`;
    }
    if (minutes >= 1) {
        return `${minutes}m`;
    }
    return `${seconds}s`;
}

class YouTubeCircuitBreaker {
    constructor() {
        this.failureStreak = 0;
        this.cooldownUntil = 0;
        this.generation = 0;
    }

    shouldTrip({ signals, stderr } = {}) {
        if (!signals) return false;
        if (signals.http429 || signals.botVerification) {
            return true;
        }
        const failedPlayerResponse = /failed to extract any player response/i.test(
            String(stderr || "")
        );
        return Boolean(signals.http403 && failedPlayerResponse);
    }

    isOpen(nowMs = Date.now()) {
        return this.cooldownUntil > nowMs;
    }

    getRemainingMs(nowMs = Date.now()) {
        return Math.max(0, this.cooldownUntil - nowMs);
    }

    createCooldownError(nowMs = Date.now()) {
        const remainingMs = this.getRemainingMs(nowMs);
        const err = new Error(
            `YouTube is temporarily rate-limiting requests from this server. Please wait ${formatRemainingCooldown(remainingMs)} before trying another YouTube link.`
        );
        err.statusCode = 429;
        err.code = "YOUTUBE_COOLDOWN";
        err.retryAfterSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
        return err;
    }

    getGeneration() {
        return this.generation;
    }

    assertAllowed(nowMs = Date.now()) {
        if (this.isOpen(nowMs)) {
            throw this.createCooldownError(nowMs);
        }
        return this.generation;
    }

    recordFailure({ signals, stderr } = {}, nowMs = Date.now()) {
        if (!this.shouldTrip({ signals, stderr })) {
            return {
                tripped: false,
                opened: false,
                failureStreak: this.failureStreak,
                cooldownUntil: this.cooldownUntil,
                generation: this.generation,
            };
        }

        // Do not extend cooldown or increment streak when already open
        if (this.isOpen(nowMs)) {
            return {
                tripped: true,
                opened: false,
                failureStreak: this.failureStreak,
                cooldownUntil: this.cooldownUntil,
                generation: this.generation,
            };
        }

        this.failureStreak += 1;
        this.generation += 1;
        const stepIdx = Math.min(this.failureStreak - 1, COOLDOWN_STEPS_MS.length - 1);
        const durationMs = COOLDOWN_STEPS_MS[stepIdx];
        this.cooldownUntil = nowMs + durationMs;

        console.warn(
            `[youtube-breaker] Cooldown opened for ${Math.round(durationMs / 60000)}m (streak=${this.failureStreak})`
        );

        return {
            tripped: true,
            opened: true,
            durationMs,
            failureStreak: this.failureStreak,
            cooldownUntil: this.cooldownUntil,
            generation: this.generation,
        };
    }

    recordSuccess(expectedGeneration = this.generation, nowMs = Date.now()) {
        if (this.isOpen(nowMs) || expectedGeneration !== this.generation) {
            return false;
        }
        this.failureStreak = 0;
        this.cooldownUntil = 0;
        return true;
    }

    getStatus(nowMs = Date.now()) {
        return {
            open: this.isOpen(nowMs),
            failureStreak: this.failureStreak,
            cooldownUntil: this.cooldownUntil,
            remainingMs: this.getRemainingMs(nowMs),
            generation: this.generation,
        };
    }

    reset() {
        this.failureStreak = 0;
        this.cooldownUntil = 0;
        this.generation = 0;
    }
}

class AnalysisSingleflight {
    constructor() {
        this.inFlight = new Map();
    }

    buildKey(urlStr, cookiesBrowser = "") {
        const videoId = extractYouTubeVideoId(urlStr);
        if (!videoId) return null;
        const authScope = config.PUBLIC_HOSTED_MODE
            ? "hosted"
            : String(cookiesBrowser || "").toLowerCase();
        return `yt:${videoId}:${authScope}`;
    }

    run(key, fn) {
        if (!key) return Promise.resolve().then(fn);
        if (this.inFlight.has(key)) {
            return this.inFlight.get(key);
        }

        const promise = Promise.resolve()
            .then(fn)
            .finally(() => {
                if (this.inFlight.get(key) === promise) {
                    this.inFlight.delete(key);
                }
            });

        this.inFlight.set(key, promise);
        return promise;
    }

    get size() {
        return this.inFlight.size;
    }
}

const youtubeCircuitBreaker = new YouTubeCircuitBreaker();
const youtubeAnalysisSingleflight = new AnalysisSingleflight();

module.exports = {
    YOUTUBE_HOSTS,
    COOLDOWN_STEPS_MS,
    isYouTubeUrl,
    extractYouTubeVideoId,
    formatRemainingCooldown,
    YouTubeCircuitBreaker,
    AnalysisSingleflight,
    youtubeCircuitBreaker,
    youtubeAnalysisSingleflight,
};
