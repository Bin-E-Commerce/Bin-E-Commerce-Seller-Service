// Kiểm tra snapshot do AI trả và dựng đúng payload Seller, không chuyển tiếp dữ liệu dư từ Redis hoặc AI.

import {
    FORECAST_CURRENCY,
    FORECAST_MODEL_VERSION,
    FORECAST_TIMEZONE,
} from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import type { RevenueForecastSnapshot } from '@/modules/seller-dashboard/application/types/seller-revenue-forecast.types';
import type { SellerRevenuePoint } from '@/modules/seller-dashboard/application/types/seller-revenue-history.types';

const DAY_MS = 86_400_000;
const MONEY = /^(?:0|[1-9][0-9]{0,25})\.[0-9]{2}$/u;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/u;

// Thu hẹp dữ liệu JSON chưa tin cậy trước khi kiểm tra trường nghiệp vụ.
export function isForecastRecord(
    value: unknown,
): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Kiểm tra đủ điểm, đúng thứ tự ngày, và giữ tiền dưới dạng chuỗi qua biên service.
function parsePoints(
    value: unknown,
    start: number,
    length: number,
): SellerRevenuePoint[] | null {
    if (!Array.isArray(value) || value.length !== length) return null;
    const points: SellerRevenuePoint[] = [];
    for (const [index, point] of value.entries()) {
        const date = new Date(start + index * DAY_MS)
            .toISOString()
            .slice(0, 10);
        if (
            !isForecastRecord(point) ||
            point.date !== date ||
            typeof point.grossRevenueVnd !== 'string' ||
            !MONEY.test(point.grossRevenueVnd)
        ) {
            return null;
        }
        points.push({ date, grossRevenueVnd: point.grossRevenueVnd });
    }
    return points;
}

// Xác nhận tenant, ngày cắt và phiên bản trước khi nhận một kết quả AI.
// Mỗi trạng thái có tổ hợp trường riêng; kiểm tra tổng bằng BigInt để tránh sai số khi đổi sang Number.
export function parseRevenueForecastSnapshot(
    value: unknown,
    shopId: string,
    cutoffDate: string,
): RevenueForecastSnapshot | null {
    if (
        !isForecastRecord(value) ||
        value.shopId !== shopId ||
        value.cutoffDate !== cutoffDate ||
        value.timezone !== FORECAST_TIMEZONE ||
        value.currency !== FORECAST_CURRENCY ||
        value.modelVersion !== FORECAST_MODEL_VERSION ||
        typeof value.historyDays !== 'number' ||
        !Number.isInteger(value.historyDays) ||
        value.historyDays < 0 ||
        value.historyDays > 180 ||
        typeof value.generatedAt !== 'string' ||
        !UTC_TIMESTAMP.test(value.generatedAt) ||
        !Number.isFinite(Date.parse(value.generatedAt))
    ) {
        return null;
    }

    const cutoff = Date.parse(cutoffDate + 'T00:00:00Z');
    const historyLength = Math.min(7, value.historyDays);
    const history = parsePoints(
        value.history,
        cutoff - historyLength * DAY_MS,
        historyLength,
    );
    if (history === null) return null;

    const base = {
        cutoffDate,
        timezone: FORECAST_TIMEZONE,
        currency: FORECAST_CURRENCY,
        modelVersion: FORECAST_MODEL_VERSION,
        historyDays: value.historyDays,
        history,
        generatedAt: value.generatedAt,
    } as const;

    // Số ngày quyết định lý do hợp lệ. Với NO_RECENT_REVENUE, tất cả điểm lịch sử được trả cũng phải bằng 0.
    if (value.status === 'insufficient_history') {
        const reason =
            base.historyDays < 90 ? 'HISTORY_TOO_SHORT' : 'NO_RECENT_REVENUE';
        if (
            value.reason !== reason ||
            !Array.isArray(value.forecast) ||
            value.forecast.length !== 0 ||
            value.totalGrossRevenueVnd !== null ||
            value.method !== null ||
            (reason === 'NO_RECENT_REVENUE' &&
                history.some((point) => point.grossRevenueVnd !== '0.00'))
        ) {
            return null;
        }
        return {
            ...base,
            status: value.status,
            forecast: [],
            totalGrossRevenueVnd: null,
            method: null,
            reason,
        };
    }

    if (
        value.status !== 'ready' ||
        base.historyDays < 90 ||
        value.reason !== null ||
        (value.method !== 'ridge' && value.method !== 'seasonal_naive') ||
        typeof value.totalGrossRevenueVnd !== 'string' ||
        !MONEY.test(value.totalGrossRevenueVnd)
    ) {
        return null;
    }

    // Cộng từng điểm tới phần trăm VND và đối chiếu tổng trước khi hiển thị.
    const forecast = parsePoints(value.forecast, cutoff, 7);
    if (forecast === null) return null;
    const total = forecast.reduce(
        (sum, point) => sum + BigInt(point.grossRevenueVnd.replace('.', '')),
        0n,
    );
    if (total !== BigInt(value.totalGrossRevenueVnd.replace('.', '')))
        return null;

    return {
        ...base,
        status: value.status,
        forecast,
        totalGrossRevenueVnd: value.totalGrossRevenueVnd,
        method: value.method,
        reason: null,
    };
}
