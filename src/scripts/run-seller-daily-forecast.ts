// Entrypoint vận hành cho CronJob hoặc chạy riêng một shop. Chỉ nhận scope nội bộ từ dòng lệnh.

import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { StructuredLogger } from '@common/observability/http-observability';
import { SellerDailyForecastJob } from '@/modules/seller-dashboard/application/services/forecast-job/seller-daily-forecast.job';
import { toVietnamDateKey } from '@/modules/seller-dashboard/application/utils/dashboard-date-range.util';
import { SellerDailyForecastModule } from '@/modules/seller-dashboard/seller-daily-forecast.module';

const logger = new StructuredLogger('seller-forecast-job');
const SHOP_UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;

// Chốt ngày trước khi boot để CLI giữ nguyên kỳ khi chạy qua nửa đêm.
// Nếu vận hành chỉ định ngày cùng một shop, từ chối kỳ lệch để tránh tạo nhầm snapshot khi đã sang ngày.
// Exit khác 0 nếu có lỗi hoặc đích retry không còn đủ điều kiện. Luôn đóng pool sau lượt chạy.
async function main(): Promise<void> {
    const startedAt = new Date();
    const cutoffDate = toVietnamDateKey(startedAt);
    let shopId: string | undefined;
    try {
        const { values } = parseArgs({
            options: {
                'shop-id': { type: 'string' },
                cutoff: { type: 'string' },
            },
        });
        shopId = values['shop-id']?.toLowerCase();
        if (
            (shopId !== undefined && !SHOP_UUID.test(shopId)) ||
            (values.cutoff !== undefined && values.cutoff !== cutoffDate)
        ) {
            throw new Error('Invalid shop ID or cutoff');
        }
    } catch {
        logger.logEvent(
            'forecast.job.arguments_rejected',
            {
                cutoffDate,
                expected: '--shop-id=<uuid> --cutoff=<current Vietnam date>',
            },
            'error',
        );
        process.exitCode = 2;
        return;
    }

    const app = await NestFactory.createApplicationContext(
        SellerDailyForecastModule,
        { logger, abortOnError: false },
    );
    try {
        const summary = await app
            .get(SellerDailyForecastJob)
            .run(startedAt, shopId);
        logger.logEvent('forecast.job.completed', {
            ...summary,
            scope: shopId ? 'single_shop' : 'daily',
            ...(shopId ? { shopId } : {}),
        });
        if (summary.failed > 0 || (shopId !== undefined && summary.skipped > 0))
            process.exitCode = 1;
    } finally {
        await app.close();
    }
}

// Trả lỗi hạ tầng ở cấp job bằng sự kiện cố định, tránh đưa cấu hình kết nối vào log vận hành.
void main().catch(() => {
    logger.logEvent('forecast.job.aborted', {}, 'error');
    process.exitCode = 1;
});
