// Dịch vụ phân loại dùng chung cho cả bốn mode; không truy vấn nguồn hay tự sinh câu trả lời.
import { resolveOrderReference } from '@/modules/seller-copilot/application/answer/modes/shop-data/follow-ups/resolve-order-reference.util';
import { Inject, Injectable } from '@nestjs/common';
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';
import {
    AGENT_LOW_STOCK_PRESET_PATTERN,
    AGENT_RELATIVE_STOCK_PATTERN,
    AGENT_SET_STOCK_BY_SKU_PATTERN,
    AGENT_STOCK_WITHOUT_QUANTITY_PATTERN,
} from '@/modules/seller-copilot/application/question-understanding/modes/agent/planner-rule';
import {
    SELLER_QUESTION_CAPABILITY_REGISTRY,
    type SellerQuestionCapabilityRegistryProvider,
} from '@/modules/seller-copilot/application/question-understanding/shared/registry/seller-question-capability-registry.types';
import { buildSellerQuestionContext } from '@/modules/seller-copilot/application/question-understanding/shared/context/seller-question-context.util';
import {
    SELLER_QUESTION_PLANNER,
    type SellerQuestionPlannerPort,
} from '@/modules/seller-copilot/application/question-understanding/shared/planner/contracts/seller-question-planner.port';
import { validateSellerQuestionPlan } from '@/modules/seller-copilot/application/question-understanding/shared/planner/validation/seller-question-plan.validator';
import type {
    SellerQuestionPlan,
    SellerQuestionPlannerFailure,
    SellerQuestionUnderstandingInput,
} from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';

const DEFAULT_HISTORY_MESSAGE_LIMIT = 8;

// Service giới hạn/che lịch sử, đưa mode hiện tại vào planner và xác thực output model trước khi caller định tuyến.
@Injectable()
export class SellerQuestionUnderstandingService {
    constructor(
        @Inject(SELLER_QUESTION_PLANNER)
        private readonly planner: SellerQuestionPlannerPort,
        @Inject(SELLER_QUESTION_CAPABILITY_REGISTRY)
        private readonly registryProvider: SellerQuestionCapabilityRegistryProvider,
    ) {}

    // Chuẩn hóa input và lấy registry hiện hành trước khi phân loại để route chỉ đến capability đã đăng ký.
    // Câu gợi ý và lệnh tồn đơn nghĩa có thể xác định trước; câu ghép hoặc phụ thuộc history vẫn qua planner.
    // Cả hai đường đều qua validator và tôn trọng hủy request, không tự cấp quyền đọc hoặc ghi.
    async understand(
        input: SellerQuestionUnderstandingInput,
    ): Promise<SellerQuestionPlan> {
        // Chuẩn hóa câu hỏi/lịch sử, che email/điện thoại phổ biến và giới hạn token; history chỉ giúp hiểu tham chiếu.
        const context = buildSellerQuestionContext({
            question: input.question,
            history: input.history,
            historyMessageLimit: DEFAULT_HISTORY_MESSAGE_LIMIT,
        });

        // Nếu câu hỏi trống thì không gửi request vô ích; trả clarification để caller giữ rõ đây không phải lỗi provider.
        if (!context.question) {
            return this.needsClarification(
                'Bạn gửi câu hỏi cụ thể hơn đi nè, để cho mình hiểu và trả lời chính xác nha 🙂.',
            );
        }

        const interactionMode = input.interactionMode ?? 'chat';
        const registry = await this.registryProvider.getActiveRegistry();
        input.signal?.throwIfAborted();

        // Mã đơn tường minh được giải đúng trước khi gọi model; các mode khác vẫn không được tra dữ liệu.
        const readsShop =
            interactionMode === 'shop_data' || interactionMode === 'agent';
        const orderTask = readsShop
            ? resolveOrderReference(context.question, context.history)
            : undefined;
        const normalized = normalizeSellerCommandText(context.question);
        // SKU + câu hỏi tồn hiện tại là phép đọc theo biến thể, kể cả ở Agent.
        const inventoryRead =
            readsShop &&
            /^(?:cho minh (?:xem|biet) |xem )?(?:ton kha dung|ton kho) (?:cua )?sku\s+[a-z0-9_-]+\s+(?:hien )?(?:la )?(?:bao nhieu|con may)[.!?]*$/u.test(
                normalized,
            );
        // Câu hỏi khoản được cộng vào KPI kế thừa nguồn Dashboard của lượt trước.
        const lastUserQuestion =
            [...context.history].reverse().find((item) => item.role === 'user')
                ?.content ?? '';
        const revenueRule =
            interactionMode === 'shop_data' &&
            /doanh thu|dashboard/iu.test(lastUserQuestion) &&
            /\bdon\b.*\bhuy\b.*\bphi giao\b.*\b(?:cong|tinh)\b/u.test(
                normalized,
            );
        const cancelledCount =
            readsShop &&
            /^(?:con )?don (?:da |bi )?huy (?:thi )?(?:co )?bao nhieu[.!?]*$/u.test(
                normalized,
            );
        // Trong Tài liệu, câu hủy đơn trước khi giao và các lượt hỏi mốc lấy hàng dùng cùng quy trình đơn.
        // Giữ trả hàng/hoàn tiền là nguồn riêng nếu seller hỏi trực tiếp nghiệp vụ đó.
        const recentUserQuestions = context.history
            .filter((item) => item.role === 'user')
            .slice(-2);
        const hasCancellationContext = recentUserQuestions.some((item) =>
            /\b(?:huy don|don\b.{0,120}\bhuy)\b/u.test(
                normalizeSellerCommandText(item.content),
            ),
        );
        const cancellationPolicy =
            interactionMode === 'knowledge' &&
            !/\b(?:tra hang|hoan tien)\b/u.test(normalized) &&
            (/\b(?:huy don|don\b.{0,120}\bhuy)\b/u.test(normalized) ||
                (hasCancellationContext &&
                    /\b(?:van don|chua lay|dang giao)\b/u.test(normalized)));
        if (
            orderTask ||
            inventoryRead ||
            revenueRule ||
            cancelledCount ||
            cancellationPolicy
        ) {
            const direct = validateSellerQuestionPlan(
                {
                    status: 'READY',
                    contextRelation: 'NEW_TOPIC',
                    tasks: [
                        orderTask ?? {
                            requestType: 'READ_QUERY',
                            domain: cancellationPolicy
                                ? 'order-processing'
                                : revenueRule
                                  ? 'seller-revenue'
                                  : cancelledCount
                                    ? 'seller-orders'
                                    : 'seller-products-inventory',
                            resolvedQuestion: cancellationPolicy
                                ? 'Điều kiện hủy đơn của seller trước và sau khi hãng vận chuyển lấy kiện, đơn CONFIRMED/TO_SHIP và vận đơn READY_TO_SHIP/PICKUP_ASSIGNED. ' +
                                  context.question
                                : context.question,
                            shopDataIntent: cancellationPolicy
                                ? null
                                : revenueRule
                                  ? 'revenue_recognition'
                                  : cancelledCount
                                    ? 'order_status_count'
                                    : 'product_detail',
                        },
                    ],
                    clarificationQuestion: null,
                },
                registry,
                interactionMode,
            );
            if (direct) return direct;
        }

        const agentCommand =
            interactionMode === 'agent'
                ? normalizeSellerCommandText(context.question).replace(
                      /\s+/gu,
                      ' ',
                  )
                : '';
        // Nhận diện đúng cú pháp chỉ thiếu số lượng để hỏi lại mà không tạo lệnh hoặc tra SKU.
        if (AGENT_STOCK_WITHOUT_QUANTITY_PATTERN.test(agentCommand)) {
            return this.needsClarification(
                'Bạn muốn đặt số lượng tồn khả dụng cho SKU này là bao nhiêu?',
            );
        }

        // Giữ nguyên phép tính và SKU của lệnh tường minh. Giá trị gốc và đích vẫn được kiểm tra ở bước tạo preview.
        if (
            AGENT_LOW_STOCK_PRESET_PATTERN.test(agentCommand) ||
            AGENT_RELATIVE_STOCK_PATTERN.test(agentCommand) ||
            AGENT_SET_STOCK_BY_SKU_PATTERN.test(agentCommand)
        ) {
            const plan = validateSellerQuestionPlan(
                {
                    status: 'READY',
                    contextRelation: 'NEW_TOPIC',
                    tasks: [
                        {
                            requestType: 'CHANGE_REQUEST',
                            domain: 'seller-products-inventory',
                            resolvedQuestion: context.question,
                            shopDataIntent: null,
                        },
                    ],
                    clarificationQuestion: null,
                },
                registry,
                interactionMode,
            );
            if (plan) return plan;
        }

        // Planner chỉ nhận câu hỏi và lịch sử đã chuẩn hóa, không nhận dữ liệu shop hoặc định danh tenant.
        const result = await this.planner.classify({
            ...context,
            interactionMode,
            registry,
            signal: input.signal,
        });

        // Abort là yêu cầu dừng có chủ đích, không biến nó thành lỗi provider rồi lưu câu trả lời dự phòng.
        input.signal?.throwIfAborted();

        // Nếu planner trả về lỗi kỹ thuật thì trả về plan lỗi; caller quyết định cách phản hồi thân thiện qua luồng chat.
        if (result.kind === 'failure') {
            return this.plannerFailure(result.reason);
        }

        // Response từ model luôn là unknown: validator đối chiếu schema, domain, request type và quy tắc registry trước khi downstream tin dùng.
        const validated = validateSellerQuestionPlan(
            result.response,
            registry,
            interactionMode,
        );

        // Chỉ plan đã qua validator mới được trả cho điều phối; JSON sai schema được giữ là lỗi planner, không rơi thành OUT_OF_SCOPE.
        return validated ?? this.plannerFailure('AI_INVALID_RESPONSE');
    }

    // Lỗi planner được giữ riêng với NEEDS_CLARIFICATION để luồng chat báo trợ lý chưa sẵn sàng, không bắt user hỏi lại.
    private plannerFailure(
        reason: SellerQuestionPlannerFailure,
    ): SellerQuestionPlan {
        return {
            status:
                reason === 'AI_INVALID_RESPONSE'
                    ? 'PLANNER_INVALID_RESPONSE'
                    : 'PLANNER_UNAVAILABLE',
            contextRelation: 'NEW_TOPIC',
            tasks: [],
            clarificationQuestion: null,
            failureReason: reason,
        };
    }

    // Input trống không gửi request vô ích và giữ câu hỏi làm rõ khác hẳn lỗi kỹ thuật planner.
    private needsClarification(question: string): SellerQuestionPlan {
        return {
            status: 'NEEDS_CLARIFICATION',
            contextRelation: 'NEW_TOPIC',
            tasks: [],
            clarificationQuestion: question,
            failureReason: null,
        };
    }
}
