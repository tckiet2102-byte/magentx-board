# Nối bảng thẳng với Google Drive API (tài khoản Google của công ty)

Khi đã nối, bảng tự làm mọi việc với Drive và sheet Job Register bằng tài khoản Google của công ty, không đi qua Apps Script:
tạo folder job khi tạo dự án, nhận file tải lên ở từng bước, thêm dòng job, ghi credit, và dựng khung Drive lần đầu.
Mọi folder, file và sheet do bảng tạo đứng tên tài khoản công ty, dung lượng tính vào tài khoản đó.
Đã đặt các biến `GDRIVE_*` thì bảng bỏ qua `REGISTER_URL`, `REGISTER_TOKEN` (cách cũ qua Apps Script, xem `docs/register-sync.md`).

Làm một lần, khoảng 15 phút. Đăng nhập **tài khoản Gmail của công ty** cho mọi bước dưới đây.

## 1. Tạo dự án Google Cloud và bật API
1. Mở https://console.cloud.google.com, đồng ý điều khoản nếu Google hỏi.
2. Ở thanh trên, bấm chọn dự án › **New project**, tên `MagentX Board`, bấm **Create**, rồi chọn dự án vừa tạo.
3. Vào **APIs & Services › Library**, tìm **Google Drive API**, bấm **Enable**. Làm tương tự với **Google Sheets API**.

## 2. Màn đồng ý OAuth (Google Auth Platform)
1. Vào **APIs & Services › OAuth consent screen** (hoặc **Google Auth Platform**), bấm **Get started**.
2. App name `MagentX Board`, User support email: Gmail công ty. Audience: **External**. Contact email: Gmail công ty. Đồng ý, bấm **Create**.
3. Vào mục **Audience**, bấm **Publish app** › **Confirm** để trạng thái là **In production**.
   Bắt buộc: để ở **Testing** thì Google tự thu hồi quyền sau 7 ngày và bảng sẽ báo lỗi quyền.
   Google sẽ ghi app "chưa được xác minh": bình thường với app chỉ một tài khoản dùng, không cần gửi xác minh.

## 3. Tạo OAuth client
1. Vào **Clients** (hoặc **APIs & Services › Credentials › Create credentials › OAuth client ID**).
2. Application type: **Web application**, tên `MagentX Board`.
3. **Authorized redirect URIs** › **Add URI**: `https://developers.google.com/oauthplayground`
4. Bấm **Create**. Lưu **Client ID** và **Client secret** vào trình quản lý mật khẩu (không gửi qua chat).

## 4. Lấy refresh token
1. Mở https://developers.google.com/oauthplayground
2. Bấm bánh răng ⚙ góc phải, tích **Use your own OAuth credentials**, dán Client ID và Client secret.
3. Ô **Input your own scopes** ở cột trái, gõ `https://www.googleapis.com/auth/drive`, bấm **Authorize APIs**.
4. Chọn Gmail công ty. Google báo "Google hasn't verified this app": bấm **Advanced** › **Go to MagentX Board (unsafe)** › **Continue**, cho phép quyền.
5. Về Playground, bấm **Exchange authorization code for tokens**. Copy **Refresh token** (chuỗi bắt đầu bằng `1//`), lưu vào trình quản lý mật khẩu.

## 5. Folder gốc
- Folder gốc là folder sẽ chứa `00_ADMIN`, `01_CLIENTS`, `02_INTERNAL`, `99_ARCHIVE`. Nên tạo folder `MAGENTX_PRODUCTION` trong Drive tổng của công ty rồi dùng link folder đó.
- Folder gốc phải thuộc (hoặc cho quyền sửa) tài khoản công ty.

## 6. Biến bí mật trên Cloudflare (người quản lý Cloudflare làm)
Cloudflare › **Workers & Pages › magentx-ai-production › Settings › Variables and secrets** › **Add**, loại **Secret**, môi trường Production:

| Tên | Giá trị |
|---|---|
| `GDRIVE_CLIENT_ID` | Client ID ở bước 3 |
| `GDRIVE_CLIENT_SECRET` | Client secret ở bước 3 |
| `GDRIVE_REFRESH_TOKEN` | Refresh token ở bước 4 |
| `GDRIVE_ROOT` | Link folder gốc ở bước 5 |

Tuỳ chọn: `GDRIVE_SHEET` = link sheet Job Register (không đặt thì bảng tìm `[MagentX] Job Register` trong `00_ADMIN`); `GDRIVE_SHARE` = `off` để không tự mở "ai có link đều xem được" cho file vừa tải lên (player và link khách sẽ không phát được những file đó).
Xong vào **Deployments**, ở bản mới nhất bấm **⋯ › Retry deployment** (biến mới chỉ có hiệu lực từ lần deploy sau).
Bảng cũ (board.tieuchankiet.id.vn) thì đặt cùng các biến ở dự án `board`, nhưng nút Dựng khung Drive và tải file lên chỉ chạy trên app công ty.

## 7. Dựng khung Drive và sheet Job Register mới
1. (Tuỳ chọn) Muốn sheet mới giữ đúng định dạng, dropdown, tab Monthly và tab Clients của sheet cũ: mở sheet cũ › **Share**, thêm Gmail công ty quyền **Viewer**.
2. Đăng nhập bảng bằng tài khoản Hào › **Cài đặt › Khách hàng và Job Register**. Dòng trạng thái báo "Đã nối Google Drive API, chưa có Job Register".
3. Ô **Chép từ sheet cũ**: dán link sheet cũ (đã điền sẵn link đang lưu trong Cài đặt) hoặc để trống. Bấm **Dựng khung Drive**.
4. Bảng tạo `00_ADMIN`, `01_CLIENTS`, `02_INTERNAL`, `99_ARCHIVE`, `00_ADMIN/_TEMPLATE_JOB` (12 folder bước) và `00_ADMIN/[MagentX] Job Register`:
   - có sheet cũ đọc được: chép sheet đó rồi xoá các dòng job cũ (giữ công thức ở cột A, D, N và tab Clients);
   - không: tạo sheet mới cùng cột A–P, dropdown, tab Monthly, Clients (lấy danh sách khách trong Cài đặt), Hướng dẫn.
   Bảng tự đổi hai ô "Link Job Register" và "Link folder MAGENTX_PRODUCTION" sang link mới. Bấm lại không tạo trùng.
5. Dòng Drive báo "Đã nối Google Drive API (gmail công ty)" kèm dung lượng đã dùng.
6. Thử: tạo một dự án tên "Thử", xem folder có ở `01_CLIENTS/<khách>/<Job ID>/` hoặc `02_INTERNAL/<Job ID>/`, tải một video nhỏ ở một bước, mở player. Xong thì hủy dự án thử.

Lưu ý: job cũ vẫn giữ link folder trên Drive cũ. Khung "N job trên bảng chưa có trong Job Register" sẽ liệt kê các job cũ: không bấm thêm nếu chỉ muốn job mới nằm ở sheet mới.

## Khi có lỗi
- "Google đã thu hồi quyền của bảng": refresh token hết hạn (app còn ở Testing, đổi mật khẩu có thể thu hồi, hoặc đã gỡ quyền ở https://myaccount.google.com/permissions). Làm lại bước 4, cập nhật `GDRIVE_REFRESH_TOKEN`, Retry deployment.
- "GDRIVE_CLIENT_ID hoặc GDRIVE_CLIENT_SECRET không đúng": kiểm tra lại hai chuỗi ở bước 3.
- "Không thấy trên Drive (404)": tài khoản công ty chưa có quyền với folder gốc hoặc sheet.
- "Drive của tài khoản công ty đã hết dung lượng": dọn hoặc mua thêm dung lượng.

## Bảo mật
- Ai biết refresh token cùng client secret là đọc, sửa, xoá được mọi file trong Drive của tài khoản công ty. Chỉ để ở Cloudflare (Secret), không đưa vào repo, chat hay sheet.
- Bật xác minh 2 bước cho Gmail công ty.
- Thu hồi khi cần: https://myaccount.google.com/permissions › MagentX Board › Remove access.
