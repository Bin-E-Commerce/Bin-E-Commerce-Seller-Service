// Giữ nguyên mã đơn người bán đã nêu trong phiên, không chấp nhận mã đoán từ câu trả lời AI.
import type {
    SellerQuestionHistoryMessage,
    SellerQuestionTask,
} from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';

// Mã đơn sinh hiện tại có hai nhóm ngắn; SKU dùng nhóm cuối dài hơn.
const ORDER_CODE = /(?<![\w-])BIN-[A-Z0-9]{8}-[A-Z0-9]{4,6}(?![\w-])/giu;

// Chỉ nối mã từ lượt user cùng phiên khi câu hiện tại trỏ rõ đến đơn vừa hỏi.
// Lệnh hủy/sửa và câu hỏi chính sách vẫn đi qua planner để giữ nguyên ranh giới đọc/ghi.
export function resolveOrderReference(
    question: string,
    history: SellerQuestionHistoryMessage[],
): SellerQuestionTask | undefined {
    const normalized = normalizeSellerCommandText(question);
    const isRead =
        /\b(?:xem|tra|thong tin|chi tiet|trang thai|tien hang|phi giao|tong|bao nhieu|hoan thanh chua)\b/u.test(
            normalized,
        );
    if (
        !isRead ||
        /\b(?:quy dinh|chinh sach|huong dan)\b|^(?:hay |vay )?(?:huy|doi|sua|xac nhan|duyet)\b/u.test(
            normalized,
        )
    )
        return undefined;

    // Mỗi câu tra chi tiết chỉ có một mã; nhiều mã phải được tách riêng bằng planner.
    const explicit = /\bsku\b/u.test(normalized) ? [] : orderCodes(question);
    const prior =
        !explicit.length &&
        /\bdon (?:do|nay|vua (?:hoi|neu))\b|^tong khach tra\b/u.test(normalized)
            ? [...history]
                  .reverse()
                  .find(
                      (entry) =>
                          entry.role === 'user' &&
                          orderCodes(entry.content).length,
                  )
            : undefined;
    const candidates = prior ? orderCodes(prior.content) : explicit;
    if (candidates.length !== 1) return undefined;

    return {
        requestType: 'READ_QUERY',
        domain: 'seller-orders',
        resolvedQuestion: prior
            ? question + ' (Đơn ' + candidates[0] + ')'
            : question,
        shopDataIntent: 'order_detail',
    };
}

// Giữ nguyên cả mã kể cả khi chứa dấu gạch; trùng lặp chữ hoa/thường chỉ tính một đối tượng.
export function orderCodes(question: string): string[] {
    return [
        ...new Set(
            [...question.matchAll(ORDER_CODE)].map((match) =>
                match[0].toUpperCase(),
            ),
        ),
    ];
}
