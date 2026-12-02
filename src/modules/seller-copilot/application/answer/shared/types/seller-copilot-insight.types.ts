// Contract insight đã được dựng từ dữ liệu shop xác thực; model chỉ chọn loại trình bày, không cung cấp số liệu.

export type SellerCopilotVisualizationType =
    | 'revenue_trend'
    | 'top_products'
    | 'sold_products'
    | 'products_without_revenue'
    | 'product_catalog'
    | 'low_stock'
    | 'out_of_stock'
    | 'stock_summary'
    | 'seller_profile'
    | 'order_details'
    | 'completed_orders'
    | 'completed_order_list'
    | 'return_orders'
    | 'actionable_orders'
    | 'cancelled_orders'
    | 'delivered_orders';

export type SellerCopilotDataSourceType = 'live_data' | 'seller_profile';

export interface SellerCopilotOrderItemInsight {
    productId: string;
    name: string;
    thumbnailUrl: string | null;
    quantity: number;
    lineTotal: number;
}

export interface SellerCopilotOrderInsight {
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
    items: SellerCopilotOrderItemInsight[];
    createdAt: string;
}

export interface SellerCopilotProductOptionInsight {
    name: string;
    value: string;
}

export interface SellerCopilotProductVariantInsight {
    variantId: string;
    name: string;
    sku: string;
    sellerSku: string | null;
    options: SellerCopilotProductOptionInsight[];
    price: number;
    originalPrice: number | null;
    available: number;
    reserved: number;
    quantitySold: number;
    lowStockThreshold: number;
    thumbnailUrl: string | null;
}

export interface SellerCopilotProductCatalogItemInsight {
    productId: string;
    isShopLinked: boolean;
    name: string;
    description: string | null;
    fullDescription?: string | null;
    shortDescription?: string | null;
    imageCount?: number;
    hasThumbnail?: boolean;
    thumbnailUrl: string | null;
    status: string;
    totalSold: number;
    availableTotal: number;
    variants: SellerCopilotProductVariantInsight[];
    variantCount: number;
    hasMoreVariants: boolean;
}

export interface SellerCopilotProductCatalogSnapshot {
    items: SellerCopilotProductCatalogItemInsight[];
    totalCount: number;
    hasMore: boolean;
}

// Kết quả lọc xả hàng chỉ chứa snapshot để hiển thị và không mang ID xác nhận.
export interface SellerCopilotClearanceSkippedInsight {
    type: 'CLEARANCE_SKIPPED';
    minimumPrice: number;
    variants: Array<{
        productId: string;
        productName: string;
        variantId: string;
        variantName: string;
        sku: string;
        thumbnailUrl: string | null;
        currentPrice: number | null;
        reason:
            | 'AT_OR_BELOW_FLOOR'
            | 'PRICE_UNAVAILABLE'
            | 'ROUNDED_TO_CURRENT';
    }>;
}

export type SellerCopilotInsight =
    | SellerCopilotClearanceSkippedInsight
    | {
          type: 'REVENUE_TREND';
          range: { from: string; to: string };
          points: Array<{ date: string; grossRevenue: number }>;
      }
    | {
          type: 'PRODUCT_PERFORMANCE';
          productId: string;
          name: string;
          thumbnailUrl: string | null;
          quantitySold: number;
          revenue: number | null;
      }
    | {
          type: 'PRODUCT_CATALOG';
          items: SellerCopilotProductCatalogItemInsight[];
          totalCount: number;
          hasMore: boolean;
      }
    | {
          type: 'PRODUCTS_WITHOUT_REVENUE';
          range: { from: string; to: string };
          hasMore: boolean;
          items: Array<{
              productId: string;
              name: string;
              thumbnailUrl: string | null;
          }>;
      }
    | {
          type: 'PRODUCT_STOCK_SUMMARY';
          catalogProducts: number;
          activeProducts: number;
          inStockProducts: number;
          stockUnits: number;
      }
    | {
          type: 'SELLER_PROFILE';
          account: {
              name: string;
              avatarUrl: string | null;
              email: string;
              phone: string | null;
              role: string;
              status: string;
          };
          shop: {
              name: string;
              logoUrl: string | null;
              description: string | null;
              businessModel: string;
              status: string;
          };
      }
    | {
          type:
              | 'ORDER_DETAILS'
              | 'RETURN_ORDERS'
              | 'ACTIONABLE_ORDERS'
              | 'CANCELLED_ORDERS'
              | 'DELIVERED_ORDERS'
              | 'COMPLETED_ORDERS';
          orders: SellerCopilotOrderInsight[];
          hasMore?: boolean;
      }
    | {
          type: 'ORDER_STATUS_COUNT';
          fulfillmentStatus: 'COMPLETED';
          count: number;
      }
    | {
          type: 'ORDER_QUEUE';
          pendingConfirmation: number;
          pendingShipment: number;
          pendingReturns: number;
      }
    | {
          type: 'LOW_STOCK';
          productId: string;
          variantId: string;
          name: string;
          thumbnailUrl: string | null;
          stock: number;
          variantName?: string;
          sku: string;
          sellerSku: string | null;
      };
