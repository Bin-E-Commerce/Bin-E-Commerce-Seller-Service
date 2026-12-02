// Kiểm tra chỉ kế thừa tiêu chí của luồng xả hàng đang hỏi lại trong cùng phiên.
import { resolveAgentClearanceFollowUp } from '@/modules/seller-copilot/application/answer/modes/agent/follow-ups/resolve-agent-clearance-follow-up.util';
import type { SellerCopilotMessageRecord } from '@/modules/seller-copilot/application/conversation/ports/seller-copilot-repository.port';

describe('resolveAgentClearanceFollowUp', () => {
    // Tạo một lượt lịch sử có metadata phiên để test ranh giới ngữ cảnh của Agent.
    const makeMessage = (
        role: 'user' | 'assistant',
        content: string,
        modeSessionId = 'session-1',
    ): SellerCopilotMessageRecord => ({
        id: `${role}-${content}`,
        conversationId: 'conversation-1',
        role,
        content,
        metadata: { interactionMode: 'agent', modeSessionId },
        createdAt: new Date('2026-10-11T10:00:00.000Z'),
    });

    // Câu bổ sung riêng giá sàn ghép với lệnh liền trước, kể cả khi seller viết giá bằng dấu cách.
    it.each(['Giá sàn 150k.', 'Giá sàn là 150 000đ nhé.'])(
        'reuses the prior filters for the reply %s',
        (question) => {
            const request =
                '@xả-hàng tồn ít nhất 10, bán tối đa 2 trong 30 ngày, giảm 10%.';
            const result = resolveAgentClearanceFollowUp({
                recentMessages: [
                    makeMessage('user', request),
                    makeMessage(
                        'assistant',
                        'Để lọc và đề xuất an toàn, bạn cho mình biết giá sàn từ 100đ đến giới hạn giá hệ thống nhé.',
                    ),
                ],
                modeSessionId: 'session-1',
                question,
            });

            expect(result).toEqual({
                message: question,
                contextMessages: [request],
            });
        },
    );

    // Ví dụ mẫu luôn nhắc giá sàn; chỉ danh sách trường thực sự thiếu mới có quyền mở luồng tiếp nối.
    it('does not reuse filters when the floor only appears in the example', () => {
        const question = 'Giá sàn 150k.';
        const result = resolveAgentClearanceFollowUp({
            recentMessages: [
                makeMessage(
                    'user',
                    '@xả-hàng tồn ít nhất 10, bán tối đa 2, giá sàn 100k.',
                ),
                makeMessage(
                    'assistant',
                    'Để lọc và đề xuất an toàn, bạn cho mình biết mức giảm nhé. Ví dụ: “Giảm 10%, giá sàn 150.000đ.”',
                ),
            ],
            modeSessionId: 'session-1',
            question,
        });

        expect(result).toEqual({ message: question, contextMessages: [] });
    });

    // Giữ nguyên câu có yêu cầu khác để planner không bỏ mất phần việc đi kèm.
    it('does not treat a mixed request as a floor-only reply', () => {
        const question = 'Giá sàn 150k, rồi xem số đơn tháng này.';
        const result = resolveAgentClearanceFollowUp({
            recentMessages: [
                makeMessage(
                    'user',
                    '@xả-hàng tồn ít nhất 10, bán tối đa 2, giảm 10%.',
                ),
                makeMessage(
                    'assistant',
                    'Để lọc và đề xuất an toàn, bạn cho mình biết giá sàn nhé.',
                ),
            ],
            modeSessionId: 'session-1',
            question,
        });

        expect(result).toEqual({ message: question, contextMessages: [] });
    });

    // Chỉ câu trả lời số ngày sau câu hỏi kỳ thống kê mới được nối vào lệnh xả hàng trước đó.
    it('reuses criteria when the seller answers a supported period clarification', () => {
        const result = resolveAgentClearanceFollowUp({
            recentMessages: [
                makeMessage(
                    'user',
                    '@xả-hàng tồn ít nhất 20, bán tối đa 1 trong 60 ngày, giảm 10%, giá sàn 150.000đ',
                ),
                makeMessage(
                    'assistant',
                    'Kỳ thống kê chỉ hỗ trợ 7, 30 hoặc 90 ngày. Bạn chọn một kỳ này giúp mình nhé.',
                ),
            ],
            modeSessionId: 'session-1',
            question: '90 nha',
        });

        expect(result).toEqual({
            message: 'trong 90 ngày',
            contextMessages: [
                '@xả-hàng tồn ít nhất 20, bán tối đa 1 trong 60 ngày, giảm 10%, giá sàn 150.000đ',
            ],
        });
    });

    // Không lấy tiêu chí từ phiên khác; explicit command vẫn được xử lý riêng mà không mượn nhầm lịch sử.
    it('does not reuse criteria from another Agent session', () => {
        const result = resolveAgentClearanceFollowUp({
            recentMessages: [
                makeMessage(
                    'user',
                    '@xả-hàng tồn ít nhất 20, bán tối đa 1 trong 60 ngày, giảm 10%, giá sàn 150.000đ',
                    'session-other',
                ),
                makeMessage(
                    'assistant',
                    'Kỳ thống kê chỉ hỗ trợ 7, 30 hoặc 90 ngày. Bạn chọn một kỳ này giúp mình nhé.',
                    'session-other',
                ),
            ],
            modeSessionId: 'session-1',
            question: '90 nha',
        });

        expect(result).toEqual({ message: '90 nha', contextMessages: [] });
    });

    // Khi seller lặp lại @xả-hàng để trả lời, parser được nhận tiêu chí cũ và phần mới có quyền ghi đè.
    it('reuses criteria for an explicit clearance follow-up after clarification', () => {
        const result = resolveAgentClearanceFollowUp({
            recentMessages: [
                makeMessage(
                    'user',
                    '@xả-hàng tồn ít nhất 20, bán tối đa 1 trong 60 ngày, giảm 10%, giá sàn 150.000đ',
                ),
                makeMessage(
                    'assistant',
                    'Kỳ thống kê chỉ hỗ trợ 7, 30 hoặc 90 ngày. Bạn chọn một kỳ này giúp mình nhé.',
                ),
            ],
            modeSessionId: 'session-1',
            question: '@xả-hàng 90 ngày đi',
        });

        expect(result).toEqual({
            message: '@xả-hàng 90 ngày đi',
            contextMessages: [
                '@xả-hàng tồn ít nhất 20, bán tối đa 1 trong 60 ngày, giảm 10%, giá sàn 150.000đ',
            ],
        });
    });
});
