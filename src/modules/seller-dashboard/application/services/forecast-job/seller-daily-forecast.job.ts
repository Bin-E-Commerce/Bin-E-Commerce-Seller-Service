// Điều phối một lượt Forecast ngày Việt Nam, giới hạn tải và ghi kết quả riêng cho từng shop.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { StructuredLogger } from '@common/observability/http-observability';
import { FORECAST_JOB_SHOPS } from '@/modules/seller-dashboard/application/contracts/forecast-job-shops.repository';
import type { ForecastJobShopsRepository } from '@/modules/seller-dashboard/application/contracts/forecast-job-shops.repository';
import { RevenueForecastGenerationService } from '@/modules/seller-dashboard/application/services/forecast-job/revenue-forecast-generation.service';
import type { ForecastShop } from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import { toVietnamDateKey } from '@/modules/seller-dashboard/application/utils/dashboard-date-range.util';

const BATCH_SIZE = 25;
const CONCURRENCY = 2;
const RETRY_DELAYS_MS = [2_000, 4_000];
const RETRYABLE_UPSTREAM = new Set([502, 503, 504]);
// AI đặt lease Redis với TTL 15 giây. Chờ trọn TTL nếu writer mất tiến trình trước khi publish.
const LEASE_RETRY_DELAY_MS = 15_000;

export type DailyForecastSummary = {
    cutoffDate: string;
    created: number;
    reused: number;
    insufficientHistory: number;
    skipped: number;
    failed: number;
};

// Dùng danh sách shop nội bộ và pipeline chung để không mở quyền tạo Forecast cho người bán.
@Injectable()
export class SellerDailyForecastJob {
    private readonly logger = new StructuredLogger('seller-forecast-job');

    // Tách nguồn shop khỏi việc tạo snapshot để batch chỉ điều phối nghiệp vụ và báo kết quả.
    constructor(
        @Inject(FORECAST_JOB_SHOPS)
        private readonly shops: ForecastJobShopsRepository,
        private readonly generation: RevenueForecastGenerationService,
    ) {}

    // Chốt cutoff một lần cho cả lượt, kể cả retry và trường hợp chuyển ngày khi đang chạy.
    // Có shop ID thì chỉ tra một shop. Lượt toàn bộ dùng keyset và giới hạn hai tác vụ song song.
    // Giữ bộ đếm thay vì tích lũy snapshot hoặc danh sách lỗi, chi tiết đọc theo từng dòng log.
    async run(startedAt: Date, shopId?: string): Promise<DailyForecastSummary> {
        const summary: DailyForecastSummary = {
            cutoffDate: toVietnamDateKey(startedAt),
            created: 0,
            reused: 0,
            insufficientHistory: 0,
            skipped: 0,
            failed: 0,
        };

        if (shopId !== undefined) {
            const shop = await this.shops.findEligible(shopId, startedAt);
            if (shop) await this.processShop(shop, startedAt, summary);
            else this.skipShop(shopId, summary);
            return summary;
        }

        let afterId: string | undefined;
        for (;;) {
            const batch = await this.shops.listEligible(
                startedAt,
                afterId,
                BATCH_SIZE,
            );
            for (let from = 0; from < batch.length; from += CONCURRENCY) {
                await Promise.all(
                    batch
                        .slice(from, from + CONCURRENCY)
                        .map((shop) =>
                            this.processShop(shop, startedAt, summary),
                        ),
                );
            }
            // Trang cuối hoặc rỗng kết thúc lượt chạy. Chỉ dùng con trỏ khi đã có bản ghi cuối xác định.
            const lastShop = batch.at(-1);
            if (!lastShop || batch.length < BATCH_SIZE) return summary;
            afterId = lastShop.id;
        }
    }

    // Mỗi shop có tối đa hai lần retry upstream và một lần chờ lease riêng, cùng cutoff.
    // Kiểm tra lại quyền sau khi chờ để bỏ qua shop đã khóa hoặc tạm ngưng.
    // Một shop hết lượt retry vẫn để các shop khác chạy tiếp. ID theo từng lần giúp ghép log downstream.
    private async processShop(
        shop: ForecastShop,
        startedAt: Date,
        summary: DailyForecastSummary,
    ): Promise<void> {
        let upstreamRetries = 0;
        let waitedForLease = false;
        for (let attempt = 1; ; attempt++) {
            const requestId = randomUUID();
            const scope = {
                shopId: shop.id,
                cutoffDate: summary.cutoffDate,
                attempt,
                requestId,
            };
            try {
                const { created, snapshot } =
                    await this.generation.generateForShop(
                        shop,
                        startedAt,
                        requestId,
                    );
                const outcome = created ? 'created' : 'reused';
                summary[outcome]++;
                // Lịch sử ngắn là snapshot hợp lệ. Cũng dùng lại khi chạy lại trong cùng ngày.
                if (snapshot.status === 'insufficient_history')
                    summary.insufficientHistory++;
                this.logger.logEvent('forecast.job.shop.completed', {
                    ...scope,
                    outcome,
                    snapshotStatus: snapshot.status,
                    generatedAt: snapshot.generatedAt,
                });
                return;
            } catch (error) {
                const statusCode =
                    error instanceof HttpException ? error.getStatus() : 500;
                // Một 409 có thể xuất hiện sau hai lỗi upstream. Giữ riêng lượt chờ lease cho trường hợp này.
                let retryWait: number | undefined;
                if (statusCode === 409 && !waitedForLease) {
                    waitedForLease = true;
                    retryWait = LEASE_RETRY_DELAY_MS;
                } else if (RETRYABLE_UPSTREAM.has(statusCode)) {
                    retryWait = RETRY_DELAYS_MS[upstreamRetries++];
                }
                if (retryWait === undefined) {
                    summary.failed++;
                    this.logger.logEvent(
                        'forecast.job.shop.failed',
                        { ...scope, statusCode },
                        'error',
                    );
                    return;
                }

                this.logger.logEvent(
                    'forecast.job.shop.retry',
                    { ...scope, statusCode, retryWait },
                    'warn',
                );
                await delay(retryWait);
                try {
                    if (await this.shops.findEligible(shop.id, startedAt))
                        continue;
                    this.skipShop(shop.id, summary);
                } catch {
                    // Nếu chưa xác minh lại được trạng thái shop, ghi lỗi riêng và để batch tiếp tục.
                    summary.failed++;
                    this.logger.logEvent(
                        'forecast.job.shop.failed',
                        { ...scope, reason: 'eligibility_lookup_failed' },
                        'error',
                    );
                }
                return;
            }
        }
    }

    // Ghi kết quả có chủ đích khi shop thiếu điều kiện, để vận hành phân biệt với lỗi hạ tầng.
    private skipShop(shopId: string, summary: DailyForecastSummary): void {
        summary.skipped++;
        this.logger.logEvent('forecast.job.shop.skipped', {
            shopId,
            cutoffDate: summary.cutoffDate,
            reason: 'ineligible',
        });
    }
}
