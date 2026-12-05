# クリスタルナイツの Grok 窓口

ゲーム本体（`rpg/`）から Grok（xAI）を呼ぶための、小さな Cloudflare Worker です。APIキーはここにだけ置き、公開されるゲームのファイルには書きません。

ゲーム側の説明（日本語と英語）は [`../rpg/README.md`](../rpg/README.md) の「Grokでヒントとうわさ」にもあります。

## これは何をするもの？

ソレイユの宿のモグのうわさと、設定画面の「ほしのささやき」が、いまの章に合った短い文を Grok に頼みます。窓口の URL をゲームに入れていないとき、呼び出しが失敗したとき、約5秒で返事がないときは、ゲームは今まで通りの文章を出します。

## 出す手順

黒い画面（ターミナル）に、下の文を順に貼ります。

1. [Cloudflare](https://dash.cloudflare.com/sign-up) の無料アカウントを作ります。
2. [xAI のコンソール](https://console.x.ai/) で APIキーを作り、メモします。`xai-` で始まる文字列です。ゲームのファイルには貼りません。
3. [Node.js](https://nodejs.org/) の LTS が入っていなければ、入れます。
4. このフォルダで、次を実行します。

```bash
cd grok-proxy
npx wrangler login
npx wrangler secret put XAI_API_KEY
```

`secret put` のあと、メモしたキーを貼って Enter です。画面に残っても、リポジトリには保存されません。

5. 公開します。

```bash
npx wrangler deploy
```

最後に `https://crystal-knights-grok.….workers.dev` のような URL が出ます。

6. ブラウザでその URL を開きます。`{"ok":true,"model":"grok-4.7","configured":true}` のように出れば成功です。`configured` が `false` のときは、手順4のキー登録をもう一度行ってください。

## ゲームに URL を入れる

`rpg/js/grok-config.js` の、この1行だけを書き換えます。

```javascript
const GROK_PROXY_URL = "https://ここにコピーしたURL";
```

空の `""` に戻すと、Grok は呼ばれず、いつもの文章だけになります。書き換えたファイルを、サイトの出し方に反映してください。このリポジトリでは `rpg` フォルダが GitHub Pages に出ます。

## モデルを変える

`wrangler.toml` の `XAI_MODEL` がモデル名です。初期値は、xAI のチャット用モデル `grok-4.7` です。変えたあとは、もう一度 `npx wrangler deploy` します。

`MAX_TOKENS` は返答の長さの上限です（コード側で最大 512 に切り詰めます）。ゲームに出す文字は、さらに3行・各22文字まで切ります。

`REASONING_EFFORT` は `low` のままにしてください。`high` だと考える時間が長く、ゲームは約5秒で待つのをやめて、いつもの文章に戻ります。この項目を送らないようにするときは `omit` にします。

ヒントがいつもいつもの文章になるときは、Worker の URL が `grok-config.js` に入っているか、キー登録が済んでいるか、`configured` が `true` かを見てください。

## 使いすぎを防ぐ

同じ接続元から1分間に12回、窓口全体でも1分間に90回を超えると、Grok は呼ばず `busy` を返します。ゲームはそれを失敗とみて、いつもの文章を出します。ブラウザからの呼び出しは、ゲームの公開サイト（`https://uttyi5963.github.io`）と、自分のパソコン（`localhost`）と、iPhone アプリの `capacitor://localhost` だけを受け付けます。

## 自分のパソコンだけで試す

このフォルダに `.dev.vars` を作り、次の1行を書きます（このファイルは公開しないでください）。

```
XAI_API_KEY=あなたのキー
```

それから `npx wrangler dev` を実行し、出た `http://localhost:8787` を `GROK_PROXY_URL` に入れます。

動作確認は、このフォルダで `npm test`（中身は `node --test test/proxy.test.js`）です。xAI にはつなぎません。
