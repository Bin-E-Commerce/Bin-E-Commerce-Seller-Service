// Kiểm tra phạm vi theo shop, phân trang và retry của job với I/O được thay bằng mock.

import {
    BadRequestException,
    ConflictException,
    ServiceUnavailableException,
} from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import { StructuredLogger } from '@common/observability/http-observability';
import type { ForecastJobShopsRepository } from '@/modules/seller-dashboard/application/contracts/forecast-job-shops.repository';
import type { RevenueForecastGenerationService } from '@/modules/seller-dashboard/application/services/forecast-job/revenue-forecast-generation.service';
import { SellerDailyForecastJob } from '@/modules/seller-dashboard/application/services/forecast-job/seller-daily-forecast.job';
import type {
    ForecastShop,
    RevenueForecastWriteResult,
} from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';

jest.mock('node:timers/promises', () => ({
    setTimeout: jest.fn().mockResolvedValue(undefined),
}));

const startedAt = new Date('2026-11-28T17:15:00Z');
const shopA = { id: 'a', createdAt: new Date('2026-06-01T00:00:00Z') };
const shopB = { ...shopA, id: 'b' };
const write: RevenueForecastWriteResult = {
    created: true,
    snapshot: {
        status: 'insufficient_history',
        cutoffDate: '2026-11-29',
        timezone: 'Asia/Ho_Chi_Minh',
        currency: 'VND',
        historyDays: 0,
        history: [],
        forecast: [],
        totalGrossRevenueVnd: null,
        method: null,
        modelVersion: 'ridge-v1',
        generatedAt: '2026-11-28T17:15:01Z',
        reason: 'HISTORY_TOO_SHORT',
    },
};

describe(SellerDailyForecastJob.name, () => {
    let job: SellerDailyForecastJob;
    let shops: jest.Mocked<ForecastJobShopsRepository>;
    let generate: jest.MockedFunction<
        RevenueForecastGenerationService['generateForShop']
    >;

    // Giữ job thật và thay riêng danh sách shop, gọi pipeline, log và độ trễ giữa các lần thử.
    beforeEach(() => {
        shops = { listEligible: jest.fn(), findEligible: jest.fn() };
        generate = jest.fn().mockResolvedValue(write);
        jest.spyOn(StructuredLogger.prototype, 'logEvent').mockImplementation(
            () => undefined,
        );
        job = new SellerDailyForecastJob(shops, {
            generateForShop: generate,
        } as unknown as RevenueForecastGenerationService);
    });

    // Khôi phục logger cho những suite dùng pipeline HTTP thật.
    afterEach(() => {
        jest.mocked(delay).mockClear();
        jest.restoreAllMocks();
    });

    // Hai lỗi tạm thời của B giữ nguyên ngày Việt Nam và không làm chạy lại shop A đã xong.
    it('retries only the transiently failing shop and keeps the same cutoff', async () => {
        shops.listEligible.mockResolvedValue([shopA, shopB]);
        shops.findEligible.mockResolvedValue(shopB);
        let failuresRemaining = 2;
        // Mô phỏng cùng một shop mất upstream hai lần trước khi pipeline phản hồi thành công.
        generate.mockImplementation(async (shop) => {
            if (shop.id === shopB.id && failuresRemaining-- > 0)
                throw new ServiceUnavailableException();
            return write;
        });

        const summary = await job.run(startedAt);

        expect(summary).toEqual({
            cutoffDate: '2026-11-29',
            created: 2,
            reused: 0,
            insufficientHistory: 2,
            skipped: 0,
            failed: 0,
        });
        expect(shops.findEligible).toHaveBeenCalledTimes(2);
        expect(jest.mocked(delay).mock.calls).toEqual([[2_000], [4_000]]);
        expect(
            generate.mock.calls.map(([shop, date]) => [
                shop.id,
                date.getTime(),
            ]),
        ).toEqual(['a', 'b', 'b', 'b'].map((id) => [id, startedAt.getTime()]));
    });

    // 409 sau khi dùng hết retry dịch vụ vẫn có một lượt chờ khóa của đúng shop đang lỗi.
    it('waits for the full lease after consuming the upstream retries', async () => {
        shops.findEligible.mockResolvedValue(shopB);
        generate
            .mockRejectedValueOnce(new ServiceUnavailableException())
            .mockRejectedValueOnce(new ServiceUnavailableException())
            .mockRejectedValueOnce(new ConflictException());

        expect(await job.run(startedAt, shopB.id)).toMatchObject({
            created: 1,
            failed: 0,
        });
        expect(jest.mocked(delay).mock.calls).toEqual([
            [2_000],
            [4_000],
            [15_000],
        ]);
        expect(generate).toHaveBeenCalledTimes(4);
        expect(
            generate.mock.calls.every(
                ([shop, date]) => shop.id === shopB.id && date === startedAt,
            ),
        ).toBe(true);
    });

    // Nếu có writer mới giữ lease sau khi đã đợi hết một TTL, báo lỗi để tránh chờ không giới hạn.
    it('reports a persistent conflict after one lease wait', async () => {
        shops.findEligible.mockResolvedValue(shopB);
        generate.mockRejectedValue(new ConflictException());

        expect(await job.run(startedAt, shopB.id)).toMatchObject({
            created: 0,
            failed: 1,
        });
        expect(jest.mocked(delay).mock.calls).toEqual([[15_000]]);
        expect(generate).toHaveBeenCalledTimes(2);
    });

    // Retry vận hành chỉ tra đúng shop được giao. Lỗi do input không tiêu thêm lượt thử tự động.
    it('targets one shop without scanning the batch and does not retry a permanent error', async () => {
        shops.findEligible.mockResolvedValue(shopB);
        generate.mockRejectedValue(new BadRequestException());

        expect(await job.run(startedAt, shopB.id)).toMatchObject({
            failed: 1,
            created: 0,
        });
        expect(shops.listEligible).not.toHaveBeenCalled();
        expect(shops.findEligible).toHaveBeenCalledTimes(1);
        expect(generate).toHaveBeenCalledTimes(1);
        expect(generate).toHaveBeenCalledWith(
            shopB,
            startedAt,
            expect.any(String),
        );
    });

    // Khi shop bị khóa trong khoảng chờ, không được tiếp tục tạo snapshot từ kết quả kiểm tra cũ.
    it('skips a shop that became ineligible while retry was waiting', async () => {
        shops.listEligible.mockResolvedValue([shopA]);
        shops.findEligible.mockResolvedValue(null);
        generate.mockRejectedValue(new ServiceUnavailableException());

        expect(await job.run(startedAt)).toMatchObject({
            skipped: 1,
            failed: 0,
        });
        expect(generate).toHaveBeenCalledTimes(1);
    });

    // Mỗi trang dùng ID cuối làm con trỏ. Snapshot đã có vẫn tính là thành công trong lần chạy lại.
    it('advances with the last shop ID and counts idempotent reuse across pages', async () => {
        const page: ForecastShop[] = Array.from({ length: 25 }, (_, index) => ({
            ...shopA,
            id: String(index),
        }));
        shops.listEligible
            .mockResolvedValueOnce(page)
            .mockResolvedValueOnce([shopB]);
        generate.mockResolvedValue({ ...write, created: false });

        expect(await job.run(startedAt)).toMatchObject({
            reused: 26,
            insufficientHistory: 26,
            created: 0,
            failed: 0,
        });
        expect(shops.listEligible.mock.calls).toEqual([
            [startedAt, undefined, 25],
            [startedAt, '24', 25],
        ]);
        expect(generate).toHaveBeenCalledTimes(26);
    });
});
