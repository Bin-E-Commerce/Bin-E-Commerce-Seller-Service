// Contract công khai của Forecast và kết quả ghi snapshot, không chứa định danh shop trả từ AI.

import type { SellerRevenuePoint } from '@/modules/seller-dashboard/application/types/seller-revenue-history.types';

export const FORECAST_MODEL_VERSION = 'ridge-v1';
// Phạm vi nội bộ đã được caller kiểm tra quyền hoặc lấy từ danh sách shop đủ điều kiện.
export type ForecastShop = { id: string; createdAt: Date };

export const FORECAST_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const FORECAST_CURRENCY = 'VND';

export type RevenueForecastMethod = 'ridge' | 'seasonal_naive';
export type RevenueForecastReason = 'HISTORY_TOO_SHORT' | 'NO_RECENT_REVENUE';

interface RevenueForecastBase {
    cutoffDate: string;
    timezone: typeof FORECAST_TIMEZONE;
    currency: typeof FORECAST_CURRENCY;
    modelVersion: typeof FORECAST_MODEL_VERSION;
    history: SellerRevenuePoint[];
    forecast: SellerRevenuePoint[];
}

export type RevenueForecastSnapshot = RevenueForecastBase & {
    historyDays: number;
    generatedAt: string;
} & (
        | {
              status: 'ready';
              method: RevenueForecastMethod;
              totalGrossRevenueVnd: string;
              reason: null;
          }
        | {
              status: 'insufficient_history';
              method: null;
              totalGrossRevenueVnd: null;
              reason: RevenueForecastReason;
          }
    );

export type SellerRevenueForecast =
    | RevenueForecastSnapshot
    | (RevenueForecastBase & {
          status: 'not_generated';
          historyDays: null;
          totalGrossRevenueVnd: null;
          method: null;
          generatedAt: null;
          reason: null;
      });

export interface RevenueForecastWriteResult {
    created: boolean;
    snapshot: RevenueForecastSnapshot;
}
