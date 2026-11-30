// Wiring cho dashboard và Forecast, giữ luồng ghi snapshot độc lập với truy vấn overview.

import { Module } from '@nestjs/common';
import { ShopProfileModule } from '@/modules/shop-profile/shop-profile.module';
import { ProductDashboardClient } from '@/modules/seller-dashboard/application/clients/product-dashboard.client';
import { SellerDashboardService } from '@/modules/seller-dashboard/application/services/seller-dashboard.service';
import { SellerRevenueForecastService } from '@/modules/seller-dashboard/application/services/seller-revenue-forecast.service';
import { SellerDashboardController } from '@/modules/seller-dashboard/presentation/controllers/seller-dashboard.controller';
import { SellerRevenueForecastController } from '@/modules/seller-dashboard/presentation/controllers/seller-revenue-forecast.controller';
import { RevenueForecastGatewayGuard } from '@/modules/seller-dashboard/presentation/guards/revenue-forecast-gateway.guard';
import { RevenueForecastCoreModule } from '@/modules/seller-dashboard/revenue-forecast-core.module';

// Hai controller dùng chung ownership và nguồn Order nhưng xử lý lỗi downstream riêng.
@Module({
    imports: [ShopProfileModule, RevenueForecastCoreModule],
    controllers: [SellerDashboardController, SellerRevenueForecastController],
    providers: [
        ProductDashboardClient,
        SellerDashboardService,
        SellerRevenueForecastService,
        RevenueForecastGatewayGuard,
    ],
    exports: [
        ProductDashboardClient,
        SellerDashboardService,
        RevenueForecastCoreModule,
    ],
})
export class SellerDashboardModule {}
