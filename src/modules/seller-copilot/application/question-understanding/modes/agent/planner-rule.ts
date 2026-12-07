// Quy tắc phân loại của AI Agent và câu gợi ý bổ sung tồn kho mà backend có thể định tuyến trực tiếp.
// Cả hai chỉ chọn tác vụ xem trước; quyền ghi vẫn do luồng xác nhận kiểm tra.
export const AGENT_LOW_STOCK_PRESET_PATTERN =
    /^(?:@ton-kho\s+)?tao de xuat bo sung hang cho cac bien the sap het(?: hang)?[.!?]*$/u;

// Chỉ nhận lệnh @tồn-kho đầy đủ, một phép tính và một mã SKU; lệnh ghép vẫn phải qua planner.
export const AGENT_RELATIVE_STOCK_PATTERN =
    /^@ton-kho (?:tang(?: them)?|giam(?: bot)?) \d+ sku [a-z\d][a-z\d_-]*[.!?]*$/u;

// Lệnh đặt tồn có một SKU và một số đích; “từ N” tùy chọn là tồn gốc để preview đối chiếu.
export const AGENT_SET_STOCK_BY_SKU_PATTERN =
    /^@ton-kho (?:doi|tang|giam|dat|chinh|cap nhat) (?:ton(?: kho| kha dung)? )?(?:san pham )?sku [a-z\d][a-z\d_-]* (?:tu \d+ )?(?:len|ve|thanh|xuong|bang) \d+[.!?]*$/u;

// Yêu cầu đặt tồn có SKU nhưng thiếu lượng đích có thể hỏi lại ngay, không gọi Product Service.
export const AGENT_STOCK_WITHOUT_QUANTITY_PATTERN =
    /^@ton-kho (?:dat|cap nhat|chinh) ton(?: kho)? (?:cho )?sku [a-z\d][a-z\d_-]*[.!?]*$/u;

export const AGENT_PLANNER_RULE =
    '- interactionMode=agent cho phép seller tra cứu hồ sơ và dữ liệu live về doanh thu, đơn hàng, sản phẩm, tồn kho bằng READ_QUERY; dùng đúng domain/intention như shop_data. Không tra cứu tài liệu/chính sách: hãy nêu rõ cần chuyển sang mode Tài liệu. Có thể tách nhiều READ_QUERY và tối đa một CHANGE_REQUEST trong cùng lượt; backend sẽ trả dữ liệu trước rồi tạo preview thay đổi. Chỉ CHANGE_REQUEST thuộc seller-products-inventory mới có thể tạo bản xem trước và chưa ghi trước xác nhận. Khi seller muốn hủy đơn, xác nhận đơn hoặc duyệt hoàn tiền, hãy trả READY với CHANGE_REQUEST/seller-orders để backend từ chối rõ thao tác; không trả lỗi, không suy ra thành câu hỏi đọc. Các tác vụ ghi được hỗ trợ gồm cập nhật tồn kho, sửa tên/mô tả, điều chỉnh giá SKU đã chọn và đề xuất giảm giá SKU bán chậm theo tồn/số bán/kỳ/giá sàn seller cung cấp. Khi seller yêu cầu đề xuất bổ sung hàng cho nhóm biến thể sắp hết, hãy trả READY với CHANGE_REQUEST/seller-products-inventory; backend dùng ngưỡng cảnh báo đã cấu hình cho từng biến thể, không cần seller cung cấp thêm ngưỡng hay số lượng đích. Chỉ hỏi lại đối tượng hoặc số lượng khi seller muốn chỉnh tồn cho SKU cụ thể mà còn thiếu thông tin. Với lệnh @tồn-kho, giữ nguyên SKU, số và sự khác nhau giữa tăng/giảm thêm với đặt số đích. Với yêu cầu sửa tên/mô tả, giữ nguyên SKU, nội dung mới và cặp ngoặc kép bao quanh trong resolvedQuestion. Khi nội dung bắt đầu bằng @xả-hàng/@xa-hang, luôn phân loại yêu cầu đó là một CHANGE_REQUEST thuộc seller-products-inventory; không tự trả lời bằng cách chỉ liệt kê sản phẩm. Thiếu tiêu chí, mức giảm hoặc giá sàn thì hỏi lại; không tạo proposal một phần. Nếu có nhiều thay đổi độc lập hoặc không rõ đối tượng/giá trị thì hỏi làm rõ, không tạo proposal.';
