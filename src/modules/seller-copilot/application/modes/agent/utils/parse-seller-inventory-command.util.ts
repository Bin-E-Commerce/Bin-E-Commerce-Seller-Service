// Phân tích phép thay đổi và lượng tồn từ câu tự nhiên, tách khỏi I/O của inventory service để test độc lập.
import type { SellerInventoryCommand } from '@/modules/seller-copilot/application/modes/agent/types/seller-inventory-command.types';
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';

const INVENTORY_UNIT_SUFFIX =
    /(?:\s+(?:san\s+pham|sp|don\s+vi|dv|cai|chiec|mon(?:\s+hang)?|nhe|nha|di))+[.!?]*$/iu;
const PREVIEW_SUFFIX =
    /(?:\s*[,.;]\s*|\s+)(?:cho (?:minh |toi )?xem truoc|tao ban xem truoc(?: de xac nhan)?|(?:de toi|cho toi|toi se|roi cho toi) xac nhan(?: sau)?|sau khi xem truoc toi se xac nhan|(?:chi )?sau khi toi xac nhan|theo xac nhan cua toi|khong thuc hien truoc khi toi dong y|chua cap nhat|thay vi cong them|bang (?:preview|ban xem truoc))[.!?]*$/u;

// Lệnh đặt tồn có thể nêu mức đích trước tên sản phẩm. Phần tên được giữ nguyên để tìm và đối chiếu chính xác.
export const LEADING_STOCK_TARGET_PATTERN =
    /^(?:@ton-kho )?(?:tao de xuat )?(?:dat|cap nhat) ton(?: kho| kha dung)? (?:thanh|bang) (\d+)(?: (?:cai|chiec|don vi|sp))? cho san pham ([^;!?\n]+)$/u;
const EXPLICIT_VARIANT_SUFFIX =
    /,\s*(?:phan loai|bien the|size)\s+(\S[^,]*?)\s*$/u;
const NAMED_TARGET_BEFORE_AMOUNT = [
    /^(?:@ton-kho )?dat ton(?: kho| kha dung)? cho (?:phan loai|bien the|size) (.+?) cua (.+?) (?:thanh|bang|ve|xuong|len) \d+$/u,
    /^(?:cho (?:minh |toi )?xem truoc voi|(?:dat|cap nhat|chinh) ton(?: kho| kha dung)? cua) san pham (.+?),\s*(?:phan loai|bien the|size) (.+?)(?:,\s*dat ton)? (?:thanh|bang|ve|xuong|len) \d+$/u,
] as const;

// Nếu người bán đã tách rõ phần đọc và phần preview, giữ nguyên lệnh tồn ở vế sau để tránh planner làm mất SKU hay số gốc.
export function resolveTrailingInventoryPreview(
    message: string,
): string | undefined {
    const command = message.normalize('NFC').replace(/\s+/gu, ' ').trim();
    const normalized = normalizeSellerCommandText(command);
    const separator = normalized.match(
        /(?:,\s*(?:dong thoi\s+)?|\s+(?:va|roi)\s+)(?:(?:tao(?: ban)? )?(?:xem truoc|preview)\s+)?(?=(?:dat|chinh|cap nhat|doi|tang|giam) ton\b)/u,
    );
    if (separator?.index === undefined) return undefined;
    const before = normalized.slice(0, separator.index);
    if (!/^(?:cho |doc |xem |dem |kiem tra |so |bao nhieu )/u.test(before))
        return undefined;
    const action = command.slice(separator.index + separator[0].length).trim();
    return isStandaloneInventoryChange(action) ? action : undefined;
}

// Chỉ đẩy một lệnh có đối tượng rõ vào preview trực tiếp; câu đọc, so sánh hay ghép thao tác vẫn cần planner.
export function isStandaloneInventoryChange(message: string): boolean {
    const command = normalizeSellerCommandText(message).trim();
    if (
        !/^(?:@ton-kho )?(?:(?:dat|cap nhat|doi|chinh|thay doi|tang|giam|cong|tru|cho xem truoc|tao de xuat)\b)/u.test(
            command,
        ) ||
        !/\b(?:sku|ton|bien the|phan loai)\b/u.test(command) ||
        /[?;]|\b(?:va|roi|dong thoi|sau do) (?:xem|doc|kiem tra|cho (?:minh|toi) (?:xem|biet)|dat|cap nhat|doi|chinh|thay doi|tang|giam|cong|tru)\b/u.test(
            command,
        ) ||
        /\b(?:dat|cap nhat|doi|chinh|thay doi|tang|giam) (?:gia|ten|mo ta)\b/u.test(
            command,
        )
    ) {
        return false;
    }
    const parsed = parseSellerInventoryCommand(message);
    return Boolean(parsed?.sku || parsed?.namedTarget);
}

// Chuẩn hóa phần cuối câu rồi xác định phép đặt hoặc cộng/trừ số nguyên trước khi tách tên/SKU.
// Mức đích tuyệt đối được ưu tiên để “tăng ... lên N” không bị hiểu thành cộng thêm N.
// Với “từ N thành M”, giữ N để đối chiếu tồn hiện tại và dùng M làm mức đích.
// Giữ vị trí trong câu gốc để bỏ đúng lượng cần đổi và giữ số thuộc SKU hoặc tên biến thể.
export function parseSellerInventoryCommand(
    message: string,
): SellerInventoryCommand | null {
    // Bỏ đơn vị và dấu kết câu ở cuối trước khi bắt số. Dấu chấm/phẩy bên trong số vẫn phải qua kiểm tra số nguyên.
    const source = message.normalize('NFC').trim().replace(/\s+/gu, ' ');
    // Chỉ bỏ cụm xác nhận/preview quen thuộc ở cuối. Không cắt đi lệnh thứ hai hay điều kiện nghiệp vụ.
    const suffix = normalizeSellerCommandText(source).match(PREVIEW_SUFFIX);
    const normalized = source
        .slice(0, suffix?.index ?? source.length)
        .trimEnd();
    const normalizedCommand = normalizeSellerCommandText(normalized);
    // Nhánh nêu số trước chỉ nhận lệnh đặt đơn nhất; không diễn giải số trong tên hay size thành lượng đích.
    const leadingTarget = normalizedCommand
        .replace(/[.]$/u, '')
        .match(LEADING_STOCK_TARGET_PATTERN);
    if (leadingTarget) {
        const quantity = Number(leadingTarget[1]);
        if (!Number.isSafeInteger(quantity) || quantity > 2_147_483_647)
            return null;

        const targetText = leadingTarget[2] ?? '';
        const targetStart = leadingTarget[0].length - targetText.length;
        const variant = targetText.match(EXPLICIT_VARIANT_SUFFIX);
        const productName = normalized
            .slice(
                targetStart,
                targetStart + (variant?.index ?? targetText.length),
            )
            .trim();
        // Câu ghép và tham chiếu không có tên thật phải quay lại bước làm rõ thay vì tìm gần đúng để ghi.
        if (
            !productName ||
            /\b(?:roi|sau do|dong thoi|va (?:dat|tang|giam|cap nhat))\b/u.test(
                targetText,
            )
        )
            return null;
        const variantName = variant?.[1]?.replace(/^size\s+/u, '');
        return {
            operation: 'set',
            quantity,
            productQuery: productName,
            namedTarget: { productName, variantName },
        };
    }

    const commandText = normalizedCommand
        .replace(INVENTORY_UNIT_SUFFIX, '')
        .replace(/[.!?]+$/u, '')
        .trimEnd();
    // Bộ chuẩn hóa giữ độ dài ký tự sau NFC nên chỉ số regex vẫn trỏ đúng đoạn trong câu gốc có dấu.
    const commandSource = normalized.slice(0, commandText.length);
    const increaseMatch =
        commandText.match(
            /(?:^|\s)(?:tang|cong)\s+(?:them\s+)?(\d+)(?![\d.,])/iu,
        ) ?? commandText.match(/^tang\b.*\bthem\s+(\d+)$/u);
    const decreaseMatch =
        commandText.match(
            /(?:^|\s)(?:giam\s+(?:(?:bot|them)\s+)?|tru\s+(?:di\s+)?)(\d+)(?![\d.,])/iu,
        ) ?? commandText.match(/^giam\b.*\b(?:them|bot)\s+(\d+)$/u);
    const explicitSetMatch = commandText.match(
        /(?:^|\s)(?:dat|cap\s+nhat|chinh|dua)(?=\s).*?(?:len|ve|thanh|con|xuong|bang)\s*(\d+)(?![\d.,])\s*[.!?]*$/iu,
    );
    const targetMatch = commandText.match(
        /(?:^|\s)(?:len|ve|thanh|xuong|bang)\s*(\d+)(?![\d.,])\s*[.!?]*$/iu,
    );
    const previewTarget = commandText.match(
        /^cho (?:minh |toi )?xem truoc (?:muc|ton)\s+(\d+)\s+cua\s+sku\b/u,
    );
    // Tồn gốc là điều kiện của mức đích, chỉ nhận khi đứng sát cụm “thành/lên/xuống N” ở cuối lệnh.
    // Đọc cả token để từ chối số âm và số lẻ, thay vì nhặt nhầm một phần của số.
    const expectedMatch = commandText.match(
        /(?:^|\s)tu\s+(?:(?:muc ton|muc|so)(?:\s+(?:hien tai|dang co|khong dung))?\s+)?(\S+)(?:\s+(?:san pham|sp|don vi|dv|cai|chiec|mon(?: hang)?))?\s+(?:len|ve|thanh|xuong|bang)\s*\S*$/u,
    );
    const expectedAvailable = expectedMatch
        ? Number(expectedMatch[1])
        : undefined;
    if (
        expectedMatch &&
        (!targetMatch ||
            !/^\d+$/u.test(expectedMatch[1] ?? '') ||
            !Number.isSafeInteger(expectedAvailable) ||
            (expectedAvailable ?? 0) > 2_147_483_647)
    ) {
        return null;
    }
    const increaseToMatch = commandText.match(
        /(?:^|\s)tang\s+.*?\s+len\s*(\d+)(?![\d.,])\s*[.!?]*$/iu,
    );

    // Ưu tiên đích tuyệt đối trước phép cộng/trừ để không diễn giải “tăng ... lên 7” thành cộng thêm 7.
    const operationMatch =
        explicitSetMatch ??
        targetMatch ??
        previewTarget ??
        decreaseMatch ??
        increaseToMatch ??
        increaseMatch;
    const quantity = Number(operationMatch?.[1]);
    if (!Number.isSafeInteger(quantity) || quantity < 0) return null;

    // Chuyển động từ khớp thành phép toán; target tuyệt đối luôn thắng động từ “tăng” đứng trước nó.
    const operation =
        explicitSetMatch || targetMatch || previewTarget || increaseToMatch
            ? 'set'
            : decreaseMatch
              ? 'decrease'
              : increaseMatch
                ? 'increase'
                : null;
    if (!operation || !operationMatch) return null;

    // Tách riêng mã được gắn nhãn SKU để lookup không phải ghép mã với tên hay số lượng.
    // Chữ thường theo sau “SKU” có thể là đại từ/từ mô tả, nên chỉ coi là mã khi có dấu hiệu định danh.
    const skuTokens = Array.from(
        commandSource.matchAll(
            /\bSKU(?:\s*[:#]\s*|\s+)["“`]?(?<code>[A-Za-z0-9]+(?:[._/-][A-Za-z0-9]+)*)(?![\p{L}\p{N}._/-])/giu,
        ),
        (match) => match.groups?.code ?? '',
    ).filter((token) => /[0-9._/-]/u.test(token) || /^[A-Z]{2,}$/u.test(token));
    const skuByKey = new Map(skuTokens.map((sku) => [sku.toLowerCase(), sku]));
    if (skuByKey.size > 1) return null;
    const [sku] = skuByKey.values();

    // Hai trật tự nêu biến thể đều tra bằng tên sản phẩm gốc và kiểm tra phân loại riêng.
    const variantFirst = commandText.match(NAMED_TARGET_BEFORE_AMOUNT[0]);
    const productFirst = commandText.match(NAMED_TARGET_BEFORE_AMOUNT[1]);
    const named = variantFirst ?? productFirst;
    if (named && !sku) {
        const productIndex = variantFirst ? 2 : 1;
        const product = named[productIndex] ?? '';
        const variant = named[variantFirst ? 1 : 2]?.replace(/^size\s+/u, '');
        const start = commandText.indexOf(product, 0);
        const productName = commandSource.slice(start, start + product.length);
        return {
            productQuery: productName,
            namedTarget: { productName, variantName: variant },
            operation,
            quantity,
            expectedAvailable,
        };
    }

    // Bỏ toàn bộ cụm “từ N thành M” khi có tồn gốc; trường hợp khác chỉ bỏ số lượng đã khớp.
    const quantityIndex = operationMatch.index ?? -1;
    const quantityToken = operationMatch[1] ?? '';
    const quantityStart =
        quantityIndex + operationMatch[0].lastIndexOf(quantityToken);
    const withoutQuantity =
        expectedMatch?.index !== undefined
            ? commandSource.slice(0, expectedMatch.index)
            : quantityStart >= 0
              ? `${commandSource.slice(0, quantityStart)} ${commandSource.slice(quantityStart + quantityToken.length)}`
              : commandSource;
    const commandWords = new Set([
        'tồn',
        'kho',
        'khả',
        'dụng',
        'số',
        'lượng',
        'sản',
        'phẩm',
        'đơn',
        'vị',
        'variant',
        'sku',
        'cập',
        'nhật',
        'chỉnh',
        'đổi',
        'đưa',
        'đặt',
        'tăng',
        'giảm',
        'cộng',
        'thêm',
        'bớt',
        'trừ',
        'lên',
        'về',
        'thành',
        'còn',
        'xuống',
        'bằng',
        'hãy',
        'giúp',
        'mình',
        'tôi',
        'của',
        'nhé',
        'nha',
        'đi',
        'này',
    ]);
    const normalizedCommandWords = new Set(
        [...commandWords].map(normalizeSellerCommandText),
    );
    const productQuery = withoutQuantity
        .replace(/@bingpt/giu, ' ')
        .replace(/^@(?:tồn-kho|ton-kho)\s*/iu, ' ')
        // Dòng insight có thể lặp tồn cũ “còn N”; xóa con số trạng thái, không xóa số định danh SKU.
        .replace(/\b(?:còn|con)\s+\d+\b/giu, ' ')
        .replace(/[.,!?;:()[\]{}"“”'’]/gu, ' ')
        .split(/\s+/u)
        .filter(
            (word) =>
                !normalizedCommandWords.has(normalizeSellerCommandText(word)),
        )
        .join(' ')
        .trim();

    return { productQuery, sku, operation, quantity, expectedAvailable };
}
