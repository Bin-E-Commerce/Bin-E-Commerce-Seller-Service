// Trả trực tiếp các chỉ số có nguồn duy nhất và bản xem nhanh đã giới hạn theo kỳ.
import type { SellerQuestionShopDataIntent } from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';
import type { SellerDashboardSnapshot } from '@/modules/seller-dashboard/application/types/seller-dashboard.types';

import { formatSellerDashboardDateRange } from '@/modules/seller-dashboard/application/utils/dashboard-date-range.util';

// Quy tắc dùng chung cho câu hỏi chỉ số Dashboard và tài liệu có căn cứ về doanh thu.
export const REVENUE_RECOGNITION_REPLY =
    'Dashboard cộng tiền hàng của shop từ đơn đã xác nhận (CONFIRMED) và giao nhận hoàn tất (COMPLETED). Đơn hủy, đơn đang giao, phí giao hàng và mặt hàng đang trong quy trình hoàn không được tính vào chỉ số này.';

const MONEY = new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
});
const REPORT_DATE = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
});

// Mỗi intent chỉ đọc trường đúng nghĩa trong snapshot. Với dữ liệu theo kỳ,
// số đơn tất cả và trang đơn mới nhất cùng được tính theo thời điểm tạo.
export function buildShopDataMetricReply(
    intent: SellerQuestionShopDataIntent | undefined,
    snapshot: SellerDashboardSnapshot,
    question = '',
): string | undefined {
    switch (intent) {
        case 'revenue_total':
            // Dùng cùng biên ngày Việt Nam với biểu đồ, không để model tự diễn giải timestamp UTC.
            return (
                'Doanh thu tiền hàng từ ' +
                formatSellerDashboardDateRange(snapshot.range) +
                ' là ' +
                MONEY.format(snapshot.kpis.grossRevenue) +
                '.'
            );
        case 'revenue_comparison': {
            const { range, kpis } = snapshot;
            const current = formatSellerDashboardDateRange(range);
            const previous = formatSellerDashboardDateRange({
                from: range.previousFrom,
                to: range.previousTo,
            });
            const percent = kpis.grossRevenueChangePercent;
            const comparison =
                percent === null
                    ? 'Kỳ trước bằng 0 nên không tính tỷ lệ thay đổi.'
                    : percent === 0
                      ? 'Doanh thu bằng kỳ trước.'
                      : 'Doanh thu ' +
                        (percent > 0 ? 'tăng ' : 'giảm ') +
                        new Intl.NumberFormat('vi-VN', {
                            maximumFractionDigits: 1,
                        }).format(Math.abs(percent)) +
                        '%.';
            return (
                'Kỳ này (' +
                current +
                '): ' +
                MONEY.format(kpis.grossRevenue) +
                '. Kỳ trước (' +
                previous +
                '): ' +
                MONEY.format(kpis.grossRevenuePreviousPeriod) +
                '. ' +
                comparison
            );
        }
        case 'product_count':
            return (
                'Danh mục shop có ' +
                snapshot.kpis.catalogProducts +
                ' sản phẩm.'
            );
        case 'in_stock_product_count':
            return (
                'Shop có ' +
                snapshot.kpis.inStockProducts +
                ' sản phẩm còn tồn khả dụng.'
            );
        case 'stock_unit_count':
            return (
                'Shop còn ' +
                snapshot.kpis.stockUnits +
                ' đơn vị khả dụng, cộng theo từng biến thể.'
            );
        case 'top_product': {
            // quantitySold là tổng số đơn vị trong dòng hàng, không phải số đơn.
            const top = snapshot.topProducts[0];
            const range = formatSellerDashboardDateRange(snapshot.range);
            return top
                ? 'Từ ' +
                      range +
                      ', **' +
                      top.name +
                      '** bán chạy nhất với ' +
                      top.quantitySold +
                      ' đơn vị đã bán' +
                      (top.revenue === null
                          ? ''
                          : ', doanh thu tiền hàng ' +
                            MONEY.format(top.revenue)) +
                      '.'
                : 'Từ ' +
                      range +
                      ', chưa có sản phẩm bán ra được ghi nhận doanh thu.';
        }
        case 'completed_orders':
            return (
                'Toàn shop hiện có ' +
                snapshot.orderStatusCounts.completed +
                ' đơn hoàn thành.'
            );
        case 'order_status_count':
            // Số trạng thái trong snapshot là toàn shop. Có mốc kỳ thì không dùng aggregate này để trả số đếm.
            if (
                /(?:\d+\s*ngày|tháng|hôm nay|hôm qua|tuần|từ\s+\d)/iu.test(
                    question,
                )
            )
                return undefined;
            if (/hủy|huỷ|cancelled/iu.test(question)) {
                return (
                    'Toàn shop hiện có ' +
                    snapshot.orderStatusCounts.cancelled +
                    ' đơn đã hủy.'
                );
            }
            return undefined;
        case 'completed_order_list':
            // Chỉ dùng danh sách Order Service đã lọc trạng thái, không lấy trang đơn chung gần đây.
            return snapshot.completedOrders.length
                ? 'Các đơn hoàn thành gần đây' +
                      (snapshot.completedOrdersHasMore
                          ? ' (hiển thị một phần)'
                          : '') +
                      ':\n' +
                      snapshot.completedOrders
                          .map((order) => '- ' + order.orderNumber)
                          .join('\n')
                : 'Shop hiện không có đơn hoàn thành.';

        case 'pending_confirmation_count':
            return `Shop hiện có ${snapshot.kpis.pendingConfirmation} đơn đang chờ xác nhận.`;
        case 'pending_return_count':
            return `Shop hiện có ${snapshot.kpis.pendingReturns} yêu cầu trả hàng đang chờ xử lý.`;
        case 'revenue_recognition':
            return REVENUE_RECOGNITION_REPLY;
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
