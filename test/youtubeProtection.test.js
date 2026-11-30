const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.NODE_ENV = "test";
process.env.ALLOW_TEST_LOCALHOST = "1";
process.env.PUBLIC_HOSTED_MODE = "true";
process.env.SESSION_SECRET = "test-secret-for-youtube-protection-suite";
process.env.GLOBAL_ANALYZE_RATE_LIMIT = "15";

const tempBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-yt-protect-"));
const stateFile = path.join(tempBinDir, "stub-state.json");
const fakeYtDlpPath = path.join(tempBinDir, "yt-dlp");
const fakeGalleryDlPath = path.join(tempBinDir, "gallery-dl");

function writeStubState(state) {
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}

function readStubState() {
    return JSON.parse(fs.readFileSync(stateFile, "utf8"));
}

writeStubState({
    ytdlpMode: "success",
    ytdlpDelayMs: 0,
    ytdlpCalls: 0,
    galleryDlCalls: 0,
    lastArgs: [],
});

const ytDlpStubScript = `#!/usr/bin/env node
const fs = require("fs");
const statePath = ${JSON.stringify(stateFile)};
const args = process.argv.slice(2);

if (args.includes("--version")) {
    process.stdout.write("2026.11.23\\n");
    process.exit(0);
}

if (args.includes("invalid://probe")) {
    process.stderr.write("[debug] Optional libraries: curl_cffi-0.17.0, yt_dlp_ejs-0.8.0\\n");
    process.stderr.write("[debug] JS runtimes: node-22.11.0\\n");
    process.stderr.write("ERROR: Unsupported url scheme: \\"invalid\\"\\n");
    process.exit(1);
}

const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
state.ytdlpCalls = (state.ytdlpCalls || 0) + 1;
state.lastArgs = args;
fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

const targetUrl = args[args.length - 1] || "";
const isYouTube = /youtube\\.com|youtu\\.be/i.test(targetUrl);
const perVideoRule = (state.perVideo || {})[targetUrl] || null;
const effectiveMode = perVideoRule?.mode || state.ytdlpMode;
const effectiveDelay = perVideoRule?.delayMs ?? state.ytdlpDelayMs ?? 0;

setTimeout(() => {
    if (!isYouTube) {
        process.stderr.write("ERROR: Unsupported URL: " + targetUrl + "\\n");
        process.exit(1);
    }

    if (effectiveMode === "429") {
        process.stderr.write("WARNING: [youtube] HTTP Error 429: Too Many Requests\\n");
        process.stderr.write("ERROR: [youtube] Failed to extract any player response; please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q=\\n");
        process.exit(1);
    }

    if (effectiveMode === "403_player") {
        process.stderr.write("WARNING: [youtube] HTTP Error 403: Forbidden\\n");
        process.stderr.write("ERROR: [youtube] Ja7Yz0MPbwI: Failed to extract any player response; please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q=\\n");
        process.exit(1);
    }

    if (effectiveMode === "bot") {
        process.stderr.write("ERROR: [youtube] Ja7Yz0MPbwI: Sign in to confirm you're not a bot.\\n");
        process.exit(1);
    }

    if (args.includes("--dump-single-json")) {
        const videoMatch = targetUrl.match(/[?&]v=([A-Za-z0-9_-]+)/) || targetUrl.match(/youtu\\.be\\/([A-Za-z0-9_-]+)/);
        const vid = videoMatch ? videoMatch[1] : "Ja7Yz0MPbwI";
        process.stdout.write(JSON.stringify({
            id: vid,
            title: "Stub Video " + vid,
            uploader: "Stub Channel",
            duration: 120,
            extractor_key: "Youtube",
            formats: [
                { vcodec: "avc1", width: 1920, height: 1080, fps: 30, ext: "mp4", tbr: 2000 }
            ]
        }));
        process.exit(0);
    }

    // Download mode stub: write an output file in staging directory
    const outIdx = args.indexOf("-o");
    const outTpl = outIdx !== -1 ? args[outIdx + 1] : "";
    const finalPath = outTpl.replace("%(title).120B [%(id)s] [%(safe)s]", "stub").replace(/%\\([^)]+\\)[^.]*/g, "stub").replace(".%(ext)s", ".mp4");
    const resolvedOut = finalPath.endsWith(".mp4") ? finalPath : finalPath + ".mp4";
    fs.writeFileSync(resolvedOut, Buffer.from("FAKE_MP4_DATA"));
    process.stdout.write("FINALPATH|" + resolvedOut + "\\n");
    process.exit(0);
}, effectiveDelay);
`;

const galleryDlStubScript = `#!/usr/bin/env node
const fs = require("fs");
const statePath = ${JSON.stringify(stateFile)};
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
state.galleryDlCalls = (state.galleryDlCalls || 0) + 1;
fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
process.stderr.write("ERROR: Unsupported URL\\n");
process.exit(1);
`;

fs.writeFileSync(fakeYtDlpPath, ytDlpStubScript, { mode: 0o755 });
fs.writeFileSync(fakeGalleryDlPath, galleryDlStubScript, { mode: 0o755 });

process.env.YTDLP_PATH = fakeYtDlpPath;
process.env.GALLERY_DL_PATH = fakeGalleryDlPath;

const app = require("../server");
const { verifyYtDlpJsRuntime } = require("../src/binaries");
const { formatExtractorError } = require("../src/analyzer");
const {
    COOLDOWN_STEPS_MS,
    YouTubeCircuitBreaker,
    youtubeCircuitBreaker,
    youtubeAnalysisSingleflight,
    extractYouTubeVideoId,
    isYouTubeUrl,
} = require("../src/youtubeProtection");
const storage = require("../src/storage");
const { verifySignedGuestToken } = require("../src/guestSession");

function startServer(serverApp) {
    return new Promise((resolve) => {
        const srv = serverApp.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            resolve({ server: srv, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

function extractCookiePair(res) {
    const setCookie = res.headers.get("set-cookie");
    return setCookie ? setCookie.split(";")[0] : null;
}

async function waitForJobTerminal(baseUrl, cookie, jobId) {
    for (let i = 0; i < 100; i += 1) {
        await new Promise((r) => setTimeout(r, 50));
        const res = await fetch(`${baseUrl}/api/downloads`, { headers: { Cookie: cookie } });
        const { jobs } = await res.json();
        const found = jobs.find((j) => j.id === jobId);
        if (found && (found.status === "completed" || found.status === "error" || found.status === "cancelled")) {
            return found;
        }
    }
    throw new Error(`Timed out waiting for job ${jobId}`);
}

async function run() {
    // Unit checks for YouTube URL identification, normalization, and clean public errors
    assert.strictEqual(isYouTubeUrl("https://youtube.com/watch?v=Ja7Yz0MPbwI"), true);
    assert.strictEqual(isYouTubeUrl("https://www.youtube.com/watch?v=Ja7Yz0MPbwI"), true);
    assert.strictEqual(isYouTubeUrl("https://m.youtube.com/watch?v=Ja7Yz0MPbwI"), true);
    assert.strictEqual(isYouTubeUrl("https://music.youtube.com/watch?v=Ja7Yz0MPbwI"), true);
    assert.strictEqual(isYouTubeUrl("https://youtu.be/Ja7Yz0MPbwI"), true);
    assert.strictEqual(isYouTubeUrl("https://vimeo.com/123456"), false);

    assert.strictEqual(extractYouTubeVideoId("https://www.youtube.com/watch?v=Ja7Yz0MPbwI&t=42s"), "Ja7Yz0MPbwI");
    assert.strictEqual(extractYouTubeVideoId("https://youtu.be/Ja7Yz0MPbwI?si=abc"), "Ja7Yz0MPbwI");
    assert.strictEqual(extractYouTubeVideoId("https://m.youtube.com/shorts/Ja7Yz0MPbwI"), "Ja7Yz0MPbwI");

    const cleanPlayerErr = formatExtractorError(
        "ERROR: [youtube] Ja7Yz0MPbwI: Failed to extract any player response; please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q="
    );
    assert.ok(!cleanPlayerErr.includes("issues?q="));
    assert.ok(/playable video response/i.test(cleanPlayerErr));

    // Deterministic circuit-breaker unit checks (15m -> 30m -> 60m escalation, no extension while open, success reset)
    const unitBreaker = new YouTubeCircuitBreaker();
    let fakeNow = 1_000_000;
    const signals429 = { http429: true, botVerification: false, http403: false };
    const signals403Player = { http429: false, botVerification: false, http403: true };

    const first = unitBreaker.recordFailure({ signals: signals429, stderr: "HTTP Error 429" }, fakeNow);
    assert.strictEqual(first.opened, true);
    assert.strictEqual(first.durationMs, COOLDOWN_STEPS_MS[0]);
    assert.strictEqual(first.failureStreak, 1);

    // Arrival during open window must not extend cooldown or increment streak
    const whileOpen = unitBreaker.recordFailure({ signals: signals429, stderr: "HTTP Error 429" }, fakeNow + 60_000);
    assert.strictEqual(whileOpen.opened, false);
    assert.strictEqual(whileOpen.failureStreak, 1);
    assert.strictEqual(whileOpen.cooldownUntil, fakeNow + COOLDOWN_STEPS_MS[0]);

    // After 15m expires, repeated failure escalates to 30m
    fakeNow += COOLDOWN_STEPS_MS[0] + 1;
    const second = unitBreaker.recordFailure(
        { signals: signals403Player, stderr: "HTTP Error 403 ... Failed to extract any player response" },
        fakeNow
    );
    assert.strictEqual(second.opened, true);
    assert.strictEqual(second.durationMs, COOLDOWN_STEPS_MS[1]);
    assert.strictEqual(second.failureStreak, 2);

    // After 30m expires, repeated failure escalates to 60m cap
    fakeNow += COOLDOWN_STEPS_MS[1] + 1;
    const third = unitBreaker.recordFailure({ signals: signals429, stderr: "429" }, fakeNow);
    assert.strictEqual(third.opened, true);
    assert.strictEqual(third.durationMs, COOLDOWN_STEPS_MS[2]);
    assert.strictEqual(third.failureStreak, 3);

    // After 60m expires, further failure stays capped at 60m
    fakeNow += COOLDOWN_STEPS_MS[2] + 1;
    const fourth = unitBreaker.recordFailure({ signals: signals429, stderr: "429" }, fakeNow);
    assert.strictEqual(fourth.durationMs, COOLDOWN_STEPS_MS[2]);
    assert.strictEqual(fourth.failureStreak, 4);

    // Success resets streak and cooldown; next failure starts at 15m again
    unitBreaker.recordSuccess();
    assert.strictEqual(unitBreaker.isOpen(fakeNow), false);
    assert.strictEqual(unitBreaker.failureStreak, 0);
    const afterReset = unitBreaker.recordFailure({ signals: signals429, stderr: "429" }, fakeNow);
    assert.strictEqual(afterReset.durationMs, COOLDOWN_STEPS_MS[0]);
    assert.strictEqual(afterReset.failureStreak, 1);

    // Stale generation success cannot clear an active cooldown
    const staleGen = 0;
    const clearedByStale = unitBreaker.recordSuccess(staleGen, fakeNow + 1000);
    assert.strictEqual(clearedByStale, false);
    assert.strictEqual(unitBreaker.isOpen(fakeNow + 1000), true);
    assert.strictEqual(unitBreaker.failureStreak, 1);

    // JS runtime diagnostic must check yt_dlp_ejs independently of Node.js detection
    const nodeOnlyStubPath = path.join(tempBinDir, "yt-dlp-node-only");
    fs.writeFileSync(
        nodeOnlyStubPath,
        `#!/usr/bin/env node
process.stderr.write("[debug] Optional libraries: curl_cffi-0.17.0\\n");
process.stderr.write("[debug] JS runtimes: node-22.11.0\\n");
process.stderr.write("ERROR: Unsupported url scheme\\n");
process.exit(1);
`,
        { mode: 0o755 }
    );
    const nodeOnlyDiag = verifyYtDlpJsRuntime(nodeOnlyStubPath);
    assert.strictEqual(nodeOnlyDiag.nodeRuntimeDetected, true);
    assert.strictEqual(nodeOnlyDiag.ytDlpEjsDetected, false);

    // HTTP server integration checks
    let nonYtHttpHits = 0;
    const heldResponses = [];
    const fixtureServer = http.createServer((req, res) => {
        if (req.url === "/slow-file") {
            if (req.method === "HEAD") {
                res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": "4" });
                res.end();
                return;
            }
            heldResponses.push(res);
            return;
        }
        nonYtHttpHits += 1;
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<html><head><title>Sample Page</title></head><body><img src="/pic.jpg" /></body></html>`);
    });
    const releaseSlowResponses = () => {
        while (heldResponses.length > 0) {
            const res = heldResponses.shift();
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": "4" });
            res.end("SLOW");
        }
    };

    const fixture = await startServer(fixtureServer);
    const api = await startServer(app);
    let guestACookie = null;
    let guestBCookie = null;
    let guestAId = null;
    let guestBId = null;

    try {
        // Verify /api/health reports separate Node/EJS diagnostics and hides paths in hosted mode
        const healthRes = await fetch(`${api.baseUrl}/api/health`);
        assert.strictEqual(healthRes.status, 200);
        guestACookie = extractCookiePair(healthRes);
        const health = await healthRes.json();
        assert.strictEqual(health.binaries.ytdlp.version, "2026.11.23");
        assert.strictEqual(health.binaries.ytdlp.nodeRuntimeDetected, true);
        assert.strictEqual(health.binaries.ytdlp.ytDlpEjsDetected, true);
        assert.strictEqual(health.binaries.ytdlp.jsChallengeReady, true);
        assert.strictEqual(health.binaries.ytdlp.path, undefined);

        const healthBRes = await fetch(`${api.baseUrl}/api/health`);
        guestBCookie = extractCookiePair(healthBRes);
        guestAId = verifySignedGuestToken(decodeURIComponent(guestACookie.split("=")[1])).guestId;
        guestBId = verifySignedGuestToken(decodeURIComponent(guestBCookie.split("=")[1])).guestId;

        // 1 & 2. YouTube failure does NOT invoke gallery-dl, direct HTTP, or HTML fallback;
        //        403 + Failed to extract any player response opens cooldown, and yt-dlp receives retry flags.
        youtubeCircuitBreaker.reset();
        writeStubState({ ytdlpMode: "403_player", ytdlpDelayMs: 0, ytdlpCalls: 0, galleryDlCalls: 0, lastArgs: [] });

        const ytFailRes = await fetch(`${api.baseUrl}/api/analyze`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=Ja7Yz0MPbwI", contentType: "auto" }),
        });
        assert.strictEqual(ytFailRes.status, 400);
        const ytFailBody = await ytFailRes.json();
        assert.ok(/playable video response/i.test(ytFailBody.error));

        let stub = readStubState();
        assert.strictEqual(stub.ytdlpCalls, 1);
        assert.strictEqual(stub.galleryDlCalls, 0, "YouTube failure must not invoke gallery-dl");
        assert.ok(stub.lastArgs.includes("--extractor-retries") && stub.lastArgs.includes("1"));
        assert.ok(stub.lastArgs.includes("--retries") && stub.lastArgs.includes("2"));
        assert.strictEqual(youtubeCircuitBreaker.isOpen(), true, "403 + player response failure must open cooldown");

        // 3. Requests during cooldown return HTTP 429 and spawn zero extraction processes (/api/analyze & /api/downloads)
        const cooldownAnalyzeRes = await fetch(`${api.baseUrl}/api/analyze`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestBCookie },
            body: JSON.stringify({ url: "https://youtu.be/otherVideo99", contentType: "video" }),
        });
        assert.strictEqual(cooldownAnalyzeRes.status, 429);
        assert.ok(Number(cooldownAnalyzeRes.headers.get("retry-after")) > 0);
        const cooldownAnalyzeBody = await cooldownAnalyzeRes.json();
        assert.match(cooldownAnalyzeBody.error, /rate-limiting|wait/i);

        const cooldownDlRes = await fetch(`${api.baseUrl}/api/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=Ja7Yz0MPbwI", contentType: "auto" }),
        });
        assert.strictEqual(cooldownDlRes.status, 429);

        stub = readStubState();
        assert.strictEqual(stub.ytdlpCalls, 1, "Cooldown must spawn no new yt-dlp processes");
        assert.strictEqual(stub.galleryDlCalls, 0, "Cooldown must spawn no gallery-dl processes");

        // 4. Non-YouTube fallback still works even while YouTube cooldown is open
        const nonYtRes = await fetch(`${api.baseUrl}/api/analyze`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: `${fixture.baseUrl}/article`, contentType: "auto" }),
        });
        assert.strictEqual(nonYtRes.status, 200);
        const nonYtBody = await nonYtRes.json();
        assert.strictEqual(nonYtBody.kind, "webpage");
        assert.ok(nonYtBody.assets.some((a) => a.url.includes("/pic.jpg")));
        assert.ok(nonYtHttpHits >= 1);

        // 5. Same-video concurrent analysis runs only ONE extraction and deduplicated 429 counts once
        youtubeCircuitBreaker.reset();
        writeStubState({ ytdlpMode: "429", ytdlpDelayMs: 120, ytdlpCalls: 0, galleryDlCalls: 0, lastArgs: [] });

        const [r1, r2, r3] = await Promise.all([
            fetch(`${api.baseUrl}/api/analyze`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: guestACookie },
                body: JSON.stringify({ url: "https://www.youtube.com/watch?v=SameVid1234", contentType: "auto" }),
            }),
            fetch(`${api.baseUrl}/api/analyze`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: guestBCookie },
                body: JSON.stringify({ url: "https://youtu.be/SameVid1234?t=15", contentType: "video" }),
            }),
            fetch(`${api.baseUrl}/api/analyze`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: guestACookie },
                body: JSON.stringify({ url: "https://m.youtube.com/shorts/SameVid1234", contentType: "audio" }),
            }),
        ]);
        assert.strictEqual(r1.status, 400);
        assert.strictEqual(r2.status, 400);
        assert.strictEqual(r3.status, 400);
        assert.strictEqual(readStubState().ytdlpCalls, 1, "Same-video concurrent analysis must run only once");
        assert.strictEqual(youtubeAnalysisSingleflight.size, 0, "Singleflight entry must be removed after failure");
        assert.strictEqual(youtubeCircuitBreaker.failureStreak, 1, "Singleflight failure must count once");
        assert.strictEqual(youtubeCircuitBreaker.isOpen(), true, "429 must open global cooldown");

        // 6. Different video IDs remain independent and singleflight entries clear after success
        youtubeCircuitBreaker.reset();
        writeStubState({ ytdlpMode: "success", ytdlpDelayMs: 80, ytdlpCalls: 0, galleryDlCalls: 0, lastArgs: [] });

        const [vA1, vA2, vB] = await Promise.all([
            fetch(`${api.baseUrl}/api/analyze`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: guestACookie },
                body: JSON.stringify({ url: "https://www.youtube.com/watch?v=AlphaVid111", contentType: "auto" }),
            }),
            fetch(`${api.baseUrl}/api/analyze`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: guestBCookie },
                body: JSON.stringify({ url: "https://youtu.be/AlphaVid111", contentType: "audio" }),
            }),
            fetch(`${api.baseUrl}/api/analyze`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: guestACookie },
                body: JSON.stringify({ url: "https://www.youtube.com/watch?v=BetaVid2222", contentType: "auto" }),
            }),
        ]);
        assert.strictEqual(vA1.status, 200);
        assert.strictEqual(vA2.status, 200);
        assert.strictEqual(vB.status, 200);
        const bodyA1 = await vA1.json();
        const bodyA2 = await vA2.json();
        const bodyB = await vB.json();
        assert.ok(bodyA1.presets.length > 1, "Auto request keeps all presets");
        assert.deepStrictEqual(bodyA2.presets.map((p) => p.id), ["audio"], "Audio request keeps only audio preset");
        assert.strictEqual(bodyB.title, "Stub Video BetaVid2222");
        assert.strictEqual(readStubState().ytdlpCalls, 2, "Two distinct video IDs must run two extractions");
        assert.strictEqual(youtubeAnalysisSingleflight.size, 0);

        // 7. JobManager YouTube failure does not fall back to gallery-dl, and guest isolation holds
        youtubeCircuitBreaker.reset();
        writeStubState({ ytdlpMode: "403_player", ytdlpDelayMs: 0, ytdlpCalls: 0, galleryDlCalls: 0, lastArgs: [] });

        const dlJobRes = await fetch(`${api.baseUrl}/api/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=JobFail1234", contentType: "auto" }),
        });
        assert.strictEqual(dlJobRes.status, 202);
        const dlJobInitial = await dlJobRes.json();
        const dlJobDone = await waitForJobTerminal(api.baseUrl, guestACookie, dlJobInitial.id);
        assert.strictEqual(dlJobDone.status, "error");
        assert.ok(/playable video response/i.test(dlJobDone.error));
        assert.strictEqual(readStubState().galleryDlCalls, 0, "YouTube download failure must not invoke gallery-dl");

        // Guest B cannot see Guest A's job or cancel it
        const guestBJobsRes = await fetch(`${api.baseUrl}/api/downloads`, {
            headers: { Cookie: guestBCookie },
        });
        assert.strictEqual((await guestBJobsRes.json()).jobs.length, 0);
        const cancelByB = await fetch(`${api.baseUrl}/api/downloads/${dlJobInitial.id}/cancel`, {
            method: "POST",
            headers: { Cookie: guestBCookie },
        });
        assert.strictEqual(cancelByB.status, 404);

        // Successful YouTube download resets breaker streak
        youtubeCircuitBreaker.reset();
        youtubeCircuitBreaker.recordFailure({ signals: signals429, stderr: "429" }, Date.now() - COOLDOWN_STEPS_MS[0] - 1000);
        assert.strictEqual(youtubeCircuitBreaker.failureStreak, 1);
        writeStubState({ ytdlpMode: "success", ytdlpDelayMs: 0, ytdlpCalls: 0, galleryDlCalls: 0, lastArgs: [] });

        const okDlRes = await fetch(`${api.baseUrl}/api/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=JobOk123456", contentType: "video" }),
        });
        assert.strictEqual(okDlRes.status, 202);
        const okJob = await waitForJobTerminal(api.baseUrl, guestACookie, (await okDlRes.json()).id);
        assert.strictEqual(okJob.status, "completed");
        assert.strictEqual(youtubeCircuitBreaker.failureStreak, 0, "Successful YouTube download resets streak");

        // Guest B cannot see or fetch Guest A's downloaded file
        const guestBFilesRes = await fetch(`${api.baseUrl}/api/files`, { headers: { Cookie: guestBCookie } });
        assert.strictEqual((await guestBFilesRes.json()).files.length, 0);
        const fetchAByB = await fetch(`${api.baseUrl}/api/files/${encodeURIComponent(okJob.filename)}`, {
            headers: { Cookie: guestBCookie },
        });
        assert.strictEqual(fetchAByB.status, 404);

        // 8. Race condition: earlier in-flight YouTube request A succeeding after B trips breaker must NOT clear cooldown
        youtubeCircuitBreaker.reset();
        writeStubState({
            ytdlpMode: "success",
            ytdlpDelayMs: 0,
            ytdlpCalls: 0,
            galleryDlCalls: 0,
            lastArgs: [],
            perVideo: {
                "https://www.youtube.com/watch?v=RaceSlowOkA": { mode: "success", delayMs: 200 },
                "https://www.youtube.com/watch?v=RaceTrip429B": { mode: "429", delayMs: 20 },
            },
        });

        const slowReqA = fetch(`${api.baseUrl}/api/analyze`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=RaceSlowOkA", contentType: "video" }),
        });
        await new Promise((r) => setTimeout(r, 40));
        const tripReqB = await fetch(`${api.baseUrl}/api/analyze`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestBCookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=RaceTrip429B", contentType: "video" }),
        });
        assert.strictEqual(tripReqB.status, 400);
        assert.strictEqual(youtubeCircuitBreaker.isOpen(), true);

        const slowResA = await slowReqA;
        assert.strictEqual(slowResA.status, 200);
        assert.strictEqual(youtubeCircuitBreaker.isOpen(), true, "Stale in-flight success must not clear open cooldown");
        assert.strictEqual(youtubeCircuitBreaker.failureStreak, 1);

        const callsBeforeC = readStubState().ytdlpCalls;
        const blockedReqC = await fetch(`${api.baseUrl}/api/analyze`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=BlockedAfterRaceC", contentType: "video" }),
        });
        assert.strictEqual(blockedReqC.status, 429);
        assert.strictEqual(readStubState().ytdlpCalls, callsBeforeC, "New request during cooldown must not spawn yt-dlp");

        // 9. Queued-download cooldown regression: job waiting in queue when breaker opens must fail without spawning yt-dlp/gallery-dl
        youtubeCircuitBreaker.reset();
        writeStubState({ ytdlpMode: "success", ytdlpDelayMs: 0, ytdlpCalls: 0, galleryDlCalls: 0, lastArgs: [] });

        const slow1 = await fetch(`${api.baseUrl}/api/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: `${fixture.baseUrl}/slow-file`, forceDirect: true }),
        });
        const slow2 = await fetch(`${api.baseUrl}/api/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: `${fixture.baseUrl}/slow-file`, forceDirect: true }),
        });
        const slow3 = await fetch(`${api.baseUrl}/api/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestBCookie },
            body: JSON.stringify({ url: `${fixture.baseUrl}/slow-file`, forceDirect: true }),
        });
        assert.strictEqual(slow1.status, 202);
        assert.strictEqual(slow2.status, 202);
        assert.strictEqual(slow3.status, 202);
        const slowJob1 = await slow1.json();
        const slowJob2 = await slow2.json();
        const slowJob3 = await slow3.json();

        // Wait briefly so the 3 slow HTTP requests are in-flight and all worker slots are busy
        for (let i = 0; i < 40 && heldResponses.length < 3; i += 1) {
            await new Promise((r) => setTimeout(r, 25));
        }
        assert.strictEqual(heldResponses.length, 3, "All 3 worker slots must be occupied");

        // Queue a YouTube download while breaker is closed
        const queuedYtRes = await fetch(`${api.baseUrl}/api/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestBCookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=QueuedVid99", contentType: "video" }),
        });
        assert.strictEqual(queuedYtRes.status, 202);
        const queuedYtJob = await queuedYtRes.json();
        assert.strictEqual(queuedYtJob.status, "queued");

        // Trip breaker while the YouTube job is still waiting in queue
        youtubeCircuitBreaker.recordFailure({ signals: signals429, stderr: "HTTP Error 429" });
        assert.strictEqual(youtubeCircuitBreaker.isOpen(), true);

        // Release the 3 held downloads so the queued YouTube job drains
        releaseSlowResponses();
        await waitForJobTerminal(api.baseUrl, guestACookie, slowJob1.id);
        await waitForJobTerminal(api.baseUrl, guestACookie, slowJob2.id);
        await waitForJobTerminal(api.baseUrl, guestBCookie, slowJob3.id);
        const queuedDone = await waitForJobTerminal(api.baseUrl, guestBCookie, queuedYtJob.id);

        assert.strictEqual(queuedDone.status, "error");
        assert.match(queuedDone.error, /rate-limiting|wait/i);
        assert.strictEqual(readStubState().ytdlpCalls, 0, "Queued YouTube job during cooldown must not spawn yt-dlp");
        assert.strictEqual(readStubState().galleryDlCalls, 0, "Queued YouTube job during cooldown must not spawn gallery-dl");

        // 10. Missing yt-dlp binary is terminal for YouTube, while non-YouTube fallback still works
        youtubeCircuitBreaker.reset();
        const binariesMod = require("../src/binaries");
        const origResolveYtDlpPath = binariesMod.resolveYtDlpPath;
        const jobManagerPath = require.resolve("../src/jobManager");
        const origJobManagerCache = require.cache[jobManagerPath];
        binariesMod.resolveYtDlpPath = () => null;
        delete require.cache[jobManagerPath];
        const isolatedJobManager = require("../src/jobManager");
        try {
            writeStubState({ ytdlpMode: "success", ytdlpDelayMs: 0, ytdlpCalls: 0, galleryDlCalls: 0, lastArgs: [] });
            const missingYtJob = await isolatedJobManager.startDownload({
                guestId: guestAId,
                url: "https://www.youtube.com/watch?v=NoBinary123",
                contentType: "auto",
            });
            let ytTerminal = null;
            for (let i = 0; i < 60; i += 1) {
                await new Promise((r) => setTimeout(r, 25));
                const j = isolatedJobManager.getJob(missingYtJob.id, guestAId);
                if (j && (j.status === "error" || j.status === "completed")) {
                    ytTerminal = j;
                    break;
                }
            }
            assert.ok(ytTerminal);
            assert.strictEqual(ytTerminal.status, "error");
            assert.match(ytTerminal.error, /yt-dlp.*not available/i);
            assert.strictEqual(readStubState().galleryDlCalls, 0, "Missing yt-dlp on YouTube must not invoke gallery-dl");

            const hitsBeforeNonYt = nonYtHttpHits;
            const nonYtMissingBinJob = await isolatedJobManager.startDownload({
                guestId: guestAId,
                url: `${fixture.baseUrl}/article`,
                contentType: "auto",
            });
            let nonYtTerminal = null;
            for (let i = 0; i < 60; i += 1) {
                await new Promise((r) => setTimeout(r, 25));
                const j = isolatedJobManager.getJob(nonYtMissingBinJob.id, guestAId);
                if (j && (j.status === "error" || j.status === "completed")) {
                    nonYtTerminal = j;
                    break;
                }
            }
            assert.ok(nonYtTerminal);
            assert.strictEqual(readStubState().galleryDlCalls, 1, "Non-YouTube with missing yt-dlp still attempts gallery-dl");
            assert.ok(nonYtHttpHits > hitsBeforeNonYt, "Non-YouTube with missing yt-dlp still falls back to HTTP probe");
        } finally {
            binariesMod.resolveYtDlpPath = origResolveYtDlpPath;
            require.cache[jobManagerPath] = origJobManagerCache;
        }

        // 11. Global IP-keyed /api/analyze rate limit blocks cookieless bursts & ignores spoofed leftmost X-Forwarded-For
        let hitGlobalLimit = false;
        for (let i = 0; i < 18; i += 1) {
            const spoofedRes = await fetch(`${api.baseUrl}/api/analyze`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Forwarded-For": `203.0.113.${10 + i}, 198.51.100.77`,
                },
                body: JSON.stringify({ url: `${fixture.baseUrl}/article`, contentType: "webpage" }),
            });
            if (spoofedRes.status === 429) {
                const limitBody = await spoofedRes.json();
                assert.match(limitBody.error, /too many analysis requests/i);
                hitGlobalLimit = true;
                break;
            }
        }
        assert.strictEqual(hitGlobalLimit, true, "Spoofed leftmost X-Forwarded-For must still hit global /api/analyze IP limit");

        let hitDirectIpLimit = false;
        for (let i = 0; i < 8; i += 1) {
            const directRes = await fetch(`${api.baseUrl}/api/analyze`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ url: `${fixture.baseUrl}/article`, contentType: "webpage" }),
            });
            if (directRes.status === 429) {
                const limitBody = await directRes.json();
                assert.match(limitBody.error, /too many analysis requests/i);
                hitDirectIpLimit = true;
                break;
            }
        }
        assert.strictEqual(hitDirectIpLimit, true, "Cookieless requests from same IP must hit global /api/analyze limit");

        console.log("ALL YOUTUBE RATE-LIMIT PROTECTION, CIRCUIT BREAKER & SINGLEFLIGHT TESTS PASSED");
    } finally {
        youtubeCircuitBreaker.reset();
        if (guestAId) fs.rmSync(storage.getGuestDir(guestAId), { recursive: true, force: true });
        if (guestBId) fs.rmSync(storage.getGuestDir(guestBId), { recursive: true, force: true });
        fs.rmSync(tempBinDir, { recursive: true, force: true });
        fixture.server.close();
        api.server.close();
    }
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});
