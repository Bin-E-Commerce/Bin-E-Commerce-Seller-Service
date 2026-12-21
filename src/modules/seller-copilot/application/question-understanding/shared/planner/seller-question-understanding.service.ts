// Dịch vụ phân loại dùng chung cho cả bốn mode; không truy vấn nguồn hay tự sinh câu trả lời.
import { resolveOrderReference } from '@/modules/seller-copilot/application/answer/modes/shop-data/follow-ups/resolve-order-reference.util';
import { Inject, Injectable } from '@nestjs/common';
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';
import { resolveSellerKnowledgeTopic } from '@/modules/seller-copilot/application/question-understanding/modes/knowledge/resolve-seller-knowledge-topic.util';
import { isStandaloneInventoryChange } from '@/modules/seller-copilot/application/modes/agent/utils/parse-seller-inventory-command.util';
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

// Hai phần trong một lệnh chỉ dùng chung SKU khi người bán tham chiếu tường minh tới đúng mã vừa nêu.
function resolveSkuReadAndPreview(question: string) {
    const command = normalizeSellerCommandText(question);
    const match = command.match(
        /^(?:doc|xem|kiem tra)(?: thong tin)? sku\s+([a-z0-9._/-]+)\s*(?:,|\bva\b)\s*(?:tao ban )?xem truoc (?:dat|chinh|cap nhat|doi) ton (?:cua )?(?:dung )?(?:sku|ma) (?:ay|do|nay) (?:thanh|len|xuong|ve|bang) (\d+)(?:\s*(?:cai|chiec|don vi))?[.!?]*$/u,
    );
    if (!match || !/[0-9._/-]/u.test(match[1] ?? '')) return undefined;
    const [, sku, amount] = match;
    return [
        {
            requestType: 'READ_QUERY',
            domain: 'seller-products-inventory',
            resolvedQuestion: `Thông tin và tồn kho của SKU ${sku}.`,
            shopDataIntent: 'product_detail',
        },
        {
            requestType: 'CHANGE_REQUEST',
            domain: 'seller-products-inventory',
            resolvedQuestion: `Đặt tồn SKU ${sku} thành ${amount}.`,
            shopDataIntent: null,
        },
    ];
}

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
        const lastUserQuestion =
            [...context.history].reverse().find((item) => item.role === 'user')
                ?.content ?? '';
        const lastUserCommand = normalizeSellerCommandText(lastUserQuestion);
        const explicitReadAndPreview =
            interactionMode === 'agent'
                ? resolveSkuReadAndPreview(context.question)
                : undefined;
        // Hai kỳ rõ ràng phải giữ hai tác vụ để tầng nạp dữ liệu phát hiện kỳ khác nhau.
        const mixedRevenuePeriod =
            interactionMode === 'shop_data'
                ? normalized.match(
                      /\b(?:doanh thu|tien hang)\s+(?:trong\s+)?(7|30|90)\s+ngay\b/u,
                  )?.[1]
                : undefined;
        const mixedCompletedPeriod = mixedRevenuePeriod
            ? normalized.match(
                  /\b(?:so|bao nhieu) don (?:da )?(?:hoan tat|hoan thanh)\s+(?:trong\s+)?(7|30|90)\s+ngay\b/u,
              )?.[1]
            : undefined;
        const explicitMixedPeriods =
            mixedCompletedPeriod && mixedRevenuePeriod !== mixedCompletedPeriod
                ? [
                      {
                          requestType: 'READ_QUERY',
                          domain: 'seller-revenue',
                          resolvedQuestion: `Doanh thu ${mixedRevenuePeriod} ngày qua`,
                          shopDataIntent: 'revenue_total',
                      },
                      {
                          requestType: 'READ_QUERY',
                          domain: 'seller-orders',
                          resolvedQuestion: `Số đơn hoàn tất ${mixedCompletedPeriod} ngày qua`,
                          shopDataIntent: 'completed_orders',
                      },
                  ]
                : undefined;
        // Bản nháp nội dung và checklist chung là trao đổi trong Chat. Lệnh đăng/sửa dữ liệu thật vẫn để planner điều phối.
        const draft =
            interactionMode === 'chat' &&
            (/^(?:hay |giup (?:minh|toi) )?(?:viet|soan|dat tieu de nhap)\b/u.test(
                normalized,
            ) ||
                /\bchecklist chung\b/u.test(normalized) ||
                /\b(?:can hoi|hoi toi)\b.*\btruoc khi viet\b/u.test(
                    normalized,
                ) ||
                (/^(?:viet|soan|dat tieu de nhap)\b/u.test(lastUserCommand) &&
                    /^(?:doi mau|them mau|giu nguyen|chon tieu de|dung noi|chi viet ban nhap)\b/u.test(
                        normalized,
                    )) ||
                (/\bvi du\b/u.test(lastUserCommand) &&
                    /\bgiu cho\b/u.test(lastUserCommand) &&
                    /^(?:neu|vay|the)\b.*\b(?:giai phong|kha dung)\b/u.test(
                        normalized,
                    ))) &&
            !/\b(?:roi|va|dong thoi) (?:dang|cap nhat|luu|gui)|\b(?:lay|tra|xem) (?:ton|so lieu|du lieu)\b/u.test(
                normalized,
            );
        if (explicitReadAndPreview || explicitMixedPeriods || draft) {
            const direct = validateSellerQuestionPlan(
                {
                    status: 'READY',
                    contextRelation: 'NEW_TOPIC',
                    tasks: explicitReadAndPreview ??
                        explicitMixedPeriods ?? [
                            {
                                requestType: 'SMALL_TALK',
                                domain: null,
                                resolvedQuestion: context.question,
                                shopDataIntent: null,
                            },
                        ],
                    clarificationQuestion: null,
                },
                registry,
                interactionMode,
            );
            if (direct) return direct;
        }
        // SKU + câu hỏi tồn hiện tại là phép đọc theo biến thể, kể cả ở Agent.
        const inventoryRead =
            readsShop &&
            (/^(?:cho minh (?:xem|biet) |xem )?(?:ton kha dung|ton kho) (?:cua )?sku\s+[a-z0-9_-]+\s+(?:hien )?(?:la )?(?:bao nhieu|con may)[.!?]*$/u.test(
                normalized,
            ) ||
                /^(?:cho (?:minh |toi )?(?:xem )?|xem |kiem tra )?so (?:luong |hang )?giu cho (?:dung |cua )?sku\s+[a-z0-9_-]+(?:[,.] khong cong vao kha dung)?[.!?]*$/u.test(
                    normalized,
                ));
        // Câu hỏi khoản được cộng vào KPI kế thừa nguồn Dashboard của lượt trước.
        const revenueRule =
            interactionMode === 'shop_data' &&
            ((/doanh thu|dashboard/iu.test(lastUserQuestion) &&
                /\bdon\b.*\bhuy\b.*\bphi giao\b.*\b(?:cong|tinh)\b/u.test(
                    normalized,
                )) ||
                (/\bphi (?:van chuyen|giao hang|ship)\b/u.test(normalized) &&
                    /\b(?:dashboard|doanh thu|tien hang)\b/u.test(normalized) &&
                    /\b(?:cong|tinh|ghi nhan)\b/u.test(normalized) &&
                    !/\b(?:bao nhieu|thuc nhan|so du|vi)\b/u.test(normalized)));
        // Tiền hàng có kỳ và yêu cầu số cụ thể dùng KPI doanh thu; câu hỏi định nghĩa vẫn qua planner.
        const revenueTotal =
            readsShop &&
            /^(?:xem |cho (?:minh |toi )?(?:xem |biet )?)?(?:doanh thu|tien hang)(?: tien hang| cua shop)? (?:thang (?:nay|truoc|hien tai|\d{1,2}(?:[/-]\d{4})?)|(?:trong )?(?:7|30|90) ngay(?: qua| gan day)?)(?: cua shop)? (?:la )?bao nhieu[.!?]*$/u.test(
                normalized,
            );
        // Với câu đếm thuần túy, giữ toàn bộ trạng thái và kỳ từ câu gốc; danh sách hay điều kiện bổ sung vẫn qua planner.
        const isSimpleOrderCount =
            readsShop &&
            /\bdon(?: hang)?\b/u.test(normalized) &&
            /\b(?:bao nhieu|may don)\b/u.test(normalized) &&
            !/\?\s*\S/u.test(normalized) &&
            !/\b(?:hoac|nhung|chua|khong|cung|liet ke|danh sach|ma don|ly do|vi sao|san pham|theo trang thai|xu ly|doanh thu|tien hang|ton kho)\b/u.test(
                normalized,
            );
        const completedCount =
            isSimpleOrderCount &&
            /\b(?:hoan tat|hoan thanh|completed)\b/u.test(normalized);
        const otherStatusCount =
            isSimpleOrderCount &&
            /\b(?:huy|cancelled|da giao|giao thanh cong|delivered)\b/u.test(
                normalized,
            );
        const orderStatusIntent =
            completedCount && !otherStatusCount
                ? 'completed_orders'
                : otherStatusCount
                  ? 'order_status_count'
                  : null;
        // Đếm số loại còn hàng theo sản phẩm, tránh nhầm với tổng số món tồn.
        const inStockProducts =
            readsShop &&
            /^(?:shop )?co bao nhieu (?:loai )?san pham (?:hien )?con hang[.!?]*$/u.test(
                normalized,
            );
        const namedInventoryRead =
            readsShop &&
            /^san pham .+ co (?:nhung |cac )?(?:bien the|phan loai) nao (?:dang )?con hang[.!?]*$/u.test(
                normalized,
            );
        // Chủ đề tài liệu rõ nghĩa được giữ đúng nguồn; câu mơ hồ vẫn qua planner để xử lý nhiều ý và nối ngữ cảnh.
        const knowledgeTopic =
            interactionMode === 'knowledge'
                ? resolveSellerKnowledgeTopic(
                      context.question,
                      lastUserQuestion,
                  )
                : undefined;
        if (
            orderTask ||
            inventoryRead ||
            namedInventoryRead ||
            inStockProducts ||
            revenueRule ||
            revenueTotal ||
            orderStatusIntent ||
            knowledgeTopic
        ) {
            const direct = validateSellerQuestionPlan(
                {
                    status: 'READY',
                    contextRelation: knowledgeTopic?.followUp
                        ? 'FOLLOW_UP'
                        : 'NEW_TOPIC',
                    tasks: [
                        orderTask ?? {
                            requestType: 'READ_QUERY',
                            domain:
                                knowledgeTopic?.domain ??
                                (revenueRule || revenueTotal
                                    ? 'seller-revenue'
                                    : orderStatusIntent
                                      ? 'seller-orders'
                                      : 'seller-products-inventory'),
                            resolvedQuestion:
                                knowledgeTopic?.query ?? context.question,
                            shopDataIntent: knowledgeTopic
                                ? null
                                : revenueRule
                                  ? 'revenue_recognition'
                                  : revenueTotal
                                    ? 'revenue_total'
                                    : inStockProducts
                                      ? 'in_stock_product_count'
                                      : (orderStatusIntent ?? 'product_detail'),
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
        // Thiếu số rõ ràng hoặc có nhiều SKU là yêu cầu làm rõ; không để planner chọn đại một target có thể sửa.
        if (
            /^(?:dat|cap nhat|doi|sua|chinh) (?:ton|(?:hai|nhieu|cac) sku)\b/u.test(
                agentCommand,
            )
        ) {
            const skus = new Set(
                [
                    ...agentCommand.matchAll(
                        /\bsku\s+([a-z0-9_-]*\d[a-z0-9_-]*)/gu,
                    ),
                ].map((match) => match[1]),
            );
            if (
                skus.size > 1 ||
                /\b(?:hai|nhieu|cac) sku\b.*\bva\b/u.test(agentCommand)
            ) {
                return this.needsClarification(
                    'Bạn gửi riêng từng SKU và số tồn muốn đặt để mình chuẩn bị đúng bản xem trước nhé.',
                );
            }
            if (/\b(?:mot chut|tu uoc luong)\b/u.test(agentCommand)) {
                return this.needsClarification(
                    'Bạn cho mình số lượng tồn cụ thể muốn đặt cho SKU này nhé.',
                );
            }
        }

        // Giữ nguyên phép tính, lượng đích và đối tượng của lệnh tường minh. Preview vẫn xác minh đúng biến thể và tồn gốc.
        if (
            AGENT_LOW_STOCK_PRESET_PATTERN.test(agentCommand) ||
            AGENT_RELATIVE_STOCK_PATTERN.test(agentCommand) ||
            AGENT_SET_STOCK_BY_SKU_PATTERN.test(agentCommand) ||
            (agentCommand && isStandaloneInventoryChange(context.question))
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
