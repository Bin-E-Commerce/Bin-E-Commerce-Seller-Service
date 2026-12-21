// Kiểm tra câu trả lời trực tiếp dùng đúng aggregate, đúng kỳ và không nuốt yêu cầu nhiều trạng thái.
import { buildShopDataMetricReply } from '@/modules/seller-copilot/application/answer/modes/shop-data/presentation/build-shop-data-metric-reply.util';
import type { SellerDashboardSnapshot } from '@/modules/seller-dashboard/application/types/seller-dashboard.types';

describe('buildShopDataMetricReply', () => {
    const target = buildShopDataMetricReply;
    const emptyPage = { orders: [], hasMore: false, totalCount: 0 };
    const snapshot = {
        generatedAt: '2026-12-07T17:00:00Z',
        timezone: 'Asia/Ho_Chi_Minh',
        shop: {
            id: 'shop-1',
            name: 'Shop kiểm thử',
            status: 'ACTIVE',
            financeLocked: false,
            logoUrl: null,
        },
        range: {
            key: '7d',
            from: '2026-11-30T17:00:00Z',
            to: '2026-12-07T17:00:00Z',
            previousFrom: '2026-11-23T17:00:00Z',
            previousTo: '2026-11-30T17:00:00Z',
        },
        kpis: {
            orderCount: 1,
            grossRevenue: 0,
            grossRevenuePreviousPeriod: 0,
            grossRevenueChangePercent: null,
            orderCountPreviousPeriod: 0,
            orderChangePercent: null,
            pendingConfirmation: 0,
            pendingShipment: 0,
            shipping: 0,
            pendingReturns: 0,
            catalogProducts: 0,
            activeProducts: 0,
            inStockProducts: 0,
            stockUnits: 0,
            outOfStockProducts: 0,
        },
        orderStatusCounts: {
            all: 42,
            completed: 24,
            delivered: 5,
            cancelled: 8,
            pendingConfirmation: 0,
            pendingShipment: 0,
            shipping: 0,
            returnRefund: 0,
        },
        orderPeriod: {
            totalCount: 9,
            latestOrders: [],
            hasMore: false,
            byStatus: {
                cancelled: { ...emptyPage, totalCount: 3 },
                delivered: { ...emptyPage, totalCount: 4 },
                completed: emptyPage,
            },
        },
        latestOrders: [],
        recentReturnOrders: [],
        recentReturnOrdersHasMore: false,
        actionableOrders: [],
        actionableOrdersHasMore: false,
        cancelledOrders: [],
        cancelledOrdersHasMore: false,
        deliveredOrders: [],
        deliveredOrdersHasMore: false,
        completedOrders: [],
        completedOrdersHasMore: false,
        revenueTrend: [],
        topProducts: [],
        topProductsTotalCount: 0,
        topProductsHasMore: false,
    } satisfies SellerDashboardSnapshot;

    // Dữ liệu theo kỳ phải được ưu tiên kể cả khi số đếm của kỳ là 0 và toàn shop có đơn.
    it.each([
        {
            question: 'Có bao nhiêu đơn đã giao?',
            inPeriod: true,
            expected:
                'Từ 01/12/2026 đến 07/12/2026, shop có 4 đơn giao thành công.',
        },
        {
            question: 'Có bao nhiêu đơn bị huỷ?',
            inPeriod: true,
            expected: 'Từ 01/12/2026 đến 07/12/2026, shop có 3 đơn đã hủy.',
        },
        {
            question: 'Có mấy đơn hoàn thành?',
            inPeriod: true,
            expected: 'Từ 01/12/2026 đến 07/12/2026, shop có 0 đơn hoàn tất.',
        },
        {
            question: 'Toàn shop có bao nhiêu đơn đã giao?',
            inPeriod: false,
            expected: 'Toàn shop hiện có 29 đơn giao thành công.',
        },
        {
            question: 'Toàn shop có bao nhiêu đơn bị hủy?',
            inPeriod: false,
            expected: 'Toàn shop hiện có 8 đơn đã hủy.',
        },
    ])(
        'dùng đúng tổng cho “$question” với kỳ = $inPeriod',
        ({ question, inPeriod, expected }) => {
            // Act
            const reply = target(
                'order_status_count',
                snapshot,
                question,
                inPeriod,
            );

            // Assert
            expect(reply).toBe(expected);
        },
    );

    // So sánh đếm giữ cả hai số theo kỳ, kể cả khi một trạng thái thật sự bằng 0.
    it('answers both requested counts using the same period', () => {
        // Act
        const reply = target(
            'order_status_count',
            snapshot,
            'Có bao nhiêu đơn đã giao và hoàn tất?',
            true,
        );

        // Assert
        expect(reply).toBe(
            'Từ 01/12/2026 đến 07/12/2026, shop có 0 đơn hoàn tất và 4 đơn giao thành công.',
        );
    });

    // Câu hỏi có điều kiện chi tiết vẫn đi qua luồng tổng hợp để dữ liệu không bị giản lược.
    it.each([
        'Có mấy đơn hủy, liệt kê mã đơn giúp mình.',
        'Có bao nhiêu đơn đã giao mà người mua chưa xác nhận?',
    ])('không trả một tổng đơn lẻ cho “%s”', (question) => {
        // Act
        const reply = target('order_status_count', snapshot, question);

        // Assert
        expect(reply).toBeUndefined();
    });

    // KPI doanh thu đếm đơn đủ điều kiện; tổng đơn được tạo theo kỳ phải giữ đúng số của Order Service.
    it('đếm tổng đơn trong kỳ qua mọi trạng thái', () => {
        // Act
        const reply = target('order_total', snapshot);

        // Assert
        expect(reply).toBe(
            'Từ 01/12/2026 đến 07/12/2026, shop có 9 đơn hàng tính tất cả trạng thái.',
        );
    });

    // Phản hồi có danh sách cắt trang phải nói rõ phạm vi và chỉ liệt kê mã đơn trong kỳ.
    it('ghi chú khi danh sách đơn hoàn tất đã bị giới hạn', () => {
        // Arrange
        const period = snapshot.orderPeriod;
        const scoped = {
            ...snapshot,
            orderPeriod: {
                ...period,
                byStatus: {
                    ...period.byStatus,
                    completed: {
                        orders: [
                            { orderNumber: 'BIN-TEST-01' },
                        ] as SellerDashboardSnapshot['latestOrders'],
                        hasMore: true,
                        totalCount: 25,
                    },
                },
            },
        };

        // Act
        const reply = target('completed_order_list', scoped, '', true);

        // Assert
        expect(reply).toBe(
            'Từ 01/12/2026 đến 07/12/2026, các đơn hoàn tất (hiển thị một phần):\n- BIN-TEST-01',
        );
    });
});
