# Tạo ảnh trên Studio cục bộ

Bản xem trước cục bộ (Local preview) mặc định sử dụng các nhà cung cấp dịch vụ đám mây, nhưng cũng có thể kết nối với **ComfyUI** hoặc **stable-diffusion.cpp** chạy ngay trên máy tính của bạn. Cả hai giao diện studio đều dùng chung một bộ thiết lập nhà cung cấp.

## Bắt đầu với ComfyUI và một ảnh tham chiếu

1. Khởi chạy ComfyUI, địa chỉ mặc định là `http://127.0.0.1:8188`. Từ thư mục gốc của kho lưu trữ PoseWear, chạy lệnh `npm ci` và `npm start`.
2. Mở [Studio cục bộ](http://127.0.0.1:8787/#studio), vào phần cài đặt nhà cung cấp, chọn **「ComfyUI」** và nhấn **「Kiểm tra kết nối」** (Test Connection). Từ danh sách trả về, chọn một checkpoint tương thích đã được cài đặt và nhấn lưu.
3. Trong chế độ **「Tạo ảnh」** (Generate), chọn một bộ trang phục, đặt khung hình thành **「Tự động」** (Auto) hoặc chọn tỷ lệ mong muốn để bắt đầu tạo ảnh từ hình mẫu này. Bạn cũng có thể chọn một món trang phục từ studio nổi (floating studio) để tạo.

Quy trình làm việc (workflow) tích hợp sẵn sẽ tải checkpoint bạn đã chọn trên giao diện và sử dụng một ảnh tham chiếu. Nếu chọn khung hình 「Tự động」, hệ thống sẽ giữ nguyên tỷ lệ của ảnh tham chiếu; nếu chọn tỷ lệ thủ công, ảnh sẽ được cắt ở chính giữa cho khớp với khung hình tương ứng. [Xem workflow](comfyui/img2img-api.json)

### Tùy chỉnh workflow đa ảnh tham chiếu

Nếu muốn sử dụng đồng thời hình ảnh nhân vật, trang phục và tư thế, hãy tự kết nối workflow nhiều ảnh của riêng bạn trong ComfyUI, đặt tiêu đề cho các node theo bảng dưới đây, xuất ra file JSON định dạng API, sau đó khởi động lại PoseWear.

```sh
POSEWEAR_LOCAL_ENGINE=comfyui \
POSEWEAR_COMFY_WORKFLOW=/absolute/path/to/workflow-api.json \
npm start
```

| Tiêu đề Node | Cách Studio sử dụng |
| --- | --- |
| `PoseWear Prompt` | Ghi câu lệnh (prompt) cuối cùng vào đầu vào `text` của node này. |
| `PoseWear Image 1`, `PoseWear Image 2` … | Liên kết theo thứ tự với các node `LoadImage`. Thứ tự đầu vào là: nhân vật, trang phục, tư thế, biểu cảm và các tài nguyên khác. Số lượng node phải khớp với số lượng ảnh thực tế được truyền vào trong lần tạo đó. |
| `PoseWear Output` | Đọc một hình ảnh được tạo ra từ node đầu ra này. |
| `PoseWear Size` (Tùy chọn) | Ghi giá trị `width` (chiều rộng) và `height` (chiều cao) khi chọn khung hình chỉ định. Khung hình tự động sẽ dùng thiết lập kích thước mặc định của workflow. |
| `PoseWear Seed` (Tùy chọn) | Ghi một hạt giống ngẫu nhiên (random seed) mới vào đầu vào `seed` của node này. |

Việc hủy tạo ảnh sẽ dừng trạng thái chờ của studio và cố gắng xóa tác vụ hiện đang nằm trong hàng đợi. Các tác vụ đang được xử lý trực tiếp trên GPU có thể vẫn tiếp tục chạy cho đến khi hoàn tất. Các tệp đầu vào đã tải lên và ảnh được tạo ra sẽ được lưu giữ theo chính sách lưu trữ riêng của ComfyUI. [Định tuyến phía máy chủ ComfyUI](https://docs.comfy.org/development/comfyui-server/comms_routes)

### Khởi chạy nhanh 1-click trên macOS (ComfyUI + PoseWear)

Trong thư mục gốc của kho lưu trữ đã có sẵn 2 tệp khởi chạy nhanh cho macOS (nhấn đúp từ Finder hoặc kéo vào Dock):

- **`start-posewear-comfyui.command`**: khởi chạy ComfyUI (`127.0.0.1:8188`) nếu chưa chạy, khởi chạy PoseWear (`127.0.0.1:8787`) với workflow đa ảnh mặc định (`posewear-flux2-klein-3ref-api.json`, có thể ghi đè qua biến `POSEWEAR_COMFY_WORKFLOW`), và tự mở `http://127.0.0.1:8787/#studio`.
- **`stop-posewear-comfyui.command`**: dừng cả PoseWear và ComfyUI.

Log tiến trình chạy nền nằm tại `/tmp/posewear-comfyui.log` và `/tmp/posewear-preview.log`.

## stable-diffusion.cpp

Sử dụng `sd-server` có cung cấp giao diện chỉnh sửa ảnh, đồng thời tải các model có hỗ trợ ảnh tham chiếu. Dịch vụ mặc định chạy tại địa chỉ `127.0.0.1:1234`.

```sh
npm ci
POSEWEAR_LOCAL_ENGINE=sd-cpp npm start
```

Studio kiểm tra kết nối thông qua `/v1/models`; khi có ảnh tham chiếu, mỗi ảnh sẽ được truyền dưới dạng một trường `image[]` tới `/v1/images/edits`, còn nếu chỉ dùng câu lệnh văn bản thuần túy thì sẽ gọi qua `/v1/images/generations`. Model và phiên bản build sẽ quyết định số lượng ảnh tham chiếu có thể dùng cũng như chất lượng ảnh đầu ra. [Tài liệu API của sd-server](https://github.com/leejet/stable-diffusion.cpp/blob/master/examples/server/api.md)

### Thời gian tham khảo trên GPU tích hợp (Đo thực tế từ cộng đồng)

Hiệu năng tham khảo trên GPU tích hợp AMD 780M + backend Vulkan (số liệu thực tế từ Issue #23):

| Model | Độ phân giải | Tạo ảnh thuần văn bản (Text-to-Image) | Kèm 1 ảnh tham chiếu |
| --- | --- | --- | --- |
| SD 1.5 | `512×768` | ~20 giây | ~1 phút |
| Flux-2-Klein-4B-Q4_K_S | `1024×1024` | ~1 phút | Hơn 2 phút |

Trên các thiết bị cục bộ bị giới hạn về dung lượng VRAM hoặc băng thông bộ nhớ, khuyến nghị nên ưu tiên sử dụng **một ảnh tham chiếu duy nhất** (đặc biệt là bản đồ tư thế chiều sâu kết hợp với câu lệnh) để đạt độ ổn định và tốc độ nhanh hơn so với việc đưa vào nhiều ảnh cùng lúc.

Cả hai engine đều có thể chỉ định cổng loopback khác thông qua biến môi trường `POSEWEAR_LOCAL_URL`. Studio sẽ gửi câu lệnh và hình ảnh đã chọn tới dịch vụ cục bộ thông qua tiến trình xem trước trên máy. Quá trình tải thư viện ảnh công khai lần đầu vẫn yêu cầu kết nối mạng. [GitHub Issue #23](https://github.com/atuizz/posewear/issues/23)