# Mô phỏng Điếu Thuốc 3D — Phần Hiệu Ứng VFX (Khói, Tia Lửa, Tàn Rơi)

## 1. Cách chạy demo

1. Mở terminal tại thư mục gốc dự án và chạy server cục bộ:
   ```bash
   python dev_server.py
   ```
   *(Server chạy tại `http://127.0.0.1:8000` với `Cache-Control: no-store` và hỗ trợ lưu cấu hình JSON qua nút **Lưu JSON**).*
   - Nếu chỉ xem mô phỏng không cần lưu JSON, có thể dùng: `python -m http.server 8000 --bind 127.0.0.1`.
2. Mở trình duyệt truy cập: `http://127.0.0.1:8000`

## 2. Cách chạy kiểm thử (Unit Tests)

```bash
node --check smoke.js
node --check sparks.js
node --check ash.js
node --check main.js
node tests/vfx.test.mjs
```

## 3. Cấu trúc các file mới / cập nhật thuộc phần VFX

- `smoke.js` (`SmokeSystem`): khói đa luồng trên bề mặt than (5–8 luồng), lập lịch pha bất quy tắc, gió có hướng/độ lệch, mô hình cháy theo `oxygenLevel` / gió ngược / `burnProgress`, va chạm collider viên nang (`setColliderCapsule`), shader curl-flowmap 2 pha & Beer-Lambert.
- `sparks.js` (`SparkSystem`) + `assets/ember-spark/`: tia lửa dùng `three.quarks@0.18.0` + sprite sheet `beanfx` 6×6 (4 biến thể gọn, tuổi thọ `0.30–0.80s`), tách 35% rơi sớm / 65% bật nhẹ, 3 giai đoạn ngắt nhịp độc lập FPS.
- `ash.js` (`AshSystem`): tàn rơi 3D thủ tục (`InstancedMesh` 72 slot, 3 biến thể cục/vảy/vụn), hỗ trợ `triggerAshFall()`, tự rụng theo `burnProgress`, rung lắc mạnh và rụng ngẫu nhiên.
- `dev_server.py` & `smoke-settings.json`: phục vụ static + tự nạp/lưu tham số từ bảng `lil-gui`.
- `tests/vfx.test.mjs`: kiểm thử logic, PRNG độc lập FPS, cháy/gió/tia lửa/tàn rơi và giải phóng tài nguyên.

## 4. Ghi chú tích hợp cho TV1 và TV3

### Cho TV1 (`cigarette.js`)
- **Hệ tọa độ chuẩn:** Đầu than mới châm nằm tại `(0, 0, 0)`, thân điếu kéo về `-X`.
- **API cần cung cấp trên `cigaretteGroup` (`createCigarette()`):**
  - `getTipWorldPosition(targetVector)`: cập nhật tọa độ thế giới hiện tại của đầu than đang lùi dần về lọc vào `targetVector` (trong `main.js` đã tự fallback về `getWorldPosition` nếu chưa có hàm này).
  - `burnProgress` (`0.0` mới châm -> `1.0` cháy hết): `main.js` đọc thuộc tính này mỗi frame để đồng bộ giảm khói/tia lửa và tự rụng tàn ở `smokeSystem`, `sparkSystem`, `ashSystem`.
  - `resetCigarette()`: khôi phục điếu mới khi người dùng bấm **Châm điếu mới**.

### Cho TV3 (`index.html`, `main.js`, UI)
- **Importmap trong `index.html`:** giữ đồng bộ `three@0.187.0`, `three.quarks@0.18.0` và `quarks.core@0.18.0` cùng trỏ `unpkg` (không dùng jsDelivr `+esm` cho `three.quarks` để tránh nạp trùng 2 runtime Three.js).
- **Vòng lặp `animate()` (`main.js`):**
  - Cập nhật `cigaretteGroup` -> lấy `emitterPos` -> đồng bộ `burnProgress` -> truyền `emitterPos` vào `smokeSystem`, `sparkSystem`, `ashSystem` -> truyền `heatFactor` (`smokeSystem.getHeatFactor()`) và `windVector` (`smokeSystem.getWindVector()`) sang `sparkSystem` & `ashSystem`.
- **Nút giao diện & Mặt sàn/gạt tàn:**
  - Nút **Gạt tàn** gọi `smokeSystem.triggerAshFall()`.
  - Nút **Châm điếu mới** gọi `reset()` trên cả `cigaretteGroup`, `smokeSystem`, `sparkSystem`, `ashSystem`.
  - Khi cảnh có mặt bàn/gạt tàn ở độ cao `y`, gọi `ashSystem.setGroundY(y)` để tàn rơi chạm mặt và dừng nghỉ trước khi tan (mặc định là `null` nên tàn rơi xuống dưới rồi tự thu hồi).
