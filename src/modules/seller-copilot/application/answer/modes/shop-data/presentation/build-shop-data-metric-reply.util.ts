// Trả trực tiếp các chỉ số có nguồn duy nhất và bản xem nhanh đã giới hạn theo kỳ.
import type { SellerQuestionShopDataIntent } from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';
import type { SellerDashboardSnapshot } from '@/modules/seller-dashboard/application/types/seller-dashboard.types';

const REPORT_DATE = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
});

// Mỗi intent chỉ đọc trường đúng nghĩa trong snapshot. Với dữ liệu theo kỳ,
// số đơn tất cả và trang đơn mới nhất cùng được tính theo thời điểm tạo.
export function buildShopDataMetricReply(
    intent: SellerQuestionShopDataIntent | undefined,
    snapshot: SellerDashboardSnapshot,
): string | undefined {
    switch (intent) {
        case 'pending_confirmation_count':
            return `Shop hiện có ${snapshot.kpis.pendingConfirmation} đơn đang chờ xác nhận.`;
        case 'pending_return_count':
            return `Shop hiện có ${snapshot.kpis.pendingReturns} yêu cầu trả hàng đang chờ xử lý.`;
        case 'revenue_recognition':
            return 'Dashboard ghi nhận doanh thu tiền hàng từ các đơn đã hoàn tất (COMPLETED). Đơn đang giao (SHIPPING) chưa được tính vào doanh thu. Các mặt hàng đang trong quy trình hoàn cũng được loại khỏi số liệu theo quy tắc của Dashboard.';
        case 'order_total':
        case 'recent_orders': {
            // Nguồn theo kỳ chưa có thì để caller báo thiếu dữ liệu; không dùng tổng doanh thu hay tổng toàn shop để thay thế.
            const period = snapshot.orderPeriod;
            if (!period) return undefined;
            const from = REPORT_DATE.format(new Date(snapshot.range.from));
            const to = REPORT_DATE.format(
                new Date(new Date(snapshot.range.to).getTime() - 1),
            );
            const rangeLabel = `Từ ${from} đến ${to}`;
            if (intent === 'order_total') {
                return `${rangeLabel}, shop có ${period.totalCount} đơn hàng tính tất cả trạng thái.`;
            }
            if (!period.latestOrders.length) {
                return `${rangeLabel}, shop có 0 đơn hàng.`;
            }
            return `${rangeLabel}, đây là ${period.latestOrders.length} đơn hàng mới nhất của shop.`;
        }
        default:
            return undefined;
    }
}
