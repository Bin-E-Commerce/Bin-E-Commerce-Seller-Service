// Port danh sách shop đủ điều kiện cho job Forecast. Adapter sở hữu cách truy vấn và phân trang.

import type { ForecastShop } from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';

export const FORECAST_JOB_SHOPS = Symbol('FORECAST_JOB_SHOPS');

export interface ForecastJobShopsRepository {
    // Trả lô có thứ tự ID ổn định, chỉ gồm shop đã tồn tại khi job bắt đầu.
    listEligible(
        startedAt: Date,
        afterId: string | undefined,
        limit: number,
    ): Promise<ForecastShop[]>;

    // Kiểm tra lại trạng thái hiện tại của đúng một shop trước khi retry.
    findEligible(shopId: string, startedAt: Date): Promise<ForecastShop | null>;
}
