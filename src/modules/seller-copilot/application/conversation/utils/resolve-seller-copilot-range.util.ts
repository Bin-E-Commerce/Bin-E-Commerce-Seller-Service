// Xác định kỳ dashboard từ ngôn ngữ người bán; UI không còn bắt họ chọn ngày trước mỗi câu hỏi.
import type { SellerCopilotRange } from '@/modules/seller-copilot/application/conversation/types/seller-copilot.types';
import type { SellerDashboardRange } from '@/modules/seller-dashboard/application/types/seller-dashboard.types';

// Dùng kỳ hiện tại trước; câu diễn giải chỉ bổ sung kỳ được kế thừa khi câu hiện tại không nêu mốc.
export function resolveSellerCopilotRange(
    message: string,
    legacyRange?: SellerCopilotRange,
    now = new Date(),
    resolvedQuestion = '',
): SellerDashboardRange | null {
    const range = resolveSellerCopilotExplicitRange(
        message,
        resolvedQuestion,
        now,
    );
    return range === undefined ? (legacyRange ?? '30d') : range;
}

// Phân biệt kỳ được hỏi với 30 ngày mặc định để số đếm hiện tại toàn shop giữ đúng ý nghĩa.
export function resolveSellerCopilotExplicitRange(
    message: string,
    resolvedQuestion = '',
    now = new Date(),
): SellerDashboardRange | null | undefined {
    const explicitRange = resolveExplicitRange(message, now);
    return explicitRange === undefined
        ? resolveExplicitRange(resolvedQuestion, now)
        : explicitRange;
}

// Trả undefined khi câu không chọn kỳ, null khi có kỳ nhưng dashboard chưa hỗ trợ.
function resolveExplicitRange(
    message: string,
    now: Date,
): SellerDashboardRange | null | undefined {
    const normalized = message
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/gu, '')
        .toLocaleLowerCase('vi')
        .replace(/đ/gu, 'd');

    // Tháng hiện tại phải đi trước cụm “30 ngày” để không làm mất ranh giới lịch tháng.
    // “Trong tháng trước” đi qua nhánh tháng lịch liền trước; cụm “trong tháng” đứng riêng mới mặc định tháng hiện tại.
    if (
        /\b(?:thang nay|thang hien tai|trong thang(?!\s+(?:\d|truoc\b)))\b/iu.test(
            normalized,
        )
    ) {
        return 'current-month';
    }

    // Tháng được nêu tường minh có ưu tiên hơn cụm “tháng trước”; năm bị lược sẽ chọn lần xuất hiện gần nhất không ở tương lai.
    // Chấp nhận cách ghi tháng/năm thường gặp trên chat: “tháng 9/2026”, “tháng 9-2026” và “tháng 9 năm 2026”.
    // Nếu năm không có, logic phía dưới mới suy luận năm gần nhất; không để dấu phân cách làm rơi mất năm người dùng đã chỉ định.
    const explicitMonth =
        /thang\s+(\d{1,2})(?:(?:\s*[/-]\s*|\s+nam\s+|\s+)(\d{4}))?/iu.exec(
            normalized,
        );
    if (explicitMonth) {
        const month = Number(explicitMonth[1]);
        const vietnamNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
        const currentYear = vietnamNow.getUTCFullYear();
        const currentMonth = vietnamNow.getUTCMonth() + 1;
        const explicitYear = explicitMonth[2]
            ? Number(explicitMonth[2])
            : month > currentMonth
              ? currentYear - 1
              : currentYear;

        if (month >= 1 && month <= 12 && explicitYear >= 2000) {
            return `calendar-month:${explicitYear}-${String(month).padStart(2, '0')}` as SellerDashboardRange;
        }
        return null;
    }

    // “Tháng trước” không cần hỏi lại; chuyển thành tháng lịch liền trước thay vì một số ngày gần nhất.
    if (/thang truoc/iu.test(normalized)) {
        const vietnamNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
        const previousMonth = new Date(
            Date.UTC(
                vietnamNow.getUTCFullYear(),
                vietnamNow.getUTCMonth() - 1,
                1,
            ),
        );
        return `calendar-month:${previousMonth.getUTCFullYear()}-${String(previousMonth.getUTCMonth() + 1).padStart(2, '0')}` as SellerDashboardRange;
    }

    // Chỉ nhận các mốc được dashboard hỗ trợ; câu thời gian không rõ không bị âm thầm đổi thành một kỳ khác.
    if (/\b(?:90\s*ngay|ba thang|3 thang)\b/iu.test(normalized)) return '90d';
    if (
        /\b(?:7\s*ngay|mot tuan|1 tuan|tuan qua|tuan nay)\b/iu.test(normalized)
    ) {
        return '7d';
    }
    if (/\b(?:30\s*ngay|mot thang|1 thang)\b/iu.test(normalized)) {
        return '30d';
    }

    // Mốc có nêu nhưng nằm ngoài tập dashboard không được tráo thành 30 ngày; caller sẽ hỏi lại thay vì báo sai kỳ.
    if (
        /\b(?:\d+\s*ngay|hom nay|hom qua|tuan truoc|quy\s+(?:[1-4]|nay|truoc)|nam nay|nam truoc|nam ngoai|(?:tu|den)\s+(?:ngay\s+)?\d{1,2}[/-]\d{1,2})\b/iu.test(
            normalized,
        )
    ) {
        return null;
    }

    return undefined;
}
