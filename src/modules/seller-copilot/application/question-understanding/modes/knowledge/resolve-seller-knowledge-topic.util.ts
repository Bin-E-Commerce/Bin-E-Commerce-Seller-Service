// Nhận diện các câu hỏi tài liệu dễ trùng từ khóa với số liệu live hoặc một quy trình khác.
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';

// Chỉ chọn topic khi có dấu hiệu nghiệp vụ rõ. Câu hỏi khác vẫn đi qua planner và registry.
export function resolveSellerKnowledgeTopic(
    question: string,
    previousQuestion: string,
): { domain: string; query: string; followUp?: boolean } | undefined {
    const normalized = normalizeSellerCommandText(question);
    const previous = normalizeSellerCommandText(previousQuestion);
    // Giữ các câu hỏi ghép độc lập cho planner tách task; không lấy một từ khóa làm mất ý còn lại.
    if (
        /\?\s*\S|\b(?:va|dong thoi) (?:cho minh|liet ke|kiem tra|xem so)\b/u.test(
            normalized,
        )
    )
        return undefined;
    // Đặt tiêu đề mục gốc vào truy vấn để retrieval giữ đúng đoạn chứa quy tắc, thay vì chỉ khớp từ chung như “phí” hoặc “xác nhận”.
    if (
        /\b(?:phi giao|phi van chuyen)\b/u.test(normalized) &&
        /\b(?:nhieu shop|phan bo|luu|breakdown)\b/u.test(normalized) &&
        !/\b(?:doanh thu|kpi)\b/u.test(normalized)
    ) {
        return {
            domain: 'fees-settlement',
            query:
                'Các khoản phí được tính trong checkout: shippingFee tổng và shippingFeeBreakdown theo shop. ' +
                question,
        };
    }
    if (
        /\b(?:doanh thu|kpi|tien hang)\b/u.test(normalized) &&
        /\b(?:tra hang|yeu cau tra|cho hoan|dong hang)\b/u.test(normalized) &&
        /\b(?:loai|bo|tru|cung don)\b/u.test(normalized)
    ) {
        return {
            domain: 'fees-settlement',
            query:
                'Doanh thu hiển thị trên trang tổng quan shop: điều kiện loại riêng dòng hàng trong yêu cầu trả hàng, REQUESTED và AWAITING_SHIPMENT. ' +
                question,
        };
    }
    if (
        /\b(?:ho so shop|doi dinh danh|doi tai khoan nhan tien|thong tin nhan tien)\b/u.test(
            normalized,
        ) &&
        /\b(?:xac nhan|chuyen tien|yeu cau|thuc hien|tuc thi|muc nao|o dau)\b/u.test(
            normalized,
        )
    ) {
        return {
            domain: 'seller-center-troubleshooting',
            query:
                '8. Hồ sơ shop và thay đổi thông tin: thay đổi định danh, tài khoản nhận tiền cần admin xem xét; phân biệt hồ sơ với giao dịch và Ví. ' +
                question,
        };
    }
    if (
        /\b(?:hang doi|du lieu thoi gian|moc bao cao|snapshot)\b/u.test(
            normalized,
        ) &&
        /\b(?:thieu moc|lam ro|khong the suy|doi thanh 0|null)\b/u.test(
            normalized,
        )
    ) {
        return {
            domain: 'seller-copilot-capabilities',
            query:
                question +
                ' Nêu kỳ và mốc báo cáo, định nghĩa chỉ số và giới hạn dữ liệu. Giá trị null là chưa có dữ liệu.',
        };
    }
    if (
        /\b(?:dem sku|dem san pham|sap het hang|doi tieu de|xoa anh)\b/u.test(
            normalized,
        ) &&
        /\b(?:ton|con hang|sku)\b/u.test(normalized)
    ) {
        return { domain: 'product-content', query: question };
    }
    if (
        /\b(?:confirmation|fulfillment|deadline|bao (?:co )?(?:van de|su co))\b/u.test(
            normalized,
        ) &&
        /\b(?:nhan hang|sau giao|khong bam|xac nhan|van de|su co)\b/u.test(
            normalized,
        )
    ) {
        return {
            domain: 'order-status',
            query:
                'Xác nhận đã nhận hàng: CONFIRMED, COMPLETED, AUTO_CONFIRMED, ISSUE_REPORTED, RETURN_REFUND. ' +
                question,
        };
    }
    if (
        /\bpickup_assigned\b/u.test(normalized) &&
        /\b(?:fulfillment|don (?:dang |van )?(?:o|thuoc) giai doan)\b/u.test(
            normalized,
        ) &&
        !/\bhuy\b/u.test(normalized)
    ) {
        return {
            domain: 'order-status',
            query:
                'fulfillmentStatus: chuẩn bị, giao hàng và xử lý sau giao. PICKUP_ASSIGNED của vận đơn ánh xạ trạng thái đơn TO_SHIP trước khi lấy kiện. ' +
                question,
        };
    }
    if (
        /\bcod\b/u.test(normalized) &&
        /\b(?:moi|vua tao|khi tao)\b/u.test(normalized) &&
        /\b(?:payment status|paymentstatus|trang thai thanh toan)\b/u.test(
            normalized,
        )
    ) {
        return {
            domain: 'order-status',
            query:
                'Trạng thái thu tiền trong luồng hiện tại: paymentStatus khi đơn COD mới tạo là COD_PENDING_COLLECTION. ' +
                question,
        };
    }
    if (
        !/\bhuy\b/u.test(normalized) &&
        /\b(?:da phan nguoi|da phan cong|da lay kien|pickup_assigned|picked_up|hang bao giao that bai)\b/u.test(
            normalized,
        )
    ) {
        return {
            domain: 'shipping',
            query:
                'Luồng tạo và theo dõi vận đơn: PICKUP_ASSIGNED, PICKED_UP, FAILED và ánh xạ fulfillment DELIVERY_FAILED. ' +
                question,
        };
    }
    // “Hủy đơn” có thể chỉ là một điều kiện của câu hỏi về giao nhận hoặc tồn giữ chỗ.
    const heldStock =
        /\b(?:ton|hang|so luong|bien the)\b.*\bgiu cho\b|\bgiu cho\b.*\b(?:ton|kha dung|giai phong)\b/u;
    const asksReleaseAfterCancel =
        heldStock.test(previous) &&
        /\bhuy don\b/u.test(normalized) &&
        /\b(?:phan do|cho do|so do|giu cho|di dau|giai phong)\b/u.test(
            normalized,
        );
    if (asksReleaseAfterCancel) {
        return {
            domain: 'product-content',
            query:
                'Khi hủy đơn, tồn đang giữ chỗ được chuyển về đâu? ' + question,
            followUp: true,
        };
    }
    if (
        heldStock.test(normalized) &&
        !/\b(?:bao nhieu|con may|hien co)\b/u.test(normalized)
    ) {
        return { domain: 'product-content', query: question };
    }
    // Tiền hoàn ở lượt nối kế thừa trạng thái của yêu cầu trả hàng, không suy thành khoản thanh toán cho shop.
    if (
        /\b(?:tra hang|doi tra)\b/u.test(previous) &&
        /^(?:luc do|khi do|vay|the)\b/u.test(normalized) &&
        /\b(?:tien hoan|hoan tien)\b/u.test(normalized)
    ) {
        return {
            domain: 'returns-refunds',
            query:
                previousQuestion +
                ' Sau bước này tiền đã hoàn cho người mua chưa? ' +
                question,
            followUp: true,
        };
    }
    if (
        /\b(?:delivery_failed|issue_reported|giao (?:hang )?that bai|bao (?:co )?(?:van de|su co))\b/u.test(
            normalized,
        ) &&
        !/\b(?:bao nhieu|may don|trong \d+ ngay|hom nay|hom qua)\b/u.test(
            normalized,
        )
    ) {
        return { domain: 'order-status', query: question };
    }
    // Câu hỏi về quy tắc ghi nhận khác với câu hỏi muốn biết doanh thu thực tế của shop.
    if (
        /\bdoanh thu\b/u.test(normalized) &&
        /\b(?:co (?:duoc )?(?:tinh|ghi nhan)|(?:tinh|ghi nhan).{0,35}khong|trang thai nao|tinh the nao)\b/u.test(
            normalized,
        ) &&
        !/\b(?:bao nhieu|so tien|vi|thuc nhan|hoan tra)\b/u.test(normalized)
    ) {
        return {
            domain: 'fees-settlement',
            query:
                'Điều kiện Dashboard ghi nhận doanh thu. Doanh thu hiển thị trên trang tổng quan shop: CONFIRMED và COMPLETED; đơn DELIVERED hoặc SHIPPING chưa đủ điều kiện. ' +
                question,
        };
    }
    if (
        /\blich su rut tien\b/u.test(normalized) &&
        /\b(?:o dau|o muc nao|xem o|co the xem)\b/u.test(normalized)
    ) {
        return { domain: 'fees-settlement', query: question };
    }
    if (
        /\b(?:doi|thay doi)\b.{0,40}\b(?:tai khoan (?:ngan hang|nhan tien)|thong tin thue|dinh danh)\b/u.test(
            normalized,
        ) &&
        /\b(?:duyet|xem xet|luu ngay|the nao|quy trinh|lam sao)\b/u.test(
            normalized,
        )
    ) {
        return { domain: 'seller-center-troubleshooting', query: question };
    }
    if (
        /\b(?:null|chua co so lieu)\b/u.test(normalized) &&
        /\b(?:nghia la|hieu la|la 0|khac gi|hay)\b/u.test(normalized)
    ) {
        return { domain: 'product-content', query: question };
    }
    if (
        /\bbingpt\b/u.test(normalized) &&
        /\b(?:lay (?:nguon|du lieu) (?:tu dau|o dau)|dung nguon nao|chon nguon nao)\b/u.test(
            normalized,
        )
    ) {
        return { domain: 'seller-copilot-capabilities', query: question };
    }
    // Chỉ kế thừa ngay lượt trước khi người bán nối tiếp câu hỏi quyền hủy, tránh kéo quy trình cũ sang vấn đề mới.
    const cancellationPermission =
        /\b(?:co (?:the |duoc )?|duoc phep |muon )huy(?: don)?\b.{0,65}\b(?:khong|the nao|lam sao)\b|\b(?:dieu kien|quy trinh|khi nao|cach) huy don\b/u;
    const cancellationFollowUp =
        cancellationPermission.test(previous) &&
        /^(?:con |the |vay |neu )/.test(normalized) &&
        /\b(?:van don|chua lay|lay kien|dang giao|shipper)\b/u.test(normalized);
    if (
        cancellationPermission.test(normalized) ||
        cancellationFollowUp ||
        /\b(?:xin|yeu cau|muon) huy\b/u.test(normalized)
    ) {
        return {
            domain: 'order-processing',
            query:
                'Điều kiện hủy đơn của seller trước và sau khi hãng vận chuyển lấy kiện, đơn CONFIRMED/TO_SHIP và vận đơn READY_TO_SHIP/PICKUP_ASSIGNED. ' +
                question,
            followUp: cancellationFollowUp,
        };
    }
    // Tra ý nghĩa vận đơn sau khi đã loại câu hỏi xin hủy ở đúng mốc này.
    if (/\bpickup_assigned\b/u.test(normalized)) {
        return { domain: 'order-status', query: question };
    }
    return undefined;
}
