// Đọc shop cho job Forecast từ cơ sở dữ liệu Seller, chỉ trả các trường phục vụ phạm vi dự báo.

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { Shop } from '@/database/shop-profile/entities/shop.entity';
import { ShopStatus } from '@/database/shop-profile/enums/shop-status.enum';
import type { ForecastJobShopsRepository } from '@/modules/seller-dashboard/application/contracts/forecast-job-shops.repository';
import type { ForecastShop } from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';

const ELIGIBLE = { status: ShopStatus.ACTIVE, financeLocked: false };
const SHOP_FIELDS = { id: true, createdAt: true } as const;

// Dùng bảng shops hiện có và tiêu chí vận hành giống nút tạo dự báo trên dashboard.
@Injectable()
export class TypeormForecastJobShopsRepository
    implements ForecastJobShopsRepository
{
    // Kết nối đi qua repository chỉ đọc từ ứng dụng job.
    constructor(
        @InjectRepository(Shop) private readonly shops: Repository<Shop>,
    ) {}

    // Duyệt theo khóa chính thay offset để thay đổi trạng thái của shop cũ không làm nhảy qua shop kế tiếp.
    // Mốc createdAt giữ danh sách trong phạm vi đã tồn tại lúc bắt đầu lượt chạy.
    listEligible(
        startedAt: Date,
        afterId: string | undefined,
        limit: number,
    ): Promise<ForecastShop[]> {
        return this.shops.find({
            select: SHOP_FIELDS,
            where: {
                ...ELIGIBLE,
                createdAt: LessThanOrEqual(startedAt),
                ...(afterId ? { id: MoreThan(afterId) } : {}),
            },
            order: { id: 'ASC' },
            take: limit,
        });
    }

    // Dùng cùng tiêu chí cho job chạy riêng và các lần thử lại sau khi hạ tầng lỗi.
    findEligible(
        shopId: string,
        startedAt: Date,
    ): Promise<ForecastShop | null> {
        return this.shops.findOne({
            select: SHOP_FIELDS,
            where: {
                ...ELIGIBLE,
                id: shopId,
                createdAt: LessThanOrEqual(startedAt),
            },
        });
    }
}
