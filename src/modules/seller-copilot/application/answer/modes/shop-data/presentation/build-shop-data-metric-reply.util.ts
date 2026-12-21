// Trả trực tiếp các chỉ số có nguồn duy nhất và bản xem nhanh đã giới hạn theo kỳ.
import type { SellerQuestionShopDataIntent } from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';
import type { SellerDashboardSnapshot } from '@/modules/seller-dashboard/application/types/seller-dashboard.types';

import { formatSellerDashboardDateRange } from '@/modules/seller-dashboard/application/utils/dashboard-date-range.util';

// Quy tắc dùng chung cho câu hỏi chỉ số Dashboard và tài liệu có căn cứ về doanh thu.
export const REVENUE_RECOGNITION_REPLY =
    'Dashboard cộng tiền hàng theo ngày đặt đơn, khi đơn ở `CONFIRMED` và giao nhận đã `COMPLETED`. Đơn đang vận chuyển, mới giao (`DELIVERED`) hoặc đã hủy chưa đủ điều kiện. Phí vận chuyển không cộng vào doanh thu. Với yêu cầu trả hàng ở bước bị loại, chỉ trừ tiền của dòng hàng thuộc yêu cầu đó.';

const MONEY = new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
});
// Mỗi intent chỉ đọc trường đúng nghĩa trong snapshot. Với dữ liệu theo kỳ,
// tổng đơn dùng ngày tạo, còn đếm theo trạng thái dùng ngày của hoạt động tương ứng.
export function buildShopDataMetricReply(
    intent: SellerQuestionShopDataIntent | undefined,
    snapshot: SellerDashboardSnapshot,
    question = '',
    orderStatusInPeriod = false,
): string | undefined {
    const statusPages = snapshot.orderPeriod?.byStatus;
    const rangeLabel = orderStatusInPeriod
        ? 'Từ ' + formatSellerDashboardDateRange(snapshot.range)
        : '';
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
            if (orderStatusInPeriod) {
                return statusPages
                    ? `${rangeLabel}, shop có ${statusPages.completed.totalCount} đơn hoàn tất, tính theo ngày hoàn tất.`
                    : undefined;
            }
            return (
                'Toàn shop hiện có ' +
                snapshot.orderStatusCounts.completed +
                ' đơn hoàn thành.'
            );
        case 'order_status_count': {
            // Nếu có nhiều trạng thái hoặc yêu cầu liệt kê đi kèm, để pipeline tổng hợp từ các trang đúng kỳ.
            if (
                /liệt kê|danh sách|đơn nào|mã đơn|lý do|vì sao|chưa xác nhận|chưa hoàn tất|chưa hoàn thành/iu.test(
                    question,
                )
            ) {
                return undefined;
            }
            // Đếm mỗi trạng thái theo đúng một phạm vi. Đã giao gồm cả đơn chờ xác nhận và đơn đã hoàn tất.
            if (
                /chỉ|riêng/iu.test(question) &&
                /đã giao|delivered/iu.test(question)
            )
                return undefined;
            const counts = snapshot.orderStatusCounts;
            const statuses = [
                {
                    matches: /hoàn thành|hoàn tất|completed/iu,
                    page: statusPages?.completed,
                    count: counts.completed,
                    label: 'hoàn tất',
                },
                {
                    matches: /đã giao|giao thành công|delivered/iu,
                    page: statusPages?.delivered,
                    count: counts.delivered + counts.completed,
                    label: 'giao thành công',
                },
                {
                    matches: /hủy|huỷ|cancelled/iu,
                    page: statusPages?.cancelled,
                    count: counts.cancelled,
                    label: 'đã hủy',
                },
            ].filter(({ matches }) => matches.test(question));
            if (
                !statuses.length ||
                (orderStatusInPeriod && statuses.some(({ page }) => !page))
            ) {
                return undefined;
            }
            const countsByStatus = statuses.map(
                ({ page, count, label }) =>
                    `${orderStatusInPeriod ? page?.totalCount : count} đơn ${label}`,
            );
            return `${orderStatusInPeriod ? rangeLabel + ', shop có' : 'Toàn shop hiện có'} ${countsByStatus.join(' và ')}.`;
        }
        case 'completed_order_list': {
            // Chỉ dùng danh sách Order Service đã lọc trạng thái, không lấy trang đơn chung gần đây.
            if (orderStatusInPeriod && !statusPages) return undefined;
            const orders = orderStatusInPeriod
                ? (statusPages?.completed.orders ?? [])
                : snapshot.completedOrders;
            const hasMore = orderStatusInPeriod
                ? statusPages?.completed.hasMore
                : snapshot.completedOrdersHasMore;
            return orders.length
                ? (orderStatusInPeriod
                      ? `${rangeLabel}, các đơn hoàn tất`
                      : 'Các đơn hoàn thành gần đây') +
                      (hasMore ? ' (hiển thị một phần)' : '') +
                      ':\n' +
                      orders.map((order) => '- ' + order.orderNumber).join('\n')
                : orderStatusInPeriod
                  ? `${rangeLabel}, shop có 0 đơn hoàn tất.`
                  : 'Shop hiện không có đơn hoàn thành.';
        }

        case 'pending_confirmation_count':
            return orderStatusInPeriod
                ? undefined
                : `Shop hiện có ${snapshot.kpis.pendingConfirmation} đơn đang chờ xác nhận.`;
        case 'pending_return_count':
            return orderStatusInPeriod
                ? undefined
                : `Shop hiện có ${snapshot.kpis.pendingReturns} yêu cầu trả hàng đang chờ xử lý.`;
        case 'revenue_recognition':
            return REVENUE_RECOGNITION_REPLY;
        case 'order_total':
        case 'recent_orders': {
            // Nguồn theo kỳ chưa có thì để caller báo thiếu dữ liệu; không dùng tổng doanh thu hay tổng toàn shop để thay thế.
            const period = snapshot.orderPeriod;
            if (!period) return undefined;
            const orderRange =
                'Từ ' + formatSellerDashboardDateRange(snapshot.range);
            if (intent === 'order_total') {
                return `${orderRange}, shop có ${period.totalCount} đơn hàng tính tất cả trạng thái.`;
            }
            if (!period.latestOrders.length) {
                return `${orderRange}, shop có 0 đơn hàng.`;
            }
            return `${orderRange}, đây là ${period.latestOrders.length} đơn hàng mới nhất của shop.`;
        }
        default:
            return undefined;
    }
}
