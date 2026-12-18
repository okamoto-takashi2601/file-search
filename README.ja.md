# File Search

[English](README.md) | 日本語 | [Tiếng Việt](README.vi.md)

Google ドライブ / Dropbox（または任意のフォルダ）にある顧客フォルダを素早く探し、中のファイルを開かずにプレビューできる Windows 用の小さなデスクトップツールです。Rust と WebView2 で作られており、実行ファイルは 1 MB 未満です。

## ダウンロード

[最新リリース](https://github.com/okamoto-takashi2601/file-search/releases/latest)から **file-search-setup-0.3.0.exe** をダウンロードして実行してください。ユーザー単位でインストールされ（管理者権限は不要）、デスクトップのショートカットも作成できます。

動作環境：Windows 10/11、WebView2 ランタイム（Windows 11 には標準搭載）。

## 使い方

1. 左上の欄に **ID・顧客名** を入力して `Enter`。全角/半角と ㈱ は区別せず、スペース区切りは AND 検索です。
2. `↑` `↓` で顧客フォルダを選ぶと、中のファイルが右の列に **ツリー表示** されます（一覧表示にも切り替え可能）。右クリックで「開く / エクスプローラーで場所を開く / コピー / パスをコピー」。行をメールやチャットへドラッグして添付もできます。
3. `Enter` または `→` で **ファイル名** 欄へ移動。名前の一部を入力して `Enter` で絞り込みます。
4. ファイルをクリックでプレビュー。ダブルクリックまたは `Enter` で Windows の既定アプリで開きます。

顧客フォルダと同じ階層に直接置かれたファイル（フォルダに入っていないファイル）も検索できます。

## プレビューできる形式

| 形式 | 備考 |
|---|---|
| `.d` / `.mk5`（CAD-MARK）、`.dxf`、`.ard`（ArtiosCAD） | アプリ内で描画。ホイールで拡大縮小、ドラッグで移動、ダブルクリックで全体表示。`.ard` は解析によるため、特殊なファイルは一部しか表示されないことがあります。 |
| PDF | 標準対応。 |
| 画像：`.png` `.jpg` `.jpeg` `.gif` `.bmp` `.webp` `.svg` | 標準対応。 |
| `.tif` `.tiff` | Windows の画像ライブラリで PNG に変換して表示（先頭ページのみ）。 |
| `.ai` | PDF 互換で保存されたもののみ。 |
| テキスト：`.txt` `.csv` `.log` | UTF-8（失敗時は Shift-JIS）。 |
| Word `.doc` `.docx` `.rtf`、Excel `.xls` `.xlsx` `.xlsm`、PowerPoint `.ppt` `.pptx` `.pps` `.ppsx` | バックグラウンドで PDF に変換して表示。Microsoft Office または LibreOffice が必要です。 |
| `.eps` | [Ghostscript](https://ghostscript.com/releases/gsdnld.html) が必要です。 |

## 設定（歯車ボタン）

- 言語：日本語、English、Tiếng Việt、ไทย、Tagalog。初期値は Windows の言語です。
- 検索対象フォルダ：追加・変更・無効化・削除ができます。初期設定は GDrive（`G:\共有ドライブ`）と Dropbox（`\\old\OLD`）です。
  - **グループ型**：指定フォルダ直下の「～」を含むフォルダ（例 `100～199`）の中にある各フォルダを顧客フォルダとして検索します。
  - **直下型**：指定フォルダ直下の各フォルダを顧客フォルダとして検索します。
  - どちらのタイプでも、指定フォルダ自体も 1 つの顧客フォルダとして検索できます（例：ダウンロードフォルダ）。
- デスクトップへのショートカット作成。

設定は `%LOCALAPPDATA%\plan-search\settings.json` に保存されます。

## アップデート

起動時に GitHub の最新リリースを確認します。新しいバージョンがあると左列の下部にバーが表示されます。**更新** を押すとインストーラーをダウンロードし、SHA-256 を検証して実行、アプリが再起動します。通信先はリリース情報のみで、個人情報は送信しません。

## ソースからビルド

Rust、Node.js、インストーラーを作る場合は [Inno Setup 6](https://jrsoftware.org/isinfo.php) が必要です。

```
npm install
npm run build:ui          # cargo build の前に必ず実行
cargo build --release     # target\release\file-search.exe
ISCC installer\setup.iss  # 任意：dist\file-search-setup-<version>.exe
```

## ライセンス

ライセンスはまだ指定されていません。著作権は作者に帰属します。
