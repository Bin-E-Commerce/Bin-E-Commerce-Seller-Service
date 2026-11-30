// Context riêng cho job Forecast. Kết nối PostgreSQL chỉ để đọc shop và dùng chung client Order/AI.

import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SellerApplication } from '@/database/seller-onboarding/entities/seller-application.entity';
import { Shop } from '@/database/shop-profile/entities/shop.entity';
import { FORECAST_JOB_SHOPS } from '@/modules/seller-dashboard/application/contracts/forecast-job-shops.repository';
import { SellerDailyForecastJob } from '@/modules/seller-dashboard/application/services/forecast-job/seller-daily-forecast.job';
import { TypeormForecastJobShopsRepository } from '@/modules/seller-dashboard/infrastructure/repositories/typeorm-forecast-job-shops.repository';
import { RevenueForecastCoreModule } from '@/modules/seller-dashboard/revenue-forecast-core.module';

// Job một lần không mở cổng HTTP, không khởi động consumer Kafka và không chạy migration.
@Module({
    imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        TypeOrmModule.forRootAsync({
            inject: [ConfigService],
            // Dùng cùng biến runtime PostgreSQL với Seller, với pool nhỏ và thời gian chờ hữu hạn cho job.
            useFactory: (config: ConfigService) => ({
                type: 'postgres',
                host: config.get<string>('POSTGRES_HOST', 'localhost'),
                port: Number(config.get<string>('POSTGRES_PORT', '5432')),
                username: config.get<string>('POSTGRES_USER'),
                password: config.get<string>('POSTGRES_PASSWORD'),
                database: config.get<string>('POSTGRES_DB'),
                entities: [Shop, SellerApplication],
                ssl:
                    config.get<string>('POSTGRES_SSL', 'false') === 'true'
                        ? { rejectUnauthorized: false }
                        : false,
                synchronize: false,
                migrationsRun: false,
                // Tắt cả DDL ngầm cho cột UUID. Context job chỉ dùng schema mà Seller đã chuẩn bị.
                installExtensions: false,
                retryAttempts: 2,
                retryDelay: 1_000,
                extra: {
                    max: 2,
                    connectionTimeoutMillis: 5_000,
                    statement_timeout: 10_000,
                },
            }),
        }),
        TypeOrmModule.forFeature([Shop]),
        RevenueForecastCoreModule,
    ],
    providers: [
        SellerDailyForecastJob,
        {
            provide: FORECAST_JOB_SHOPS,
            useClass: TypeormForecastJobShopsRepository,
        },
    ],
})
export class SellerDailyForecastModule {}
