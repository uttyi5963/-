// クリスタルナイツの Grok 連携を、プロキシ無しとモック窓口で確認する。
// 実行: node test/grok-client.mjs
// ゲームをローカル配信し、ヘッドレス Chrome で開く。xAI にはつながない。
import { spawn } from "node:child_process";
import { createReadStream, existsSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, extname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rpg = join(root, "rpg");
const chromeBin = process.env.CHROME || "/usr/bin/google-chrome";
const failures = [];
function check(ok, name) {
  console.log(`  ${ok ? "PASS" : "FAIL"}: ${name}`);
  if (!ok) failures.push(name);
}

function listen(server, host = "127.0.0.1") {
  return new Promise((resolve) => {
    server.listen(0, host, () => resolve(server.address().port));
  });
}

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
};
const game = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const p = join(rpg, rel);
  if (!p.startsWith(rpg) || !existsSync(p) || statSync(p).isDirectory()) {
    res.writeHead(404); res.end("no"); return;
  }
  res.writeHead(200, { "Content-Type": types[extname(p)] || "application/octet-stream", "Cache-Control": "no-store" });
  createReadStream(p).pipe(res);
});
const gamePort = await listen(game);
console.log("game http://127.0.0.1:" + gamePort);

const received = [];
const mock = http.createServer((req, res) => {
  const origin = req.headers.origin || "*";
  const cors = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return;
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { body = {}; }
    received.push(body);
    const text = body.kind === "rumor"
      ? "「テストの港に\nあたらしい船が\nついたらしい」"
      : "ほしよみ「テストの\n西へ すすめ\nむらが ある」";
    res.writeHead(200, { "Content-Type": "application/json", ...cors });
    res.end(JSON.stringify({ text }));
  });
});
const mockPort = await listen(mock);
const mockUrl = `http://127.0.0.1:${mockPort}/`;

const profile = "/tmp/ck-chrome-grok-" + process.pid;
const chrome = spawn(chromeBin, [
  "--headless=new",
  "--disable-gpu",
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  "about:blank",
], { stdio: ["ignore", "pipe", "pipe"] });

let debugPort = 0;
const debugBuf = [];
chrome.stderr.on("data", (b) => debugBuf.push(b));
chrome.stdout.on("data", (b) => debugBuf.push(b));
console.log("chrome を起動");
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("chrome did not open a debug port\n" + Buffer.concat(debugBuf).toString())), 15000);
  const scan = (buf) => {
    const m = String(buf).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
    if (m) { debugPort = Number(m[1]); clearTimeout(timer); resolve(); }
  };
  chrome.stderr.on("data", scan);
  chrome.stdout.on("data", scan);
});

const ver = await fetch(`http://127.0.0.1:${debugPort}/json/version`).then((r) => r.json());
const list = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl || ver.webSocketDebuggerUrl);

let seq = 0;
const pending = new Map();
const pageErrors = [];
const wsOpen = new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve);
  ws.addEventListener("error", () => reject(new Error("devtools websocket failed")));
});
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
    else p.resolve(msg.result);
  } else if (msg.method === "Runtime.exceptionThrown") {
    pageErrors.push(msg.params.exceptionDetails.text + " " + (msg.params.exceptionDetails.exception?.description || ""));
  } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    pageErrors.push(msg.params.args.map((a) => a.value || a.description || "").join(" "));
  }
});
await wsOpen;
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("CDP timeout: " + method));
    }, 10000);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text + " " + (result.exceptionDetails.exception?.description || expression));
  }
  return result.result.value;
}

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: `http://127.0.0.1:${gamePort}/index.html` });
  for (let i = 0; i < 50; i++) {
    const ready = await evaluate("typeof Grok !== 'undefined' && typeof TitleScene !== 'undefined'");
    if (ready) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  console.log("== 公開した窓口と、失敗時の静的文 ==");
  const boot = await evaluate(`(() => {
    const top = G.top() && G.top().constructor.name;
    window.__origFetch = window.fetch;
    return {
      top,
      url: (typeof GROK_PROXY_URL === "string") ? GROK_PROXY_URL : null,
      configured: Grok.configured(),
      rumors: DATA.rumors.length,
      version: BUILD_VERSION,
    };
  })()`);
  check(boot.top === "TitleScene", "タイトルが開く (" + boot.top + ")");
  check(boot.url === "https://crystal-knights-grok.uttyi5963.workers.dev", "GROK_PROXY_URL は公開した窓口");
  check(boot.configured === true, "窓口 URL が入っている");
  check(pageErrors.length === 0, "起動時のエラーなし " + pageErrors.join(" | "));

  const fallback = await evaluate(`(async () => {
    G.newGame();
    G.scenes.length = 0;
    let fetched = 0;
    window.fetch = () => { fetched++; return Promise.reject(new Error("offline")); };
    runScript([{ rumor: true }]);
    for (let i = 0; i < 40 && !(G.top() instanceof MessageScene); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const top = G.top();
    const text = top && top.pages ? top.pages[0] : "";
    return { fetched, known: DATA.rumors.includes(text), scene: top && top.constructor.name };
  })()`);
  check(fallback.fetched > 0, "うわさは窓口を呼ぶ");
  check(fallback.known, "失敗すると静的なうわさ");

  const hintFb = await evaluate(`(async () => {
    G.newGame();
    window.fetch = () => Promise.reject(new Error("offline"));
    const expect = new QuestScene().objective();
    const cfg = new ConfigScene();
    const names = cfg.rows().map((r) => r[0]);
    cfg.toggle(names.length - 1);
    for (let i = 0; i < 40 && !(G.top() instanceof MessageScene); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const top = G.top();
    window.fetch = window.__origFetch;
    return {
      names,
      text: top && top.pages ? top.pages[0] : "",
      expect,
      scene: top && top.constructor.name,
    };
  })()`);
  check(hintFb.names[hintFb.names.length - 1] === "ほしのささやき", "設定の最後がほしのささやき");
  check(hintFb.scene === "MessageScene", "失敗したヒントはメッセージ");
  check(hintFb.text === hintFb.expect, "つぎのもくてきと同じ文");

  console.log("\n== モック窓口 ==");
  const asked = await evaluate(`(async () => {
    G.newGame();
    G.state.map = "castle";
    G.setFlag("intro", 1);
    Grok.url = ${JSON.stringify(mockUrl)};
    Grok.timeoutMs = 5000;
    const text = await Grok.ask("hint");
    return { text, chapter: G.currentChapter(), configured: Grok.configured() };
  })()`);
  check(asked.configured === true, "URLを入れると有効");
  check(asked.text === "ほしよみ「テストの\n西へ すすめ\nむらが ある」", "モックのヒントを採用");
  check(received.length === 1 && received[0].kind === "hint", "窓口へ kind=hint");
  check(received[0] && received[0].chapter === asked.chapter, "章を送っている (" + (received[0] && received[0].chapter) + ")");
  check(received[0] && received[0].location === "ヴェルダ城", "場所を送っている");
  check(received[0] && typeof received[0].objective === "string" && received[0].objective.length > 0, "目的を送っている");
  check(!!(received[0] && Array.isArray(received[0].flags) && received[0].flags.includes("intro")), "進み具合の印を送っている");

  const rumor = await evaluate(`(async () => {
    G.newGame();
    G.scenes.length = 0;
    Grok.url = ${JSON.stringify(mockUrl)};
    let done = false;
    Grok.speak("rumor", "フォールバックのうわさ", () => { done = true; });
    for (let i = 0; i < 40 && !(G.top() instanceof MessageScene); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const top = G.top();
    const text = top && top.pages ? top.pages[0] : "";
    if (top instanceof MessageScene) { top.page = top.pages.length; G.pop(); if (top.onDone) top.onDone(); }
    return { text, done, scene: top && top.constructor.name };
  })()`);
  check(rumor.text === "「テストの港に\nあたらしい船が\nついたらしい」", "モグのうわさ経路がモック文");
  check(rumor.done === true, "メッセージを閉じると脚本が続く");
  check(received.filter((b) => b.kind === "rumor").length === 1, "うわさを1回だけ依頼");

  const slow = await evaluate(`(async () => {
    Grok.url = "http://127.0.0.1:9/nope";
    Grok.timeoutMs = 400;
    const orig = window.fetch;
    window.fetch = (url, opts) => new Promise((resolve, reject) => {
      const t = setTimeout(() => resolve(new Response(JSON.stringify({ text: "「おそい」" }), { status: 200 })), 5000);
      if (opts && opts.signal) opts.signal.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("aborted", "AbortError")); });
    });
    const t0 = performance.now();
    const text = await Grok.ask("rumor");
    const ms = performance.now() - t0;
    window.fetch = orig;
    Grok.url = "";
    Grok.timeoutMs = 5000;
    return { text, ms };
  })()`);
  check(slow.text === null, "時間切れは null");
  check(slow.ms < 2000, "約5秒の上限で戻る (" + Math.round(slow.ms) + "ms)");

  const failed = await evaluate(`(async () => {
    Grok.url = ${JSON.stringify(mockUrl)};
    const orig = window.fetch;
    window.fetch = async () => new Response("no", { status: 500 });
    const text = await Grok.ask("hint");
    window.fetch = orig;
    Grok.url = "";
    return text;
  })()`);
  check(failed === null, "失敗時は null で、静的文に任せられる");

  const shaped = await evaluate(`Grok.shape(${JSON.stringify("あ".repeat(80) + "\n追加の説明")})`);
  check(typeof shaped === "string" && shaped.split("\n").length === 3 && shaped.split("\n").every((l) => l.length <= 22), "長い返答は3行に切る");

  await evaluate(`(() => {
    G.newGame();
    G.replace(new FieldScene());
    const c = new ConfigScene();
    c.sel = c.rows().length - 1;
    G.push(c);
  })()`);
  await new Promise((r) => setTimeout(r, 250));
  const configPng = await evaluate(`document.getElementById("screen").toDataURL("image/png")`);
  writeFileSync("/tmp/ck-grok-config.png", Buffer.from(configPng.split(",")[1], "base64"));

  await evaluate(`(() => {
    Grok.url = "http://127.0.0.1:9/hold";
    Grok.timeoutMs = 8000;
    window.fetch = (url, opts) => new Promise((resolve, reject) => {
      if (opts && opts.signal) opts.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
    G.push(new GrokWaitScene("hint", "フォールバック", null));
  })()`);
  await new Promise((r) => setTimeout(r, 200));
  const loadPng = await evaluate(`document.getElementById("screen").toDataURL("image/png")`);
  writeFileSync("/tmp/ck-grok-loading.png", Buffer.from(loadPng.split(",")[1], "base64"));
  const loading = await evaluate(`(() => {
    const lines = [];
    const orig = Gfx.text.bind(Gfx);
    Gfx.text = (s, ...rest) => { lines.push(s); return orig(s, ...rest); };
    G.top().draw();
    Gfx.text = orig;
    const scene = G.top();
    scene.finish("フォールバック");
    const msg = G.top();
    return { lines, msg: msg && msg.pages ? msg.pages[0] : "" };
  })()`);
  check(loading.lines.some((l) => l.includes("ほしよみ")), "待ちのあいだ星読みの表示");
  check(loading.msg === "フォールバック", "A/B相当で静的文に戻る");

  await evaluate(`(async () => {
    G.newGame();
    Grok.url = "";
    Grok.timeoutMs = 5000;
    window.fetch = () => Promise.reject(new Error("offline"));
    G.state.map = "portinn";
    G.state.x = 2;
    G.state.y = 6;
    G.state.dir = "u";
    G.replace(new FieldScene());
    const f = G.top();
    f.interact();
    const intro = G.top();
    const introText = intro && intro.pages ? intro.pages[0] : "";
    if (intro && intro.onDone) { const done = intro.onDone; G.pop(); done(); }
    for (let i = 0; i < 40 && !(G.top() instanceof MessageScene); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const rumorMsg = G.top();
    window.fetch = window.__origFetch;
    return {
      intro: introText.includes("うわさずきのモグ"),
      rumor: rumorMsg && rumorMsg.pages ? DATA.rumors.includes(rumorMsg.pages[0]) : false,
    };
  })()`).then((npc) => {
    check(npc.intro, "モグのあいさつは元のまま");
    check(npc.rumor, "モグの次の文は静的なうわさ");
  });
} finally {
  try { ws.close(); } catch { /* noop */ }
  try { chrome.kill("SIGKILL"); } catch { /* noop */ }
  game.close();
  mock.close();
}

if (failures.length) {
  console.error("\n失敗: " + failures.join(", "));
  process.exit(1);
}
console.log("\nすべて成功");
