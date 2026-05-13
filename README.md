# Face Auth Demo - BMTT N01 G04

> **Course Project - Final Demo**
> Môn: Nhập môn An toàn Thông tin (Introduction to Information Security)
> Đề tài 2: **Face Authentication for Web Applications**
> Nhóm 4 - Lớp N01: 52300199 - 52300200 - 52300209
> Giảng viên hướng dẫn: **TS. Huỳnh Ngọc Tú**

Demo web app đăng nhập bằng **khuôn mặt** sử dụng [face-api.js](https://github.com/justadudewhohacks/face-api.js) (FaceNet 128 chiều) kết hợp **Liveness Detection** (PAD - Presentation Attack Detection) để chống tấn công giả mạo bằng ảnh in / phát lại video / mặt nạ 3D cơ bản.

---

## 1. Tính năng chính

| Nhóm                              | Tính năng                                                                                                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Face Recognition**         | Tiny Face Detector + 68 điểm mốc (landmark) + FaceNet 128-D embedding. So khớp bằng khoảng cách Euclidean với ngưỡng cấu hình được.                                                                |
| **Liveness Detection (PAD)** | Challenge-Response**NGẪU NHIÊN** mỗi lượt: chớp mắt (Eye Aspect Ratio - EAR), nụ cười (FaceExpressionNet), xoay đầu trái/phải (head pose), gật đầu, há miệng (Mouth Aspect Ratio - MAR). |
| **Privacy by Design**        | KHÔNG lưu ảnh gốc. Embedding được mã hóa**AES-256-GCM** trước khi lưu vào SQLite. Mật khẩu hash bằng **bcrypt (cost 12)**.                                                            |
| **Defense in Depth**         | MFA: Username + Mật khẩu (something you know) + Khuôn mặt (something you are) + Liveness (something you do).                                                                                                  |
| **Audit & Forensics**        | Mọi sự kiện đăng ký / đăng nhập thành công / thất bại / spoof bị chặn đều được ghi audit log với IP, User-Agent, chi tiết.                                                                  |
| **Hardening**                | Helmet (CSP), CORS, rate limiter (10 req/phút/IP cho login), khóa tài khoản sau 5 lần sai mật khẩu, JWT cookie httpOnly.                                                                                   |
| **Admin panel**              | Cho phép BẬT/TẮT Liveness, điều chỉnh threshold để demo các kịch bản tấn công - phòng thủ. Xóa user, xem audit log realtime.                                                                      |

---

## 2. Yêu cầu hệ thống

- **Node.js** >= 18 (đã test trên 18.19.1)
- **npm** >= 9
- **Webcam** + trình duyệt hỗ trợ `getUserMedia` (Chrome / Edge / Firefox)
- Internet (lần đầu để tải models từ CDN GitHub)

---

## 3. Cài đặt

### 3.1 Chạy nhanh để demo

```bash
cd face-auth-demo
npm install                          # Cài dependencies + tự build better-sqlite3 cho Node hiện tại
npm rebuild better-sqlite3           # BẮT BUỘC nếu clone về từ máy khác: build lại native binding cho đúng Node ABI
node scripts/download-models.js      # Tải models face-api.js (~2.8MB) về public/models/
cp .env.example .env                 # Tạo file cấu hình từ mẫu (key mẫu chỉ dùng cho demo)
npm start                            # Mở http://localhost:3000
```

> ⚠ **Nếu `npm start` báo `Segmentation fault (core dumped)`** — đây là do `better-sqlite3`
> (native binding C++) được build cho một phiên bản Node ABI khác phiên bản Node bạn đang
> chạy (thường gặp khi clone repo từ máy khác, hoặc sau khi `apt upgrade` / đổi `nvm use`).
> `npm install` sẽ KHÔNG tự sửa vì nó báo "up to date" và không rebuild. Cách fix:
>
> ```bash
> npm rebuild better-sqlite3      # build lại đúng Node ABI hiện tại
> npm start                       # giờ chạy bình thường
> ```
>
> Xem thêm mục [10. Troubleshooting](#10-troubleshooting).

### 3.2 Khóa bảo mật trong `.env`

File `.env.example` đi kèm có sẵn key mẫu hợp lệ về định dạng để demo chạy ngay được. **Trong môi trường production hoặc khi nộp bài, hãy thay bằng khóa ngẫu nhiên thực sự**:

```bash
# Sinh khóa AES-256-GCM (32 byte hex = 64 ký tự) cho EMBEDDING_MASTER_KEY
openssl rand -hex 32

# Sinh chuỗi ngẫu nhiên cho JWT_SECRET
openssl rand -hex 32
```

Dán hai chuỗi vừa sinh vào file `.env` thay cho giá trị mẫu của `EMBEDDING_MASTER_KEY` và `JWT_SECRET`.

### 3.3 Lưu ý webcam

Sử dụng Chrome để đảm bảo `getUserMedia` hoạt động ổn định. Khi truy cập qua `http://localhost`, trình duyệt cho phép webcam mà không cần HTTPS. Nếu triển khai ngoài `localhost`, **BẮT BUỘC phải dùng HTTPS** (qua reverse proxy như nginx/Caddy).

---

## 4. Cấu hình `.env`

```ini
PORT=3000
NODE_ENV=development

# JWT secret (>=32 byte ngẫu nhiên)
JWT_SECRET=...

# AES-256-GCM master key, 32 byte hex (64 ký tự).
# Production nên lưu trong HSM/KMS, KHÔNG lưu trong file .env.
EMBEDDING_MASTER_KEY=...

# Ngưỡng khoảng cách Euclidean cho face match (FaceNet 128-D)
# 0.4 strict | 0.45 mặc định | 0.5 balanced | 0.6 lenient
FACE_MATCH_THRESHOLD=0.45

# Bật/tắt Liveness Detection. False = để demo phần "tấn công"
REQUIRE_LIVENESS=true
```

---

## 5. Kiến trúc

```
face-auth-demo/
├─ server/
│  ├─ server.js              # Express entrypoint (helmet, CORS, CSP)
│  ├─ routes/
│  │  ├─ auth.js             # /api/register, /api/login, /api/logout, /api/me
│  │  └─ admin.js            # /api/admin/users, /audit, /config
│  ├─ middleware/auth.js     # JWT verify, role guard
│  ├─ utils/
│  │  ├─ crypto.js           # AES-256-GCM cho embedding
│  │  └─ faceMatch.js        # Euclidean + cosine similarity
│  └─ db/database.js         # SQLite (better-sqlite3): users + audit_log
├─ public/
│  ├─ index.html             # Trang giới thiệu (Landing)
│  ├─ register.html / .js    # Đăng ký - chụp 5 mẫu khuôn mặt
│  ├─ login.html / .js       # Đăng nhập + Liveness Challenge
│  ├─ dashboard.html / .js   # Khu vực bảo vệ sau khi đăng nhập
│  ├─ admin.html / .js       # Bật/tắt Liveness, threshold, audit log
│  ├─ js/
│  │  ├─ liveness.js         # PAD: EAR blink, head pose, smile, MAR
│  │  └─ utils.js            # api(), toast(), camera, models
│  ├─ css/style.css
│  └─ models/                # Models face-api.js (tải bằng script)
├─ scripts/
│  └─ download-models.js
├─ package.json
└─ .env / .env.example
```

---

## 6. Pipeline xác thực

1. **Client** mở webcam, tải 4 model từ `/models/`:
   - `tinyFaceDetector` (~190KB) phát hiện khuôn mặt trong khung hình
   - `faceLandmark68Net` (~360KB) trích xuất 68 điểm mốc
   - `faceRecognitionNet` (~6MB, 2 shard) tạo embedding 128-D
   - `faceExpressionNet` (~310KB) phân loại 7 biểu cảm
2. **Liveness phase**: Chuỗi 3 thử thách được chọn ngẫu nhiên (luôn có `blink`).
   Mỗi thử thách có timeout 15 giây. Cách tính score:
   - **Blink**: EAR < 0.21 → mắt đóng; EAR > 0.27 → mắt mở. Yêu cầu >= 2 lần chớp mắt.
   - **Smile**: xác suất `happy` của FaceExpressionNet >= 0.7.
   - **Turn left/right**: yaw = `(noseX - faceCenterX) / faceWidth`, |yaw| >= 0.08.
   - **Nod**: pitch = `(noseY - faceCenterY) / faceHeight` >= 0.08.
   - **Mouth open**: MAR = `||p51 - p57|| / ||p48 - p54||` >= 0.55.
3. **Submit**: Client gửi `{ username, password, embedding, liveness: { passed, checks } }`.
4. **Server**:
   - Verify mật khẩu (`bcrypt.compare`).
   - Nếu `REQUIRE_LIVENESS=true` và `liveness.passed != true` → **TỪ CHỐI** + ghi log `spoof_blocked`.
   - Giải mã embedding gốc (AES-256-GCM), tính khoảng cách Euclidean.
   - `distance <= threshold` → cấp JWT (cookie httpOnly), ghi log `login_success`.
   - Sai mật khẩu 5 lần → khóa tài khoản 5 phút.

---

## 7. Kịch bản demo (theo báo cáo giữa kỳ mục 8)

### Phần 1 - Demo TẤN CÔNG (chứng minh hệ thống dễ bị vượt qua)

1. Mở `/admin.html`, chuyển "Yêu cầu Liveness Detection" sang **Tắt** (nhớ bấm "Lưu cấu hình").
2. Reload trang `/login.html` - banner **⚠ DEMO MODE - Liveness Detection ĐÃ TẮT** sẽ hiện
   ngay phía trên form (login.js đọc `GET /api/public-config` khi load để biết flow nào phải hiển thị).
   Trong chế độ này UI **không chạy thử thách** chớp mắt / cười / xoay đầu nữa - chỉ chụp khuôn mặt
   1 lần và gửi thẳng cho server.
3. **Print Attack**: in một ảnh chân dung A4 của user đã đăng ký, đưa trước webcam.
   - Nhập username + mật khẩu (giả sử attacker đã thu thập được), bấm "Đăng nhập (Demo Mode)".
   - Server có `REQUIRE_LIVENESS=false` nên BỎ QUA bước kiểm tra liveness, chỉ so khớp embedding.
   - **Kết quả: Đăng nhập thành công** → minh chứng lỗ hổng khi thiếu PAD (Success Criteria #1: ≥ 3/5 lần thử).
4. **Replay Attack**: phát lại video clip của user từ điện thoại khác trước webcam.
   - Tương tự, system không có PAD → embedding của frame video khớp → bị qua mặt.

### Phần 2 - Demo PHÒNG THỦ (bật Liveness)

1. Mở `/admin.html`, bật lại Liveness.
2. Lặp lại Print Attack: ảnh tĩnh không chớp mắt được, không xoay được đầu theo câu lệnh ngẫu nhiên → **TỪ CHỐI**, audit log ghi `spoof_blocked`.
3. Lặp lại Replay Attack: video pre-record có thể có chớp mắt ngẫu nhiên, nhưng không khớp với thứ tự thử thách mới mỗi lượt (ví dụ yêu cầu "xoay phải" thì video lại đang "cười") → **TỪ CHỐI**.
4. Sử dụng khuôn mặt THẬT của user đã đăng ký → hoàn thành thử thách → **OK**.

### Tiêu chí thành công (theo đề bài)

- Hệ thống không Liveness bị vượt bằng ảnh in trong **>= 3/5** lần thử.
- Hệ thống có Liveness từ chối ảnh in / video replay trong **>= 4/5** lần thử.
- Thời gian phản hồi toàn pipeline **<= 2 giây** (trừ thời gian thực hiện thử thách).

---

## 8. Bảng tóm tắt API

| Method          | Endpoint                        | Mô tả                                                                                                       |
| --------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| POST            | `/api/register`               | `{ username, fullName, password, embeddings[] }` → tạo user. User đầu tiên tự động là admin.       |
| POST            | `/api/login`                  | `{ username, password, embedding, liveness }` → cấp JWT cookie                                            |
| POST            | `/api/logout`                 | Xóa cookie phiên                                                                                            |
| GET             | `/api/me`                     | Thông tin user hiện tại (yêu cầu auth)                                                                   |
| GET             | `/api/public-config`          | **Công khai (không cần auth)**: trả `{ requireLiveness }` để client biết bật/tắt UI Liveness |
| **PATCH** | **`/api/me`**           | **Tự cập nhật họ tên / mật khẩu (cần currentPassword khi đổi password)**                      |
| GET             | `/api/admin/users`            | Danh sách user (admin)                                                                                       |
| PATCH           | `/api/admin/users/:id`        | Sửa họ tên / mật khẩu / vai trò (admin)                                                                 |
| POST            | `/api/admin/users/:id/unlock` | Mở khóa tài khoản (admin)                                                                                 |
| DELETE          | `/api/admin/users/:id`        | Xóa user (admin)                                                                                             |
| **GET**   | **`/api/admin/stats`**  | **Thống kê: tổng user, login success/fail, spoof bị chặn, distance trung bình**                   |
| GET             | `/api/admin/audit?limit=N`    | Audit log (admin)                                                                                             |
| GET/POST        | `/api/admin/config`           | Bật/tắt Liveness, đổi threshold (admin)                                                                   |

### Trang web

| URL                    | Mô tả                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `/`                  | Trang chủ +**live face mesh preview** (bật/tắt webcam tùy chọn)                               |
| `/register.html`     | Đăng ký - chụp 5 mẫu khuôn mặt                                                                    |
| `/login.html`        | Đăng nhập + Liveness Challenge +**realtime metrics panel** + **performance timing**       |
| `/dashboard.html`    | Khu vực bảo vệ +**avatar gradient** + **form đổi mật khẩu**                           |
| `/admin.html`        | Quản trị +**stats overview cards** + sửa user + audit log                                       |
| `/attack-demo.html`  | **🎯 Mô phỏng 7 kịch bản tấn công** (không cần webcam) - chứng minh defense in depth      |
| `/how-it-works.html` | **📖 Giải thích pipeline** 4 giai đoạn + Liveness + CIA triad - bài thuyết trình trực quan |

---

## 9. Ánh xạ với báo cáo giữa kỳ

| Báo cáo giữa kỳ                                               | Triển khai trong demo                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 3.3 Pipeline Face Authentication (Detect / Align / Embed / Match) | face-api.js: TinyFaceDetector + Landmark68 + Recognition + Euclidean threshold |
| 5.1 Lỗ hổng: 2D RGB không phân biệt thật-giả               | Lớp Liveness Detection bắt buộc                                             |
| 5.2 Print Attack                                                  | Bị chặn bởi blink + head pose challenge                                     |
| 5.2 Replay Attack                                                 | Bị chặn bởi thử thách NGẪU NHIÊN mỗi lượt                            |
| 6 CIA - Confidentiality (Bảo mật)                               | AES-256-GCM mã hóa embedding, bcrypt mật khẩu                              |
| 6 CIA - Integrity (Toàn vẹn)                                    | Audit log mọi sự kiện, JWT có chữ ký                                     |
| 6 CIA - Availability (Sẵn sàng)                                 | Rate limit, khóa tài khoản                                                  |
| 7.1 Liveness PAD                                                  | Đa chiều (multi-modal): EAR (motion), expression CNN, head pose              |
| 7.2 Privacy by Design                                             | Không lưu raw image, chỉ lưu embedding đã mã hóa                       |
| 7.3 Multi-Factor Authentication                                   | Mật khẩu + Khuôn mặt + Liveness                                            |
| 7.4 Kiểm thử định kỳ                                         | Toggle ở trang Admin để stress-test các kịch bản tấn công              |

---

## 10. Troubleshooting

| Triệu chứng                                          | Nguyên nhân                                                                                                                                        | Cách sửa                                                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Segmentation fault (core dumped)` khi `npm start` | `better-sqlite3` là native binding, được build cho 1 Node version cụ thể. Khi đổi Node version (vd qua nvm), ABI không khớp → segfault. | `npm rebuild better-sqlite3` với đúng Node version đang dùng.                                        |
| `EADDRINUSE: address already in use :::3000`         | Có server cũ chưa tắt                                                                                                                            | `pgrep -f "node server/server" \| xargs -r kill -9` rồi chạy lại, hoặc đổi `PORT` trong `.env`.  |
| `Khong khoi tao duoc camera` trên trình duyệt     | Browser chặn webcam (vì không phải HTTPS / localhost), hoặc thiết bị khác đang chiếm webcam                                                | Dùng `http://localhost:3000` (không phải IP), đóng các app dùng webcam khác.                      |
| Models tải fail                                       | Mạng kém / GitHub raw bị chặn                                                                                                                    | Chạy lại `node scripts/download-models.js`, kiểm tra file trong `public/models/` đầy đủ 12 file. |
| `gyp ERR! find VS ... Could not find any Visual Studio installation` khi `npm rebuild better-sqlite3` trên **Windows** | `better-sqlite3` cần compiler C++ để build native binding. Windows không đi kèm sẵn Visual Studio Build Tools. | Cài **Visual Studio Build Tools 2022**: tải từ https://visualstudio.microsoft.com/visual-cpp-build-tools/ → chọn workload **"Desktop development with C++"** → Install (~2-4 GB). Sau khi cài xong, mở **Command Prompt mới** và chạy lại `npm rebuild better-sqlite3`. |
| `'npm' is not recognized as an internal or external command` trên **Windows** | Node.js chưa được cài, hoặc chưa được thêm vào PATH hệ thống. | Tải Node.js LTS từ https://nodejs.org → chạy file `.msi` → tick **"Add to PATH"** và **"Automatically install necessary tools"** trong wizard. Sau khi cài xong **đóng terminal cũ, mở terminal mới** rồi kiểm tra `node -v` và `npm -v`. |

---

## 11. Hạn chế & hướng phát triển

- Liveness hiện tại thuộc nhóm **active PAD** (yêu cầu người dùng phối hợp thực hiện).
  Nâng cấp: thêm **passive PAD** dựa trên phân tích kết cấu (LBP) hoặc CNN binary classifier để phát hiện không cần tương tác.
- Không chống được **Deepfake realtime** (kẻ tấn công dùng mô hình sinh ảnh khớp với thử thách).
  Báo cáo đã nêu - giải pháp thật sự cần **NIR/Depth sensor** (như Apple Face ID).
- Chưa tích hợp **TLS**: production phải chạy sau reverse proxy HTTPS.
- Nếu cần độ chính xác cao hơn, có thể thay TinyFaceDetector bằng `ssd_mobilenetv1` (đã có sẵn trong `public/models/`) - đánh đổi tốc độ lấy độ chính xác.

---

## 12. Quản trị nhanh dữ liệu

### Xóa toàn bộ tài khoản (reset demo về trạng thái sạch)

Có 3 cách:

**Cách 1 - Dùng npm script (an toàn, có xác nhận)**

```bash
npm run wipe-db -- --yes
# Hoặc chạy không kèm --yes để xem trước số dòng sẽ xóa
npm run wipe-db
```

**Cách 2 - Xóa trực tiếp file SQLite (đơn giản nhất)**

```bash
rm -f server/db/face-auth.sqlite*
# Lần khởi động server kế tiếp sẽ tự tạo lại database trống
```

**Cách 3 - Xóa từng tài khoản qua trang Quản trị**

- Vào `http://localhost:3000/admin.html` → cột "Hành động" → bấm **Xóa**
- Lưu ý: không thể tự xóa chính mình, không thể xóa admin cuối cùng (đã có safeguard).

> Sau khi xóa sạch, người đăng ký đầu tiên sẽ tự động được gán role `admin`.

### Mở khóa tài khoản đang bị tạm khóa

```bash
# Cách 1: Đợi 5 phút - lockout tự hết hạn

# Cách 2: Vào trang Quản trị → bấm nút "Mở khóa" trong cột Hành động

# Cách 3: Lệnh CLI mở khóa tất cả tài khoản
node -e "const D=require('better-sqlite3'); \
const db=new D('server/db/face-auth.sqlite'); \
db.prepare('UPDATE users SET failed_count=0, locked_until=NULL').run(); \
console.log('Đã mở khóa tất cả tài khoản');"
```

> Tài khoản role `admin` được **miễn lockout** ngay từ đầu - không bao giờ cần mở khóa.

### Cấp lại quyền admin cho user

```bash
# Promote user "admin" lên admin
node -e "const D=require('better-sqlite3'); \
const db=new D('server/db/face-auth.sqlite'); \
const r=db.prepare(\"UPDATE users SET role='admin' WHERE username=?\").run('admin'); \
console.log('Đã promote', r.changes, 'tài khoản');"
```

---

## 13. Tác giả

| MSSV     | Họ và tên        |
| -------- | ------------------- |
| 52300200 | Trần Gia Hưng     |
| 52300199 | Nguyễn Minh Hưng  |
| 52300209 | Nguyễn Đăng Khoa |

License: MIT (chỉ phục vụ mục đích học tập).
