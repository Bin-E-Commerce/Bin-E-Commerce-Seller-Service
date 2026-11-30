// Pipeline tạo Forecast dùng chung cho HTTP và job. Caller chịu trách nhiệm kiểm tra quyền và đủ điều kiện của shop.

import { Injectable } from '@nestjs/common';
import { AiRevenueForecastClient } from '@/modules/seller-dashboard/application/clients/ai-revenue-forecast.client';
import { SellerRevenueHistoryService } from '@/modules/seller-dashboard/application/services/seller-revenue-history.service';
import type {
    ForecastShop,
    RevenueForecastWriteResult,
} from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import { toVietnamDateKey } from '@/modules/seller-dashboard/application/utils/dashboard-date-range.util';

// Cùng một cơ chế tra cache và publish cho mọi nguồn tạo snapshot theo shop và ngày Việt Nam.
@Injectable()
export class RevenueForecastGenerationService {
    // Order cung cấp lịch sử đã đóng ngày. AI sở hữu snapshot và lease khi có nhiều writer.
    constructor(
        private readonly history: SellerRevenueHistoryService,
        private readonly ai: AiRevenueForecastClient,
    ) {}

    // Kiểm tra snapshot trước khi gọi Order để chạy lại có thể trả ngay dữ liệu đã có.
    // Giữ nguyên một instant cho cả lịch sử và khóa snapshot trên AI, kể cả khi qua nửa đêm.
    // Hai writer cùng cache miss vẫn được phân xử bằng lease và publish có điều kiện của AI.
    async generateForShop(
        shop: ForecastShop,
        now: Date,
        requestId?: string,
    ): Promise<RevenueForecastWriteResult> {
        const cutoffDate = toVietnamDateKey(now);
        const stored = await this.ai.get(shop.id, cutoffDate);
        if (stored !== null) return { created: false, snapshot: stored };

        const source = await this.history.getForShop(
            shop.id,
            shop.createdAt,
            now,
            requestId,
        );
        return this.ai.put(shop.id, cutoffDate, source.history, requestId);
    }
}
