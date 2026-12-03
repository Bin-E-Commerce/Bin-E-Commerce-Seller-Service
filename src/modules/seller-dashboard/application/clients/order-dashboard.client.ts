// Client nội bộ đọc order snapshot; không chứa logic nghiệp vụ tính doanh thu.

import { BadGatewayException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SellerOrderLookup } from '@/modules/seller-dashboard/application/types/seller-dashboard.types';
import type { SellerDashboardDateRange } from '@/modules/seller-dashboard/application/types/seller-dashboard.types';

export interface OrderDashboardSnapshot {
    current: { grossRevenue: number; orderCount: number };
    previous: { grossRevenue: number; orderCount: number };
    revenueTrend: Array<{
        date: string;
        grossRevenue: number;
        orderCount: number;
    }>;
    orderStatusCounts: {
        all: number;
        pendingConfirmation: number;
        pendingShipment: number;
        shipping: number;
        delivered: number;
        completed: number;
        cancelled: number;
        returnRefund: number;
    };
    pendingReturns: number;
    topProductsTotalCount: number;
    topProductsHasMore: boolean;
    latestOrders: Array<{
        id: string;
        orderNumber: string;
        status: string;
        fulfillmentStatus: string;
        grossAmount: number;
        itemCount: number;
        itemLineCount: number;
        returnReason?: string | null;
        returnDescription?: string | null;
        cancelReason?: string | null;
        items: Array<{
            productId: string;
            name: string;
            thumbnailUrl: string | null;
            quantity: number;
            lineTotal: number;
        }>;
        createdAt: string;
    }>;
    orderPeriod?: {
        totalCount: number;
        latestOrders: OrderDashboardSnapshot['latestOrders'];
        hasMore: boolean;
    };
    recentReturnOrders: OrderDashboardSnapshot['latestOrders'];
    recentReturnOrdersHasMore: boolean;
    actionableOrders: OrderDashboardSnapshot['latestOrders'];
    actionableOrdersHasMore: boolean;
    cancelledOrders: OrderDashboardSnapshot['latestOrders'];
    cancelledOrdersHasMore: boolean;
    deliveredOrders: OrderDashboardSnapshot['latestOrders'];
    deliveredOrdersHasMore: boolean;
    completedOrders: OrderDashboardSnapshot['latestOrders'];
    completedOrdersHasMore: boolean;
    topProducts: Array<{
        productId: string;
        name: string;
        thumbnailUrl: string | null;
        quantitySold: number;
        revenue: number;
    }>;
}

@Injectable()
export class OrderDashboardClient {
    private readonly baseUrl: string;
    private readonly token: string;

    constructor(config: ConfigService) {
        this.baseUrl = config.get<string>(
            'ORDER_SERVICE_URL',
            'http://localhost:3011',
        );
        this.token = config.get<string>('INTERNAL_SERVICE_TOKEN', '');
    }

    // Dùng API seller có kiểm tra quyền đơn hàng và ownership. Chỉ nhận kết quả khớp đúng mã,
    // rồi lấy các trường tài chính/trạng thái cần thiết, không đưa thông tin người mua sang Copilot.
    async getOrderByNumber(
        owner: { userId: string; email: string; permissions: string[] },
        orderNumber: string,
    ): Promise<SellerOrderLookup | null> {
        const params = new URLSearchParams({
            search: orderNumber,
            pageSize: '10',
        });
        const response = await fetch(
            `${this.baseUrl}/api/v1/seller/orders?${params}`,
            {
                headers: {
                    accept: 'application/json',
                    'x-user-id': owner.userId,
                    'x-user-email': owner.email,
                    'x-user-permissions': owner.permissions.join(','),
                    'x-internal-service-token': this.token,
                },
                signal: AbortSignal.timeout(5_000),
            },
        );
        if (!response.ok)
            throw new BadGatewayException('Không thể tra đơn hàng của shop.');
        const body = (await response.json()) as { items: SellerOrderLookup[] };
        return (
            body.items.find(
                (order) => order.orderNumber.toUpperCase() === orderNumber,
            ) ?? null
        );
    }

    // Gọi Order Service bằng shared token; chỉ yêu cầu thống kê bổ sung theo kỳ khi BinGPT cần.
    async getSnapshot(
        shopId: string,
        range: SellerDashboardDateRange,
        includeOrderPeriod = false,
    ): Promise<OrderDashboardSnapshot> {
        const params = new URLSearchParams({
            shopId,
            from: range.from,
            to: range.to,
            previousFrom: range.previousFrom,
            previousTo: range.previousTo,
        });
        if (includeOrderPeriod) params.set('includeOrderPeriod', 'true');

        const response = await fetch(
            `${this.baseUrl}/api/v1/internal/orders/seller-dashboard?${params}`,
            {
                headers: {
                    accept: 'application/json',
                    'x-internal-service-token': this.token,
                },
                signal: AbortSignal.timeout(5_000),
            },
        ).catch(() => null);

        if (!response?.ok) {
            throw new BadGatewayException(
                'Order Service chưa sẵn sàng để tải dữ liệu dashboard.',
            );
        }

        return (await response.json()) as OrderDashboardSnapshot;
    }
}
