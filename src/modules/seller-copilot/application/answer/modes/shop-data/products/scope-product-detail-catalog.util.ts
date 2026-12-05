// Khoanh vùng kết quả đọc chi tiết trong catalog đã lọc theo shop và owner.
import type { SellerCopilotProductDetailStatus } from '@/modules/seller-copilot/application/answer/modes/shop-data/types/seller-copilot-shop-data-presentation.types';
import type { SellerCopilotProductCatalogSnapshot } from '@/modules/seller-copilot/application/answer/shared/types/seller-copilot-insight.types';
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';
import type { SellerQuestionTask } from '@/modules/seller-copilot/application/question-understanding/shared/types/seller-question-plan.types';

// Bỏ khác biệt dấu và khoảng trắng, giữ ranh giới từ để tên ngắn không khớp một phần của từ khác.
function normalizeProductName(value: string): string {
    const normalized = normalizeSellerCommandText(value)
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    return normalized ? ` ${normalized} ` : '';
}

// Chỉ đọc một mã SKU tường minh; từ thường theo sau chữ SKU không được xem là mã.
function getExplicitSku(question: string): string | undefined {
    const tokens = Array.from(
        question.matchAll(
            /\bSKU(?:\s*[:#]\s*|\s+)["“`]?(?<code>[A-Za-z0-9]+(?:[._/-]?[A-Za-z0-9]+)*)(?![\p{L}\p{N}_/-])/giu,
        ),
        (match) => match.groups?.code ?? '',
    ).filter((token) => /[0-9._/-]/u.test(token) || /^[A-Z]{2,}$/u.test(token));
    const codes = [...new Set(tokens.map((token) => token.toLowerCase()))];
    return codes.length === 1 ? codes[0] : undefined;
}

// Nhận dạng câu hỏi đọc một mặt hàng khi planner trả nhầm catalog; câu so sánh hoặc xin danh sách giữ nguyên intent.
function asksForSingleProductDetail(
    normalizedQuestion: string,
    hasExactReference: boolean,
): boolean {
    if (
        / (?:liet ke|danh sach|tat ca|toan bo|so sanh|so voi|tuong tu|san pham khac|(?:cac|nhung) (?:san pham|mat hang)) /u.test(
            normalizedQuestion,
        )
    ) {
        return false;
    }

    // Mẫu “giá của sản phẩm …” nhận cả tên có màu/size phía sau; tên chưa xác minh được sẽ đi qua nhánh hỏi lại.
    const detailPrefix =
        /^ (?:(?:cho (?:minh|toi) )?(?:xem|biet) )?(?:thong tin|chi tiet|gia(?: ban| hien tai)?|mo ta|ton(?: kho| kha dung)?|phan loai|bien the)(?: (?:cua|ve|cho))? (?:san pham|mat hang) /u;
    if (detailPrefix.test(normalizedQuestion)) return true;

    // Với tên đặt đầu câu, chỉ thu hẹp khi vừa xác minh được đối tượng vừa nhận ra câu hỏi giá/tồn cụ thể.
    return (
        hasExactReference &&
        / (?:gia(?: ban| hien tai)? (?:la )?bao nhieu|con hang khong|con bao nhieu|ton kho bao nhieu) /u.test(
            normalizedQuestion,
        )
    );
}

// Câu trả lời và card dùng chung snapshot đã lọc. Tên/SKU trong câu hiện tại ưu tiên hơn insight của lượt trước.
// Chỉ khớp tên đầy đủ hoặc ID/SKU đã có trong catalog; trùng tên hoặc không rõ sản phẩm thì yêu cầu seller làm rõ.
export function scopeProductDetailCatalog(input: {
    catalog: SellerCopilotProductCatalogSnapshot;
    task: SellerQuestionTask;
    question: string;
}): {
    catalog: SellerCopilotProductCatalogSnapshot;
    status: SellerCopilotProductDetailStatus;
} {
    const { catalog, task, question } = input;
    const normalizedQuestion = normalizeProductName(question);

    // Chỉ kiểm tra catalog đọc; các tác vụ tồn thấp, bán chạy hoặc tổng hợp không thể bị thu hẹp theo tên.
    const isDetail = task.shopDataIntent === 'product_detail';
    if (
        !isDetail &&
        task.shopDataIntent !== 'product_catalog' &&
        task.shopDataIntent !== 'product_overview'
    ) {
        return { catalog, status: 'unscoped' };
    }

    const explicitSku = getExplicitSku(question);
    const namedProducts = catalog.items.map((product) => ({
        product,
        name: normalizeProductName(product.name),
    }));
    const currentProducts = namedProducts
        .filter(({ name }) => name && normalizedQuestion.includes(name))
        .map(({ product }) => product);

    // Catalog chỉ bị thu hẹp khi câu hỏi thực sự yêu cầu đọc chi tiết; phần dưới xác minh sản phẩm hoặc hỏi lại.
    if (
        !isDetail &&
        !asksForSingleProductDetail(
            normalizedQuestion,
            Boolean(explicitSku) || currentProducts.length === 1,
        )
    ) {
        return { catalog, status: 'unscoped' };
    }

    // Khi người bán đã nêu tên ở lượt này, không để SKU mà planner kế thừa thu hẹp nhầm biến thể.
    const sku =
        explicitSku ??
        (currentProducts.length
            ? undefined
            : getExplicitSku(task.resolvedQuestion));
    if (sku) {
        // Một SKU chỉ được công nhận khi thuộc đúng một sản phẩm; giữ nguyên giá và tồn của riêng biến thể đó.
        const matches = catalog.items
            .map((product) => ({
                ...product,
                variants: product.variants.filter(
                    (variant) =>
                        variant.sku.toLowerCase() === sku ||
                        variant.sellerSku?.toLowerCase() === sku,
                ),
            }))
            .filter((product) => product.variants.length);
        if (matches.length !== 1) {
            return {
                catalog: { ...catalog, items: [], totalCount: 0 },
                status: matches.length ? 'product_unresolved' : 'sku_not_found',
            };
        }
        return {
            catalog: { items: matches, totalCount: 1, hasMore: false },
            status: explicitSku ? 'explicit_match' : 'context_match',
        };
    }

    // Ưu tiên tên trong câu gốc. Chỉ dùng ID từ insight hoặc tên đã chuẩn hóa khi câu gốc chưa xác định tên.
    const normalizedResolvedQuestion = normalizeProductName(
        task.resolvedQuestion,
    );
    const matches = currentProducts.length
        ? currentProducts
        : task.productId
          ? catalog.items.filter(
                (product) => product.productId === task.productId,
            )
          : namedProducts
                .filter(
                    ({ name }) =>
                        name && normalizedResolvedQuestion.includes(name),
                )
                .map(({ product }) => product);
    if (matches.length !== 1) {
        return {
            catalog: { items: [], totalCount: 0, hasMore: false },
            status: 'product_unresolved',
        };
    }
    return {
        catalog: { items: matches, totalCount: 1, hasMore: false },
        status: currentProducts.length ? 'explicit_match' : 'context_match',
    };
}
