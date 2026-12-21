// Giải thích giới hạn dữ liệu live đã biết trước khi bộ phân loại nhầm sang một KPI hoặc hướng dẫn đổi mode.
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';

// Chỉ nhận yêu cầu đơn lẻ về thông tin ngoài nguồn mà BinGPT hỗ trợ; câu hỏi chung về quy trình vẫn để planner xử lý.
export function resolveShopDataCapabilityLimit(
    question: string,
): string | undefined {
    const text = normalizeSellerCommandText(question);
    if (
        /\?\s*\S|\b(?:va|dong thoi) (?:cho|xem|bao|liet ke|thong ke|kiem tra)\b/u.test(
            text,
        )
    )
        return undefined;

    if (
        /\b(?:ghi co|(?:ve|vao|den) (?:tai khoan|ngan hang))\b/u.test(text) &&
        /\b(?:rut tien|lan rut|chuyen tien|tien hoan|hoan tien|lan hoan)\b/u.test(
            text,
        ) &&
        /\b(?:xac nhan|gio nao|may gio|khi nao|thoi diem|da .*chua)\b/u.test(
            text,
        )
    ) {
        // Chỉ dẫn đúng giao dịch đang hỏi để không nhầm tài khoản người mua với ví của shop.
        if (/\b(?:tien hoan|hoan tien|lan hoan)\b/u.test(text)) {
            return 'BinGPT chưa xác minh được thời điểm tiền hoàn vào tài khoản người mua. Bạn xem trạng thái ở chi tiết yêu cầu hoàn và đối chiếu với xác nhận giao dịch của bên thanh toán.';
        }
        return 'BinGPT chưa xác minh được thời điểm ngân hàng ghi có. Bạn có thể kiểm tra yêu cầu rút ở mục Ví và đối chiếu với giao dịch ngân hàng.';
    }
    if (
        /\b(?:lay hang|lay kien|giao lai|giao hang)\b/u.test(text) &&
        /\b(?:gio nao|may gio|luc nao|thoi diem chinh xac)\b/u.test(text) &&
        /\b(?:ngay mai|hom nay|se|sap|khi nao)\b/u.test(text)
    ) {
        return 'BinGPT chưa xác minh được giờ hãng vận chuyển sẽ lấy hoặc giao kiện. Bạn kiểm tra lịch hẹn và trạng thái trên mã vận đơn, hoặc xác nhận trực tiếp với hãng vận chuyển.';
    }
    if (
        /\b(?:phi|khoan tru|chi phi)\b.{0,50}\b(?:ben ngoai|ngoai he thong|ngoai seller center)\b/u.test(
            text,
        )
    ) {
        return 'Dữ liệu shop hiện không có các khoản phí phát sinh bên ngoài hệ thống. Bạn cần đối chiếu hóa đơn, giao dịch hoặc báo cáo từ nơi thu phí để tính đúng số tiền.';
    }
    if (/\b(?:ai se mua|khach nao se mua|nguoi nao se mua)\b/u.test(text)) {
        return 'Dữ liệu shop chỉ ghi nhận hành vi và đơn hàng đã phát sinh. BinGPT chưa thể xác định ai sẽ mua sản phẩm trong tương lai.';
    }
    return undefined;
}
