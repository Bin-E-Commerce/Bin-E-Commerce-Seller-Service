// Kiểm tra ownership và cách chọn kỳ Forecast, thay toàn bộ I/O bằng mock.

import {
    ForbiddenException,
    NotFoundException,
    ServiceUnavailableException,
    UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Shop } from '@/database/shop-profile/entities/shop.entity';
import { ShopStatus } from '@/database/shop-profile/enums/shop-status.enum';
import { ShopOwnershipService } from '@/modules/shop-profile/application/services/shop-ownership.service';
import { AiRevenueForecastClient } from '@/modules/seller-dashboard/application/clients/ai-revenue-forecast.client';
import { RevenueForecastGenerationService } from '@/modules/seller-dashboard/application/services/forecast-job/revenue-forecast-generation.service';
import { SellerRevenueForecastService } from '@/modules/seller-dashboard/application/services/seller-revenue-forecast.service';
import { SellerRevenueHistoryService } from '@/modules/seller-dashboard/application/services/seller-revenue-history.service';
import type { RevenueForecastSnapshot } from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';

const owner = 'owner-a';
const cutoff = '2026-11-29';
const midnight = new Date('2026-11-28T17:00:00Z');
const createdAt = new Date('2026-11-28T02:15:00Z');
const snapshot: RevenueForecastSnapshot = {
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
    generatedAt: '2026-11-28T17:00:00Z',
    reason: 'HISTORY_TOO_SHORT',
};

// Tạo bản ghi shop cục bộ với các trường use case Forecast dùng để xác định quyền và ngày mở shop.
function makeShop(status: ShopStatus, financeLocked: boolean): Shop {
    return Object.assign(new Shop(), {
        id: 'shop-a',
        createdAt,
        status,
        financeLocked,
    });
}

// Mỗi ca có mock riêng và khởi tạo use case qua DI thật của Nest.
describe('SellerRevenueForecastService', () => {
    let target: SellerRevenueForecastService;
    let mockOwner: jest.Mocked<Pick<ShopOwnershipService, 'findOwnedShop'>>;
    let mockHistory: jest.Mocked<
        Pick<SellerRevenueHistoryService, 'getForShop'>
    >;
    let mockAi: jest.Mocked<Pick<AiRevenueForecastClient, 'get' | 'put'>>;
    let mockConfig: { get: jest.Mock<string, [string]> };

    // Cấp shop mặc định ở trạng thái ACTIVE và bật cờ tạo để từng ca chỉ thay biến cần kiểm tra.
    beforeEach(async () => {
        mockOwner = { findOwnedShop: jest.fn() };
        mockHistory = { getForShop: jest.fn() };
        mockAi = { get: jest.fn(), put: jest.fn() };
        mockConfig = { get: jest.fn() };
        mockConfig.get.mockReturnValue('true');
        mockOwner.findOwnedShop.mockResolvedValue(
            makeShop(ShopStatus.ACTIVE, false),
        );
        const module = await Test.createTestingModule({
            providers: [
                SellerRevenueForecastService,
                RevenueForecastGenerationService,
                { provide: ShopOwnershipService, useValue: mockOwner },
                { provide: SellerRevenueHistoryService, useValue: mockHistory },
                { provide: AiRevenueForecastClient, useValue: mockAi },
                { provide: ConfigService, useValue: mockConfig },
            ],
        }).compile();
        target = module.get(SellerRevenueForecastService);
    });

    // Dọn mock để số lần gọi không lẫn nhau giữa các ca retry và lỗi.
    afterEach(() => {
        jest.clearAllMocks();
    });

    // GET lấy scope từ shop của owner và đổi ngày ngay tại 00:00 ở Việt Nam.
    it('should read the new Vietnam date and return not_generated when cache misses', async () => {
        // Arrange
        mockAi.get.mockResolvedValue(null);

        // Act
        const before = await target.get(
            owner,
            new Date(midnight.getTime() - 1),
        );
        const after = await target.get(owner, midnight);

        // Assert
        expect(before.cutoffDate).toBe('2026-11-28');
        expect(after).toEqual({
            ...snapshot,
            status: 'not_generated',
            historyDays: null,
            generatedAt: null,
            reason: null,
        });
        expect(mockOwner.findOwnedShop).toHaveBeenCalledWith(owner);
        expect(mockAi.get.mock.calls).toEqual([
            ['shop-a', '2026-11-28'],
            ['shop-a', cutoff],
        ]);
        expect(mockHistory.getForShop).not.toHaveBeenCalled();
    });

    // Request tạo mới giữ cùng thời điểm, phạm vi shop và ID tương quan từ Order tới AI.
    it('should create a snapshot with the original clock instant when no snapshot exists', async () => {
        // Arrange
        mockAi.get.mockResolvedValue(null);
        mockHistory.getForShop.mockResolvedValue({
            cutoffDate: cutoff,
            history: [],
        });
        mockAi.put.mockResolvedValue({ created: true, snapshot });

        // Act
        const result = await target.create(owner, midnight, 'request-forecast');

        // Assert
        expect(result).toEqual({ created: true, snapshot });
        expect(mockAi.get).toHaveBeenCalledWith('shop-a', cutoff);
        expect(mockHistory.getForShop).toHaveBeenCalledWith(
            'shop-a',
            createdAt,
            midnight,
            'request-forecast',
        );
        expect(mockAi.put).toHaveBeenCalledWith(
            'shop-a',
            cutoff,
            [],
            'request-forecast',
        );
    });

    // POST trùng đọc snapshot cũ trước, tránh gọi Order và tránh fit lại.
    it('should reuse a stored snapshot without requesting Order on retry', async () => {
        // Arrange
        mockAi.get.mockResolvedValue(snapshot);

        // Act
        const result = await target.create(owner, midnight);

        // Assert
        expect(result).toEqual({ created: false, snapshot });
        expect(mockAi.get).toHaveBeenCalledTimes(1);
        expect(mockHistory.getForShop).not.toHaveBeenCalled();
        expect(mockAi.put).not.toHaveBeenCalled();
    });

    // Chủ shop bị khóa tài chính được xem dữ liệu tối thiểu, nhưng quyền ghi vẫn yêu cầu ACTIVE.
    it('should allow finance-locked shop reads and reject creation', async () => {
        // Arrange
        mockOwner.findOwnedShop.mockResolvedValue(
            makeShop(ShopStatus.SUSPENDED, true),
        );
        mockAi.get.mockResolvedValue(snapshot);

        // Act and Assert
        await expect(target.get(owner, midnight)).resolves.toEqual(snapshot);
        await expect(target.create(owner, midnight)).rejects.toBeInstanceOf(
            ForbiddenException,
        );
        expect(mockAi.get).toHaveBeenCalledTimes(1);
        expect(mockAi.put).not.toHaveBeenCalled();
    });

    // Trạng thái không được dashboard cho phép hoặc cờ demo tắt đều chặn trước I/O thu thập doanh thu.
    it('should reject disabled manual generation and suspended shops before downstream calls', async () => {
        // Arrange
        mockConfig.get.mockReturnValue('false');
        mockOwner.findOwnedShop.mockResolvedValueOnce(
            makeShop(ShopStatus.SUSPENDED, false),
        );

        // Act and Assert
        await expect(target.get(owner, midnight)).rejects.toBeInstanceOf(
            ForbiddenException,
        );
        await expect(target.create(owner, midnight)).rejects.toBeInstanceOf(
            ForbiddenException,
        );
        expect(mockAi.get).not.toHaveBeenCalled();
        expect(mockHistory.getForShop).not.toHaveBeenCalled();
    });

    // Request thiếu identity hoặc không sở hữu shop không được truy cập snapshot của shop bất kỳ.
    it('should reject missing identity and absent ownership before requesting AI', async () => {
        // Arrange
        mockOwner.findOwnedShop.mockResolvedValue(null);

        // Act and Assert
        await expect(target.get(undefined, midnight)).rejects.toBeInstanceOf(
            UnauthorizedException,
        );
        await expect(
            target.create('unrelated', midnight),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(mockOwner.findOwnedShop.mock.calls).toEqual([['unrelated']]);
        expect(mockAi.get).not.toHaveBeenCalled();
    });

    // Redis lỗi được truyền nguyên trạng và không làm Seller gọi Order với dữ liệu fallback.
    it('should keep unavailability distinct from not_generated', async () => {
        // Arrange
        const failure = new ServiceUnavailableException('Redis unavailable');
        mockAi.get.mockRejectedValue(failure);

        // Act and Assert
        await expect(target.get(owner, midnight)).rejects.toBe(failure);
        await expect(target.create(owner, midnight)).rejects.toBe(failure);
        expect(mockHistory.getForShop).not.toHaveBeenCalled();
    });
});
