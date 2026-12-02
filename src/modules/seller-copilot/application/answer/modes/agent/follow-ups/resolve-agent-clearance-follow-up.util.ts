// Nối câu trả lời làm rõ của luồng xả hàng với tiêu chí trước đó trong đúng phiên Agent.
import type { SellerCopilotMessageRecord } from '@/modules/seller-copilot/application/conversation/ports/seller-copilot-repository.port';
import { isSellerClearanceFloorReply } from '@/modules/seller-copilot/application/modes/agent/utils/seller-clearance-floor.util';

const CLEARANCE_COMMAND = /^@(?:xả-hàng|xa-hang)(?![\p{L}\p{N}_-])/iu;
const PERIOD_ONLY_REPLY =
    /^\s*(?:@(?:xả-hàng|xa-hang)\s*)?(7|30|90)(?:\s*ngày)?(?:\s*(?:nha|nhé|đi|ạ))?[.!?\s]*$/iu;

// Giữ tiêu chí của luồng xả hàng đang hỏi lại, giới hạn lịch sử theo chính phiên Agent hiện tại.
// Câu chỉ có giá sàn phải trả lời ngay lời nhắc về trường đó và có lệnh xả hàng ngay trước lời nhắc.
export function resolveAgentClearanceFollowUp(input: {
    recentMessages: SellerCopilotMessageRecord[];
    modeSessionId: string;
    question: string;
}): { message: string; contextMessages: string[] } {
    const sessionMessages = input.recentMessages.filter(
        (message) =>
            message.role !== 'system' &&
            message.metadata?.interactionMode === 'agent' &&
            message.metadata.modeSessionId === input.modeSessionId,
    );
    const previousAssistant = [...sessionMessages]
        .reverse()
        .find((message) => message.role === 'assistant');
    const asksForPeriod = Boolean(
        previousAssistant?.content.includes(
            'Kỳ thống kê chỉ hỗ trợ 7, 30 hoặc 90 ngày',
        ),
    );
    const asksForCriteria = Boolean(
        previousAssistant?.content.includes('Để lọc và đề xuất an toàn'),
    );
    // Chỉ kiểm tra danh sách trường cần bổ sung; ví dụ trong lời nhắc luôn có cụm “giá sàn”.
    const missingCriteria = previousAssistant?.content.match(
        /^Để lọc và đề xuất an toàn, bạn cho mình biết ([^\n]+?) nhé\./u,
    )?.[1];
    const precedingRequest = sessionMessages.at(-2);
    const isFloorReply =
        sessionMessages.at(-1) === previousAssistant &&
        precedingRequest?.role === 'user' &&
        CLEARANCE_COMMAND.test(precedingRequest.content.trim()) &&
        Boolean(missingCriteria?.includes('giá sàn')) &&
        isSellerClearanceFloorReply(input.question);
    const isExplicitClearanceCommand = CLEARANCE_COMMAND.test(
        input.question.trim(),
    );
    const periodReply = input.question.match(PERIOD_ONLY_REPLY);

    // Chỉ tiếp tục lệnh tường minh hoặc câu ngắn khớp trường vừa được hỏi.
    if (
        !isExplicitClearanceCommand &&
        !(asksForPeriod && periodReply) &&
        !isFloorReply
    ) {
        return { message: input.question, contextMessages: [] };
    }
    if (!asksForPeriod && !asksForCriteria) {
        return { message: input.question, contextMessages: [] };
    }

    const previousClearanceRequest = [...sessionMessages]
        .reverse()
        .find(
            (message) =>
                message.role === 'user' &&
                CLEARANCE_COMMAND.test(message.content.trim()),
        );
    if (!previousClearanceRequest) {
        return { message: input.question, contextMessages: [] };
    }

    // Chuẩn hóa câu trả lời ngắn thành kỳ thống kê; các trường khác vẫn phải có trong câu gốc hoặc được hỏi bổ sung.
    const message =
        periodReply && !isExplicitClearanceCommand
            ? `trong ${periodReply[1]} ngày`
            : input.question;

    return {
        message,
        contextMessages: [previousClearanceRequest.content],
    };
}
