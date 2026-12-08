// GCash & Maya Receipt Scanner & Reference Number Extractor
// Extracts Reference Numbers and Amounts from payment screenshots using OCR & smart regex,
// with AI Vision fallback (Gemini / OpenAI) when OCR confidence is low.
const { VISION_MODE } = require('../config');
const { isVisionAvailable, analyzeReceiptWithVision } = require('./receiptVision');
const { shouldEscalateProviderToVision } = require('./data');

let Tesseract = null;
try {
  Tesseract = require('tesseract.js');
} catch {
  // tesseract.js not yet installed, fallback regex is used on text captions
}

let createCanvas = null;
let loadImage = null;
try {
  const canvasPkg = require('@napi-rs/canvas');
  createCanvas = canvasPkg.createCanvas;
  loadImage = canvasPkg.loadImage;
} catch {
  // @napi-rs/canvas not available; skip dark-mode preprocessing
}

const NON_REF_WORDS = new Set([
  'TRANSACTION',
  'SUCCESSFUL',
  'COMPLETED',
  'CONFIRMED',
  'REFERENCE',
  'INSTAPAY',
  'PESONET',
  'TRANSFER',
  'EXPRESS',
  'PAYMENT',
  'RECEIVED',
  'RECEIPT',
  'DETAILS',
  'DOWNLOAD',
  'SHARE',
  'UNKNOWN',
  'NOTVISIBLE',
  'NONE',
  'NULL',
  'UNAVAILABLE',
  'PENDING',
  'FAILED',
  'PROCESSING',
  'RECIPIENT',
  'ACCOUNT',
  'NUMBER',
  'AMOUNT',
  'TOTAL',
  'GCASH',
  'MAYA',
  'PAYMAYA',
  'SEABANK',
  'MARIBANK',
  'GOTYME',
  'UNIONBANK',
  'METROBANK',
  'LANDBANK',
  'CHINABANK',
  'SECURITYBANK',
  'EASTWEST',
  'SHOPEEPAY',
  'GRABPAY',
  'PALAWANPAY',
]);

/**
 * Normalizes a reference number for reliable duplicate comparison across formatting differences
 * (e.g. "1047 553 476926" == "1047553476926" == "1047-553-476926").
 * Returns null if invalid, a masked value, a mobile number, an order ID, or plain label words.
 */
function normalizeRefNumber(refNo) {
  if (!refNo || typeof refNo !== 'string') return null;
  const trimmed = refNo.trim();
  if (!trimmed || /[*]|X{4,}/i.test(trimmed)) return null;

  const norm = trimmed.replace(/[\s\-_.:#/+]/g, '').toUpperCase().trim();
  if (norm.length < 6 || norm.length > 40) return null;
  if (NON_REF_WORDS.has(norm)) return null;

  // Reject shop's own order IDs (e.g. REV-1001)
  if (/^REV\d+$/.test(norm)) return null;

  // Reject Philippine mobile numbers (09XXXXXXXXX or 639XXXXXXXXX)
  if (/^(?:09|639)\d{9}$/.test(norm)) return null;

  // Reject month+year/day date strings (e.g. "Dec 2026", "December 07 2026")
  if (/^(?:JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|AUG(?:UST)?|SEP(?:T(?:EMBER)?)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)\d{2,8}$/.test(norm)) {
    return null;
  }

  // Reject all-identical repeating characters (e.g. 00000000)
  if (/^([A-Z0-9])\1+$/.test(norm)) return null;

  // Real bank/e-wallet reference numbers always contain digits (at least 2, or >= 4 for short codes)
  const digitCount = (norm.match(/\d/g) || []).length;
  if (digitCount < 2) return null;
  if (norm.length < 8 && digitCount < 4) return null;

  return norm;
}

const REF_LABEL_PATTERN =
  '(?:(?:instapay|pesonet|bank|order|e-?wallet)\\s*)?(?:ref(?:erence)?|trans(?:action)?|confirmation|trace|approval|sequence|seq|control|transfer)\\.?\\s*(?:no\\.?|num(?:ber)?|id|code|ref\\.?)?';

/**
 * Extracts a GCash, Maya, SeaBank, GoTyme, BDO, BPI, UnionBank, or other bank Reference Number from raw OCR text.
 * @param {string} text
 * @returns {string|null}
 */
function findReferenceNumber(text) {
  if (!text || typeof text !== 'string') return null;

  // Clean OCR noise while preserving numbers and dashes
  const clean = text.replace(/[\r\n]+/g, ' ');

  // 1. Explicit labeled numeric reference across banks/wallets:
  // e.g. "Ref No. 1047 553 476926", "Transaction No. 2026120710029384756123", "Confirmation No. 12345678"
  const labeledNumericRegex = new RegExp(
    `${REF_LABEL_PATTERN}[:.\\s#-]+((?:\\d[\\s-]?){7,27}\\d)\\b`,
    'gi'
  );
  for (const m of clean.matchAll(labeledNumericRegex)) {
    const raw = m[1].trim().replace(/\s+/g, ' ');
    const digits = raw.replace(/[\s-]/g, '');
    if (digits.length >= 8 && digits.length <= 28 && normalizeRefNumber(raw)) {
      return raw;
    }
  }

  // 2. Bank prefix reference: BN-YYYYMMDD-XXXXXXXX (BDO), UB-..., BPI-..., GT-..., SB-..., MBTC-...
  for (const m of clean.matchAll(/\b([A-Z]{2,5}-\d{6,10}-[A-Z0-9]{4,12})\b/gi)) {
    const candidate = m[1].toUpperCase();
    if (normalizeRefNumber(candidate)) return candidate;
  }

  // 3. UUID reference (used by some Maya / GoTyme / InstaPay receipts)
  const uuidMatch = clean.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
  if (uuidMatch) {
    return uuidMatch[1].toUpperCase();
  }

  // 4. Explicit labeled alphanumeric reference (Maya, BDO, BPI, GoTyme, UnionBank, SeaBank, etc.)
  // Supports optional spaces/hyphens inside grouped IDs (e.g. "ABCD 1234 EF56" or "GT2026120712345678")
  const labeledAlphaRegex = new RegExp(
    `${REF_LABEL_PATTERN}[:.\\s#-]+([A-Z0-9][A-Z0-9-]{7,35}|[A-Z0-9]{3,6}(?:[\\s-][A-Z0-9]{3,8}){1,4})\\b`,
    'gi'
  );
  for (const m of clean.matchAll(labeledAlphaRegex)) {
    const raw = m[1].trim().replace(/\s+/g, ' ');
    if (normalizeRefNumber(raw)) {
      return raw;
    }
  }

  // 5. Maya / bank 4-4-4 grouped alphanumeric: "ABCD-1234-EF56"
  for (const m of clean.matchAll(/\b([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})\b/gi)) {
    const candidate = m[1].toUpperCase();
    if (normalizeRefNumber(candidate)) return candidate;
  }

  // 6. Standalone spaced digits (GCash 12-14 digits, or other bank spaced 10-24 digits):
  // 13 digits (4-3-6): "1047 553 476926"
  // 12 digits (4-4-4): "1002 8492 1038"
  // 13 digits (4-3-3-3): "1002 849 210 381"
  for (const m of clean.matchAll(/\b(\d{4}(?:\s+\d{2,7}){2,4})\b/g)) {
    const raw = m[1].trim().replace(/\s+/g, ' ');
    const digits = raw.replace(/\s+/g, '');
    if (digits.length >= 10 && digits.length <= 24 && normalizeRefNumber(raw)) {
      return raw;
    }
  }

  // 7. Continuous 12-24 digits (GCash, SeaBank, GoTyme, BDO, InstaPay)
  for (const m of clean.matchAll(/\b(\d{12,24})\b/g)) {
    const raw = m[1];
    if (!normalizeRefNumber(raw)) continue;
    if (raw.length === 13) {
      return `${raw.slice(0, 4)} ${raw.slice(4, 7)} ${raw.slice(7)}`;
    } else if (raw.length === 12) {
      return `${raw.slice(0, 4)} ${raw.slice(4, 8)} ${raw.slice(8)}`;
    }
    return raw;
  }

  return null;
}

function formatPhpAmount(num) {
  return `₱${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Extracts detailed transaction amount (both formatted string and numeric value) from raw OCR text.
 * Handles ₱, PHP, Php, P prefixes/suffixes, negative history signs, and ignores Fee/Charge lines.
 * @param {string} text
 * @returns {{ formatted: string|null, value: number|null }}
 */
function parseAmountDetails(text) {
  if (!text || typeof text !== 'string') return { formatted: null, value: null };

  const clean = text.replace(/[\r\n]+/g, ' ');

  // 1. Explicit labeled totals: "Total Amount Sent ₱ 114.00", "Total Amount: ₱114.00", "Total Paid: 114.00"
  const totalMatch = clean.match(
    /(?:total\s*amount(?:\s*sent)?(?:\s*paid)?|total(?:\s*paid)?|amount\s*sent|you\s*sent|successfully\s*sent)\s*[:.\-]?\s*(?:-\s*)?(?:php|₱|p\.?)?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/i
  );
  if (totalMatch) {
    const num = parseFloat(totalMatch[1].replace(/,/g, ''));
    if (!isNaN(num) && num > 0 && num < 500000) {
      return { formatted: formatPhpAmount(num), value: num };
    }
  }

  // 2. Generic labeled "Amount 114.00", "Amount: PHP 114.00" (skip "Fee" / "Charge" amounts)
  const amountMatches = [
    ...clean.matchAll(
      /(?:(fee|convenience\s*fee|service\s*charge)\s*)?(?:amount|paid)\s*[:.\-]?\s*(?:-\s*)?(?:php|₱|p\.?)?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/gi
    ),
  ];
  for (const m of amountMatches) {
    if (m[1]) continue; // skip fee labels
    const num = parseFloat(m[2].replace(/,/g, ''));
    if (!isNaN(num) && num > 0 && num < 500000) {
      return { formatted: formatPhpAmount(num), value: num };
    }
  }

  // 3. Currency symbol prefix or suffix ("₱114.00", "-₱114.00", "PHP 114.00", "P114.00", "114.00 PHP")
  // Strip lines mentioning Fee/Charge first so we don't accidentally grab a ₱15 transfer fee
  const nonFeeText = text
    .split(/[\r\n]+/)
    .filter((line) => !/\b(?:fee|charge|balance)\b/i.test(line))
    .join(' ');

  const currencyCandidates = [];
  const prefixMatches = [
    ...nonFeeText.matchAll(/(?:-\s*)?(?:₱|PHP|Php|(?<![A-Za-z])P(?=\s*\d))\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{2}))/g),
  ];
  for (const m of prefixMatches) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    if (!isNaN(n) && n > 0 && n < 500000) currencyCandidates.push(n);
  }
  const suffixMatches = [
    ...nonFeeText.matchAll(/\b([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)\s*(?:PHP|₱)\b/gi),
  ];
  for (const m of suffixMatches) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    if (!isNaN(n) && n > 0 && n < 500000) currencyCandidates.push(n);
  }

  if (currencyCandidates.length > 0) {
    // Pick the largest non-fee currency amount (typically the main transfer amount)
    const best = Math.max(...currencyCandidates);
    return { formatted: formatPhpAmount(best), value: best };
  }

  return { formatted: null, value: null };
}

/**
 * Extracts the transaction amount from raw OCR text (returns formatted string).
 * @param {string} text
 * @returns {string|null}
 */
function findAmount(text) {
  return parseAmountDetails(text).formatted;
}

/**
 * Compares the scanned receipt amount with the expected order price.
 * @param {number|null} scannedAmount
 * @param {number|null} expectedPrice
 * @returns {{ status: 'match'|'underpaid'|'overpaid'|'unknown', diff: number, shortage: number, excess: number, badge: string, message: string }}
 */
function comparePaymentPrice(scannedAmount, expectedPrice) {
  if (scannedAmount == null || isNaN(scannedAmount) || expectedPrice == null || isNaN(expectedPrice)) {
    return {
      status: 'unknown',
      diff: 0,
      shortage: 0,
      excess: 0,
      badge: '🔍 Manual Verification Required',
      message: 'Could not automatically detect amount from receipt (please verify manually)',
    };
  }

  const sVal = Math.round(Number(scannedAmount) * 100) / 100;
  const eVal = Math.round(Number(expectedPrice) * 100) / 100;
  const diff = Math.round((sVal - eVal) * 100) / 100;

  if (Math.abs(diff) < 0.01) {
    return {
      status: 'match',
      diff: 0,
      shortage: 0,
      excess: 0,
      badge: '✅ Exact Match',
      message: `Receipt amount matches order total (₱${eVal.toFixed(2)})`,
    };
  }

  if (diff < 0) {
    const shortage = Math.abs(diff);
    return {
      status: 'underpaid',
      diff,
      shortage,
      excess: 0,
      badge: `⚠️ Underpayment (Short ₱${shortage.toFixed(2)})`,
      message: `Receipt shows ₱${sVal.toFixed(2)}, which is ₱${shortage.toFixed(2)} less than order total (₱${eVal.toFixed(2)})!`,
    };
  }

  const excess = diff;
  return {
    status: 'overpaid',
    diff,
    shortage: 0,
    excess,
    badge: `💝 Overpayment (+₱${excess.toFixed(2)} Tip!)`,
    message: `Receipt shows ₱${sVal.toFixed(2)}, which includes a ₱${excess.toFixed(2)} tip above order total (₱${eVal.toFixed(2)})`,
  };
}

/**
 * Preprocesses dark-mode screenshots (inverts + boosts contrast) so Tesseract OCR reads white-on-dark text reliably.
 * @param {Buffer} buffer
 * @returns {Promise<Buffer>}
 */
async function preprocessForOCR(buffer) {
  if (!createCanvas || !loadImage || !buffer) return buffer;
  try {
    const img = await loadImage(buffer);
    if (!img || !img.width || !img.height) return buffer;

    // Sample average luminance on a small 64x64 thumbnail
    const sw = 64;
    const sh = 64;
    const sampleCanvas = createCanvas(sw, sh);
    const sCtx = sampleCanvas.getContext('2d');
    sCtx.drawImage(img, 0, 0, sw, sh);
    const sData = sCtx.getImageData(0, 0, sw, sh).data;
    let lumSum = 0;
    for (let i = 0; i < sData.length; i += 4) {
      lumSum += 0.299 * sData[i] + 0.587 * sData[i + 1] + 0.114 * sData[i + 2];
    }
    const avgLum = lumSum / (sw * sh);

    // Dark-mode: invert luminance + boost contrast so white-on-dark text becomes crisp black on white.
    // Light-mode small screenshots: upscale cleanly so Tesseract reads small gray reference numbers reliably.
    const isDarkMode = avgLum < 115;
    if (!isDarkMode && img.width >= 800) return buffer;

    const scale = img.width < 800 ? Math.min(2, 950 / img.width) : 1;
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);

    if (isDarkMode) {
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        // Invert luminance + stretch contrast so white text becomes crisp black on white
        let inv = 255 - lum;
        inv = Math.max(0, Math.min(255, (inv - 128) * 1.35 + 128));
        d[i] = inv;
        d[i + 1] = inv;
        d[i + 2] = inv;
      }
      ctx.putImageData(imgData, 0, 0);
    }
    return canvas.toBuffer('image/png');
  } catch {
    return buffer;
  }
}

/**
 * Scans an image buffer using Tesseract OCR if available.
 * @param {Buffer} buffer
 * @returns {Promise<string|null>}
 */
async function scanReceiptImage(buffer) {
  if (!Tesseract || !buffer) return null;
  try {
    const processed = await preprocessForOCR(buffer);
    const {
      data: { text },
    } = await Tesseract.recognize(processed, 'eng', {
      errorHandler: () => {},
    });
    return text || null;
  } catch (err) {
    console.warn('Receipt OCR processing notice:', err.message || err);
    return null;
  }
}

const PAYMENT_KEYWORDS = [
  'gcash',
  'express send',
  'send money',
  'sent to',
  'transfer to',
  'fund transfer',
  'transfer successful',
  'successfully sent',
  'payment details',
  'transaction details',
  'transaction no',
  'transaction id',
  'confirmation no',
  'trace no',
  'reference no',
  'ref no',
  'ref. no',
  'reference id',
  'maya',
  'paymaya',
  'money sent',
  'instapay',
  'pesonet',
  'bdo',
  'bpi',
  'unionbank',
  'seabank',
  'maribank',
  'gotyme',
  'metrobank',
  'landbank',
  'land bank',
  'rcbc',
  'diskartech',
  'security bank',
  'chinabank',
  'china bank',
  'eastwest',
  'cimb',
  'tonik',
  'coins.ph',
  'shopeepay',
  'grabpay',
  'palawanpay',
  'payment received',
  'amount paid',
  'total amount',
  'payment successful',
];

const FAILED_KEYWORDS = [
  'unable to send money',
  'unable to send',
  'transaction failed',
  'transfer failed',
  'payment failed',
  'unsuccessful',
  'declined',
  'cancelled',
  'failed to send',
  'try again later',
  'experiencing issues',
];

/**
 * Checks if the screenshot is an error or failed/declined transaction.
 * @param {string} text
 * @returns {boolean}
 */
function checkIsFailedTransaction(text) {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase();
  return FAILED_KEYWORDS.some((kw) => lower.includes(kw));
}

/**
 * Identifies the payment provider/bank from text.
 * @param {string} text
 * @returns {string}
 */
function detectProvider(text) {
  if (!text) return 'E-Wallet / Bank';
  const lower = text.toLowerCase();
  if (lower.includes('bdo')) return 'BDO Pay / Online';
  if (/\bbpi\b|vybe/.test(lower)) return 'BPI';
  if (lower.includes('unionbank')) return 'UnionBank';
  if (lower.includes('seabank') || lower.includes('maribank')) return 'SeaBank / MariBank';
  if (lower.includes('gotyme')) return 'GoTyme Bank';
  if (lower.includes('metrobank')) return 'Metrobank';
  if (lower.includes('landbank') || lower.includes('land bank')) return 'LandBank';
  if (lower.includes('rcbc') || lower.includes('diskartech')) return 'RCBC';
  if (lower.includes('security bank')) return 'Security Bank';
  if (lower.includes('chinabank') || lower.includes('china bank')) return 'ChinaBank';
  if (/\bpnb\b|philippine national bank/.test(lower)) return 'PNB';
  if (lower.includes('eastwest')) return 'EastWest Bank';
  if (/\bcimb\b/.test(lower)) return 'CIMB Bank';
  if (/\btonik\b/.test(lower)) return 'Tonik';
  if (lower.includes('coins.ph')) return 'Coins.ph';
  if (lower.includes('shopeepay')) return 'ShopeePay';
  if (lower.includes('grabpay')) return 'GrabPay';
  if (lower.includes('palawanpay')) return 'PalawanPay';
  if (lower.includes('maya') || lower.includes('paymaya')) return 'Maya';
  if (lower.includes('gcash')) return 'GCash';
  if (lower.includes('pesonet')) return 'PESONet';
  if (lower.includes('instapay')) return 'InstaPay';
  return 'E-Wallet / Bank';
}

/**
 * Validates if the scanned image is actually a payment receipt and not a random screenshot.
 * @param {string} rawText
 * @param {string|null} refNo
 * @param {string|null} amount
 * @param {string} [attachmentName]
 * @param {string} [messageContent]
 * @returns {boolean}
 */
function checkIsReceipt(rawText, refNo, amount, attachmentName = '', messageContent = '') {
  // 1. If an authentic reference number was extracted, it is 100% a receipt
  if (refNo) return true;

  const combined = `${rawText || ''} ${messageContent || ''} ${attachmentName || ''}`.toLowerCase();

  // 2. Check for payment provider or transaction keywords
  const hasKeyword = PAYMENT_KEYWORDS.some((kw) => combined.includes(kw));
  if (hasKeyword && (amount || /\b(paid|sent|transfer|ref|php|₱|unable to send)\b/i.test(combined))) {
    return true;
  }

  // 3. Check if customer's message explicitly says it is a payment receipt
  if (/\b(receipt|bayad|paid|eto receipt|ito receipt|proof|screenshot ng bayad|payment|nagbayad|nasend)\b/i.test(messageContent || '')) {
    return true;
  }

  // 4. Check if the file name itself indicates a receipt
  if (/^(receipt|gcash|maya|pay|payment|transfer)[_-]?/i.test(attachmentName || '')) {
    return true;
  }

  return false;
}

/**
 * Main extractor: parses reference number and amount from image buffer and fallback text.
 * Runs Tesseract OCR first, then falls back to AI Vision if OCR confidence is low (or VISION_MODE=always).
 * @param {Buffer} [imageBuffer]
 * @param {string} [fallbackText]
 * @param {string} [attachmentName]
 * @param {string} [mimeType]
 * @returns {Promise<{
 *   refNo: string|null,
 *   amount: string|null,
 *   amountValue: number|null,
 *   rawText: string,
 *   ocrAvailable: boolean,
 *   isReceipt: boolean,
 *   isFailed: boolean,
 *   provider: string,
 *   recipientName: string|null,
 *   dateTime: string|null,
 *   visualTamperFlags: string[],
 *   parsedBy: string
 * }>}
 */
async function extractReceiptDetails(imageBuffer, fallbackText = '', attachmentName = '', mimeType = 'image/png') {
  let rawText = fallbackText || '';
  const ocrAvailable = Boolean(Tesseract);

  if (imageBuffer && ocrAvailable) {
    const ocrText = await scanReceiptImage(imageBuffer);
    if (ocrText) {
      rawText = `${rawText}\n${ocrText}`.trim();
    }
  }

  let refNo = findReferenceNumber(rawText);
  const amountDetails = parseAmountDetails(rawText);
  let amount = amountDetails.formatted;
  let amountValue = amountDetails.value;
  let isReceipt = checkIsReceipt(rawText, refNo, amount, attachmentName, fallbackText);
  let isFailed = checkIsFailedTransaction(rawText);
  let provider = detectProvider(rawText);
  let recipientName = null;
  let dateTime = null;
  let visualTamperFlags = [];
  let parsedBy = ocrAvailable ? 'OCR' : 'Regex';

  // Smart Vision fallback: run when OCR missed key fields, text is sparse/unreadable,
  // provider has a history of OCR corrections, or VISION_MODE=always
  const lowConfidence = !amountValue || !refNo || !isReceipt || rawText.trim().length < 35;
  const adaptiveEscalate = shouldEscalateProviderToVision(provider);
  if (imageBuffer && isVisionAvailable() && (VISION_MODE === 'always' || lowConfidence || adaptiveEscalate)) {
    const vision = await analyzeReceiptWithVision(imageBuffer, mimeType);
    if (vision) {
      parsedBy = ocrAvailable ? 'OCR + AI Vision' : 'AI Vision';
      if (vision.isReceipt) isReceipt = true;
      if (vision.isFailed) isFailed = true;
      if (!refNo && vision.refNo && normalizeRefNumber(vision.refNo)) refNo = vision.refNo;
      if (!amountValue && vision.amountValue) {
        amountValue = vision.amountValue;
        amount = vision.amountFormatted;
      }
      if (provider === 'E-Wallet / Bank' && vision.provider) {
        provider = vision.provider;
      }
      if (vision.recipientName) recipientName = vision.recipientName;
      if (vision.dateTime) dateTime = vision.dateTime;
      if (vision.visualTamperFlags && vision.visualTamperFlags.length > 0) {
        visualTamperFlags = vision.visualTamperFlags;
      }
    }
  }

  return {
    refNo,
    amount,
    amountValue,
    rawText,
    ocrAvailable,
    isReceipt,
    isFailed,
    provider,
    recipientName,
    dateTime,
    visualTamperFlags,
    parsedBy,
  };
}

module.exports = {
  extractReceiptDetails,
  findReferenceNumber,
  normalizeRefNumber,
  findAmount,
  parseAmountDetails,
  comparePaymentPrice,
  checkIsReceipt,
  checkIsFailedTransaction,
  detectProvider,
};
