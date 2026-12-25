# MINI60HE MAX – trang cài đặt và bản vá firmware

Dự án không chính thức cho bàn phím AULA MINI60HE MAX (USB `0C45:80A1`). Không liên quan tới AULA.

**Mở trang:** https://kida7.github.io/mini60he-max-fw/ (Chrome hoặc Edge trên máy tính)

## Nạp hoặc cập nhật firmware

1. Kết nối bàn phím bằng dây USB hoặc dongle 2.4G. Bluetooth còn thử nghiệm, xem bên dưới.
2. Mở [mục Firmware](https://kida7.github.io/mini60he-max-fw/#/firmware), bấm **Kết nối**, rồi **Nạp bản vá** hoặc **Cập nhật**.
3. Bàn phím nhận bản mới trong lúc vẫn chạy, rồi tự khởi động lại. Cài đặt, macro và hiệu chuẩn được giữ nguyên.

Cách này cần firmware V1.53 (gốc hoặc đã vá). Với bản khác, để quay về bản gốc, hoặc khi bàn phím kẹt không gõ được, dùng **Nạp bằng chế độ nạp** hoặc **Nạp từ tệp** trong cùng mục. Hai cách đó cần dây USB và làm mất macro.

## Bluetooth (thử nghiệm)

Cần bản vá 5 trở lên, nạp một lần qua dây hoặc 2.4G, và một chương trình nhỏ trên Windows. Bấm nút **Bluetooth** trên trang rồi làm theo hướng dẫn. Đường này chậm hơn nhiều, và chưa thử với bản vá 5 trên bàn phím thật.

## Rủi ro

Nạp firmware có thể làm hỏng bàn phím, bạn tự chịu rủi ro. Mọi cách nạp mới được thử trong bộ mô phỏng chạy mã firmware, chưa thử trên bàn phím thật. Đừng tắt bàn phím hay ngắt điện trong lúc cập nhật. Lần cập nhật đầu tiên có một khoảnh khắc rất ngắn mà mất điện có thể làm bàn phím không khởi động được.

Tệp trong `docs/firmware` là firmware V1.53 của hãng đã sửa. Bản quyền phần gốc thuộc về hãng.

Phông chữ: Be Vietnam Pro và Saira (giấy phép OFL, xem `docs/font/`). Ảnh bàn phím lấy từ [Zestro Gaming](https://zestrogaming.com/wp-content/uploads/2026/12/aula-mini60-he-max-01.jpg), bản quyền thuộc về chủ ảnh.

Lỗi và góp ý: xem mục Issues.
