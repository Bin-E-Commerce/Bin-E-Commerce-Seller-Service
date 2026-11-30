// Chuẩn bị chuỗi lịch sử cho Forecast từ shop đã xác định ở Seller và doanh thu chỉ đọc từ Order.
// Chỉ ngày nằm trong cửa sổ đã đọc thành công mới được bổ sung giá trị 0.

import { BadGatewayException, Injectable } from '@nestjs/common';
import { OrderDashboardClient } from '@/modules/seller-dashboard/application/clients/order-dashboard.client';
import type { SellerRevenueHistory } from '@/modules/seller-dashboard/application/types/seller-revenue-history.types';
import { toVietnamDateKey } from '@/modules/seller-dashboard/application/utils/dashboard-date-range.util';

const DAY_IN_MS = 86_400_000;
const MAX_HISTORY_DAYS = 180;

// Cấp chuỗi lịch sử cho use case Forecast; shopId và createdAt phải từ shop nội bộ đã resolve.
@Injectable()
export class SellerRevenueHistoryService {
    // Dùng HTTP client của dashboard để Seller chỉ đọc số do Order sở hữu.
    constructor(private readonly order: OrderDashboardClient) {}

    // Chốt ngày Việt Nam một lần và chỉ đọc tối đa 180 ngày đã kết thúc.
    // Cắt từ ngày trọn vẹn đầu tiên của shop để dữ liệu không đếm ngày trước khi mở shop.
    // Chuyển request ID sang Order để ghép log. Kiểm tra membership và trùng ngày trước khi bù 0.
    async getForShop(
        shopId: string,
        shopCreatedAt: Date,
        now = new Date(),
        requestId?: string,
    ): Promise<SellerRevenueHistory> {
        const cutoffDate = toVietnamDateKey(now);
        // UTC midnight ở đây chỉ đại diện khóa ngày để cộng/trừ ngày lịch, không phải biên truy vấn.
        const cutoff = dayOrdinal(cutoffDate);
        const firstFullShopDay =
            dayOrdinal(toVietnamDateKey(shopCreatedAt)) + DAY_IN_MS;
        const start = Math.max(
            cutoff - MAX_HISTORY_DAYS * DAY_IN_MS,
            firstFullShopDay,
        );

        // Shop chưa có ngày trọn vẹn là chuỗi rỗng hợp lệ; không gửi khoảng rỗng sang Order.
        if (start >= cutoff) return { cutoffDate, history: [] };

        const dates = Array.from(
            { length: (cutoff - start) / DAY_IN_MS },
            (_, index) => dayKey(start + index * DAY_IN_MS),
        );
        const points = await this.order.getRevenueSeries(
            shopId,
            { fromDate: dayKey(start), toDate: cutoffDate },
            requestId,
        );

        // Sai biên/trùng ngày là lỗi hợp đồng. Dừng trước khi tạo chuỗi giả bằng cách bù 0.
        const requestedDays = new Set(dates);
        const amounts = new Map<string, string>();
        for (const { date, grossRevenueVnd } of points) {
            if (!requestedDays.has(date) || amounts.has(date)) {
                throw new BadGatewayException(
                    'Order Service trả ngày trùng hoặc ngoài kỳ doanh thu.',
                );
            }
            amounts.set(date, grossRevenueVnd);
        }

        return {
            cutoffDate,
            history: dates.map((date) => ({
                date,
                grossRevenueVnd: amounts.get(date) ?? '0.00',
            })),
        };
    }
}

// Dùng đầu ngày UTC làm số thứ tự ngày để phép cộng 24 giờ không lệch theo timezone máy chủ.
function dayOrdinal(date: string): number {
    return Date.parse(`${date}T00:00:00Z`);
}

// Đổi số thứ tự ngày về khóa ngày lịch; repository Order sẽ đổi biên thành instant Việt Nam.
function dayKey(timestamp: number): string {
    return new Date(timestamp).toISOString().slice(0, 10);
}
