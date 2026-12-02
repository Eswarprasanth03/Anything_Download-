const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.NODE_ENV = "test";
process.env.ALLOW_TEST_LOCALHOST = "1";
process.env.PUBLIC_HOSTED_MODE = "true";
process.env.SESSION_SECRET = "test-secret-for-youtube-module-suite";
process.env.GLOBAL_ANALYZE_RATE_LIMIT = "40";

const tempBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-yt-mod-"));
const stateFile = path.join(tempBinDir, "stub-state.json");
const fakeYtDlpPath = path.join(tempBinDir, "yt-dlp");
const fakeGalleryDlPath = path.join(tempBinDir, "gallery-dl");

function writeStubState(state) {
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}

writeStubState({ mode: "standard", delayMs: 0, calls: 0 });

const ytDlpStub = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const statePath = ${JSON.stringify(stateFile)};
const args = process.argv.slice(2);

if (args.includes("--version")) {
    process.stdout.write("2026.11.23\\n");
    process.exit(0);
}
if (args.includes("invalid://probe")) {
    process.stderr.write("[debug] Optional libraries: curl_cffi-0.17.0, yt_dlp_ejs-0.8.0\\n");
    process.stderr.write("[debug] JS runtimes: node-22.11.0\\n");
    process.stderr.write("ERROR: Unsupported url scheme\\n");
    process.exit(1);
}

const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
state.calls = (state.calls || 0) + 1;
fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

const targetUrl = args[args.length - 1] || "";

const timer = setTimeout(() => {
    if (targetUrl.includes("PrivateVid1")) {
        if (args.includes("--dump-single-json")) {
            process.stdout.write(JSON.stringify({
                id: "PrivateVid1",
                title: "Private Video",
                availability: "private",
                formats: []
            }));
            process.exit(0);
        }
        process.stderr.write("ERROR: [youtube] PrivateVid1: Private video. Sign in if you've been granted access to this video\\n");
        process.exit(1);
    }

    if (targetUrl.includes("UnavailVid2")) {
        process.stderr.write("ERROR: [youtube] UnavailVid2: Video unavailable\\n");
        process.exit(1);
    }

    if (targetUrl.includes("BadMetaVid3")) {
        if (args.includes("--dump-single-json")) {
            process.stdout.write("{not-valid-json");
            process.exit(0);
        }
        process.stderr.write("ERROR: Metadata parse error\\n");
        process.exit(1);
    }

    if (targetUrl.includes("DrmVid4")) {
        process.stdout.write(JSON.stringify({
            id: "DrmVid4",
            title: "DRM Protected Video",
            formats: [
                { format_id: "137", ext: "mp4", vcodec: "avc1", acodec: "none", height: 1080, has_drm: true }
            ]
        }));
        process.exit(0);
    }

    if (args.includes("--dump-single-json")) {
        const isShort = targetUrl.includes("/shorts/");
        const vid = isShort ? "ShortVid999" : "jNQXAC9IVRw";
        // Low-res 240p/144p source to verify no 720p/1080p/4K options are fabricated
        process.stdout.write(JSON.stringify({
            id: vid,
            title: isShort ? "Sample Short" : "Me at the zoo",
            thumbnail: "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg",
            channel: "jawed",
            channel_url: "https://www.youtube.com/@jawed",
            duration: 19,
            upload_date: "20050423",
            view_count: 1000000,
            formats: [
                { format_id: "18", ext: "mp4", vcodec: "avc1", acodec: "mp4a.40.2", width: 320, height: 240, fps: 30, tbr: 300, filesize: 742420 },
                { format_id: "160", ext: "mp4", vcodec: "avc1", acodec: "none", width: 256, height: 144, fps: 15, tbr: 110, filesize: 400000 },
                { format_id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2", abr: 128, filesize: 309196 },
                { format_id: "251", ext: "webm", vcodec: "none", acodec: "opus", abr: 160, filesize: 350000 },
                { format_id: "sb0", ext: "mhtml", vcodec: "none", acodec: "none" }
            ]
        }));
        process.exit(0);
    }

    const outIdx = args.indexOf("-o");
    const outTpl = outIdx !== -1 ? args[outIdx + 1] : "";
    const outDir = path.dirname(outTpl);
    const vid = targetUrl.includes("/shorts/") ? "ShortVid999" : "jNQXAC9IVRw";
    const ext = args.includes("mp3") ? "mp3" : "mp4";
    const resolvedOut = path.join(outDir, "stub_" + vid + "." + ext);
    fs.writeFileSync(resolvedOut, Buffer.from("YOUTUBE_MEDIA_BYTES"));
    process.stdout.write("FINALPATH|" + resolvedOut + "\\n");
    process.exit(0);
}, state.delayMs || 0);

process.on("SIGTERM", () => {
    clearTimeout(timer);
    process.exit(143);
});
`;

fs.writeFileSync(fakeYtDlpPath, ytDlpStub, { mode: 0o755 });
fs.writeFileSync(fakeGalleryDlPath, "#!/usr/bin/env node\nprocess.exit(1);\n", { mode: 0o755 });

process.env.YTDLP_PATH = fakeYtDlpPath;
process.env.GALLERY_DL_PATH = fakeGalleryDlPath;

const app = require("../server");
const config = require("../src/config");
const jobManager = require("../src/jobManager");
const storage = require("../src/storage");
const { verifySignedGuestToken } = require("../src/guestSession");
const { youtubeCircuitBreaker } = require("../src/youtubeProtection");
const {
    validateYouTubeInputSync,
    buildGenuineYouTubeFormats,
} = require("../src/youtubeModule");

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
    for (let i = 0; i < 120; i += 1) {
        await new Promise((r) => setTimeout(r, 40));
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
    // 1. Unit checks for YouTube URL validation & Shorts normalization
    const watch = validateYouTubeInputSync("https://www.youtube.com/watch?v=jNQXAC9IVRw&t=5");
    assert.strictEqual(watch.videoId, "jNQXAC9IVRw");
    assert.strictEqual(watch.isShort, false);
    assert.strictEqual(watch.canonicalUrl, "https://www.youtube.com/watch?v=jNQXAC9IVRw");

    const shortUrl = validateYouTubeInputSync("https://youtube.com/shorts/ShortVid999?feature=share");
    assert.strictEqual(shortUrl.videoId, "ShortVid999");
    assert.strictEqual(shortUrl.isShort, true);
    assert.strictEqual(shortUrl.canonicalUrl, "https://www.youtube.com/shorts/ShortVid999");

    for (const bad of [
        "",
        "not a url",
        "file:///etc/passwd",
        "https://vimeo.com/123456",
        "https://www.youtube.com/@jawed",
        "https://www.youtube.com/results?search_query=music",
    ]) {
        assert.throws(() => validateYouTubeInputSync(bad), `Expected ${bad} to be rejected`);
    }

    // Never fabricate higher resolutions
    const lowResFormats = buildGenuineYouTubeFormats(
        {
            formats: [
                { format_id: "18", ext: "mp4", vcodec: "avc1", acodec: "mp4a.40.2", width: 320, height: 240, filesize: 700000 },
                { format_id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2", abr: 128, filesize: 300000 },
            ],
        },
        { hasFfmpeg: true }
    );
    assert.deepStrictEqual(lowResFormats.video.map((v) => v.height), [240]);
    assert.ok(lowResFormats.audio.some((a) => a.container === "mp3"));
    assert.ok(lowResFormats.audio.some((a) => a.container === "m4a"));

    const api = await startServer(app);
    let guestACookie = null;
    let guestBCookie = null;
    let guestAId = null;
    let guestBId = null;

    try {
        const resA = await fetch(`${api.baseUrl}/api/health`);
        guestACookie = extractCookiePair(resA);
        guestAId = verifySignedGuestToken(decodeURIComponent(guestACookie.split("=")[1])).guestId;

        const resB = await fetch(`${api.baseUrl}/api/health`);
        guestBCookie = extractCookiePair(resB);
        guestBId = verifySignedGuestToken(decodeURIComponent(guestBCookie.split("=")[1])).guestId;

        // 2. Valid YouTube inspect (metadata, channel, thumbnail, duration, genuine formats, compliance guidance)
        youtubeCircuitBreaker.reset();
        const inspectRes = await fetch(`${api.baseUrl}/api/youtube/inspect`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=jNQXAC9IVRw" }),
        });
        assert.strictEqual(inspectRes.status, 200);
        const inspectData = await inspectRes.json();
        assert.strictEqual(inspectData.kind, "youtube");
        assert.strictEqual(inspectData.videoId, "jNQXAC9IVRw");
        assert.strictEqual(inspectData.isShort, false);
        assert.strictEqual(inspectData.title, "Me at the zoo");
        assert.strictEqual(inspectData.channel, "jawed");
        assert.strictEqual(inspectData.duration, 19);
        assert.ok(inspectData.thumbnail.includes("jNQXAC9IVRw"));
        assert.deepStrictEqual(inspectData.formats.video.map((v) => v.height), [240, 144]);
        assert.ok(inspectData.compliance.officialOwnVideoExport.some((g) => g.name === "YouTube Studio"));
        assert.ok(inspectData.compliance.officialOwnVideoExport.some((g) => g.name === "Google Takeout"));
        assert.match(inspectData.compliance.apiLimitation, /metadata only/i);

        // 3. Shorts URL inspect
        const shortsRes = await fetch(`${api.baseUrl}/api/youtube/inspect`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/shorts/ShortVid999" }),
        });
        assert.strictEqual(shortsRes.status, 200);
        const shortsData = await shortsRes.json();
        assert.strictEqual(shortsData.isShort, true);
        assert.strictEqual(shortsData.videoId, "ShortVid999");

        // 4. Invalid / non-YouTube URLs rejected cleanly
        const invalidRes = await fetch(`${api.baseUrl}/api/youtube/inspect`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://vimeo.com/12345" }),
        });
        assert.strictEqual(invalidRes.status, 400);

        // 5. Private, unavailable, DRM, and metadata failure handling
        const privRes = await fetch(`${api.baseUrl}/api/youtube/inspect`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=PrivateVid1" }),
        });
        assert.strictEqual(privRes.status, 403);
        assert.match((await privRes.json()).error, /YouTube Studio|Google Takeout/i);

        const unavailRes = await fetch(`${api.baseUrl}/api/youtube/inspect`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=UnavailVid2" }),
        });
        assert.strictEqual(unavailRes.status, 400);
        assert.match((await unavailRes.json()).error, /unavailable/i);

        const drmRes = await fetch(`${api.baseUrl}/api/youtube/inspect`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=DrmVid4" }),
        });
        assert.strictEqual(drmRes.status, 403);
        assert.match((await drmRes.json()).error, /DRM/i);

        const badMetaRes = await fetch(`${api.baseUrl}/api/youtube/inspect`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({ url: "https://www.youtube.com/watch?v=BadMetaVid3" }),
        });
        assert.strictEqual(badMetaRes.status, 400);
        assert.match((await badMetaRes.json()).error, /parse media metadata/i);

        // 6. Unauthorized cookie / invalid selector attempts rejected
        const cookieAttemptRes = await fetch(`${api.baseUrl}/api/youtube/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({
                url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
                cookiesTxt: "# Netscape HTTP Cookie File\n",
            }),
        });
        assert.strictEqual(cookieAttemptRes.status, 400);

        const badSelectorRes = await fetch(`${api.baseUrl}/api/youtube/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({
                url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
                formatSelector: "18;rm -rf /",
                kind: "video",
                container: "mp4",
            }),
        });
        assert.strictEqual(badSelectorRes.status, 400);

        // 7. Concurrent jobs & cross-user isolation
        writeStubState({ mode: "standard", delayMs: 60, calls: 0 });
        const [dlA, dlB] = await Promise.all([
            fetch(`${api.baseUrl}/api/youtube/downloads`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: guestACookie },
                body: JSON.stringify({
                    url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
                    formatSelector: "18",
                    kind: "video",
                    container: "mp4",
                }),
            }),
            fetch(`${api.baseUrl}/api/youtube/downloads`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: guestBCookie },
                body: JSON.stringify({
                    url: "https://www.youtube.com/shorts/ShortVid999",
                    formatSelector: "bestaudio/best",
                    kind: "audio",
                    container: "mp3",
                    extractMp3: true,
                }),
            }),
        ]);
        assert.strictEqual(dlA.status, 202);
        assert.strictEqual(dlB.status, 202);
        const jobA = await dlA.json();
        const jobB = await dlB.json();

        const [doneA, doneB] = await Promise.all([
            waitForJobTerminal(api.baseUrl, guestACookie, jobA.id),
            waitForJobTerminal(api.baseUrl, guestBCookie, jobB.id),
        ]);
        assert.strictEqual(doneA.status, "completed");
        assert.strictEqual(doneB.status, "completed");

        // Cross-user isolation on jobs & files
        const fetchFileAByB = await fetch(`${api.baseUrl}/api/files/${encodeURIComponent(doneA.filename)}`, {
            headers: { Cookie: guestBCookie },
        });
        assert.strictEqual(fetchFileAByB.status, 404);
        const listJobsB = await (await fetch(`${api.baseUrl}/api/downloads`, { headers: { Cookie: guestBCookie } })).json();
        assert.ok(!listJobsB.jobs.some((j) => j.id === jobA.id));

        // 8. Job cancellation & staging cleanup
        writeStubState({ mode: "standard", delayMs: 600, calls: 0 });
        const slowDlRes = await fetch(`${api.baseUrl}/api/youtube/downloads`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: guestACookie },
            body: JSON.stringify({
                url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
                formatSelector: "18",
                kind: "video",
                container: "mp4",
            }),
        });
        assert.strictEqual(slowDlRes.status, 202);
        const slowJob = await slowDlRes.json();
        await new Promise((r) => setTimeout(r, 80));

        // Guest B cannot cancel Guest A's job
        const cancelByB = await fetch(`${api.baseUrl}/api/downloads/${slowJob.id}/cancel`, {
            method: "POST",
            headers: { Cookie: guestBCookie },
        });
        assert.strictEqual(cancelByB.status, 404);

        const cancelByA = await fetch(`${api.baseUrl}/api/downloads/${slowJob.id}/cancel`, {
            method: "POST",
            headers: { Cookie: guestACookie },
        });
        assert.strictEqual(cancelByA.status, 200);
        const cancelledDone = await waitForJobTerminal(api.baseUrl, guestACookie, slowJob.id);
        assert.strictEqual(cancelledDone.status, "cancelled");
        await new Promise((r) => setTimeout(r, 100));
        assert.strictEqual(
            fs.existsSync(path.join(storage.getGuestDir(guestAId), `.staging_${slowJob.id}`)),
            false,
            "Cancelled job staging directory must be cleaned up"
        );

        // 9. File cleanup removes expired files
        const cleanupRes = jobManager.runCleanupCycle(Date.now() + 2 * config.FILE_TTL_MS);
        assert.ok(cleanupRes.removedFiles >= 2);
        assert.strictEqual(storage.listGuestFiles(guestAId).length, 0);
        assert.strictEqual(storage.listGuestFiles(guestBId).length, 0);

        console.log("ALL DEDICATED YOUTUBE MODULE TESTS PASSED");
    } finally {
        youtubeCircuitBreaker.reset();
        if (guestAId) fs.rmSync(storage.getGuestDir(guestAId), { recursive: true, force: true });
        if (guestBId) fs.rmSync(storage.getGuestDir(guestBId), { recursive: true, force: true });
        fs.rmSync(tempBinDir, { recursive: true, force: true });
        api.server.close();
    }
}

run().catch((err) => {
    console.error(err);
    process.exit(1);
});
