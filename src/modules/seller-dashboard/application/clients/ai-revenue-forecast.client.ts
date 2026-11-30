// Client HTTP nội bộ cho Forecast. Chỉ mã cache miss đã thỏa thuận được diễn giải là chưa có snapshot.

import {
    BadGatewayException,
    ConflictException,
    Injectable,
    Logger,
    ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
    FORECAST_CURRENCY,
    FORECAST_TIMEZONE,
} from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import type {
    RevenueForecastSnapshot,
    RevenueForecastWriteResult,
} from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import type { SellerRevenuePoint } from '@/modules/seller-dashboard/application/types/seller-revenue-history.types';
import {
    isForecastRecord,
    parseRevenueForecastSnapshot,
} from '@/modules/seller-dashboard/application/utils/validate-revenue-forecast.util';

const AI_TIMEOUT_MS = 4_500;

// Cô lập lỗi transport và hợp đồng AI để use case chỉ nhận snapshot đã kiểm tra.
@Injectable()
export class AiRevenueForecastClient {
    private readonly logger = new Logger(AiRevenueForecastClient.name);
    private readonly baseUrl: string;
    private readonly token: string;

    // Đọc URL nội bộ và token từ cấu hình server, không nhận địa chỉ hoặc credential từ người dùng.
    constructor(config: ConfigService) {
        this.baseUrl = config
            .get<string>('AI_SERVICE_URL', 'http://localhost:3009')
            .replace(/\/+$/u, '');
        this.token = config.get<string>('INTERNAL_SERVICE_TOKEN', '');
    }

    // Chỉ chuyển 404 kèm FORECAST_NOT_FOUND thành null; 404 từ proxy/route cấu hình sai vẫn báo 502.
    async get(
        shopId: string,
        cutoffDate: string,
    ): Promise<RevenueForecastSnapshot | null> {
        const response = await this.request(shopId, cutoffDate);
        const payload = await this.readJson(response);
        if (
            response.status === 404 &&
            isForecastRecord(payload) &&
            payload.code === 'FORECAST_NOT_FOUND'
        ) {
            return null;
        }
        if (response.status !== 200) throw this.contractError(response);
        return this.requireSnapshot(payload, response, shopId, cutoffDate);
    }

    // Truyền request ID của lần tạo và giữ kết quả 200 khi dùng bản cũ, 201 khi ghi mới.
    async put(
        shopId: string,
        cutoffDate: string,
        history: SellerRevenuePoint[],
        requestId?: string,
    ): Promise<RevenueForecastWriteResult> {
        const response = await this.request(
            shopId,
            cutoffDate,
            history,
            requestId,
        );
        const payload = await this.readJson(response);
        if (
            response.status === 409 &&
            isForecastRecord(payload) &&
            payload.code === 'FORECAST_IN_PROGRESS'
        ) {
            throw new ConflictException({
                statusCode: 409,
                code: 'FORECAST_IN_PROGRESS',
                message: 'Dự báo đang được tạo. Vui lòng thử lại.',
            });
        }
        if (response.status !== 200 && response.status !== 201)
            throw this.contractError(response);
        return {
            created: response.status === 201,
            snapshot: this.requireSnapshot(
                payload,
                response,
                shopId,
                cutoffDate,
            ),
        };
    }

    // Chặn redirect để token không rời AI Service; timeout cũng giới hạn lúc nhận body.
    // Lỗi mạng hoặc 5xx là lỗi tạm thời, không được dùng làm tín hiệu để Seller bù 0.
    private async request(
        shopId: string,
        cutoffDate: string,
        history?: SellerRevenuePoint[],
        requestId?: string,
    ): Promise<Response> {
        const resource =
            this.baseUrl +
            '/api/v1/internal/revenue-forecasts/' +
            encodeURIComponent(shopId) +
            '/' +
            encodeURIComponent(cutoffDate);
        if (!this.token) {
            throw new ServiceUnavailableException(
                'Dự báo doanh thu chưa được cấu hình.',
            );
        }

        const headers: Record<string, string> = {
            accept: 'application/json',
            'x-internal-service-token': this.token,
        };
        if (history) headers['content-type'] = 'application/json';
        // Chỉ dùng ID tương quan đã được chuẩn hóa ở biên HTTP của Seller.
        if (requestId) headers['x-request-id'] = requestId;
        const response = await fetch(resource, {
            method: history ? 'PUT' : 'GET',
            body: history
                ? JSON.stringify({
                      timezone: FORECAST_TIMEZONE,
                      currency: FORECAST_CURRENCY,
                      history,
                  })
                : undefined,
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(AI_TIMEOUT_MS),
        }).catch(() => null);
        if (!response || response.status >= 500) {
            throw new ServiceUnavailableException(
                'Dịch vụ dự báo doanh thu tạm thời chưa sẵn sàng.',
            );
        }
        return response;
    }

    // Lỗi parse JSON là sai hợp đồng, còn timeout xảy ra sau header vẫn là lỗi 503.
    private async readJson(response: Response): Promise<unknown> {
        try {
            return (await response.json()) as unknown;
        } catch (error) {
            if (error instanceof SyntaxError)
                throw this.contractError(response);
            throw new ServiceUnavailableException(
                'Không đọc được phản hồi từ dịch vụ dự báo doanh thu.',
            );
        }
    }

    // Chỉ trả trường công khai khi snapshot khớp shop/ngày được yêu cầu và đủ điểm theo đúng trạng thái.
    private requireSnapshot(
        payload: unknown,
        response: Response,
        shopId: string,
        cutoffDate: string,
    ): RevenueForecastSnapshot {
        const snapshot = parseRevenueForecastSnapshot(
            payload,
            shopId,
            cutoffDate,
        );
        if (snapshot === null) throw this.contractError(response);
        return snapshot;
    }

    // Ghi request ID của AI để truy vết lỗi tích hợp, giữ log sạch khỏi lịch sử doanh thu và token.
    private contractError(response: Response): BadGatewayException {
        const candidate = response.headers.get('x-request-id') ?? '';
        const requestId = /^[a-zA-Z0-9_.:-]{1,128}$/u.test(candidate)
            ? candidate
            : 'missing';
        this.logger.warn(
            'Sai hợp đồng AI Forecast, HTTP ' +
                response.status +
                ', requestId=' +
                requestId,
        );
        return new BadGatewayException(
            'Dịch vụ dự báo doanh thu trả phản hồi sai hợp đồng.',
        );
    }
}
