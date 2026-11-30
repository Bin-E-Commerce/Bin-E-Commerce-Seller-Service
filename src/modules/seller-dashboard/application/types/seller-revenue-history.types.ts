// Contract chuỗi ngày giữa Order, Seller và Forecast; số tiền luôn là decimal text VND.

export interface SellerRevenueDateRange {
    fromDate: string;
    toDate: string;
}

export interface SellerRevenuePoint {
    date: string;
    grossRevenueVnd: string;
}

// Ngày cắt là ngày đầu kỳ sẽ dự báo; các điểm lịch sử đều có ngày nhỏ hơn mốc này.
export interface SellerRevenueHistory {
    cutoffDate: string;
    history: SellerRevenuePoint[];
}
