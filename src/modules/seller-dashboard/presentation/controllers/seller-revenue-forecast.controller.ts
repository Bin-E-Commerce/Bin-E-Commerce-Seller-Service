// HTTP boundary của Forecast dành riêng cho Gateway; nghiệp vụ và ownership nằm trong use case.

import {
    ConflictException,
    Controller,
    Get,
    Header,
    Headers,
    Post,
    Res,
    UseGuards,
} from '@nestjs/common';
import {
    ApiCreatedResponse,
    ApiOkResponse,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { SELLER_REVENUE_FORECAST_RESPONSE_SCHEMA } from '@common/types/seller-revenue-forecast-response.schema';
import { SellerRevenueForecastService } from '@/modules/seller-dashboard/application/services/seller-revenue-forecast.service';
import type { SellerRevenueForecast } from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import { RevenueForecastGatewayGuard } from '@/modules/seller-dashboard/presentation/guards/revenue-forecast-gateway.guard';

// Dùng cùng dashboard prefix và chặn truy cập trực tiếp bằng header danh tính chưa xác thực.
@ApiTags('Seller revenue forecast')
@Controller('seller/dashboard')
@UseGuards(RevenueForecastGatewayGuard)
export class SellerRevenueForecastController {
    // Controller chỉ lấy identity đã xác thực và đặt metadata HTTP cho kết quả.
    constructor(private readonly forecast: SellerRevenueForecastService) {}

    // Đọc snapshot ngày hiện tại theo danh tính, không nhận shopId hoặc cutoffDate từ client.
    @Get('revenue-forecast')
    @Header('Cache-Control', 'private, no-store')
    @ApiOkResponse({ schema: SELLER_REVENUE_FORECAST_RESPONSE_SCHEMA })
    get(
        @Headers('x-user-id') ownerUserId?: string,
    ): Promise<SellerRevenueForecast> {
        return this.forecast.get(ownerUserId);
    }

    // Dùng request ID đã chuẩn hóa từ middleware để ghép các bước Order và AI của lần tạo.
    // Chọn 201 khi ghi mới, 200 khi retry đọc snapshot và gợi ý retry khi lease bận.
    @Post('revenue-forecasts')
    @Header('Cache-Control', 'private, no-store')
    @ApiCreatedResponse({ schema: SELLER_REVENUE_FORECAST_RESPONSE_SCHEMA })
    @ApiOkResponse({ schema: SELLER_REVENUE_FORECAST_RESPONSE_SCHEMA })
    @ApiResponse({ status: 409, description: 'FORECAST_IN_PROGRESS' })
    async create(
        @Headers('x-user-id') ownerUserId: string | undefined,
        @Res({ passthrough: true }) response: Response,
    ): Promise<SellerRevenueForecast> {
        try {
            const requestId = response.getHeader('x-request-id');
            const result = await this.forecast.create(
                ownerUserId,
                undefined,
                typeof requestId === 'string' ? requestId : undefined,
            );
            response.status(result.created ? 201 : 200);
            return result.snapshot;
        } catch (error) {
            if (error instanceof ConflictException)
                response.setHeader('Retry-After', '2');
            throw error;
        }
    }
}
