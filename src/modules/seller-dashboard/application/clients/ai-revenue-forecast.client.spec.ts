// Kiểm tra client Forecast nhận JSON hợp lệ, kiểm scope và ánh xạ mã HTTP mà không gọi mạng.

import {
    BadGatewayException,
    ConflictException,
    ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiRevenueForecastClient } from '@/modules/seller-dashboard/application/clients/ai-revenue-forecast.client';

const resource =
    'http://ai.test/api/v1/internal/revenue-forecasts/shop-a/2026-11-29';
const cutoff = '2026-11-29';
const internalSnapshot = {
    shopId: 'shop-a',
    status: 'insufficient_history',
    cutoffDate: cutoff,
    timezone: 'Asia/Ho_Chi_Minh',
    currency: 'VND',
    historyDays: 0,
    history: [],
    forecast: [],
    totalGrossRevenueVnd: null,
    method: null,
    modelVersion: 'ridge-v1',
    generatedAt: '2026-11-29T10:00:00.123456Z',
    reason: 'HISTORY_TOO_SHORT',
};

// Kiểm thử qua public client và giữ thực thi thật của tầng chuyển đổi HTTP.
describe('AiRevenueForecastClient', () => {
    let target: AiRevenueForecastClient;
    let mockFetch: jest.SpiedFunction<typeof fetch>;

    // Chặn fetch trước khi request ra ngoài; config là địa chỉ và bí mật chỉ dùng trong test.
    beforeEach(() => {
        target = new AiRevenueForecastClient(
            new ConfigService({
                AI_SERVICE_URL: 'http://ai.test/',
                INTERNAL_SERVICE_TOKEN: 'fixture-token',
            }),
        );
        mockFetch = jest.spyOn(globalThis, 'fetch');
    });

    // Hoàn nguyên fetch để không thay hành vi của các suite khác.
    afterEach(() => {
        jest.restoreAllMocks();
    });

    // PUT dùng token nội bộ và giữ nguyên dấu hiệu 201, chỉ xuất các trường công khai của snapshot.
    it('should map an AI creation without leaking the internal shop identifier', async () => {
        // Arrange
        mockFetch.mockResolvedValue(
            Response.json(internalSnapshot, { status: 201 }),
        );
        const { shopId, ...publicSnapshot } = internalSnapshot;

        // Act
        const result = await target.put(shopId, cutoff, []);

        // Assert
        expect(result).toEqual({ created: true, snapshot: publicSnapshot });
        expect(mockFetch).toHaveBeenCalledWith(
            resource,
            expect.objectContaining({
                method: 'PUT',
                redirect: 'error',
                headers: expect.objectContaining({
                    'x-internal-service-token': 'fixture-token',
                }),
                body: JSON.stringify({
                    timezone: 'Asia/Ho_Chi_Minh',
                    currency: 'VND',
                    history: [],
                }),
            }),
        );
    });

    // Chỉ miss đặc thù từ AI là chưa tạo; route không tồn tại có thể do cấu hình URL sai.
    it('should differentiate a missing snapshot from an unknown 404', async () => {
        // Arrange
        mockFetch.mockResolvedValueOnce(
            Response.json({ code: 'FORECAST_NOT_FOUND' }, { status: 404 }),
        );
        mockFetch.mockResolvedValueOnce(
            Response.json({ detail: 'Not found' }, { status: 404 }),
        );

        // Act and Assert
        await expect(target.get('shop-a', cutoff)).resolves.toBeNull();
        await expect(target.get('shop-a', cutoff)).rejects.toBeInstanceOf(
            BadGatewayException,
        );
    });

    // Sai shop, tổng sai hoặc lý do mâu thuẫn với lịch sử đều thành 502 kể cả HTTP 200.
    it.each([
        { ...internalSnapshot, shopId: 'shop-b' },
        { ...internalSnapshot, totalGrossRevenueVnd: '30.00' },
        {
            ...internalSnapshot,
            historyDays: 90,
            reason: 'NO_RECENT_REVENUE',
            history: Array.from({ length: 7 }, (_, index) => ({
                date: '2026-11-' + (22 + index),
                grossRevenueVnd: index === 0 ? '100000.00' : '0.00',
            })),
        },
    ])(
        'should reject a successful response that violates the snapshot contract',
        async (value) => {
            // Arrange
            mockFetch.mockResolvedValue(Response.json(value));

            // Act and Assert
            await expect(target.get('shop-a', cutoff)).rejects.toBeInstanceOf(
                BadGatewayException,
            );
        },
    );

    // Lỗi upstream và timeout body vẫn là 503, trong khi lease đang bận giữ riêng lỗi 409.
    it('should map network and upstream errors separately from a busy forecast', async () => {
        // Arrange
        mockFetch.mockRejectedValueOnce(
            new DOMException('Request timed out', 'TimeoutError'),
        );
        mockFetch.mockResolvedValueOnce(Response.json({}, { status: 503 }));
        mockFetch.mockResolvedValueOnce(
            Response.json({ code: 'FORECAST_IN_PROGRESS' }, { status: 409 }),
        );

        // Act and Assert
        await expect(target.get('shop-a', cutoff)).rejects.toBeInstanceOf(
            ServiceUnavailableException,
        );
        await expect(target.get('shop-a', cutoff)).rejects.toBeInstanceOf(
            ServiceUnavailableException,
        );
        await expect(target.put('shop-a', cutoff, [])).rejects.toBeInstanceOf(
            ConflictException,
        );
    });
});
