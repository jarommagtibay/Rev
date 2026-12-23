// GCash & Maya Receipt Scanner & Reference Number Extractor
// Extracts Reference Numbers and Amounts from payment screenshots using OCR & smart regex,
// with AI Vision (Gemini / OpenAI) prioritized on low-RAM hosts to avoid 150MB+ WASM spikes.
const fs = require('fs');
const os = require('os');
const { VISION_MODE, PAYEES } = require('../config');
const { isVisionAvailable, analyzeReceiptWithVision } = require('./receiptVision');
const { shouldEscalateProviderToVision } = require('./data');

// Detect low-RAM containers (e.g. 256MB-512MB Pterodactyl/Bot-Hosting.net pods)
function detectLowRamMode() {
  const envFlag = String(process.env.LOW_RAM_MODE || '').trim().toLowerCase();
  if (envFlag === 'true' || envFlag === '1') return true;
  if (envFlag === 'false' || envFlag === '0') return false;
  const THRESHOLD = 512 * 1024 * 1024;
  for (const p of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try {
      const raw = fs.readFileSync(p, 'utf8').trim();
      if (raw && raw !== 'max') {
        const bytes = Number(raw);
        if (Number.isFinite(bytes) && bytes > 0 && bytes <= THRESHOLD) return true;
      }
    } catch {
      // not on Linux cgroup or unreadable
    }
  }
  try {
    if (os.totalmem() <= THRESHOLD) return true;
  } catch {}
  return false;
}

const IS_LOW_RAM = detectLowRamMode();

// Lazy loaders keep boot RAM low (~40-60MB saved) until an image is actually processed
let _tesseractLoaded = false;
let _Tesseract = null;
function getTesseract() {
  if (!_tesseractLoaded) {
    _tesseractLoaded = true;
    try {
      _Tesseract = require('tesseract.js');
    } catch {
      _Tesseract = null;
    }
  }
  return _Tesseract;
}

let _canvasLoaded = false;
let _canvasPkg = null;
function getCanvasPkg() {
  if (!_canvasLoaded) {
    _canvasLoaded = true;
    try {
      _canvasPkg = require('@napi-rs/canvas');
    } catch {
      _canvasPkg = null;
    }
  }
  return _canvasPkg;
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
  const canvasPkg = getCanvasPkg();
  if (!canvasPkg || !canvasPkg.createCanvas || !canvasPkg.loadImage || !buffer) return buffer;
  const { createCanvas, loadImage } = canvasPkg;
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
    // Huge phone screenshots: downscale aggressively on low-RAM containers to prevent OOM kills.
    const isDarkMode = avgLum < 115;
    const MAX_OCR_W = IS_LOW_RAM ? 860 : 1100;
    const MAX_OCR_H = IS_LOW_RAM ? 1400 : 1800;
    const needsDownscale = img.width > MAX_OCR_W || img.height > MAX_OCR_H;
    if (!isDarkMode && !needsDownscale && img.width >= 800) return buffer;

    let scale = 1;
    if (needsDownscale) {
      scale = Math.min(MAX_OCR_W / img.width, MAX_OCR_H / img.height);
    } else if (img.width < 800) {
      scale = Math.min(IS_LOW_RAM ? 1.5 : 2, (IS_LOW_RAM ? 820 : 950) / img.width);
    }
    const w = Math.max(64, Math.round(img.width * scale));
    const h = Math.max(64, Math.round(img.height * scale));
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

// Tesseract OCR worker manager:
// On low-RAM containers (<= 512MB), terminates the WASM worker immediately after each scan so it
// never parks ~150MB in RAM. On larger hosts, reuses the worker with a 3-minute idle timeout.
const OCR_WORKER_IDLE_MS = IS_LOW_RAM ? 0 : 3 * 60 * 1000;
let ocrWorker = null;
let ocrWorkerPromise = null;
let ocrIdleTimer = null;
let ocrQueue = Promise.resolve();

function scheduleOcrIdleCleanup() {
  if (ocrIdleTimer) clearTimeout(ocrIdleTimer);
  if (OCR_WORKER_IDLE_MS <= 0) {
    resetOcrWorker().catch(() => {});
    return;
  }
  ocrIdleTimer = setTimeout(async () => {
    ocrIdleTimer = null;
    await resetOcrWorker();
  }, OCR_WORKER_IDLE_MS);
  if (typeof ocrIdleTimer.unref === 'function') ocrIdleTimer.unref();
}

async function getOcrWorker() {
  const Tesseract = getTesseract();
  if (!Tesseract) return null;
  if (ocrWorker) return ocrWorker;
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = (async () => {
      const worker = await Tesseract.createWorker('eng', 1, {
        errorHandler: () => {},
      });
      ocrWorker = worker;
      return worker;
    })().catch((err) => {
      ocrWorkerPromise = null;
      ocrWorker = null;
      throw err;
    });
  }
  return ocrWorkerPromise;
}

async function resetOcrWorker() {
  if (ocrIdleTimer) {
    clearTimeout(ocrIdleTimer);
    ocrIdleTimer = null;
  }
  const worker = ocrWorker;
  ocrWorker = null;
  ocrWorkerPromise = null;
  if (worker) {
    try {
      await worker.terminate();
    } catch {
      // ignore
    }
  }
}

/**
 * Scans an image buffer using Tesseract OCR if available.
 * @param {Buffer} buffer
 * @returns {Promise<string|null>}
 */
async function scanReceiptImage(buffer) {
  const Tesseract = getTesseract();
  if (!Tesseract || !buffer) return null;
  try {
    const processed = await preprocessForOCR(buffer);

    if (typeof Tesseract.createWorker !== 'function') {
      const {
        data: { text },
      } = await Tesseract.recognize(processed, 'eng', {
        errorHandler: () => {},
      });
      return text || null;
    }

    // Serialize recognize calls through the single shared worker
    const run = ocrQueue.then(async () => {
      if (ocrIdleTimer) {
        clearTimeout(ocrIdleTimer);
        ocrIdleTimer = null;
      }
      try {
        const worker = await getOcrWorker();
        if (!worker) return null;
        const {
          data: { text },
        } = await worker.recognize(processed);
        if (IS_LOW_RAM) {
          await resetOcrWorker();
        } else {
          scheduleOcrIdleCleanup();
        }
        return text || null;
      } catch (err) {
        await resetOcrWorker();
        throw err;
      }
    });
    ocrQueue = run.catch(() => {});
    return await run;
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
  const visionAvailable = isVisionAvailable();
  const preferVisionFirst = Boolean(imageBuffer && visionAvailable && (VISION_MODE === 'always' || IS_LOW_RAM));

  // Vision-first path (0MB local WASM RAM): avoids OOM kills on 256MB-512MB hosts when AI Vision is configured
  if (preferVisionFirst) {
    const vision = await analyzeReceiptWithVision(imageBuffer, mimeType);
    if (vision) {
      let refNo = (vision.refNo && normalizeRefNumber(vision.refNo)) ? vision.refNo : findReferenceNumber(rawText);
      const fallbackAmt = parseAmountDetails(rawText);
      const amountValue = vision.amountValue || fallbackAmt.value || null;
      const amount = vision.amountFormatted || fallbackAmt.formatted || null;
      const isReceipt = Boolean(vision.isReceipt) || checkIsReceipt(rawText, refNo, amount, attachmentName, fallbackText);
      const isFailed = Boolean(vision.isFailed) || checkIsFailedTransaction(rawText);
      const provider = vision.provider || detectProvider(rawText);
      return {
        refNo,
        amount,
        amountValue,
        rawText,
        ocrAvailable: true,
        isReceipt,
        isFailed,
        provider,
        recipientName: vision.recipientName || null,
        dateTime: vision.dateTime || null,
        visualTamperFlags: Array.isArray(vision.visualTamperFlags) ? vision.visualTamperFlags : [],
        parsedBy: 'AI Vision',
      };
    }
  }

  const ocrAvailable = Boolean(getTesseract());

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
  if (!preferVisionFirst && imageBuffer && visionAvailable && (VISION_MODE === 'always' || lowConfidence || adaptiveEscalate)) {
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

// ---------- Payee Recipient Verification ----------
const RECIPIENT_NOISE_WORDS = new Set([
  'GCASH',
  'MAYA',
  'PAYMAYA',
  'SEABANK',
  'MARIBANK',
  'GOTYME',
  'BDO',
  'BPI',
  'UNIONBANK',
  'METROBANK',
  'LANDBANK',
  'INSTAPAY',
  'PESONET',
  'EXPRESS',
  'SEND',
  'MONEY',
  'TRANSFER',
  'RECIPIENT',
  'RECEIVER',
  'ACCOUNT',
  'NAME',
  'NUMBER',
  'UNKNOWN',
  'NONE',
  'N/A',
]);

function extractPhoneAndAccountVariants(text) {
  if (!text) return { fullNumbers: [], last4s: [] };
  const fullNumbers = new Set();
  const last4s = new Set();

  // Match contiguous or space/dash-separated digit sequences (e.g. "0917 123 4567", "+63 917-123-4567")
  const matches = String(text).matchAll(/\+?\d[\d\s\-()]{6,20}\d/g);
  for (const m of matches) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 18) continue;
    fullNumbers.add(digits);
    if (/^09\d{9}$/.test(digits)) {
      fullNumbers.add('63' + digits.slice(1));
    } else if (/^639\d{9}$/.test(digits)) {
      fullNumbers.add('0' + digits.slice(2));
    }
    last4s.add(digits.slice(-4));
  }

  return { fullNumbers: [...fullNumbers], last4s: [...last4s] };
}

function buildPayeeProfile(payee) {
  const { fullNumbers, last4s } = extractPhoneAndAccountVariants(payee.details || '');
  const names = new Set();
  if (payee.name) names.add(String(payee.name).trim());
  for (const n of payee.accountNames || []) {
    if (n && String(n).trim()) names.add(String(n).trim());
  }
  // If details contains a text label/name alongside the number (e.g. "09171234567 - Juan Dela Cruz"), include it
  const detailsTextOnly = String(payee.details || '')
    .replace(/\+?\d[\d\s\-()]{5,}\d/g, ' ')
    .replace(/[^A-Za-z\s.'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (detailsTextOnly.length >= 3) {
    names.add(detailsTextOnly);
  }

  return {
    key: payee.key,
    name: payee.name,
    fullNumbers,
    last4s,
    names: [...names],
    hasVerificationData: fullNumbers.length > 0 || (payee.accountNames && payee.accountNames.length > 0) || detailsTextOnly.length >= 3,
  };
}

function tokenizeName(str, allowMask = false) {
  const pattern = allowMask ? /[^A-Z*•\s]/g : /[^A-Z\s]/g;
  return String(str || '')
    .toUpperCase()
    .replace(/[*•]+/g, (m) => (allowMask ? '*' : ' '))
    .replace(pattern, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((t) => t && !RECIPIENT_NOISE_WORDS.has(t.replace(/\*/g, '')));
}

function matchMaskedToken(rTok, cTok) {
  if (!rTok || !cTok) return null;
  if (!rTok.includes('*')) {
    if (rTok === cTok) return { kind: 'exact', visible: rTok.length };
    if (rTok.length === 1 && cTok.startsWith(rTok)) return { kind: 'initial', visible: 1 };
    if (rTok.length >= 3 && cTok.startsWith(rTok)) return { kind: 'partial', visible: rTok.length };
    return null;
  }

  const parts = rTok.split('*');
  const prefix = parts[0] || '';
  const suffix = parts.length > 1 ? parts[parts.length - 1] : '';
  const visible = prefix.length + suffix.length;
  if (visible < 1) return null;
  if (cTok.length < visible + 1) return null;
  if (prefix && !cTok.startsWith(prefix)) return null;
  if (suffix && !cTok.endsWith(suffix)) return null;
  return { kind: 'masked', visible };
}

function matchesPayeeName(receiptName, candidateName) {
  const rRaw = String(receiptName || '').toUpperCase().replace(/[^A-Z]/g, '');
  const cRaw = String(candidateName || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!receiptName || !cRaw) return false;
  if (!/[*•]/.test(receiptName) && rRaw.length >= 3 && (rRaw === cRaw || rRaw.includes(cRaw) || cRaw.includes(rRaw))) {
    return true;
  }

  const rTokens = tokenizeName(receiptName, true);
  const cTokens = tokenizeName(candidateName, false);
  if (rTokens.length === 0 || cTokens.length === 0) return false;

  const used = new Set();
  let totalVisible = 0;
  let strongMatches = 0;

  for (const rt of rTokens) {
    let matchedIdx = -1;
    let best = null;
    for (let i = 0; i < cTokens.length; i++) {
      if (used.has(i)) continue;
      const m = matchMaskedToken(rt, cTokens[i]);
      if (m) {
        matchedIdx = i;
        best = m;
        break;
      }
    }
    if (matchedIdx === -1) return false;
    used.add(matchedIdx);
    totalVisible += best.visible;
    if (best.kind !== 'initial') strongMatches++;
  }

  return strongMatches >= 1 && totalVisible >= 2;
}

const NON_RECIPIENT_LINE_RE =
  /\b(?:amount|total|sent|ref(?:erence)?|trans(?:action)?|fee|charge|balance|carbon|footprint|gco2e|download|share|receipt|successful|completed|instapay|pesonet|php)\b|[₱£$€]|\d+\.\d{2}/i;

function isValidOcrRecipientCandidate(str) {
  if (!str) return false;
  const clean = String(str).trim();
  if (clean.length < 2 || clean.length > 60) return false;
  if (RECIPIENT_NOISE_WORDS.has(clean.toUpperCase())) return false;
  if (NON_RECIPIENT_LINE_RE.test(clean)) return false;
  return /[A-Za-z0-9]/.test(clean);
}

function detectOcrRecipientLine(rawText) {
  if (!rawText) return null;
  const lines = String(rawText).split(/[\r\n]+/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const inlineMatch = line.match(
      /^(?:(?:sent\s+to|send\s+money\s+to|transfer(?:red)?\s+to|recipient(?:\s+name)?|receiver(?:\s+name)?|account\s+name|paid\s+to)\s*[:\-]?|to\s*[:\-])\s*(.{2,60})$/i
    );
    if (inlineMatch) {
      const candidate = inlineMatch[1].trim();
      if (isValidOcrRecipientCandidate(candidate)) {
        return candidate;
      }
    }
    if (/^(?:sent\s+to|send\s+money\s+to|transfer(?:red)?\s+to|recipient|receiver|to)\s*[:\-]?$/i.test(line) && lines[i + 1]) {
      const next = lines[i + 1].trim();
      if (isValidOcrRecipientCandidate(next)) {
        return next;
      }
    }
  }
  return null;
}

function matchPayeeAgainstReceipt(profile, recipientCandidate, fullText, compactDigitsText) {
  for (const num of profile.fullNumbers) {
    if (compactDigitsText.includes(num)) {
      return `Account ${num.length >= 8 ? '••••' + num.slice(-4) : num}`;
    }
  }

  for (const l4 of profile.last4s) {
    const maskedRegex = new RegExp(`(?:[*•xX°]{2,}|\\.{2,}|ending\\s*in)\\s*[-]?\\s*${l4}\\b`, 'i');
    const phMaskedRegex = new RegExp(`(?:\\+?63\\s*9|0?9)[*•.°o0xX\\s-]{2,14}${l4}\\b`, 'i');
    if (maskedRegex.test(fullText) || phMaskedRegex.test(fullText)) {
      return `Account ••••${l4}`;
    }
    if (recipientCandidate && new RegExp(`\\b${l4}\\b`).test(recipientCandidate)) {
      return `Account ••••${l4}`;
    }
  }

  if (recipientCandidate) {
    for (const candidateName of profile.names) {
      if (matchesPayeeName(recipientCandidate, candidateName)) {
        return `Name (${candidateName})`;
      }
    }
  }

  return null;
}

/**
 * Cross-checks the scanned receipt's recipient / rawText against the expected payee (entry.payeeKey)
 * and all configured shop PAYEES in config.js.
 * @param {object} scanResult
 * @param {object|null} entry
 * @returns {{
 *   status: 'match'|'wrong_payee'|'mismatch'|'unverified',
 *   expectedPayeeKey: string|null,
 *   expectedPayeeName: string|null,
 *   matchedPayeeKey: string|null,
 *   matchedPayeeName: string|null,
 *   detectedRecipient: string|null,
 *   matchDetail: string|null,
 *   badge: string
 * }}
 */
function verifyReceiptRecipient(scanResult, entry = null) {
  const expectedKey = entry?.payeeKey || null;
  const profiles = (PAYEES || []).map(buildPayeeProfile);
  const expectedProfile = expectedKey ? profiles.find((p) => p.key === expectedKey) || null : null;
  const expectedName = expectedProfile ? expectedProfile.name : entry?.payeeName || null;

  const visionRecipient = scanResult && scanResult.recipientName ? scanResult.recipientName : null;
  const ocrRecipient = !visionRecipient ? detectOcrRecipientLine(scanResult && scanResult.rawText) : null;
  const detectedRecipient = visionRecipient || ocrRecipient || null;
  const recipientSource = visionRecipient ? 'vision' : ocrRecipient ? 'ocr' : null;
  const fullText = `${detectedRecipient || ''}\n${(scanResult && scanResult.rawText) || ''}`;
  const compactDigitsText = fullText.replace(/[\s\-()]/g, '');

  // 1. Check expected payee first if staff already sent a QR
  if (expectedProfile) {
    const detail = matchPayeeAgainstReceipt(expectedProfile, detectedRecipient, fullText, compactDigitsText);
    if (detail) {
      return {
        status: 'match',
        recipientSource,
        expectedPayeeKey: expectedProfile.key,
        expectedPayeeName: expectedProfile.name,
        matchedPayeeKey: expectedProfile.key,
        matchedPayeeName: expectedProfile.name,
        detectedRecipient,
        matchDetail: detail,
        badge: `✅ **Matches ${expectedProfile.name}** (${detail})`,
      };
    }
  }

  // 2. Check all configured shop payees
  for (const prof of profiles) {
    if (expectedProfile && prof.key === expectedProfile.key) continue;
    const detail = matchPayeeAgainstReceipt(prof, detectedRecipient, fullText, compactDigitsText);
    if (detail) {
      if (expectedProfile) {
        return {
          status: 'wrong_payee',
          recipientSource,
          expectedPayeeKey: expectedProfile.key,
          expectedPayeeName: expectedProfile.name,
          matchedPayeeKey: prof.key,
          matchedPayeeName: prof.name,
          detectedRecipient,
          matchDetail: detail,
          badge: `🔄 **Paid to ${prof.name}** instead of **${expectedProfile.name}** (${detail})`,
        };
      }
      return {
        status: 'match',
        recipientSource,
        expectedPayeeKey: null,
        expectedPayeeName: null,
        matchedPayeeKey: prof.key,
        matchedPayeeName: prof.name,
        detectedRecipient,
        matchDetail: detail,
        badge: `✅ **Matches Shop Payee: ${prof.name}** (${detail})`,
      };
    }
  }

  // 3. No shop payee matched — decide between hard mismatch vs unverified
  const anyPayeeConfigured = expectedProfile
    ? expectedProfile.hasVerificationData
    : profiles.some((p) => p.hasVerificationData);

  if (detectedRecipient && anyPayeeConfigured) {
    return {
      status: 'mismatch',
      recipientSource,
      expectedPayeeKey: expectedKey,
      expectedPayeeName: expectedName,
      matchedPayeeKey: null,
      matchedPayeeName: null,
      detectedRecipient,
      matchDetail: null,
      badge: expectedName
        ? `🚨 **Recipient Mismatch** — Shows \`${detectedRecipient}\`, expected **${expectedName}**`
        : `🚨 **Unknown Recipient** — Shows \`${detectedRecipient}\` (matches no shop payee)`,
    };
  }

  if (detectedRecipient && !anyPayeeConfigured) {
    return {
      status: 'unverified',
      recipientSource,
      expectedPayeeKey: expectedKey,
      expectedPayeeName: expectedName,
      matchedPayeeKey: null,
      matchedPayeeName: null,
      detectedRecipient,
      matchDetail: null,
      badge: `🔍 Recipient \`${detectedRecipient}\` *(set PAYMENT_<KEY> / _NAMES in .env to auto-verify)*`,
    };
  }

  return {
    status: 'unverified',
    recipientSource: null,
    expectedPayeeKey: expectedKey,
    expectedPayeeName: expectedName,
    matchedPayeeKey: null,
    matchedPayeeName: null,
    detectedRecipient: null,
    matchDetail: null,
    badge: expectedName
      ? `🔍 Recipient not visible in receipt *(expected **${expectedName}** — verify manually)*`
      : '🔍 Recipient not visible in receipt *(verify manually)*',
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
  verifyReceiptRecipient,
};
