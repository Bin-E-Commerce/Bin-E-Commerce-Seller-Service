// Dùng danh tính do Gateway xác thực để resolve shop và điều phối đọc/tạo dự báo ở đúng kỳ Việt Nam.

import {
    ForbiddenException,
    Injectable,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ShopStatus } from '@/database/shop-profile/enums/shop-status.enum';
import { ShopOwnershipService } from '@/modules/shop-profile/application/services/shop-ownership.service';
import { AiRevenueForecastClient } from '@/modules/seller-dashboard/application/clients/ai-revenue-forecast.client';
import { RevenueForecastGenerationService } from '@/modules/seller-dashboard/application/services/forecast-job/revenue-forecast-generation.service';
import {
    FORECAST_CURRENCY,
    FORECAST_MODEL_VERSION,
    FORECAST_TIMEZONE,
} from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import type {
    ForecastShop,
    RevenueForecastWriteResult,
    SellerRevenueForecast,
} from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import { toVietnamDateKey } from '@/modules/seller-dashboard/application/utils/dashboard-date-range.util';

// Tách phần Forecast khỏi overview để lỗi AI không cản số liệu dashboard chính.
@Injectable()
export class SellerRevenueForecastService {
    // Dùng các đầu mối nội bộ đã có để xác định shop và chuỗi doanh thu của shop.
    constructor(
        private readonly ownership: ShopOwnershipService,
        private readonly generation: RevenueForecastGenerationService,
        private readonly ai: AiRevenueForecastClient,
        private readonly config: ConfigService,
    ) {}

    // Đọc snapshot ngày hiện tại của shop đã xác minh; chỉ cache miss đúng mã mới ra not_generated.
    async get(
        ownerUserId: string | undefined,
        now = new Date(),
    ): Promise<SellerRevenueForecast> {
        const shop = await this.resolveShop(ownerUserId, false);
        const cutoffDate = toVietnamDateKey(now);
        return (
            (await this.ai.get(shop.id, cutoffDate)) ?? {
                status: 'not_generated',
                cutoffDate,
                timezone: FORECAST_TIMEZONE,
                currency: FORECAST_CURRENCY,
                historyDays: null,
                history: [],
                forecast: [],
                totalGrossRevenueVnd: null,
                method: null,
                modelVersion: FORECAST_MODEL_VERSION,
                generatedAt: null,
                reason: null,
            }
        );
    }

    // Xác minh quyền tạo thủ công trước khi chuyển shop, instant đã chốt và request ID sang pipeline chung.
    async create(
        ownerUserId: string | undefined,
        now = new Date(),
        requestId?: string,
    ): Promise<RevenueForecastWriteResult> {
        const shop = await this.resolveShop(ownerUserId, true);
        return this.generation.generateForShop(shop, now, requestId);
    }

    // Lookup theo owner trước khi đọc dữ liệu của bất kỳ shop nào.
    // Quyền xem khớp dashboard; quyền tạo thủ công chỉ mở cho ACTIVE khi cờ demo được bật.
    private async resolveShop(
        ownerUserId: string | undefined,
        write: boolean,
    ): Promise<ForecastShop> {
        if (!ownerUserId?.trim())
            throw new UnauthorizedException('Thiếu user context.');
        const shop = await this.ownership.findOwnedShop(ownerUserId);
        if (!shop) throw new NotFoundException('Shop chưa được kích hoạt.');

        const financeRead =
            !write &&
            shop.status === ShopStatus.SUSPENDED &&
            shop.financeLocked;
        if (shop.status !== ShopStatus.ACTIVE && !financeRead) {
            throw new ForbiddenException(
                'Shop chưa ở trạng thái hoạt động để truy cập dự báo.',
            );
        }
        if (
            write &&
            this.config.get<string>('SELLER_FORECAST_MANUAL_ENABLED') !== 'true'
        ) {
            throw new ForbiddenException(
                'Chức năng tạo dự báo thủ công chưa được bật.',
            );
        }
        return { id: shop.id, createdAt: shop.createdAt };
    }
}
