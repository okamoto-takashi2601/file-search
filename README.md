# File Search

English | [日本語](README.ja.md) | [Tiếng Việt](README.vi.md)

A small, fast Windows desktop tool for finding customer folders in Google Drive / Dropbox (or any folder) and previewing the files inside them without opening each one. Written in Rust with WebView2. The executable is under 1 MB.

## Download

Get **file-search-setup-0.4.3.exe** from the [latest release](https://github.com/okamoto-takashi2601/file-search/releases/latest) and run it. It installs per user (no administrator rights needed) and can add a desktop shortcut.

Requirements: Windows 10/11 with the WebView2 runtime (preinstalled on Windows 11).

## How to use

1. The left column lists **all** customer folders. Type in the **ID / customer name** box to filter as you type (full-width/half-width, case and ㈱ are ignored; words separated by spaces are matched with AND). Just start typing anywhere in the column. If one folder is left it is selected automatically.
2. Click a folder or use `↑` `↓` (`↓` from the box enters the list, `↑` on the first row returns to the box). **Double-click** opens the folder in Explorer. Its files appear as a **tree** in the next column (list view is also available). Right-click for Open / Show in Explorer / Copy / Copy path, or drag a row into a mail or chat window.
3. Press `Enter` or `→` to move to the file-name box, type part of a name and press `Enter` to filter. The **Types** button chooses which file extensions are shown.
4. In the file list `↑` `↓` move through folder rows too; `Enter` on a folder opens/closes it. Click a file to preview it. Double-click, or press `Enter`, to open it with the default Windows app.

Files placed directly beside the customer folders (not inside any folder) are also found. The folder list shows up to 10000 rows (filtering searches all of them), and the file list up to 1000 files.

Handy features: right-click a customer to **pin** it to the top (★), with the 5 most recent customers listed next; sort files by name, newest, oldest or size; double-click the preview to open the file; `Ctrl+F` focuses the filter, `Ctrl+L` copies the selected path, `F5` (or the ↻ button) reloads. The last folder list is cached for an instant start and refreshed in the background. Only one window runs at a time and its position is remembered. Select several files with `Ctrl`/`Shift`+click or `Ctrl+A` to copy or drag them together; multi-page `.tif` files have ◀ ▶ page buttons; `Ctrl` + `+`/`-`/`0` changes the text size (or Settings → Text size). A log is written to `%LOCALAPPDATA%\plan-search\app.log` (Settings → Show log file).

## Preview formats

| Format | Notes |
|---|---|
| `.d` / `.mk5` (CAD-MARK), `.dxf`, `.ard` (ArtiosCAD), `.smo` | Drawn in-app; wheel to zoom, drag to pan, double-click to fit. `.ard` is reverse-engineered, so unusual files may be partly shown. `.smo` (lines and arcs) is interpreted from sample files, so check it against your own data. |
| PDF | Built in. |
| Images: `.png` `.jpg` `.jpeg` `.gif` `.bmp` `.webp` `.svg` | Built in. |
| `.tif` `.tiff` | Converted to PNG with Windows' own image library (first page only). |
| `.ai` | Only when saved with PDF compatibility. |
| Email `.eml` | Subject, sender, recipients, date, attachment names and body. Remote images are not loaded and links do not open. |
| Text: `.txt` `.csv` `.log` | UTF-8, falls back to Shift-JIS. |
| Word `.doc` `.docx` `.rtf`, Excel `.xls` `.xlsx` `.xlsm`, PowerPoint `.ppt` `.pptx` `.pps` `.ppsx` | Converted to PDF in the background; needs Microsoft Office or LibreOffice. |
| `.eps` | Needs [Ghostscript](https://ghostscript.com/releases/gsdnld.html). |

## Settings (gear button)

- Language: Japanese, English, Vietnamese, Thai, Tagalog. Defaults to the Windows language.
- Search folders: add, change, disable or remove. Defaults are GDrive (`G:\共有ドライブ`) and Dropbox (`\\old\OLD`).
  - **Group type**: customer folders are the folders inside subfolders whose name contains `～` (e.g. `100～199`).
  - **Direct type**: every folder directly under the chosen folder is a customer folder.
  - With either type, the chosen folder itself can also be searched as a customer folder (e.g. a Downloads folder).
- Create a desktop shortcut.
- On first start the Google Drive shared drives (`X:\共有ドライブ` or `X:\Shared drives`) are detected automatically. The summary at the bottom of the left column marks each folder 〇 (found) or × (not found); click it to open Settings. Missing paths show a warning in Settings.

Settings are stored in `%LOCALAPPDATA%\plan-search\settings.json`.

## Updates

On startup the app checks the latest GitHub release. If a newer version exists, a bar appears at the bottom of the left column; press **Update** and the installer is downloaded, verified (SHA-256), run, and the app restarts. Only the release page is contacted; no personal data is sent.

## Build from source

Requires Rust, Node.js and, for the installer, [Inno Setup 6](https://jrsoftware.org/isinfo.php).

```
npm install
npm run build:ui          # must run before cargo build
cargo build --release     # target\release\file-search.exe
ISCC installer\setup.iss  # optional: dist\file-search-setup-<version>.exe
```

## License

No license has been specified yet. All rights reserved by the author.
