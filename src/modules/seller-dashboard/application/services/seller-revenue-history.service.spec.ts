// Kiểm tra nguồn lịch sử Forecast theo ngày Việt Nam và cách bù số 0 sau lần đọc Order thành công.

import {
    BadGatewayException,
    ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderDashboardClient } from '@/modules/seller-dashboard/application/clients/order-dashboard.client';
import { SellerRevenueHistoryService } from '@/modules/seller-dashboard/application/services/seller-revenue-history.service';

// Cố định mốc để các ca qua 00:00 Việt Nam không phụ thuộc ngày chạy Jest.
describe('SellerRevenueHistoryService', () => {
    let target: SellerRevenueHistoryService;
    let mockGetRevenueSeries: jest.SpiedFunction<
        OrderDashboardClient['getRevenueSeries']
    >;
    const midnight = new Date('2026-11-28T17:00:00Z');
    const opened = new Date('2026-11-25T02:30:00Z');

    // Thay riêng HTTP client bằng spy, giữ nguyên cách use case tính cửa sổ lịch sử.
    beforeEach(() => {
        const client = new OrderDashboardClient(new ConfigService());
        mockGetRevenueSeries = jest.spyOn(client, 'getRevenueSeries');
        target = new SellerRevenueHistoryService(client);
    });

    // Bù số 0 từ ngày trọn vẹn đầu tiên, không lấy ngày mở shop hoặc ngày hiện tại vào chuỗi.
    it('fills missing closed days without changing decimal money from Order', async () => {
        // Arrange
        mockGetRevenueSeries.mockResolvedValue([
            { date: '2026-11-27', grossRevenueVnd: '1745000.29' },
        ]);

        // Act
        const history = await target.getForShop(
            'shop-a',
            opened,
            midnight,
            'request-forecast',
        );

        // Assert
        expect(mockGetRevenueSeries).toHaveBeenCalledWith(
            'shop-a',
            {
                fromDate: '2026-11-26',
                toDate: '2026-11-29',
            },
            'request-forecast',
        );
        expect(history).toEqual({
            cutoffDate: '2026-11-29',
            history: [
                { date: '2026-11-26', grossRevenueVnd: '0.00' },
                { date: '2026-11-27', grossRevenueVnd: '1745000.29' },
                { date: '2026-11-28', grossRevenueVnd: '0.00' },
            ],
        });
    });

    // Shop cũ chỉ kéo tối đa 180 ngày liền trước mốc Việt Nam để giới hạn tải và kích thước chuỗi.
    it('bounds the oldest history to 180 full days', async () => {
        // Arrange
        mockGetRevenueSeries.mockResolvedValue([]);

        // Act
        const history = await target.getForShop(
            'shop-a',
            new Date('2025-12-01T00:00:00Z'),
            midnight,
        );

        // Assert
        expect(mockGetRevenueSeries).toHaveBeenCalledWith(
            'shop-a',
            {
                fromDate: '2026-06-02',
                toDate: '2026-11-29',
            },
            undefined,
        );
        expect(history.history).toHaveLength(180);
        expect(history.history.at(-1)).toEqual({
            date: '2026-11-28',
            grossRevenueVnd: '0.00',
        });
    });

    // Shop mới chưa từng có ngày đóng không gọi Order với khoảng rỗng.
    it('returns an empty history without querying Order when no complete day exists', async () => {
        // Arrange
        const openedYesterday = new Date('2026-11-28T15:00:00Z');

        // Act
        const history = await target.getForShop(
            'shop-a',
            openedYesterday,
            midnight,
        );

        // Assert
        expect(history).toEqual({ cutoffDate: '2026-11-29', history: [] });
        expect(mockGetRevenueSeries).not.toHaveBeenCalled();
    });

    // Dữ liệu trùng ngày hoặc lẫn một ngày ngoài khoảng là lỗi hợp đồng, không thể thay bằng 0.
    it.each([
        ['duplicate', ['2026-11-27', '2026-11-27']],
        ['outside', ['2026-11-29']],
    ])('rejects a %s date from Order', async (_reason, dates) => {
        // Arrange
        mockGetRevenueSeries.mockResolvedValue(
            dates.map((date) => ({ date, grossRevenueVnd: '1.00' })),
        );

        // Act and Assert
        await expect(
            target.getForShop('shop-a', opened, midnight),
        ).rejects.toBeInstanceOf(BadGatewayException);
    });

    // Giữ nguyên lỗi nguồn để Forecast không diễn giải một lần timeout thành dữ liệu 0.
    it('propagates an unavailable Order Service response', async () => {
        // Arrange
        const failure = new ServiceUnavailableException('Order chưa sẵn sàng.');
        mockGetRevenueSeries.mockRejectedValue(failure);

        // Act and Assert
        await expect(
            target.getForShop('shop-a', opened, midnight),
        ).rejects.toBe(failure);
    });
});
