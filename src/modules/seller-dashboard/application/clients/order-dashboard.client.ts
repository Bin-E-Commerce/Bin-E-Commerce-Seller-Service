// Client nội bộ đọc order snapshot và chuỗi doanh thu; không tự tính chỉ số của Order.

import {
    BadGatewayException,
    Injectable,
    ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SellerDashboardDateRange } from '@/modules/seller-dashboard/application/types/seller-dashboard.types';
import type {
    SellerRevenueDateRange,
    SellerRevenuePoint,
} from '@/modules/seller-dashboard/application/types/seller-revenue-history.types';

const DECIMAL_VND = /^(?:0|[1-9]\d*)\.\d{2}$/u;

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

    // Gọi Order Service bằng shared token và fail fast khi downstream không sẵn sàng.
    async getSnapshot(
        shopId: string,
        range: SellerDashboardDateRange,
    ): Promise<OrderDashboardSnapshot> {
        const params = new URLSearchParams({
            shopId,
            from: range.from,
            to: range.to,
            previousFrom: range.previousFrom,
            previousTo: range.previousTo,
        });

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

    // Đọc đúng một chuỗi theo shop, giữ tiền ở dạng text để tránh mất phần thập phân.
    // Gắn request ID đã xác thực để ghép log; chỉ payload đúng shape mới được dùng để bù ngày trống.
    // Lỗi kết nối/5xx là lỗi tạm thời; lỗi contract không được biến thành chuỗi rỗng.
    async getRevenueSeries(
        shopId: string,
        range: SellerRevenueDateRange,
        requestId?: string,
    ): Promise<SellerRevenuePoint[]> {
        const params = new URLSearchParams({
            shopId,
            fromDate: range.fromDate,
            toDate: range.toDate,
        });
        const response = await fetch(
            `${this.baseUrl}/api/v1/internal/orders/seller-revenue-series?${params}`,
            {
                headers: {
                    accept: 'application/json',
                    'x-internal-service-token': this.token,
                    ...(requestId && { 'x-request-id': requestId }),
                },
                signal: AbortSignal.timeout(2_000),
            },
        ).catch(() => null);

        // Timeout hoặc dịch vụ lỗi không chứng minh shop không có doanh thu.
        if (!response || response.status >= 500) {
            throw new ServiceUnavailableException(
                'Order Service chưa sẵn sàng để đọc lịch sử doanh thu.',
            );
        }
        if (!response.ok) {
            throw new BadGatewayException(
                'Order Service từ chối yêu cầu đọc lịch sử doanh thu.',
            );
        }

        // Timeout vẫn có thể xảy ra sau khi nhận header; JSON hỏng là lỗi contract riêng.
        const payload: unknown = await response
            .json()
            .catch((error: unknown) => {
                if (error instanceof SyntaxError) {
                    throw new BadGatewayException(
                        'Order Service trả lịch sử doanh thu không đúng định dạng.',
                    );
                }
                throw new ServiceUnavailableException(
                    'Không đọc được phản hồi lịch sử doanh thu từ Order Service.',
                );
            });
        if (
            !payload ||
            typeof payload !== 'object' ||
            !('points' in payload) ||
            !Array.isArray(payload.points) ||
            !payload.points.every(isRevenuePoint)
        ) {
            throw new BadGatewayException(
                'Order Service trả lịch sử doanh thu không đúng định dạng.',
            );
        }

        return payload.points;
    }
}

// Kiểm tra số tiền ở biên HTTP; khóa ngày cụ thể sẽ được đối chiếu với cửa sổ yêu cầu khi bù ngày.
function isRevenuePoint(value: unknown): value is SellerRevenuePoint {
    return (
        !!value &&
        typeof value === 'object' &&
        'date' in value &&
        typeof value.date === 'string' &&
        'grossRevenueVnd' in value &&
        typeof value.grossRevenueVnd === 'string' &&
        DECIMAL_VND.test(value.grossRevenueVnd)
    );
}
