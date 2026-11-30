// Đăng ký phần tạo Forecast dùng chung. HTTP và job tự cung cấp ranh giới quyền của mình.

import { Module } from '@nestjs/common';
import { AiRevenueForecastClient } from '@/modules/seller-dashboard/application/clients/ai-revenue-forecast.client';
import { OrderDashboardClient } from '@/modules/seller-dashboard/application/clients/order-dashboard.client';
import { RevenueForecastGenerationService } from '@/modules/seller-dashboard/application/services/forecast-job/revenue-forecast-generation.service';
import { SellerRevenueHistoryService } from '@/modules/seller-dashboard/application/services/seller-revenue-history.service';

// Dùng cùng provider cho job và web để khác nhau về quyền truy cập nhưng chung hành vi tạo bản dự báo.
@Module({
    providers: [
        AiRevenueForecastClient,
        OrderDashboardClient,
        RevenueForecastGenerationService,
        SellerRevenueHistoryService,
    ],
    exports: [
        AiRevenueForecastClient,
        OrderDashboardClient,
        RevenueForecastGenerationService,
        SellerRevenueHistoryService,
    ],
})
export class RevenueForecastCoreModule {}
