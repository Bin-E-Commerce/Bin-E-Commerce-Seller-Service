// Giới hạn payload dashboard gửi tới answer model theo đúng domain task; không tự lấy thêm KPI không được hỏi.
import { formatSellerDashboardDateRange } from '@/modules/seller-dashboard/application/utils/dashboard-date-range.util';
import type { SellerDashboardService } from '@/modules/seller-dashboard/application/services/seller-dashboard.service';
import type {
    SellerCopilotOrderPresentation,
    SellerCopilotProductPresentation,
} from '@/modules/seller-copilot/application/answer/modes/shop-data/types/seller-copilot-shop-data-presentation.types';
import type { SellerCopilotProductCatalogSnapshot } from '@/modules/seller-copilot/application/answer/shared/types/seller-copilot-insight.types';
import type { SellerQuestionTask } from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';
import { resolveProductsWithoutRevenue } from '@/modules/seller-copilot/application/answer/modes/shop-data/products/resolve-products-without-revenue.util';
import { resolveProductStockAlerts } from '@/modules/seller-copilot/application/answer/modes/shop-data/products/resolve-product-stock-alerts.util';

type SellerDashboardSnapshot = Awaited<
    ReturnType<SellerDashboardService['getOverview']>
>;

// Chọn KPI, danh sách đơn và nhóm cảnh báo từ snapshot đã giới hạn theo shop.
// Mỗi intent giữ dữ liệu riêng để câu hỏi nhiều ý không làm mất danh sách hoặc trộn nhóm tồn kho.
// Chỉ lấy số liệu bán theo kỳ và báo phạm vi thiếu khi nguồn bị giới hạn.
export function buildShopDataAnswerContext(
    snapshot: SellerDashboardSnapshot,
    requestedDomains: {
        revenue: boolean;
        orders: boolean;
        products: boolean;
    },
    presentation?: {
        tasks?: SellerQuestionTask[];
        orders: SellerCopilotOrderPresentation[];
        products: SellerCopilotProductPresentation[];
    },
    productCatalog?: SellerCopilotProductCatalogSnapshot,
    orderStatusInPeriod = false,
): Record<string, unknown> {
    const { revenue, orders, products } = requestedDomains;

    // KPI doanh thu chỉ được đưa vào prompt khi có task seller-revenue để tránh sản phẩm/đơn hàng kéo theo số liệu thừa.
    const kpis = {
        ...(revenue
            ? {
                  grossRevenue: snapshot.kpis.grossRevenue,
                  grossRevenuePreviousPeriod:
                      snapshot.kpis.grossRevenuePreviousPeriod,
                  grossRevenueChangePercent:
                      snapshot.kpis.grossRevenueChangePercent,
              }
            : {}),
        ...(orders && !orderStatusInPeriod
            ? {
                  orderCount: snapshot.kpis.orderCount,
                  orderCountPreviousPeriod:
                      snapshot.kpis.orderCountPreviousPeriod,
                  orderChangePercent: snapshot.kpis.orderChangePercent,
                  pendingConfirmation: snapshot.kpis.pendingConfirmation,
                  pendingShipment: snapshot.kpis.pendingShipment,
                  pendingReturns: snapshot.kpis.pendingReturns,
              }
            : {}),
    };

    const orderPresentations = presentation?.orders ?? [];
    const productPresentations = presentation?.products ?? [];
    const hasOnlyOrderCount =
        orderPresentations.length === 1 && orderPresentations[0] === 'count';

    // Hai loại cảnh báo dùng cùng catalog nhưng lọc riêng để ngưỡng và giới hạn hiển thị không chồng lên nhau.
    const stockAlertRequests = [
        { intent: 'out_of_stock_products', kind: 'out_of_stock' },
        { intent: 'low_stock_products', kind: 'low_stock' },
    ] as const;
    const stockAlerts =
        products && productCatalog
            ? stockAlertRequests
                  .filter(({ intent }) =>
                      presentation?.tasks?.some(
                          (task) => task.shopDataIntent === intent,
                      ),
                  )
                  .map(({ kind }) => {
                      const result = resolveProductStockAlerts(
                          productCatalog,
                          kind,
                      );
                      return {
                          kind,
                          variants: result.items.map((item) => ({
                              productName: item.productName,
                              variantName: item.variantName,
                              available: item.stock,
                          })),
                          hasMore: result.hasMore,
                      };
                  })
            : [];

    // Giữ aggregate khi đếm đơn và thêm đúng danh sách nếu câu hỏi yêu cầu cả hai.
    // latestOrders chỉ phục vụ tổng quan/chi tiết; các danh sách trạng thái lấy từ snapshot đã lọc của Order Service.
    const asksForPeriodTotal = presentation?.tasks?.some(
        (task) => task.shopDataIntent === 'order_total',
    );
    const asksForPeriodOrders = presentation?.tasks?.some(
        (task) => task.shopDataIntent === 'recent_orders',
    );
    const statusPages = snapshot.orderPeriod?.byStatus;
    const orderContext = orders
        ? {
              // Khi hỏi theo kỳ, chỉ gửi aggregate và trang đã lọc. Tổng toàn shop không làm bằng chứng cho một kỳ.
              ...(orderStatusInPeriod
                  ? {
                        orderStatusCountsInPeriod: statusPages && {
                            completed: statusPages.completed.totalCount,
                            delivered: statusPages.delivered.totalCount,
                            cancelled: statusPages.cancelled.totalCount,
                        },
                        ...(statusPages
                            ? {}
                            : { orderStatusPeriodUnavailable: true }),
                    }
                  : { orderStatusCounts: snapshot.orderStatusCounts }),
              ...(asksForPeriodTotal
                  ? { totalOrdersInPeriod: snapshot.orderPeriod?.totalCount }
                  : {}),
              ...(!orderStatusInPeriod && orderPresentations.includes('returns')
                  ? {
                        recentReturnOrders: snapshot.recentReturnOrders,
                        recentReturnOrdersHasMore:
                            snapshot.recentReturnOrdersHasMore,
                    }
                  : {}),
              ...(!orderStatusInPeriod &&
              orderPresentations.includes('actionable')
                  ? {
                        actionableOrders: snapshot.actionableOrders,
                        actionableOrdersHasMore:
                            snapshot.actionableOrdersHasMore,
                    }
                  : {}),
              ...(orderPresentations.includes('cancelled')
                  ? {
                        cancelledOrders: orderStatusInPeriod
                            ? statusPages?.cancelled.orders
                            : snapshot.cancelledOrders,
                        cancelledOrdersHasMore: orderStatusInPeriod
                            ? statusPages?.cancelled.hasMore
                            : snapshot.cancelledOrdersHasMore,
                    }
                  : {}),
              ...(orderPresentations.includes('delivered-list')
                  ? {
                        deliveredOrders: orderStatusInPeriod
                            ? statusPages?.delivered.orders
                            : snapshot.deliveredOrders,
                        deliveredOrdersHasMore: orderStatusInPeriod
                            ? statusPages?.delivered.hasMore
                            : snapshot.deliveredOrdersHasMore,
                    }
                  : {}),
              ...(orderPresentations.includes('completed-list')
                  ? {
                        completedOrders: orderStatusInPeriod
                            ? statusPages?.completed.orders
                            : snapshot.completedOrders,
                        completedOrdersHasMore: orderStatusInPeriod
                            ? statusPages?.completed.hasMore
                            : snapshot.completedOrdersHasMore,
                    }
                  : {}),
              ...(asksForPeriodOrders
                  ? {
                        latestOrders: snapshot.orderPeriod?.latestOrders,
                        latestOrdersHasMore: snapshot.orderPeriod?.hasMore,
                    }
                  : !orderStatusInPeriod &&
                      (orderPresentations.includes('details') ||
                          orderPresentations.includes('overview'))
                    ? { latestOrders: snapshot.latestOrders }
                    : {}),
          }
        : {};

    // Catalog/list/low-stock không cần top ranking; chỉ câu hỏi “đã bán/bán chạy” nhận danh sách sản phẩm theo doanh số.
    const includeTopProducts =
        products &&
        (productPresentations.includes('sold-list') ||
            productPresentations.includes('top') ||
            productPresentations.includes('no-revenue-list'));
    const noRevenueResult =
        productPresentations.includes('no-revenue-list') && productCatalog
            ? resolveProductsWithoutRevenue({
                  catalog: productCatalog,
                  completedSales: snapshot.topProducts,
                  salesHasMore: snapshot.topProductsHasMore,
              })
            : undefined;

    // Chỉ thêm context đã chọn; câu hỏi đơn hàng/doanh thu không bị nhiễu bởi số liệu sản phẩm ngoài phạm vi.
    return {
        generatedAt: snapshot.generatedAt,
        timezone: snapshot.timezone,
        // Model dùng nhãn ngày nghiệp vụ có sẵn để prose không cắt nhầm ngày từ timestamp UTC.
        rangeLabel: formatSellerDashboardDateRange(snapshot.range),
        previousRangeLabel:
            snapshot.range.previousFrom && snapshot.range.previousTo
                ? formatSellerDashboardDateRange({
                      from: snapshot.range.previousFrom,
                      to: snapshot.range.previousTo,
                  })
                : undefined,
        range: snapshot.range,
        kpis,
        ...orderContext,
        ...(orders && !orderStatusInPeriod && !hasOnlyOrderCount
            ? { pendingReturns: snapshot.kpis.pendingReturns }
            : {}),
        ...(revenue ? { revenueTrend: snapshot.revenueTrend } : {}),
        ...(products
            ? {
                  productMetrics: {
                      catalogProducts: snapshot.kpis.catalogProducts,
                      activeProducts: snapshot.kpis.activeProducts,
                      inStockProducts: snapshot.kpis.inStockProducts,
                      stockUnits: snapshot.kpis.stockUnits,
                      fullyOutOfStockProducts: snapshot.kpis.outOfStockProducts,
                  },
              }
            : {}),
        ...(stockAlerts.length ? { stockAlerts } : {}),
        ...(productPresentations.includes('count')
            ? { productCount: snapshot.kpis.catalogProducts }
            : {}),
        ...(includeTopProducts
            ? {
                  topProducts: snapshot.topProducts,
                  topProductsTotalCount: snapshot.topProductsTotalCount,
                  topProductsHasMore: snapshot.topProductsHasMore,
              }
            : {}),
        ...(noRevenueResult
            ? {
                  productsWithoutRevenue: {
                      range: snapshot.range,
                      totalCount: noRevenueResult.items.length,
                      hasMore: noRevenueResult.hasMore,
                      items: noRevenueResult.items,
                  },
              }
            : {}),
        ...(productPresentations.includes('no-revenue-list') &&
        productCatalog &&
        snapshot.topProductsHasMore
            ? { productsWithoutRevenueUnavailable: 'sales_aggregate_limited' }
            : {}),
    };
}
