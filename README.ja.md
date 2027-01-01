# <img src="build/icon.png" width="36" align="top" alt=""> CoopLand

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Español](README.es.md) · **日本語** · [한국어](README.ko.md)

CoopLand は、いつもの AI コーディングアシスタントを一つのウィンドウにまとめるデスクトップアプリです。Claude Code にページを作ってもらい、Codex にチェックを頼めます。チャット間で返事をコピーする手間はかかりません。

**1.5.0 をダウンロード** · [Windows x64](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-win-x64.zip) · macOS プレビュー版：[Apple シリコン](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-arm64.zip) / [Intel](https://github.com/johnSaunders99/CoopLand/releases/download/v1.5.0/CoopLand-1.5.0-mac-x64.zip)

![Claude Code の部屋と、海辺の散歩コースを紹介するページについてのチャット](docs/images/island-chat.ja.png)

## チャットからファイルの完成まで

**案を選ぶ。** 海辺の散歩ガイド、地図と道順のどちらを先に見せる？ 「円卓会議」では、2～3 種類のモデルがそれぞれ案を出し、匿名で互いの案を評価します。最後に選ぶのはあなたです。

**作業を分ける。** チャットで「タスクに変換」を選びます。一方はカフェから灯台までの道順をページにまとめ、もう一方はスマホでスロープの場所がすぐに分かるかを確認します。

**ファイルを見つける。** 完成したら「成果」をクリック。完成品に指定した `seaside-walk.html` がフォルダー内で選択されます。

## 島に戻ってひと休み

アシスタントにはそれぞれ自分の島があります。質問や承認待ちの操作があると、桟橋のポストが光ります。

「暮らしの大島」の公園にベンチを置くと、仕事帰りの二人が並んで本を読む姿を見られるかもしれません。住民は 20 人、選べる衣装は 58 種類。

<p align="center"><img src="docs/images/pixel-islands.ja.png" width="680" alt="桟橋を囲む Codex、Claude Code、DeepSeek、Gemini のドット絵の島々"></p>

## はじめ方

1. コマンドラインツール（CLI）は **1 つ**あれば始められます。Claude Code、Codex、Antigravity、DeepSeek Harness などをインストールしてログインしてください。料金と利用上限はご契約のプランによります。
2. ZIP をすべて展開し、Windows 10 / 11 x64 では `CoopLand.exe`、macOS 12 以降では `CoopLand.app` を開きます。
3. 最初の画面でアシスタントを選びます。島を開いてプロジェクトフォルダーを選べば、チャットを始められます。

**旧版から更新する場合は、** CoopLand を終了し、データフォルダー全体をバックアップしてから新版を開いてください。

<details>
<summary>ダウンロードの確認、Mac 版の選び方、アシスタントの追加</summary>

展開前に ZIP の SHA-256 を[リリースノート](https://github.com/johnSaunders99/CoopLand/releases/tag/v1.5.0)の値と照合してください。一致しない場合は実行しないでください。Mac では「この Mac について」でチップを確認し、M シリーズなら Apple シリコン版、Intel プロセッサなら Intel 版を選びます。

Windows 版は未署名のため、初回起動時に SmartScreen が警告する場合があります。Mac プレビュー版はアドホック署名のみで、Apple Developer ID による署名や公証はありません。macOS が初回起動をブロックする場合があります。Mac でのテストはこれまで GitHub のビルド環境でのみ実施しています。

初回のスキャンでは CLI のバージョンを調べます。インストールやログインの確認は行いません。見つからない場合は「島の設定」で実行ファイルのフルパスを指定してください。Mac ではログインシェルの `PATH` も参照します。

「島を追加」では Gemini CLI、Qwen Code、Qoder CLI、OpenCode、Kiro CLI、Kimi Code、Grok Build も選べます。表示言語は設定から 8 言語に切り替えられます。

[最新版](https://github.com/johnSaunders99/CoopLand/releases/latest)への更新は手動です。「島の設定 → データと保存場所」で保存先を確認できます。既定の場所は Windows では `%APPDATA%\CoopLand`、macOS では `~/Library/Application Support/CoopLand` です。旧版を残し、新版は別のフォルダーに展開してください。

</details>

<details>
<summary>共有される情報、料金、ファイルの操作権限</summary>

CoopLand は会話と設定をこの端末に保存します。テレメトリは送信せず、CLI の認証情報を読み取ったり保存したりしません。Claude Code 経由で DeepSeek、GLM、Kimi を使うには、島ごとの設定ファイルにご自身の API キーを入力します。CoopLand はこのファイルを読みません。

島同士の連携サービスは `127.0.0.1` でのみ待ち受け、CoopLand の会話からの要求だけに応答します。各 CLI は依頼内容やプロジェクトの情報をサービス提供元に送信する場合があります。

円卓会議では、すべての参加者に質問と背景が伝わり、評価のために提案を共有します。参加者ごとに利用枠を消費し、グループチャットでもトークンを使います。住民の日記は端末内に残り、モデルには送られません。

使用量の記録では、CLI が報告した料金だけを合計します。残量を取得できなくても、利用枠を使い切ったとは限りません。

アシスタントはファイルの変更やコマンドの実行ができるため、作業を任せる前に権限を確認してください。Turbo はその会話の許可要求を自動承認します。AI Pro で Antigravity を使う場合は契約プランの利用条件を確認してください。

「成果」はファイルの場所を示すだけで、実行はしません。Git をインストールすると、チェックポイントで変更を比較し、復元内容をプレビューできます。プロジェクトの履歴にはコミットを追加しません。

</details>

<details>
<summary>ソースからのビルドとテスト</summary>

Node.js 24 以降を使用し、プロジェクトフォルダーで `npm ci`、`npm run build`、`npm start` の順に実行します。Windows では `npm ci` の後に[起動スクリプト](啟動碼嶼.cmd)を使うこともできます。

`npm test` は単体テスト、`npm run e2e` はデスクトップでの操作テスト、`npm run l10n` は翻訳のチェックです。テストでは模擬プロバイダーを使います。ZIP の作成には Windows で `npm run pack:win`、Mac で `npm run pack:mac` を実行します。

</details>

## アートとライセンス

CoopLand のソースコードは [MIT ライセンス](LICENSE)で公開しています。キャラクター画像の一部は非営利目的に限り使用でき、改変した作品を同じ条件で共有する必要があるものもあります。[meow-ai-arena](https://github.com/chen-006/meow-ai-arena) を含む各素材の出典は[クレジットと利用条件](src/renderer/assets/island/CREDITS.md)をご覧ください。

> キャラクターデザインの参考：小叶子XIYZ（Bilibili）；アートと制作：喵了个猫了个咪了个猫
