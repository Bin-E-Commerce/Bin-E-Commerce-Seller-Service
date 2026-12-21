// Kiểm tra câu hỏi vượt nguồn dữ liệu shop được hướng dẫn đúng nơi kiểm chứng.
import { resolveShopDataCapabilityLimit } from '@/modules/seller-copilot/application/answer/modes/shop-data/context/resolve-shop-data-capability-limit.util';

describe('resolveShopDataCapabilityLimit', () => {
    const target = resolveShopDataCapabilityLimit;

    // Mỗi tình huống thiếu nguồn cần trả lời về đúng đối tượng, nhất là tài khoản shop so với tài khoản người mua.
    it.each([
        {
            question: 'Ngày mai hãng vận chuyển tới lấy hàng lúc mấy giờ phút?',
            expected: 'kiểm tra lịch hẹn và trạng thái trên mã vận đơn',
        },
        {
            question: 'Tiền hoàn vào tài khoản người mua lúc mấy giờ?',
            expected: 'xem trạng thái ở chi tiết yêu cầu hoàn',
        },
        {
            question: 'Xác nhận giao dịch chuyển tiền đã ghi có chưa?',
            expected: 'đối chiếu với giao dịch ngân hàng',
        },
        {
            question:
                'Hôm qua phát sinh bao nhiêu chi phí bên ngoài Seller Center?',
            expected:
                'đối chiếu hóa đơn, giao dịch hoặc báo cáo từ nơi thu phí',
        },
        {
            question: 'Khách nào sẽ mua sản phẩm này ngày mai?',
            expected: 'chưa thể xác định ai sẽ mua sản phẩm trong tương lai',
        },
    ])('nêu đúng giới hạn với “$question”', ({ question, expected }) => {
        // Act
        const reply = target(question);

        // Assert
        expect(reply).toContain(expected);
    });

    // Câu hỏi dữ liệu shop có thể trả lời, hướng dẫn chung hoặc câu ghép vẫn phải đi tiếp qua bộ phân loại.
    it.each([
        'Doanh thu 30 ngày gần đây là bao nhiêu?',
        'Tôi xem lịch sử rút tiền ở đâu?',
        'Tiền lần rút về ngân hàng lúc mấy giờ? Cho tôi doanh thu 30 ngày luôn.',
    ])('giữ câu “%s” cho bộ phân loại', (question) => {
        // Act
        const reply = target(question);

        // Assert
        expect(reply).toBeUndefined();
    });
});
