// Phân tích phép thay đổi và lượng tồn từ câu tự nhiên, tách khỏi I/O của inventory service để test độc lập.
import type { SellerInventoryCommand } from '@/modules/seller-copilot/application/modes/agent/types/seller-inventory-command.types';
import { normalizeSellerCommandText } from '@/modules/seller-copilot/application/modes/agent/utils/normalize-seller-command-text.util';

const INVENTORY_UNIT_SUFFIX =
    /(?:\s+(?:san\s+pham|sp|don\s+vi|dv|cai|chiec|mon(?:\s+hang)?|nhe|nha|di))+[.!?]*$/iu;

// Chuẩn hóa phần cuối câu rồi xác định phép đặt hoặc cộng/trừ số nguyên trước khi tách tên/SKU.
// Mức đích tuyệt đối được ưu tiên để “tăng ... lên N” không bị hiểu thành cộng thêm N.
// Với “từ N thành M”, giữ N để đối chiếu tồn hiện tại và dùng M làm mức đích.
// Giữ vị trí trong câu gốc để bỏ đúng lượng cần đổi và giữ số thuộc SKU hoặc tên biến thể.
export function parseSellerInventoryCommand(
    message: string,
): SellerInventoryCommand | null {
    // Bỏ đơn vị và dấu kết câu ở cuối trước khi bắt số. Dấu chấm/phẩy bên trong số vẫn phải qua kiểm tra số nguyên.
    const normalized = message.normalize('NFC').trim().replace(/\s+/gu, ' ');
    const normalizedCommand = normalizeSellerCommandText(normalized);
    const commandText = normalizedCommand
        .replace(INVENTORY_UNIT_SUFFIX, '')
        .replace(/[.!?]+$/u, '')
        .trimEnd();
    // Bộ chuẩn hóa giữ độ dài ký tự sau NFC nên chỉ số regex vẫn trỏ đúng đoạn trong câu gốc có dấu.
    const commandSource = normalized.slice(0, commandText.length);
    const increaseMatch = commandText.match(
        /(?:^|\s)(?:tang|cong)\s+(?:them\s+)?(\d+)(?![\d.,])/iu,
    );
    const decreaseMatch = commandText.match(
        /(?:^|\s)(?:giam\s+(?:(?:bot|them)\s+)?|tru\s+(?:di\s+)?)(\d+)(?![\d.,])/iu,
    );
    const explicitSetMatch = commandText.match(
        /(?:^|\s)(?:dat|cap\s+nhat|chinh|dua)(?=\s).*?(?:len|ve|thanh|con|xuong|bang)\s*(\d+)(?![\d.,])\s*[.!?]*$/iu,
    );
    const targetMatch = commandText.match(
        /(?:^|\s)(?:len|ve|thanh|xuong|bang)\s*(\d+)(?![\d.,])\s*[.!?]*$/iu,
    );
    // Tồn gốc là điều kiện của mức đích, chỉ nhận khi đứng sát cụm “thành/lên/xuống N” ở cuối lệnh.
    // Đọc cả token để từ chối số âm và số lẻ, thay vì nhặt nhầm một phần của số.
    const expectedMatch = commandText.match(
        /(?:^|\s)tu\s+(\S+)(?:\s+(?:san pham|sp|don vi|dv|cai|chiec|mon(?: hang)?))?\s+(?:len|ve|thanh|xuong|bang)\s*\S*$/u,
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
        decreaseMatch ??
        increaseToMatch ??
        increaseMatch;
    const quantity = Number(operationMatch?.[1]);
    if (!Number.isSafeInteger(quantity) || quantity < 0) return null;

    // Chuyển động từ khớp thành phép toán; target tuyệt đối luôn thắng động từ “tăng” đứng trước nó.
    const operation =
        explicitSetMatch || targetMatch || increaseToMatch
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
