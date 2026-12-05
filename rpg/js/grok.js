// ============================================================
// クリスタルナイツ - Grok (xAI) のヒントと酒場のうわさ
// プロキシ URL が空、失敗、約5秒で返事がないときは
// いつもの静的なせりふを出す。ゲームは止めない。
// ============================================================

const GROK_LINE = 22;
const GROK_LINES = 3;

function grokTakeLine(s, max) {
  if (s.length <= max) return [s, ""];
  const space = s.lastIndexOf(" ", max);
  const ideo = s.lastIndexOf("　", max);
  let cut = Math.max(space, ideo);
  if (cut < Math.floor(max * 0.45)) cut = max;
  return [s.slice(0, cut).trim(), s.slice(cut).trim()];
}

const Grok = {
  // テストから差し替える。空なら GROK_PROXY_URL を使う。
  url: "",
  timeoutMs: 5000,

  proxyUrl() {
    const over = (this.url || "").trim();
    const raw = over || (typeof GROK_PROXY_URL === "string" ? GROK_PROXY_URL : "");
    return String(raw || "").trim().replace(/\/+$/, "");
  },

  configured() { return this.proxyUrl().length > 0; },

  // クエスト帳の「つぎのもくてき」。プロキシが無いときのヒント文。
  objectiveText() {
    try { return new QuestScene().objective(); }
    catch (e) { return "クエストちょうを みてみよう"; }
  },

  context() {
    const out = { chapter: "", location: "", objective: "", flags: [] };
    try {
      out.chapter = String(G.currentChapter() || "").slice(0, 40);
      const map = DATA.maps && G.state && DATA.maps[G.state.map];
      out.location = map && map.name ? String(map.name).slice(0, 40) : "";
      out.objective = String(this.objectiveText() || "").replace(/\s+/g, " ").trim().slice(0, 80);
      const story = [
        "intro", "caveBoss", "crystal", "paladin", "clear",
        "ch2", "magmaBoss", "earthCrystal", "airship", "windCrystal",
        "submarine", "waterCrystal", "allCrystals",
        "mirrorBoss", "glacierBoss", "tombBoss",
        "nightBoss", "towerOpen", "trueClear",
      ];
      out.flags = story.filter((k) => G.flag(k)).slice(0, 12);
    } catch (e) { /* 状況が取れなくても、うわさ側は静的文へ戻る */ }
    return out;
  },

  // モデルの文をメッセージ窓の3行に収める。日本語が無ければ使わない。
  shape(raw) {
    if (typeof raw !== "string") return "";
    let s = raw.replace(/```[\s\S]*?```/g, "").replace(/\r/g, "").trim();
    if (!s) return "";
    const lines = [];
    for (let piece of s.split("\n")) {
      piece = piece.trim();
      if (!piece) continue;
      while (piece) {
        const [head, rest] = grokTakeLine(piece, GROK_LINE);
        if (!head) break;
        lines.push(head);
        piece = rest;
        if (lines.length >= GROK_LINES) break;
      }
      if (lines.length >= GROK_LINES) break;
    }
    const text = lines.join("\n");
    if (!/[ぁ-んァ-ン一-龯]/.test(text)) return "";
    return text;
  },

  ask(kind, signal) {
    const url = this.proxyUrl();
    if (!url) return Promise.resolve(null);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener("abort", onAbort);
    }
    const body = JSON.stringify(Object.assign({ kind }, this.context()));
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: ctrl.signal,
      cache: "no-store",
      credentials: "omit",
    }).then((res) => {
      if (!res.ok) return null;
      return res.json();
    }).then((data) => {
      const text = this.shape(data && data.text);
      return text || null;
    }).catch(() => null).finally(() => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    });
  },

  // プロキシが無ければ、待たずに fallback を出す。
  speak(kind, fallback, onDone) {
    if (!this.configured()) {
      G.push(new MessageScene(fallback, onDone || null));
      return;
    }
    G.push(new GrokWaitScene(kind, fallback, onDone || null));
  },
};

// 返事を待っているあいだの、短い表示。A/B でいつものせりふへ戻せる。
class GrokWaitScene {
  constructor(kind, fallback, onDone) {
    this.kind = kind;
    this.fallback = fallback;
    this.onDone = onDone || null;
    this.t = 0;
    this.arm = 0.4;
    this.done = false;
    this.opaque = false;
    this.abort = new AbortController();
    const self = this;
    Grok.ask(kind, this.abort.signal).then((text) => {
      self.finish(text || self.fallback);
    });
  }

  finish(text) {
    if (this.done) return;
    this.done = true;
    try { this.abort.abort(); } catch (e) { /* すでに終わっている */ }
    if (!G.top || G.top() !== this) return;
    G.pop();
    G.push(new MessageScene(text, this.onDone));
  }

  update(dt) {
    this.t += dt;
    if (this.t < this.arm) return;
    if (Input.tap("a") || Input.tap("b")) this.finish(this.fallback);
  }

  draw() {
    Gfx.window(4, 218, 312, 66);
    const dots = "・".repeat((Math.floor(this.t * 3) % 3) + 1);
    if (this.kind === "rumor") {
      Gfx.text("モグ「ちょっと まってな" + dots, 14, 236);
      Gfx.text("うわさ話を おもいだしてる", 14, 256);
    } else {
      Gfx.text("ほしよみ「ほしを よんでおる" + dots, 14, 236);
      Gfx.text("いまの みちを みておる", 14, 256);
    }
  }
}
