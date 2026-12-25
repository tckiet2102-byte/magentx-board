# Nối bảng với Job Register và Google Drive

> Từ 15/12/2026 có cách nối mới, không qua Apps Script: bảng gọi thẳng Google Drive API bằng tài khoản công ty. Xem `docs/drive-api.md`. Cách dưới đây vẫn chạy khi chưa đặt các biến `GDRIVE_*`.

Khi đã nối, bảng tự đọc danh sách job và khách trong sheet "[MagentX] Job Register", tự thêm dòng cho job tạo từ bảng (job nội bộ từ Booking nội bộ, hoặc job khách chưa có Job ID), tự tạo folder job trên Drive, và cho nhân sự tải file lên đúng folder của job ngay trong bảng. Chưa nối thì bảng vẫn chạy, chỉ là nhập tay: dán Job ID khi tạo dự án, copy ba khối ô vào sheet, tự tạo folder và dán link.

## Quy trình sau khi nối

**Job khách**
1. Thêm dòng trong Job Register (Kick-off, Client code, Project, Type, Status, PIC, Deadline). Cột A ra Job ID.
2. Trên bảng, trang **Dự án** hiện "Job Register có N job chưa lên bảng". Bấm **Tạo dự án**: Job ID, khách, Type, PIC, deadline, link folder, job gốc đã điền sẵn. Chọn quy trình, người làm, credit rồi tạo.
3. Bảng tự tạo folder job trên Drive và ghi link vào cột Folder của sheet. Không cần bấm menu **MagentX › Tạo folder cho dòng đang chọn** nữa (menu đó vẫn dùng được; folder đã có thì bảng dùng lại, không tạo trùng).

**Job nội bộ**
1. Ai cần việc thì vào tab **Booking nội bộ**, bấm **Gửi yêu cầu**.
2. Hào hoặc Hiếu bấm **Nhận và giao việc**: chọn quy trình, người làm, thời gian. Bảng tạo dự án `YYMM_MX_…` và thêm dòng vào Job Register (Client code MX, Type, Status Confirmed, PIC, Deadline, Notes).
3. Bảng tự tạo folder job trong 02_INTERNAL và ghi link vào sheet.

## Cài đặt một lần

### 1. Apps Script trong Job Register (chủ sheet làm)
1. Mở Job Register › **Extensions › Apps Script**.
2. Thêm file mới tên `MagentX_BoardSync`, dán toàn bộ nội dung `apps-script/MagentX_BoardSync.gs` trong repo này. Nếu script đang có hàm `doGet` hoặc `doPost` khác thì báo lại trước khi dán, vì mỗi project chỉ có một hàm mỗi loại.
3. **Project Settings › Script properties › Add script property**: tên `BOARD_TOKEN`, giá trị là một chuỗi ngẫu nhiên dài ít nhất 16 ký tự (ví dụ tạo bằng trình quản lý mật khẩu). Không gửi chuỗi này qua chat.
4. Ở thanh trên của trình soạn script, chọn hàm **mxbSetup** rồi bấm **Run**. Google hỏi quyền Drive và quyền gọi ra ngoài: bấm cho phép. Mở **Execution log** xem hai dòng: tên folder gốc (phải là `MAGENTX_PRODUCTION`) và tài khoản chạy script. Chỉ cần chạy một lần.
5. **Deploy › New deployment › Web app**: Execute as **Me**, Who has access **Anyone**. Cho phép quyền khi Google hỏi. Copy **Web app URL** (dạng `https://script.google.com/macros/s/…/exec`).

Web app chỉ trả dữ liệu khi có đúng token, và không trả cột Quote, Credits, Notes.

**Tài khoản bấm Deploy là tài khoản đứng tên mọi folder và file bảng tạo ra**: dung lượng file tải lên tính vào Drive của tài khoản đó. Muốn tính vào tài khoản công ty thì đăng nhập tài khoản công ty để làm cả mục 1 này (tài khoản đó phải sửa được sheet và folder `MAGENTX_PRODUCTION`).

Script tự tìm folder gốc: sheet nằm trong `00_ADMIN`, folder cha của `00_ADMIN` là `MAGENTX_PRODUCTION`. Sheet nằm chỗ khác thì thêm Script property `DRIVE_ROOT` = link folder `MAGENTX_PRODUCTION`.

### 2. Biến môi trường trên Cloudflare (người quản lý Cloudflare làm)
Trong Cloudflare › **Workers & Pages › board › Settings › Variables and secrets**, bấm **Add**, chọn loại **Secret**, thêm cho Production:
- `REGISTER_URL` = Web app URL ở bước 1.5
- `REGISTER_TOKEN` = chuỗi `BOARD_TOKEN` ở bước 1.3

Bảng chạy trong app công ty (production.magentx.ai/board) thì đặt hai biến này ở dự án `magentx-ai-production` trên Cloudflare của công ty, không phải dự án `board`.

Rồi vào **Deployments**, ở bản mới nhất bấm **⋯ › Retry deployment** (biến mới chỉ áp dụng cho lần deploy sau). Token chỉ nằm ở Cloudflare và Apps Script, không nằm trong repo hay trình duyệt.

### 3. Kiểm tra
Vào bảng › **Cài đặt › Khách hàng và Job Register**. Dòng trạng thái phải là "Đã kết nối Job Register, N job, M khách". Nếu báo lỗi token thì kiểm tra hai chuỗi có khớp không. Sửa Apps Script xong phải **Deploy › Manage deployments › Edit › New version** thì web app mới nhận code mới.

Ngay dưới là dòng về Drive:
- **Đã nối Drive.** Tạo dự án có folder, nhân sự tải file lên được.
- **Đã nối Drive một phần.** Chỉ tạo folder. Gặp ở bản chạy riêng đã ngừng (board.tieuchankiet.id.vn): tải file lên chỉ chạy trong app công ty.
- **Chưa nối Drive: script trong sheet là bản cũ.** Làm mục "Cập nhật script" ở cuối trang.

Thử thật một lần: mở một dự án thử, bấm **Tạo folder trên Drive** ở khung "Folder trên Drive", rồi ở một bước bấm **Tải file lên Drive**, chọn một video nhỏ. Xong thì mở Drive xem file có nằm ở `<Job ID>/<folder bước>/V01/` không.

## Folder job và tải file lên Drive

**Folder job**
- Tạo dự án trên bảng là có folder: `MAGENTX_PRODUCTION/01_CLIENTS/<tên folder khách>/<Job ID>/` (job nội bộ: `02_INTERNAL/<Job ID>/`), kèm 12 folder con `01_Brief` tới `99_Admin` và `05_Gen/_SELECTS`. Có `00_ADMIN/_TEMPLATE_JOB` thì script chép thêm cây folder của mẫu đó (chỉ folder, không chép file).
- Link folder ghi vào cột Folder (O) của sheet và vào dự án trên bảng. Ô "Link folder dự án" trong form đã có link thì bảng giữ link đó, không tạo folder mới.
- Dự án cũ chưa có folder: mở dự án, khung **Folder trên Drive**, bấm **Tạo folder trên Drive**. Job chưa có dòng trong sheet thì bảng thêm dòng trước.
- Khách chưa có folder trong `01_CLIENTS` thì script tạo folder khách (tên lấy ở tab Clients) kèm `_BRAND_ASSETS`.

**Tải file lên**
- Ở từng bước, dưới ô dán link có nút **Tải file lên Drive**. Chọn file trên máy, bảng đưa vào `<Job ID>/<folder bước>/V01/` (bản nộp thứ hai vào `V02`…) rồi nộp luôn thành V1, V2. Nhân sự không cần quyền vào folder job.
- Một file: bảng nộp link file đó (video thì duyệt được trên player). Nhiều file: bảng nộp link folder `V0n`.
- Tên file được bỏ dấu, khoảng trắng đổi thành gạch ngang; trùng tên trong một lần chọn thì thêm `-2`, `-3`.
- Tải dở rồi làm lại: file trùng tên trong cùng folder `V0n` được chuyển vào `_to_delete/` ngay trong folder đó trước khi tải bản mới (script không xoá file nào, đúng quy tắc của phòng). Bấm Hủy giữa chừng thì file đã tải xong vẫn nằm trong folder đó.
- Giới hạn: mỗi file tối đa 50 GB, mỗi lần tối đa 100 file. File đi từng khúc 8 MB qua máy chủ của bảng; rớt mạng thì bảng tự tải tiếp từ chỗ dừng. Phải giữ tab mở tới khi xong.
- Sau khi tải xong, script bật "Bất kỳ ai có đường liên kết đều xem được" cho đúng file vừa tải (hoặc folder `V0n` khi nhiều file) để player và link khách phát được. Folder job vẫn giữ quyền như cũ. Muốn tắt: Script property `UP_SHARE` = `off` (khi đó player sẽ báo file để chế độ hạn chế cho tới khi mở quyền bằng tay).
- Tải lên cần đăng nhập thật phía máy chủ nên chỉ chạy trong app công ty (production.magentx.ai/board): máy chủ kiểm phiên đăng nhập, tài khoản còn dùng và có quyền sửa. Tài khoản chỉ đặt booking không tải lên được.
- Drive của tài khoản nhận file hết dung lượng thì bảng báo rõ, không nộp bản.

## Lưu ý
- Script ghi vào các cột nhập tay B, C, E–J, P khi thêm job, và cột **Credits Higgsfield** (tìm theo tên ở dòng tiêu đề) khi ghi credit. Cột A, D, N là ARRAYFORMULA nên không ghi đè.
- Credit: bảng ghi tổng credit **đã log** của mỗi job (mọi kỳ, mọi account, không phải số giữ chỗ) vào cột Credits Higgsfield, 2 giây sau mỗi lần log, sửa hay xóa dòng log. Nút **Ghi credit sang Job Register** ở trang Credit (chỉ Hào) ghi lại toàn bộ job có booking. Số nhập tay ở cột này sẽ bị thay bằng số log.
- Script kiểm Kick-off 4 chữ số, Client code có trong tab Clients, Project chỉ có chữ không dấu, số và gạch ngang, và không thêm Job ID trùng.
- Bảng tạo folder theo `docs/naming-convention.md`. Menu MagentX trong sheet (script có sẵn) vẫn dùng song song được.
- Đọc danh sách job, thêm dòng, ghi credit và tạo folder không có đăng nhập phía server (giống phần còn lại của bảng cũ), nên ai biết địa chỉ bảng vẫn gọi được. Vì vậy web app không trả giá trị báo giá và ghi chú, và việc tạo folder chỉ nhận Job ID đã có trong sheet. Riêng tải file lên thì bắt buộc đăng nhập (xem mục trên).

## Sổ job trên bảng và sheet chạy song song
- Trang **Sổ job** trên bảng là bảng tổng mọi job (mã job, khách, người làm, credit, tiền job), lấy dữ liệu từ các dự án lưu trên web. Trang này chạy được cả khi chưa nối sheet.
- Sheet Job Register vẫn chạy song song như trước: job tạo trên bảng tự thêm một dòng vào sheet, credit đã dùng tự ghi sang cột Credits Higgsfield. Cuối trang Sổ job (chỉ Hào thấy) có trạng thái nối với sheet, nút thêm các job còn thiếu vào sheet, và danh sách job chỉ có trong sheet để đưa lên web.
- Tiền job nhập ở Sổ job chỉ lưu trên web, chưa ghi sang cột Quote của sheet.

## Khi chuyển sheet và folder sang Drive khác (ví dụ Drive chung của công ty)
Bảng không ghi cứng link hay ID Drive nào. Dữ liệu dự án và Sổ job nằm trên web nên không bị ảnh hưởng. Sau khi chuyển:
1. Vào bảng › **Cài đặt › Khách hàng và Job Register**, dán link mới vào hai ô **Link Job Register** và **Link folder MAGENTX_PRODUCTION**.
2. Bấm **Kiểm tra lại** ở cùng mục đó (hoặc cuối trang Sổ job). Nếu vẫn báo "Đã kết nối" thì xong.
3. Nếu báo không đọc được sheet (thường gặp khi sheet được chép thành file mới thay vì chuyển chỗ, hoặc tài khoản đã deploy web app không còn quyền với sheet): làm lại mục "Cài đặt một lần" ở trên bằng tài khoản quản lý sheet mới, rồi cập nhật `REGISTER_URL` (và `REGISTER_TOKEN` nếu đặt chuỗi mới) trên Cloudflare và **Retry deployment**.
4. Link folder của từng dự án (ô Folder trong thông tin dự án) là link Drive: nếu folder đổi link sau khi chuyển thì dán lại link mới cho các job còn đang làm.
5. **Để file tải lên tính vào tài khoản công ty**: đăng nhập tài khoản công ty, mở sheet › Apps Script, chạy `mxbSetup` một lần, rồi **Deploy › New deployment** (bản deploy mới chạy dưới tài khoản công ty). Cập nhật `REGISTER_URL` trên Cloudflare bằng URL mới và **Retry deployment**. File đã tải trước đó vẫn thuộc tài khoản cũ; muốn chuyển thì chuyển quyền sở hữu trong Drive hoặc đưa folder vào Shared Drive.
6. Folder gốc đổi chỗ mà sheet không còn nằm trong `00_ADMIN` của nó: đặt Script property `DRIVE_ROOT` = link folder `MAGENTX_PRODUCTION` mới.

## Cập nhật script (khi repo đổi `MagentX_BoardSync.gs`)
1. Mở sheet › **Extensions › Apps Script**, mở file `MagentX_BoardSync.gs`, xóa hết nội dung, dán bản mới trong repo, bấm **Save**.
2. Chọn hàm **mxbSetup** ở thanh trên, bấm **Run**, cho phép quyền khi Google hỏi (bản từ 14/12/2026 cần thêm quyền Drive). Bỏ bước này thì bảng báo lỗi Drive khi tạo folder.
3. **Deploy › Manage deployments**, chọn bản đang chạy, bấm biểu tượng bút (**Edit**), ở **Version** chọn **New version**, bấm **Deploy**. URL web app giữ nguyên nên không cần sửa Cloudflare.
4. Vào bảng › **Cài đặt › Khách hàng và Job Register**, bấm **Kiểm tra lại**: dòng Drive phải là "Đã nối Drive." Script cũ sẽ báo "Chưa nối Drive: script trong sheet là bản cũ".
