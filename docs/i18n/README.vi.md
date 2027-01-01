<div align="center">
  <h1>FloCafe</h1>
  <p>
    <a href="../../README.md">English</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.de.md">Deutsch</a> ·
    <a href="README.it.md">Italiano</a> ·
    <a href="README.tr.md">Türkçe</a> ·
    <a href="README.ru.md">Русский</a> ·
    <a href="README.hi.md">हिन्दी</a> ·
    <a href="README.bn.md">বাংলা</a> ·
    <a href="README.zh-CN.md">简体中文</a> ·
    <a href="README.zh-TW.md">繁體中文</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.ko.md">한국어</a> ·
    <a href="README.id.md">Bahasa Indonesia</a> ·
    <strong>Tiếng Việt</strong> ·
    <a href="README.th.md">ไทย</a> ·
    <a href="README.fil.md">Filipino</a> ·
    <a href="README.ar.md">العربية</a> ·
    <a href="README.ur.md">اردو</a>
  </p>
  <p><sub>Giao diện ứng dụng hỗ trợ <a href="../../docs/architecture/internationalization.md">32 ngôn ngữ</a> trên máy tính và web.</sub></p>
  <p><strong>Phần mềm bán hàng POS miễn phí, mã nguồn mở, ưu tiên ngoại tuyến cho quán cà phê, nhà hàng và bếp nhỏ.</strong></p>
  <p>
    <a href="https://flopos.com">Trang web</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases">Tải xuống</a> ·
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/issues">Báo lỗi</a>
  </p>
  <p>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/v/release/FreeOpenSourcePOS/FloCafe?label=latest%20release" alt="Phiên bản mới nhất"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/releases"><img src="https://img.shields.io/github/downloads/FreeOpenSourcePOS/FloCafe/total?label=release%20downloads" alt="Tổng lượt tải"></a>
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/LICENSE"><img src="https://img.shields.io/github/license/FreeOpenSourcePOS/FloCafe" alt="Giấy phép MIT"></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Windows, macOS và Linux">
    <a href="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml"><img src="https://github.com/FreeOpenSourcePOS/FloCafe/actions/workflows/ci.yml/badge.svg" alt="Trạng thái CI"></a>
  </p>
</div>

<p align="center">
  <img src="../../docs/images/flo-cafe-pos.webp" alt="Màn hình POS FloCafe hiển thị thực đơn quán cà phê, thanh điều hướng bên trái, trạng thái ca đang mở và đơn ăn tại chỗ" width="100%">
</p>

FloCafe chạy trực tiếp trên máy tính của cửa hàng. Đơn hàng, khách hàng, hóa đơn, tồn kho và bản sao lưu được lưu trong cơ sở dữ liệu SQLite cục bộ, giúp quầy thu ngân, màn hình bếp và máy in hóa đơn tiếp tục vận hành ổn định ngay cả khi mất kết nối Internet. Bạn không cần tài khoản đám mây cho các nghiệp vụ POS cốt lõi. Các tính năng mạng tùy chọn - như sao lưu Google Drive và Dropbox, gửi hóa đơn và tự động hóa qua WhatsApp, đặt món trực tuyến và QR tại bàn, báo cáo trực tiếp trên điện thoại FloConnect, trợ lý AI tùy chọn và báo cáo đám mây - đều tắt mặc định cho đến khi bạn chủ động bật.

## Tải FloCafe

Tải bộ cài đặt mới nhất từ [GitHub Releases](https://github.com/FreeOpenSourcePOS/FloCafe/releases) hoặc cài đặt qua kho ứng dụng của nền tảng:

<p>
  <a href="https://apps.apple.com/in/app/flo-cafe/id6763136018">
    <img src="https://img.shields.io/badge/Mac_App_Store-Download-black?logo=apple&style=for-the-badge" alt="Tải trên Mac App Store">
  </a>
  <a href="https://apps.microsoft.com/detail/9n1md6585p4q">
    <img src="https://img.shields.io/badge/Microsoft_Store-Download-0078D4?logo=microsoft&style=for-the-badge" alt="Tải từ Microsoft Store">
  </a>
  <a href="https://snapcraft.io/flocafe">
    <img src="https://img.shields.io/badge/Snap-Install-82BEA0?logo=snapcraft&logoColor=white&style=for-the-badge" alt="Cài đặt từ Snap Store">
  </a>
</p>

Bản phát hành gồm bộ cài Windows, tệp DMG cho macOS và các gói Linux AppImage, `.deb`, `.rpm` cùng Snap. Xem chi tiết cài đặt, cập nhật, thiết lập FUSE, quyền in ấn và khay hệ thống trên Linux tại [Cài đặt và hỗ trợ Linux](../../docs/linux.md).

### Yêu cầu hệ thống

| Yêu cầu | Tối thiểu |
| --- | --- |
| Hệ điều hành | Windows 10+, macOS 12+ hoặc bản phân phối Linux đang được hỗ trợ - chỉ 64-bit (x64 hoặc arm64) |
| Bộ nhớ | 4 GB RAM |
| Lưu trữ | 500 MB dung lượng trống, cộng thêm dung lượng cho bản sao lưu cục bộ |

Node.js chỉ cần thiết khi phát triển FloCafe, không cần để chạy bản phát hành đóng gói.

FloCafe không phát hành bộ cài 32-bit. Thiết bị chỉ chạy hệ điều hành 32-bit vẫn có thể dùng qua trình duyệt nhẹ trong mạng nội bộ (LAN) mà không cần cài ứng dụng máy tính:

- **Màn hình phụ hoặc máy POS bổ sung:** mở ứng dụng phục vụ (Server App) hoặc POS web trong mạng LAN.
- **Trạm màn hình bếp KDS:** mở địa chỉ KDS hiển thị trong hộp thoại Giới thiệu của ứng dụng (macOS: menu ứng dụng; Windows và Linux: **Trợ giúp**). KDS chạy trên cổng LAN riêng, có thể cấu hình qua `KDS_PORT`.
- **Bảng hiển thị đơn hàng cho khách:** ghép nối màn hình thứ hai qua LAN tại `/customer-display` để hiển thị các số đơn đang pha chế và sẵn sàng nhận món.

<details>
<summary>Gỡ cài đặt bản tải trực tiếp</summary>

Các bản cài từ Mac App Store và Microsoft Store cần được gỡ qua kho ứng dụng tương ứng hoặc hệ điều hành.

```sh
# macOS
curl -fsSL https://github.com/FreeOpenSourcePOS/FloCafe/releases/latest/download/uninstall-macos.sh -o uninstall-macos.sh
chmod +x uninstall-macos.sh
./uninstall-macos.sh
```

```powershell
# Windows PowerShell
irm https://github.com/FreeOpenSourcePOS/FloCafe/releases/latest/download/uninstall-windows.ps1 -OutFile uninstall-windows.ps1
powershell -ExecutionPolicy Bypass -File .\uninstall-windows.ps1
```

Cả hai tập lệnh đều hỏi có giữ lại dữ liệu ứng dụng hay không. Không chọn tùy chọn xóa dữ liệu trừ khi bạn thực sự muốn xóa cơ sở dữ liệu cục bộ và các bản sao lưu.

</details>

## Tính năng chính

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>POS quầy thu ngân tốc độ cao</h3>
      <p>Giao diện thanh toán tối ưu cho cảm ứng và bàn phím vào giờ cao điểm. Lọc danh mục, chuyển nhanh giữa ăn tại chỗ, mang đi, giao hàng và đơn trực tuyến, lưu tạm giỏ hàng, dùng chế độ xem bàn làm màn hình chính và thanh toán tiền mặt hoặc thẻ tức thì.</p>
      <p><a href="https://flopos.com/documentation/getting-started">Hướng dẫn bắt đầu &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/pos-checkout.gif" type="image/gif">
        <img src="../../docs/assets/showcase/pos-checkout.poster.jpg" alt="Quy trình thanh toán quầy POS FloCafe với chọn món và xác nhận thanh toán tiền mặt" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Kích cỡ, tùy chọn và số lượng topping</h3>
      <p>Tùy biến từng đồ uống và món ăn với biến thể kích cỡ, nhóm tùy chọn bắt buộc hoặc tự chọn, số lượng cho từng món thêm (loại sữa, thêm shot espresso, siro), chỉnh giá món và ghi chú chế biến cho bếp.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/addon-modifiers.gif" type="image/gif">
        <img src="../../docs/assets/showcase/addon-modifiers.poster.jpg" alt="Bảng chọn kích cỡ và topping của FloCafe cho cỡ ly, sữa yến mạch và thêm shot espresso" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Màn hình bếp thời gian thực (KDS)</h3>
      <p>Giữ nhân viên bếp và quầy pha chế đồng bộ trên bảng phiếu LAN độc lập. Chuyển phiếu từ Chờ làm sang Đang làm và Sẵn sàng theo dạng Kanban hoặc thẻ, phân luồng theo trạm hoặc danh mục, theo dõi đồng hồ chế biến và phát âm báo.</p>
      <p><a href="https://flopos.com/documentation/kitchen-display">Hướng dẫn màn hình bếp &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/kds-kanban.gif" type="image/gif">
        <img src="../../docs/assets/showcase/kds-kanban.poster.jpg" alt="Bảng Kanban màn hình bếp KDS độc lập của FloCafe theo dõi tiến độ chế biến đơn" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Quản lý bàn trực quan và sơ đồ tầng tương tác</h3>
      <p>Thiết kế nhiều tầng và khu vực bằng thao tác kéo thả bàn. Theo dõi bàn trống, có khách và đã đặt trước, xem thời gian ngồi, chuyển đơn giữa các bàn và mở hóa đơn chỉ với một chạm.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/floorplan-tables.gif" type="image/gif">
        <img src="../../docs/assets/showcase/floorplan-tables.poster.jpg" alt="Sơ đồ tầng tương tác của FloCafe hiển thị bàn ăn và trạng thái phục vụ theo thời gian thực" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Ứng dụng gọi món di động cho phục vụ</h3>
      <p>Nhận đơn ngay tại bàn từ mọi điện thoại hoặc máy tính bảng trong mạng LAN qua cổng <code>3003</code>. Nhân viên duyệt thực đơn, chọn kích cỡ và topping, thêm ghi chú bếp và gửi phiếu trực tiếp vào bếp.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/server-app.gif" type="image/gif">
        <img src="../../docs/assets/showcase/server-app.poster.jpg" alt="Ứng dụng di động dành cho nhân viên phục vụ FloCafe gọi món ngay tại bàn" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Tách hóa đơn và thanh toán nhiều phương thức</h3>
      <p>Chia hóa đơn đều theo số khách hoặc tách theo từng món thành các phiếu riêng, kết hợp tiền mặt, thẻ, phương thức thanh toán tùy chỉnh và đổi điểm thành viên trên cùng một đơn với tự động tính số dư và tiền thối.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/split-payments.gif" type="image/gif">
        <img src="../../docs/assets/showcase/split-payments.poster.jpg" alt="Hộp thoại tách thanh toán FloCafe chia hóa đơn cho nhiều người và nhiều phương thức" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Hộp thư đơn trực tuyến và gọi món QR tại bàn</h3>
      <p>Nhận đơn của khách từ mã QR tại bàn hoặc tên miền riêng qua <a href="../../gateway/README.md">cổng đặt hàng</a> mã nguồn mở. Xem trước đơn mới cùng yêu cầu gọi phục vụ hoặc tính tiền, chỉnh sửa hay duyệt vào POS và hỗ trợ thanh toán trực tuyến hoặc liên kết và mã QR xác nhận thủ công (UPI, PIX, PromptPay).</p>
      <p><a href="../../docs/guides/hosting-the-gateway.md">Hướng dẫn cổng đặt hàng &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/channel-orders.gif" type="image/gif">
        <img src="../../docs/assets/showcase/channel-orders.poster.jpg" alt="Hộp thư đơn trực tuyến và QR tại bàn FloCafe hiển thị đơn mới và yêu cầu hỗ trợ bàn" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Bảng điều khiển doanh thu, ca làm và báo cáo Z</h3>
      <p>Theo dõi doanh thu theo ngày, tháng hoặc khoảng thời gian tùy chọn, xu hướng đơn hàng, món bán chạy và tỷ trọng phương thức thanh toán. Đóng ca và kết sổ cuối ngày với báo cáo Z bản in hoặc qua WhatsApp cùng tệp xuất kế toán XLSX, CSV và PDF.</p>
      <p><a href="../../docs/reference/daily-sales-export.md">Tài liệu xuất doanh thu ngày &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/sales-dashboard.gif" type="image/gif">
        <img src="../../docs/assets/showcase/sales-dashboard.poster.jpg" alt="Bảng điều khiển doanh thu FloCafe với số liệu doanh thu, biểu đồ theo giờ, quản lý ca và xuất báo cáo" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Nguyên liệu, định lượng công thức và tồn kho</h3>
      <p>Theo dõi nguyên liệu và vật tư quán cà phê với cảnh báo sắp hết hàng, gắn công thức và hệ số định lượng cho sản phẩm và kích cỡ để tự động trừ kho khi bán, đồng thời ghi nhận nhập hàng, hao hụt và kiểm kê thủ công.</p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/recipe-inventory.gif" type="image/gif">
        <img src="../../docs/assets/showcase/recipe-inventory.poster.jpg" alt="Quản lý kho FloCafe với nguyên liệu, định lượng công thức và nhật ký biến động tồn kho" width="100%">
      </picture>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>In hóa đơn nhiệt và phiếu bếp</h3>
      <p>In hóa đơn, phiếu thuế, báo cáo Z và phiếu bếp trên máy in nhiệt hoặc máy in kim khổ 58mm và 80mm qua USB, LAN TCP, hàng đợi hệ điều hành và WebUSB - hỗ trợ bố cục song ngữ, logo cửa hàng, kết xuất raster cho chữ viết phức tạp và mẫu in tùy chỉnh.</p>
      <p><a href="https://flopos.com/documentation/printers">Hướng dẫn cài đặt máy in &rarr;</a></p>
    </td>
    <td width="50%">
      <picture>
        <source srcset="../../docs/assets/showcase/thermal-printing.gif" type="image/gif">
        <img src="../../docs/assets/showcase/thermal-printing.poster.jpg" alt="Giao diện kiểm tra máy in nhiệt FloCafe cho hóa đơn 58mm và 80mm cùng phiếu bếp KOT" width="100%">
      </picture>
    </td>
  </tr>
</table>

### Các tính năng tích hợp sẵn khác

- **Kiến trúc ưu tiên ngoại tuyến và Chế độ Ngoại tuyến:** Lưu trữ SQLite cục bộ với cơ chế tự động di chuyển lược đồ, bảo vệ fail-closed và công tắc Chế độ Ngoại tuyến do chủ cửa hàng kiểm soát nhằm ngắt mọi kết nối ra ngoài tùy chọn trong khi thiết bị LAN vẫn hoạt động bình thường.
- **Bảng hiển thị đơn hàng cho khách (`/customer-display`):** Màn hình phụ LAN ghép nối bằng mã bảo mật, hiển thị số đơn Đang chuẩn bị và Sẵn sàng nhận món theo thời gian thực.
- **Chế độ Demo và Hướng dẫn tương tác:** Môi trường [Chế độ Demo](../../docs/architecture/demo-mode.md) tách biệt để đào tạo nhân viên (dùng quán mẫu hoặc sao chép thực đơn cửa hàng với máy in ảo), kèm chuyến tham quan hướng dẫn và danh sách kiểm tra bắt đầu.
- **Trợ lý AI tùy chọn:** Tắt mặc định; kết nối OpenRouter, điểm cuối HTTPS tương thích OpenAI hoặc mô hình cục bộ trong LAN để gợi ý nội dung và chỉnh sửa thực đơn có thể xem trước và hoàn tác, hoàn toàn không chạm tới thanh toán, hoàn tiền hay phân quyền nhân viên. Xem [Trợ lý AI](../../docs/architecture/ai-assistant.md).
- **Báo cáo trực tiếp di động FloConnect:** Ghép nối điện thoại chủ quán bằng mã QR hoặc mã xác minh để xem báo cáo doanh thu, khung giờ, mặt hàng và thanh toán được mã hóa đầu cuối (`AES-256-GCM`) mà không mở POS ra Internet. Xem [Giao thức FloConnect](../../docs/reference/connect-protocol.md).
- **Sao lưu hợp nhất và thực đơn QR trên Google Drive:** Tự động tạo ảnh chụp trước khi nâng cấp cơ sở dữ liệu, bản sao an toàn cục bộ, sao lưu định kỳ lên Google Drive và Dropbox, cùng xuất bản thực đơn PDF QR lên Google Drive chỉ với một lần nhấp.
- **Hóa đơn và tự động hóa WhatsApp:** Gửi hóa đơn điện tử, báo cáo Z cuối ngày định kỳ cho chủ quán và tin nhắn chăm sóc khách hàng tùy cấu hình có khung giờ yên lặng, giới hạn tuần và tự động hủy đăng ký.
- **HTTPS nội bộ an toàn trên LAN:** Tích hợp tổ chức chứng thực cục bộ và hướng dẫn tin cậy (`/trust`) giúp trình duyệt LAN có nguồn HTTPS để in nhiệt trực tiếp qua WebUSB mà không cần proxy bên ngoài.
- **Phân quyền chi tiết và nhật ký kiểm toán:** Các vai trò Chủ cửa hàng, Quản lý, Thu ngân, Phục vụ và Bếp trưởng với quyền tùy chỉnh, bảo vệ Master PIN, chuyển nhanh tài khoản bằng PIN và lịch sử kiểm toán đầy đủ có tìm kiếm.
- **Nhiều quầy, đơn đặt lịch và quản lý chi phí:** Tách riêng máy nhận đơn và máy thu ngân trong LAN, đơn hẹn trước thời gian, theo dõi chi phí, quản lý khách hàng CRM và điểm thưởng, chế độ tối với màu nhấn, cùng Integration API cục bộ hỗ trợ webhook.
- **Bản địa hóa toàn cầu và gói thuế có chữ ký:** 32 ngôn ngữ giao diện (bao gồm RTL cho tiếng Ả Rập, Ba Tư và Urdu), 245 hồ sơ quốc gia trên 153 loại tiền tệ, gói thuế quốc gia dạng dữ liệu có chữ ký và bộ quy tắc thuế thủ công cục bộ.

## Trạng thái dự án

FloCafe đang được phát triển tích cực và sử dụng trong các cửa hàng thực tế. An toàn dữ liệu khách hàng và nâng cấp được đặt lên hàng đầu với cơ chế di chuyển cơ sở dữ liệu rõ ràng, sao lưu tự động trước nâng cấp và quy trình khôi phục thảm họa. Một số giao diện nội bộ và tích hợp vẫn tiếp tục được hoàn thiện theo quá trình phát triển.

## Thiết kế ưu tiên ngoại tuyến

Nghiệp vụ POS cốt lõi và dữ liệu cục bộ được thiết kế ưu tiên ngoại tuyến. Nhận đơn, tính tiền, điều phối KDS, quản lý tồn kho và in hóa đơn không phụ thuộc vào Internet hay dịch vụ đám mây bên ngoài.

- **Vị trí dữ liệu:** Cơ sở dữ liệu SQLite và bản sao lưu cục bộ nằm trong thư mục dữ liệu người dùng của hệ điều hành, tách biệt với tệp cài đặt ứng dụng. Cập nhật thông thường không xóa dữ liệu này. Hãy sao lưu thủ công trước khi cài lại, chuyển máy hoặc đổi kênh phân phối.
- **Sao lưu trước nâng cấp:** FloCafe tự động tạo bản sao lưu có dấu thời gian trước khi chạy các bản di chuyển lược đồ cơ sở dữ liệu.
- **Tính năng mạng tùy chọn:** Sao lưu Google Drive và Dropbox, gửi WhatsApp, cổng đặt hàng trực tuyến, báo cáo trực tiếp FloConnect, trợ lý AI tùy chọn và báo cáo đám mây chỉ kết nối mạng khi chủ cửa hàng cấu hình và kích hoạt rõ ràng.

## Ngôn ngữ và hỗ trợ khu vực

FloCafe bao gồm bản dịch giao diện cho 32 ngôn ngữ (gồm hỗ trợ RTL cho tiếng Ả Rập, Ba Tư và Urdu). Ngôn ngữ giao diện độc lập với quốc gia, tiền tệ và quy tắc thuế của cửa hàng. Để đóng góp bản dịch hoặc thêm ngôn ngữ mới, xem [hướng dẫn quốc tế hóa và dịch thuật](../../docs/architecture/internationalization.md).

FloCafe đi kèm 245 hồ sơ quốc gia phủ 153 loại tiền tệ, hỗ trợ định dạng khu vực và tùy chỉnh múi giờ trong Cài đặt. Danh sách đầy đủ có tại [README.md](../../README.md#languages-and-regional-support).

## Hỗ trợ thuế

FloCafe tích hợp bộ tính thuế tổng quát và hỗ trợ các gói thuế quốc gia chỉ chứa dữ liệu, có chữ ký và phiên bản cho quy tắc khu vực, nhóm thuế và cách làm tròn, đồng thời cho phép tự thiết lập thuế thủ công cục bộ.

> **Lưu ý:** FloCafe là phần mềm, không phải tư vấn pháp lý hay thuế. Các gói thuế và công cụ cấu hình không tự thân chứng nhận việc tuân thủ quy định địa phương; đơn vị vận hành chịu trách nhiệm kiểm tra các yêu cầu áp dụng cho doanh nghiệp của mình.

Xem chi tiết về tạo, kiểm thử và cấu trúc gói thuế tại [hướng dẫn phát triển gói thuế](../../docs/reference/tax-packs.md).

## Phát triển

Môi trường phát triển cục bộ yêu cầu Node.js 22.22.2 trở lên:

```sh
git clone https://github.com/FreeOpenSourcePOS/FloCafe.git
cd FloCafe
npm install
npm run dev
```

`npm run dev` giải phóng các cổng phát triển còn tồn đọng, biên dịch frontend tĩnh cùng backend TypeScript và khởi chạy Electron. Các lệnh hữu ích khác: `npm run lint`, `npm test`, `npm run test:e2e:browser`, `npm run i18n:check` và `npm run docs:check`.

### Kiến trúc

```text
Tiến trình chính Electron
├── API Express, giao diện POS tĩnh và WebSocket    :3001 (+ HTTPS LAN tùy chọn)
├── Máy chủ màn hình bếp độc lập (KDS)              :3002 (+ HTTPS LAN tùy chọn)
├── Máy chủ proxy ứng dụng phục vụ (Server App)     :3003 (+ HTTPS LAN tùy chọn)
├── Cơ sở dữ liệu SQLite, di chuyển, in ấn và dịch vụ AI / sao lưu tùy chọn
└── Trình kết nối một chiều ra ngoài (cổng đặt hàng và relay FloConnect, tắt mặc định)
                 ↕ HTTP và WebSocket
Trình kết xuất Next.js 16 / React 19
└── Xuất tĩnh (máy tính), trạng thái phía máy khách Zustand và 32 ngôn ngữ
```

Cổng đặt hàng tham chiếu độc lập nằm tại [`gateway/`](../../gateway/README.md), còn nhân in ấn thuần túy không phụ thuộc dùng chung giữa `main/` và `frontend/` nằm tại [`shared/print/`](../../shared/print/README.md). Xem quy trình phát triển, tiêu chuẩn mã nguồn và kiểm thử chi tiết tại [CONTRIBUTING.md](../../CONTRIBUTING.md).

## Đóng góp

Chúng tôi hoan nghênh mọi đóng góp. Vui lòng đọc [CONTRIBUTING.md](../../CONTRIBUTING.md) trước khi bắt đầu:

- **Sửa lỗi nhỏ, cải thiện tài liệu và bài kiểm thử tập trung** có thể bắt đầu ngay.
- **Tính năng mới, thay đổi lược đồ cơ sở dữ liệu và tái cấu trúc kiến trúc** cần trao đổi và được nhóm bảo trì chấp thuận trước khi triển khai.

## Trợ giúp và tài liệu

- **Mục lục tài liệu:** [docs/README.md](../../docs/README.md)
- **Hướng dẫn máy in và xử lý sự cố:** [docs/printers.md](../../docs/printers.md)
- **Cài đặt và hỗ trợ Linux:** [docs/linux.md](../../docs/linux.md)
- **Quốc tế hóa và dịch thuật:** [docs/architecture/internationalization.md](../../docs/architecture/internationalization.md)
- **Chế độ Demo:** [docs/architecture/demo-mode.md](../../docs/architecture/demo-mode.md)
- **Cổng đặt hàng trực tuyến:** [docs/guides/hosting-the-gateway.md](../../docs/guides/hosting-the-gateway.md)
- **Kiến trúc thanh toán trực tuyến:** [docs/architecture/online-payments.md](../../docs/architecture/online-payments.md)
- **Thiết lập sao lưu Google Drive và Dropbox:** [docs/google-drive-setup.md](../../docs/google-drive-setup.md) · [docs/dropbox-setup.md](../../docs/dropbox-setup.md)
- **Báo lỗi và đề xuất tính năng:** [GitHub Issues](https://github.com/FreeOpenSourcePOS/FloCafe/issues)
- **Câu hỏi chung và thảo luận:** [GitHub Discussions](https://github.com/FreeOpenSourcePOS/FloCafe/discussions)

## Giấy phép

FloCafe là phần mềm mã nguồn mở phát hành theo [Giấy phép MIT](../../LICENSE).
