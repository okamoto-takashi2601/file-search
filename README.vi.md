# File Search

[English](README.md) | [日本語](README.ja.md) | Tiếng Việt

Công cụ desktop nhỏ, nhanh cho Windows, dùng để tìm thư mục khách hàng trong Google Drive / Dropbox (hoặc thư mục bất kỳ) và xem trước các file bên trong mà không cần mở từng file. Viết bằng Rust và WebView2, file chạy nhỏ hơn 1 MB.

## Tải về

Tải **file-search-setup-0.3.0.exe** ở [bản phát hành mới nhất](https://github.com/okamoto-takashi2601/file-search/releases/latest) rồi chạy. Cài theo từng người dùng (không cần quyền quản trị) và có thể tạo shortcut ngoài desktop.

Yêu cầu: Windows 10/11 có WebView2 runtime (Windows 11 đã cài sẵn).

## Cách dùng

1. Nhập **ID hoặc tên khách hàng** vào ô góc trên bên trái rồi nhấn `Enter`. Không phân biệt chữ rộng/hẹp và ㈱; các từ cách nhau bằng dấu cách được tìm theo AND.
2. Dùng `↑` `↓` chọn thư mục khách, file bên trong hiện ở cột bên cạnh dạng **cây thư mục** (có thể chuyển sang dạng danh sách). Chuột phải để Mở / Mở vị trí trong Explorer / Sao chép / Sao chép đường dẫn, hoặc kéo một dòng vào cửa sổ mail hay chat để đính kèm.
3. Nhấn `Enter` hoặc `→` để sang ô **tên file**, nhập một phần tên rồi `Enter` để lọc.
4. Bấm vào file để xem trước. Nhấp đúp hoặc nhấn `Enter` để mở bằng ứng dụng mặc định của Windows.

File đặt lẻ ngang hàng với các thư mục khách (không nằm trong thư mục nào) cũng tìm được.

## Định dạng xem trước

| Định dạng | Ghi chú |
|---|---|
| `.d` / `.mk5` (CAD-MARK), `.dxf`, `.ard` (ArtiosCAD) | Vẽ ngay trong ứng dụng; lăn chuột để phóng to/thu nhỏ, kéo để di chuyển, nhấp đúp để vừa khung. `.ard` được giải mã ngược nên file đặc biệt có thể chỉ hiện một phần. |
| PDF | Hỗ trợ sẵn. |
| Ảnh: `.png` `.jpg` `.jpeg` `.gif` `.bmp` `.webp` `.svg` | Hỗ trợ sẵn. |
| `.tif` `.tiff` | Chuyển sang PNG bằng thư viện ảnh của Windows (chỉ trang đầu). |
| `.ai` | Chỉ khi lưu kèm PDF. |
| Văn bản: `.txt` `.csv` `.log` | UTF-8, nếu lỗi thì đọc theo Shift-JIS. |
| Word `.doc` `.docx` `.rtf`, Excel `.xls` `.xlsx` `.xlsm`, PowerPoint `.ppt` `.pptx` `.pps` `.ppsx` | Chuyển sang PDF chạy ngầm rồi hiển thị; cần Microsoft Office hoặc LibreOffice. |
| `.eps` | Cần cài [Ghostscript](https://ghostscript.com/releases/gsdnld.html). |

## Cài đặt (nút bánh răng)

- Ngôn ngữ: 日本語, English, Tiếng Việt, ไทย, Tagalog. Mặc định theo ngôn ngữ Windows.
- Thư mục tìm kiếm: thêm, đổi, tắt hoặc xóa. Mặc định là GDrive (`G:\共有ドライブ`) và Dropbox (`\\old\OLD`).
  - **Kiểu nhóm**: thư mục khách là các thư mục nằm trong những thư mục con có tên chứa `～` (VD `100～199`).
  - **Kiểu trực tiếp**: mỗi thư mục nằm ngay dưới thư mục đã chọn là một thư mục khách.
  - Với cả hai kiểu, bản thân thư mục đã chọn cũng được tìm như một thư mục khách (VD thư mục Download).
- Tạo shortcut ra desktop.

Cài đặt được lưu tại `%LOCALAPPDATA%\plan-search\settings.json`.

## Cập nhật

Khi mở, ứng dụng kiểm tra bản phát hành mới nhất trên GitHub. Nếu có bản mới, một thanh thông báo hiện ở cuối cột trái; bấm **Cập nhật** thì installer được tải về, kiểm tra SHA-256, chạy và ứng dụng tự mở lại. Chỉ truy cập trang phát hành, không gửi dữ liệu cá nhân.

## Build từ source

Cần Rust, Node.js và, nếu muốn tạo installer, [Inno Setup 6](https://jrsoftware.org/isinfo.php).

```
npm install
npm run build:ui          # bắt buộc chạy trước cargo build
cargo build --release     # target\release\file-search.exe
ISCC installer\setup.iss  # tùy chọn: dist\file-search-setup-<version>.exe
```

## Giấy phép

Chưa chỉ định giấy phép. Mọi quyền thuộc về tác giả.
