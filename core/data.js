// Saved data (stock, rate, queue, shop status) stored in data.json
const fs = require('fs');
const path = require('path');
const { CURRENCY, ASK_CHANNEL_ID, HYPE_CHANNEL_ID, BIG_ORDER_MIN_PHP, BIG_ORDER_MIN_ROBUX } = require('../config');

const DATA_FILE = path.join(__dirname, '..', 'data.json');
const TEMP_FILE = DATA_FILE + '.tmp';
const GIFTCARD_IMG_DIR = path.join(__dirname, '..', 'giftcard-images');

function loadData() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      stock: d.stock || 0,
      shopStockEnabled: d.shopStockEnabled !== false,
      subSellerStock: typeof d.subSellerStock === 'number' && !isNaN(d.subSellerStock) ? d.subSellerStock : 0,
      rate: d.rate || 0,
      queue: Array.isArray(d.queue) ? d.queue : [],
      shopOpen: d.shopOpen !== false, // open by default
      statusMessageId: d.statusMessageId || null,
      stockMessageId: d.stockMessageId || null,
      stockPostedAt: d.stockPostedAt || 0,
      totalOrders: typeof d.totalOrders === 'number' ? d.totalOrders : 0,
      totalVouches: typeof d.totalVouches === 'number' ? d.totalVouches : 0,
      totalRobuxDelivered: typeof d.totalRobuxDelivered === 'number' ? d.totalRobuxDelivered : (parseInt(d.totalRobuxDelivered, 10) || 0),
      blacklist: Array.isArray(d.blacklist) ? d.blacklist : [],
      staffStats: d.staffStats && typeof d.staffStats === 'object' ? d.staffStats : {},
      ordersLog: Array.isArray(d.ordersLog) ? d.ordersLog : [],
      promos: Array.isArray(d.promos) ? d.promos : [],
      completionTimes: Array.isArray(d.completionTimes) ? d.completionTimes : [],
      receiptHashes: Array.isArray(d.receiptHashes) ? d.receiptHashes : [],
      staffDuty: d.staffDuty && typeof d.staffDuty === 'object' ? d.staffDuty : {},
      orderCounter: typeof d.orderCounter === 'number' ? d.orderCounter : 1000,
      flashDrop: d.flashDrop && typeof d.flashDrop === 'object' ? d.flashDrop : null,
      staffAfk: d.staffAfk && typeof d.staffAfk === 'object' ? d.staffAfk : {},
      unvouchedBuyers: d.unvouchedBuyers && typeof d.unvouchedBuyers === 'object' ? d.unvouchedBuyers : {},
      ratings: Array.isArray(d.ratings) ? d.ratings : [],
      expressFee: typeof d.expressFee === 'number' ? d.expressFee : null,
      lowStockThreshold: typeof d.lowStockThreshold === 'number' ? d.lowStockThreshold : null,
      reservedStockOverride:
        typeof d.reservedStockOverride === 'number' && !isNaN(d.reservedStockOverride)
          ? d.reservedStockOverride
          : null,
      transcriptIndex: Array.isArray(d.transcriptIndex) ? d.transcriptIndex : [],
      aiLearning: d.aiLearning && typeof d.aiLearning === 'object' ? d.aiLearning : { providers: {} },
      giftCards: Array.isArray(d.giftCards) ? d.giftCards : [],
      giftCardCodes: d.giftCardCodes && typeof d.giftCardCodes === 'object' ? d.giftCardCodes : {},
      giftCardChannelId: d.giftCardChannelId || null,
      giftCardMessageId: d.giftCardMessageId || null,
      savedAccounts: d.savedAccounts && typeof d.savedAccounts === 'object' ? d.savedAccounts : {},
      subSellerOrders: d.subSellerOrders && typeof d.subSellerOrders === 'object' ? d.subSellerOrders : {},
      subSellerBalances: d.subSellerBalances && typeof d.subSellerBalances === 'object' ? d.subSellerBalances : {},
      subSellerStatus: d.subSellerStatus && typeof d.subSellerStatus === 'object' ? d.subSellerStatus : {},
      subSellerRates: d.subSellerRates && typeof d.subSellerRates === 'object' ? d.subSellerRates : {},
      subSellerDefaultRate:
        typeof d.subSellerDefaultRate === 'number' && !isNaN(d.subSellerDefaultRate) && d.subSellerDefaultRate > 0
          ? d.subSellerDefaultRate
          : null,
      subSellerPayouts: Array.isArray(d.subSellerPayouts) ? d.subSellerPayouts : [],
      subSellerSettlements: Array.isArray(d.subSellerSettlements) ? d.subSellerSettlements : [],
      subSellerRosterMessageId: d.subSellerRosterMessageId || null,
      subSellerPoolStock:
        typeof d.subSellerPoolStock === 'number' && !isNaN(d.subSellerPoolStock)
          ? Math.max(0, d.subSellerPoolStock)
          : typeof d.subSellerStock === 'number' &&
            !isNaN(d.subSellerStock) &&
            Object.keys(d.subSellerBalances || {}).length === 0
          ? Math.max(0, d.subSellerStock)
          : 0,
      concierge: d.concierge && typeof d.concierge === 'object' ? d.concierge : {},
      buyerTitles: d.buyerTitles && typeof d.buyerTitles === 'object' ? d.buyerTitles : {},
      statsChannels: d.statsChannels && typeof d.statsChannels === 'object' ? d.statsChannels : null,
    };
  } catch (err) {
    // If data.json exists but is broken, keep a copy so it is not overwritten and lost
    if (err.code !== 'ENOENT') {
      console.error('data.json could not be read, starting empty. A copy was saved as data.json.broken:', err);
      try {
        fs.copyFileSync(DATA_FILE, DATA_FILE + '.broken');
      } catch {
        // nothing to copy, ignore
      }
    }
    return {
      stock: 0,
      shopStockEnabled: true,
      subSellerStock: 0,
      rate: 0,
      queue: [],
      shopOpen: true,
      statusMessageId: null,
      stockMessageId: null,
      stockPostedAt: 0,
      totalOrders: 0,
      totalVouches: 0,
      totalRobuxDelivered: 0,
      blacklist: [],
      staffStats: {},
      ordersLog: [],
      promos: [],
      completionTimes: [],
      receiptHashes: [],
      staffDuty: {},
      orderCounter: 1000,
      flashDrop: null,
      staffAfk: {},
      unvouchedBuyers: {},
      ratings: [],
      expressFee: null,
      lowStockThreshold: null,
      reservedStockOverride: null,
      transcriptIndex: [],
      aiLearning: { providers: {} },
      giftCards: [],
      giftCardCodes: {},
      giftCardChannelId: null,
      giftCardMessageId: null,
      savedAccounts: {},
      subSellerOrders: {},
      subSellerBalances: {},
      subSellerStatus: {},
      subSellerRates: {},
      subSellerDefaultRate: null,
      subSellerPayouts: [],
      subSellerSettlements: [],
      subSellerRosterMessageId: null,
      subSellerPoolStock: 0,
      concierge: {},
      buyerTitles: {},
      statsChannels: null,
    };
  }
}

const data = loadData();

// Debounced async atomic save: coalesces rapid bursts of saveData() into one non-blocking write
// to a temp file + atomic rename, preventing event-loop stalls as data.json grows.
// Pending writes are flushed synchronously on process shutdown so no data is ever lost.
const SAVE_DEBOUNCE_MS = 250;
let saveTimer = null;
let saveInFlight = false;
let saveDirty = false;

async function flushDataAsync() {
  if (saveInFlight) return;
  saveInFlight = true;
  try {
    while (saveDirty) {
      saveDirty = false;
      const payload = JSON.stringify(data);
      await fs.promises.writeFile(TEMP_FILE, payload);
      await fs.promises.rename(TEMP_FILE, DATA_FILE);
    }
  } catch (err) {
    console.error('Could not save data.json:', err);
  } finally {
    saveInFlight = false;
    if (saveDirty) {
      scheduleAsyncSave();
    }
  }
}

function scheduleAsyncSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushDataAsync();
  }, SAVE_DEBOUNCE_MS);
  if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

function flushDataSync() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!saveDirty) return;
  saveDirty = false;
  try {
    fs.writeFileSync(TEMP_FILE, JSON.stringify(data));
    fs.renameSync(TEMP_FILE, DATA_FILE);
  } catch (err) {
    console.error('Could not flush data.json on exit:', err);
  }
}

function saveData() {
  saveDirty = true;
  scheduleAsyncSave();
}

process.once('beforeExit', flushDataSync);
process.once('exit', flushDataSync);
process.once('SIGINT', () => {
  flushDataSync();
  process.exit(0);
});
process.once('SIGTERM', () => {
  flushDataSync();
  process.exit(0);
});

// Reconciles and syncs staff completed counts from historical ordersLog
function syncStaffStats() {
  if (!data.staffStats) data.staffStats = {};
  if (!Array.isArray(data.ordersLog)) return;

  const countsById = {};
  const countsByName = {};
  for (const o of data.ordersLog) {
    if (o.staffId) {
      countsById[o.staffId] = (countsById[o.staffId] || 0) + 1;
    }
    if (o.staff) {
      countsByName[o.staff] = (countsByName[o.staff] || 0) + 1;
    }
  }

  let changed = false;
  for (const [userId, s] of Object.entries(data.staffStats)) {
    const fromId = countsById[userId] || 0;
    const fromName = (s.username && countsByName[s.username]) || 0;
    const logCount = Math.max(fromId, fromName);
    if (logCount > (s.completed || 0)) {
      s.completed = logCount;
      changed = true;
    }
  }
  if (changed) saveData();
}

syncStaffStats();

// Price in pesos (a whole number) of a Robux amount at the CURRENT rate.
// Use this once when an order is created or edited, then store it on the queue entry.
function robuxPrice(amount) {
  return Math.round((amount * data.rate) / 100);
}

function formatPrice(amount) {
  return `${CURRENCY}${robuxPrice(amount).toLocaleString('en-US')}`;
}

// Fixed price in pesos (used for game packages)
function formatPeso(amount) {
  return `${CURRENCY}${Number(amount).toLocaleString('en-US')}`;
}

// Price text of a queue entry. Uses the price saved on the entry, so changing the rate with /setup
// never reprices an order that is already open. Entries saved before prices were stored
// (old Robux orders) fall back to the current rate.
function orderPriceText(entry) {
  if (typeof entry.price === 'number') return formatPeso(entry.price);
  return formatPrice(entry.amount);
}

// Records staff activity for /staffstats (processed, sent, completed)
function recordStaffAction(userId, username, actionType) {
  if (!userId) return;
  if (!data.staffStats) data.staffStats = {};
  if (!data.staffStats[userId]) {
    data.staffStats[userId] = { username, processed: 0, sent: 0, completed: 0 };
  }
  const s = data.staffStats[userId];
  s.username = username || s.username;
  if (actionType === 'processed') s.processed = (s.processed || 0) + 1;
  else if (actionType === 'sent') s.sent = (s.sent || 0) + 1;
  else if (actionType === 'completed') s.completed = (s.completed || 0) + 1;
  saveData();
}

// Generates a clean, professional, sequential Order ID like REV-1001
function generateOrderId() {
  data.orderCounter = (data.orderCounter || 1000) + 1;
  saveData();
  return `REV-${data.orderCounter}`;
}

// Records an order completion into the historical log
function recordCompletedOrder(order) {
  if (!Array.isArray(data.ordersLog)) data.ordersLog = [];
  const orderId = order.orderId || generateOrderId();
  data.ordersLog.push({
    id: `ord_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    ...order,
    orderId,
    completedAt: Date.now(),
  });
  // Keep the most recent 10,000 orders
  if (data.ordersLog.length > 10000) {
    data.ordersLog = data.ordersLog.slice(-10000);
  }
  saveData();
  return orderId;
}

// Records a completed/sent order from a queue entry with consistent financial/attribution metadata
function recordCompletedOrderFromEntry(entry, staffUser, overrides = {}) {
  const e = entry || {};
  const expressFee =
    typeof e.expressFee === 'number'
      ? e.expressFee
      : e.isExpress
      ? getExpressFee()
      : 0;

  return recordCompletedOrder({
    orderId: e.orderId,
    channelId: e.channelId,
    userId: e.userId,
    type: e.type || 'robux',
    amount: e.amount || 0,
    price: e.price || 0,
    gameName: e.gameName || 'Roblox',
    label: e.label || `${e.amount || 0} Robux`,
    username: e.username || '',
    payeeKey: e.payeeKey || null,
    payeeName: e.payeeName || null,
    expressFee,
    promoCode: e.promoCode || null,
    promoDiscount: Number(e.promoDiscount) || 0,
    tipAmount: Number(e.tipLoggedAmount) || 0,
    isSubSeller: Boolean(e.isSubSeller),
    subSellerId: e.subSellerId || null,
    subSellerName: e.subSellerName || null,
    subSellerPayout: typeof e.subSellerPayout === 'number' ? e.subSellerPayout : null,
    staff: staffUser ? staffUser.username : '',
    staffId: staffUser ? staffUser.id : null,
    sentAt: e.sentAt || Date.now(),
    paidAt: e.paidAt || Date.now(),
    ...overrides,
  });
}

// Records completion duration in minutes for rolling ETA estimation
function recordCompletionDuration(minutes) {
  if (typeof minutes !== 'number' || minutes <= 0 || isNaN(minutes)) return;
  if (!Array.isArray(data.completionTimes)) data.completionTimes = [];
  data.completionTimes.push(Math.round(minutes));
  if (data.completionTimes.length > 50) {
    data.completionTimes = data.completionTimes.slice(-50);
  }
  saveData();
}

// Gets average completion time in minutes (default to 20 mins if insufficient data)
function getAverageETA() {
  const times = data.completionTimes || [];
  if (times.length === 0) return 20;
  const sum = times.reduce((a, b) => a + b, 0);
  return Math.max(5, Math.round(sum / times.length));
}

// Gets current express fee (uses live data override, or falls back to config/.env)
function getExpressFee() {
  const { EXPRESS_FEE } = require('../config');
  return typeof data.expressFee === 'number' && !isNaN(data.expressFee) ? data.expressFee : EXPRESS_FEE;
}

// Gets current low stock threshold (uses live data override, or falls back to config/.env)
function getLowStockThreshold() {
  const { LOW_STOCK_THRESHOLD } = require('../config');
  return typeof data.lowStockThreshold === 'number' && !isNaN(data.lowStockThreshold) ? data.lowStockThreshold : LOW_STOCK_THRESHOLD;
}

// Records an order star rating (1–5) and saves it to history
function recordRating(rating, orderId, userId, review = '') {
  const r = Math.min(5, Math.max(1, Number(rating) || 5));
  if (!Array.isArray(data.ratings)) data.ratings = [];
  data.ratings.push({
    rating: r,
    orderId: (orderId || '').replace(/[`#]/g, ''),
    userId: userId || null,
    review: review || '',
    timestamp: Date.now(),
  });
  if (data.ratings.length > 10000) {
    data.ratings = data.ratings.slice(-10000);
  }
  saveData();
}

// Checks if a Discord user id is blacklisted from opening tickets
function isBlacklisted(userId) {
  return Array.isArray(data.blacklist) && data.blacklist.some((b) => b.userId === userId);
}

// Records OCR/Vision outcome per payment provider so the bot learns which layouts need AI Vision escalation
function recordOcrOutcome(provider, success) {
  const key = String(provider || 'E-Wallet / Bank').trim();
  if (!data.aiLearning || typeof data.aiLearning !== 'object') {
    data.aiLearning = { providers: {} };
  }
  if (!data.aiLearning.providers) data.aiLearning.providers = {};
  if (!data.aiLearning.providers[key]) {
    data.aiLearning.providers[key] = { total: 0, failures: 0 };
  }
  data.aiLearning.providers[key].total += 1;
  if (!success) data.aiLearning.providers[key].failures += 1;
  saveData();
}

function shouldEscalateProviderToVision(provider) {
  const key = String(provider || '').trim();
  const stat = data.aiLearning?.providers?.[key];
  if (!stat || stat.total < 3) return false;
  return stat.failures / stat.total >= 0.35;
}

// ---------- Roblox Gift Card / Custom Items Catalog ----------
function ensureGiftCards() {
  if (!Array.isArray(data.giftCards)) data.giftCards = [];
  return data.giftCards;
}

function getGiftCards(onlyAvailable = false) {
  const list = ensureGiftCards();
  if (!onlyAvailable) return list;
  return list.filter((g) => g.active !== false && (g.stock == null || Number(g.stock) > 0));
}

function findGiftCard(queryOrId) {
  const q = String(queryOrId || '').trim();
  if (!q) return null;
  const lower = q.toLowerCase();
  const list = ensureGiftCards();
  return (
    list.find((g) => g.id === q) ||
    list.find((g) => String(g.name || '').trim().toLowerCase() === lower) ||
    null
  );
}

function upsertGiftCard({ id, name, price, description, stock, imageFile } = {}) {
  const cleanName = String(name || '').trim();
  const numPrice = Number(price);
  if (!cleanName || isNaN(numPrice) || numPrice <= 0) return null;

  const list = ensureGiftCards();
  const existing = (id && findGiftCard(id)) || findGiftCard(cleanName);
  const parsedStock =
    stock === undefined
      ? undefined
      : stock === null || Number(stock) < 0
      ? null
      : Math.floor(Number(stock));

  if (existing) {
    existing.name = cleanName;
    existing.price = Math.round(numPrice * 100) / 100;
    if (description !== undefined) existing.description = String(description || '').trim();
    if (parsedStock !== undefined) existing.stock = parsedStock;
    if (imageFile !== undefined) {
      if (existing.imageFile && existing.imageFile !== imageFile) {
        deleteGiftCardImageFile(existing.imageFile);
      }
      existing.imageFile = imageFile || null;
    }
    existing.active = true;
    existing.updatedAt = Date.now();
    saveData();
    return { item: existing, created: false };
  }

  const item = {
    id: `gc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    price: Math.round(numPrice * 100) / 100,
    description: String(description || '').trim(),
    stock: parsedStock === undefined ? null : parsedStock,
    imageFile: imageFile || null,
    active: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  list.push(item);
  saveData();
  return { item, created: true };
}

function getGiftCardImagePath(imageFile) {
  if (!imageFile) return null;
  const full = path.join(GIFTCARD_IMG_DIR, path.basename(imageFile));
  return fs.existsSync(full) ? full : null;
}

function saveGiftCardImageFile(itemIdOrPrefix, buffer, ext = '.png') {
  if (!buffer || !Buffer.isBuffer(buffer)) return null;
  if (!fs.existsSync(GIFTCARD_IMG_DIR)) {
    fs.mkdirSync(GIFTCARD_IMG_DIR, { recursive: true });
  }
  const safeExt = /^\.(png|jpe?g|webp|gif)$/i.test(ext) ? ext.toLowerCase() : '.png';
  const safePrefix = String(itemIdOrPrefix || 'gc').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'gc';
  const fileName = `${safePrefix}-${Date.now().toString(36)}${safeExt}`;
  fs.writeFileSync(path.join(GIFTCARD_IMG_DIR, fileName), buffer);
  return fileName;
}

function deleteGiftCardImageFile(imageFile) {
  if (!imageFile) return;
  try {
    const full = path.join(GIFTCARD_IMG_DIR, path.basename(imageFile));
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch {
    // ignore cleanup errors
  }
}

function removeGiftCard(queryOrId) {
  const target = findGiftCard(queryOrId);
  if (!target) return null;
  if (target.imageFile) deleteGiftCardImageFile(target.imageFile);
  data.giftCards = ensureGiftCards().filter((g) => g.id !== target.id);
  saveData();
  return target;
}

function deductGiftCardStock(entry) {
  if (!entry || entry.type !== 'giftcard' || entry._stockDeducted) return;
  const item = findGiftCard(entry.itemId || entry.label);
  entry._stockDeducted = true;
  if (item && item.stock != null && Number(item.stock) > 0) {
    item.stock = Math.max(0, Number(item.stock) - 1);
    item.updatedAt = Date.now();
  }
  saveData();
}

// ---------- Saved Customer Accounts (for 1-click reorder & auto-filled forms) ----------
function getSavedAccount(userId, productKey) {
  if (!userId || !data.savedAccounts || !data.savedAccounts[userId]) return null;
  const userStore = data.savedAccounts[userId];
  if (productKey === 'robux') return userStore.robux || null;
  return (userStore.games && userStore.games[productKey]) || null;
}

function saveUserAccount(userId, productKey, accountData) {
  if (!userId || !productKey || !accountData) return;
  if (!data.savedAccounts || typeof data.savedAccounts !== 'object') data.savedAccounts = {};
  if (!data.savedAccounts[userId] || typeof data.savedAccounts[userId] !== 'object') {
    data.savedAccounts[userId] = { robux: null, games: {} };
  }
  const userStore = data.savedAccounts[userId];
  const record = { ...accountData, updatedAt: Date.now() };
  if (productKey === 'robux') {
    userStore.robux = record;
  } else {
    if (!userStore.games || typeof userStore.games !== 'object') userStore.games = {};
    userStore.games[productKey] = record;
  }
  saveData();
}

function clearSavedAccount(userId, productKey) {
  if (!userId || !data.savedAccounts || !data.savedAccounts[userId]) return false;
  const userStore = data.savedAccounts[userId];
  let removed = false;
  if (productKey === 'robux' && userStore.robux) {
    delete userStore.robux;
    removed = true;
  } else if (userStore.games && userStore.games[productKey]) {
    delete userStore.games[productKey];
    removed = true;
  }
  if (removed) saveData();
  return removed;
}

// ---------- Per-Sub-Seller Robux Stock Balances ----------
function recomputeSubSellerStock() {
  const balancesSum = Object.values(data.subSellerBalances || {}).reduce(
    (sum, b) => sum + Math.max(0, Number(b && b.stock) || 0),
    0
  );
  const pool = Math.max(0, Number(data.subSellerPoolStock) || 0);
  data.subSellerStock = balancesSum + pool;
  return data.subSellerStock;
}

function getSubSellerBalances() {
  return Object.values(data.subSellerBalances || {})
    .filter((b) => b && b.userId)
    .sort((a, b) => (Number(b.stock) || 0) - (Number(a.stock) || 0));
}

function setSubSellerBalance(userId, username, stock) {
  if (!userId) return null;
  if (!data.subSellerBalances || typeof data.subSellerBalances !== 'object') {
    data.subSellerBalances = {};
  }
  const existing = data.subSellerBalances[userId];
  const cleanStock = Math.max(0, Math.floor(Number(stock) || 0));
  data.subSellerBalances[userId] = {
    userId,
    username: username || (existing && existing.username) || 'SubSeller',
    stock: cleanStock,
    updatedAt: Date.now(),
  };
  const total = recomputeSubSellerStock();
  saveData();
  return { balance: data.subSellerBalances[userId], total };
}

function setSubSellerPoolStock(totalOrPoolAmount) {
  const clean = Math.max(0, Math.floor(Number(totalOrPoolAmount) || 0));
  if (clean === 0) {
    data.subSellerPoolStock = 0;
    if (data.subSellerBalances && typeof data.subSellerBalances === 'object') {
      for (const b of Object.values(data.subSellerBalances)) {
        if (b) {
          b.stock = 0;
          b.updatedAt = Date.now();
        }
      }
    }
  } else {
    const balancesSum = Object.values(data.subSellerBalances || {}).reduce(
      (sum, b) => sum + Math.max(0, Number(b && b.stock) || 0),
      0
    );
    data.subSellerPoolStock = Math.max(0, clean - balancesSum);
  }
  const total = recomputeSubSellerStock();
  saveData();
  return total;
}

function deductSubSellerStock(amount, subSellerId = null) {
  const amt = Math.max(0, Math.floor(Number(amount) || 0));
  if (amt <= 0) return false;
  let remaining = amt;

  if (subSellerId && data.subSellerBalances && data.subSellerBalances[subSellerId]) {
    const b = data.subSellerBalances[subSellerId];
    const current = Math.max(0, Number(b.stock) || 0);
    const take = Math.min(current, remaining);
    b.stock = current - take;
    b.updatedAt = Date.now();
    remaining -= take;
  }

  if (remaining > 0 && (data.subSellerPoolStock || 0) > 0) {
    const pool = Math.max(0, Number(data.subSellerPoolStock) || 0);
    const take = Math.min(pool, remaining);
    data.subSellerPoolStock = pool - take;
    remaining -= take;
  }

  if (remaining > 0 && !subSellerId && data.subSellerBalances) {
    for (const b of Object.values(data.subSellerBalances)) {
      if (remaining <= 0) break;
      const cur = Math.max(0, Number(b.stock) || 0);
      if (cur > 0) {
        const take = Math.min(cur, remaining);
        b.stock = cur - take;
        b.updatedAt = Date.now();
        remaining -= take;
      }
    }
  }

  recomputeSubSellerStock();
  saveData();
  return true;
}

function getConciergeConfig() {
  const c = data.concierge && typeof data.concierge === 'object' ? data.concierge : {};
  return {
    askChannelId: c.askChannelId !== undefined ? c.askChannelId : ASK_CHANNEL_ID || null,
    hypeChannelId: c.hypeChannelId !== undefined ? c.hypeChannelId : HYPE_CHANNEL_ID || null,
    askMode: c.askMode === 'mention' ? 'mention' : 'all',
    ticketAutoReply: c.ticketAutoReply !== false,
    bigOrderHype: c.bigOrderHype !== false,
    bigOrderMinPhp: typeof c.bigOrderMinPhp === 'number' && c.bigOrderMinPhp > 0 ? c.bigOrderMinPhp : BIG_ORDER_MIN_PHP,
    bigOrderMinRobux:
      typeof c.bigOrderMinRobux === 'number' && c.bigOrderMinRobux > 0 ? c.bigOrderMinRobux : BIG_ORDER_MIN_ROBUX,
    persona: ['friendly', 'hype', 'chill'].includes(c.persona) ? c.persona : 'friendly',
  };
}

function updateConciergeConfig(patch = {}) {
  if (!data.concierge || typeof data.concierge !== 'object') data.concierge = {};
  const next = { ...getConciergeConfig(), ...patch };
  data.concierge = next;
  saveData();
  return next;
}

function getBuyerRank(totalOrders, totalSpent) {
  if (totalOrders >= 20 || totalSpent >= 7500) {
    return { key: 'whale', name: 'REVÉUX WHALE', accent: '#f59e0b', accentSoft: '#451a03' };
  }
  if (totalOrders >= 12 || totalSpent >= 3500) {
    return { key: 'diamond', name: 'DIAMOND ELITE', accent: '#38bdf8', accentSoft: '#0c2d48' };
  }
  if (totalOrders >= 6 || totalSpent >= 1500) {
    return { key: 'gold', name: 'GOLD VIP', accent: '#fbbf24', accentSoft: '#3f2a06' };
  }
  if (totalOrders >= 3 || totalSpent >= 500) {
    return { key: 'silver', name: 'SILVER VIP', accent: '#cbd5e1', accentSoft: '#1e293b' };
  }
  if (totalOrders >= 1) {
    return { key: 'bronze', name: 'BRONZE MEMBER', accent: '#fb923c', accentSoft: '#3b1908' };
  }
  return { key: 'starter', name: 'NEWCOMER', accent: '#e63946', accentSoft: '#3a0a10' };
}

function getBuyerStats(userId) {
  const orders = (data.ordersLog || []).filter((o) => o && o.userId === userId);
  const totalOrders = orders.length;
  let totalRobux = 0;
  let totalSpent = 0;
  let totalTips = 0;
  let expressOrders = 0;
  let nightOrders = 0;
  let fastestMinutes = null;
  const catCounts = {};

  for (const o of orders) {
    const isRobux = !o.type || o.type === 'robux';
    if (isRobux) totalRobux += Number(o.amount) || 0;
    totalSpent += Number(o.price) || 0;
    totalTips += Number(o.tipAmount) || 0;
    if (Number(o.expressFee) > 0) expressOrders += 1;

    const cat = o.gameName || (isRobux ? 'Roblox' : 'Shop');
    catCounts[cat] = (catCounts[cat] || 0) + 1;

    if (o.paidAt && o.sentAt && o.sentAt >= o.paidAt) {
      const mins = Math.max(1, Math.round((o.sentAt - o.paidAt) / 60000));
      if (fastestMinutes === null || mins < fastestMinutes) fastestMinutes = mins;
    }

    const ts = o.completedAt || o.sentAt || 0;
    if (ts) {
      const hour = new Date(ts).getHours();
      if (hour >= 22 || hour < 5) nightOrders += 1;
    }
  }

  let favoriteCategory = 'None yet';
  let topCount = 0;
  for (const [cat, cnt] of Object.entries(catCounts)) {
    if (cnt > topCount) {
      topCount = cnt;
      favoriteCategory = cat;
    }
  }

  const rank = getBuyerRank(totalOrders, totalSpent);
  const savedRoblox = getSavedAccount(userId, 'robux');

  return {
    totalOrders,
    totalRobux,
    totalSpent,
    totalTips,
    expressOrders,
    nightOrders,
    fastestMinutes,
    favoriteCategory,
    rank,
    robloxUsername: savedRoblox?.username || null,
    lastOrder: orders.length > 0 ? orders[orders.length - 1] : null,
  };
}

function getSubSellerStatus(userId) {
  const s = userId && data.subSellerStatus && data.subSellerStatus[userId];
  const valid = s && ['ready', 'busy', 'offline'].includes(s.status) ? s.status : 'ready';
  return {
    userId,
    username: (s && s.username) || '',
    status: valid,
    note: (s && s.note) || '',
    updatedAt: (s && s.updatedAt) || 0,
  };
}

function setSubSellerStatus(userId, username, status = 'ready', note = '') {
  if (!userId) return null;
  if (!data.subSellerStatus || typeof data.subSellerStatus !== 'object') {
    data.subSellerStatus = {};
  }
  const cleanStatus = ['ready', 'busy', 'offline'].includes(status) ? status : 'ready';
  const prev = data.subSellerStatus[userId];
  data.subSellerStatus[userId] = {
    userId,
    username: username || (prev && prev.username) || 'SubSeller',
    status: cleanStatus,
    note: String(note || '').trim().slice(0, 120),
    updatedAt: Date.now(),
  };
  saveData();
  return data.subSellerStatus[userId];
}

function getSubSellerRate(userId) {
  const r = userId && data.subSellerRates && data.subSellerRates[userId];
  if (r && typeof r.ratePer100 === 'number' && r.ratePer100 > 0) {
    return { ratePer100: r.ratePer100, isDefault: false, updatedAt: r.updatedAt || 0 };
  }
  if (typeof data.subSellerDefaultRate === 'number' && data.subSellerDefaultRate > 0) {
    return { ratePer100: data.subSellerDefaultRate, isDefault: true, updatedAt: 0 };
  }
  return { ratePer100: null, isDefault: false, updatedAt: 0 };
}

function recalculateMissingRatePayouts(targetSellerId = null) {
  if (!Array.isArray(data.subSellerPayouts)) return 0;
  let updated = 0;
  for (const p of data.subSellerPayouts) {
    if (!p || p.settled || !p.rateMissing) continue;
    if (targetSellerId && p.sellerId !== targetSellerId) continue;
    const rateInfo = getSubSellerRate(p.sellerId);
    if (rateInfo.ratePer100 != null && p.robuxAmount > 0) {
      p.rateUsed = rateInfo.ratePer100;
      p.payoutAmount = Math.round(((p.robuxAmount * rateInfo.ratePer100) / 100) * 100) / 100;
      p.profitAmount = Math.round(((Number(p.customerPrice) || 0) - p.payoutAmount) * 100) / 100;
      p.rateMissing = false;
      updated += 1;
    }
  }
  return updated;
}

function setSubSellerRate(userId, username, ratePer100) {
  if (!userId) return null;
  if (!data.subSellerRates || typeof data.subSellerRates !== 'object') {
    data.subSellerRates = {};
  }
  const clean = Number(ratePer100);
  if (!Number.isFinite(clean) || clean <= 0) {
    delete data.subSellerRates[userId];
    saveData();
    return null;
  }
  const rounded = Math.round(clean * 100) / 100;
  data.subSellerRates[userId] = {
    userId,
    username: username || 'SubSeller',
    ratePer100: rounded,
    updatedAt: Date.now(),
  };
  recalculateMissingRatePayouts(userId);
  saveData();
  return data.subSellerRates[userId];
}

function setDefaultSubSellerRate(ratePer100) {
  const clean = Number(ratePer100);
  if (!Number.isFinite(clean) || clean <= 0) {
    data.subSellerDefaultRate = null;
  } else {
    data.subSellerDefaultRate = Math.round(clean * 100) / 100;
    recalculateMissingRatePayouts(null);
  }
  saveData();
  return data.subSellerDefaultRate;
}

function recordSubSellerPayout({
  sellerId,
  sellerName,
  orderId,
  recordId,
  payoutKey = null,
  robuxAmount = 0,
  customerPrice = 0,
  manualPayout = null,
  useShopStock = false,
} = {}) {
  if (!sellerId) return null;
  if (useShopStock && typeof manualPayout !== 'number') return null;

  if (!Array.isArray(data.subSellerPayouts)) data.subSellerPayouts = [];

  const dedupeKey = payoutKey || `${recordId || orderId}:${sellerId}`;
  const existing = data.subSellerPayouts.find((p) => p && p.dedupeKey === dedupeKey);
  if (existing) return existing;

  const cleanRobux = Math.max(0, Math.floor(Number(robuxAmount) || 0));
  const cleanPrice = Math.max(0, Math.round((Number(customerPrice) || 0) * 100) / 100);
  const rateInfo = getSubSellerRate(sellerId);

  let payoutAmount = null;
  let rateUsed = null;
  let rateMissing = false;

  if (typeof manualPayout === 'number' && !isNaN(manualPayout) && manualPayout >= 0) {
    payoutAmount = Math.round(manualPayout * 100) / 100;
  } else if (rateInfo.ratePer100 != null && cleanRobux > 0) {
    rateUsed = rateInfo.ratePer100;
    payoutAmount = Math.round(((cleanRobux * rateUsed) / 100) * 100) / 100;
  } else {
    payoutAmount = 0;
    rateMissing = true;
  }

  const profitAmount = Math.round((cleanPrice - payoutAmount) * 100) / 100;

  const entry = {
    id: `pay_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    dedupeKey,
    sellerId,
    sellerName: sellerName || 'SubSeller',
    orderId: String(orderId || 'REV-XXXX').replace(/[`#]/g, ''),
    recordId: recordId || null,
    robuxAmount: cleanRobux,
    customerPrice: cleanPrice,
    payoutAmount,
    profitAmount,
    rateUsed,
    rateMissing,
    settled: false,
    settledAt: null,
    settledById: null,
    settledByName: null,
    settlementNote: '',
    createdAt: Date.now(),
  };

  data.subSellerPayouts.push(entry);
  if (data.subSellerPayouts.length > 5000) {
    const unsettled = data.subSellerPayouts.filter((p) => p && !p.settled);
    const settled = data.subSellerPayouts.filter((p) => p && p.settled).slice(-3500);
    data.subSellerPayouts = [...settled, ...unsettled];
  }
  saveData();
  return entry;
}

function getSubSellerLedger(sellerId = null) {
  const list = Array.isArray(data.subSellerPayouts) ? data.subSellerPayouts : [];
  const filtered = sellerId ? list.filter((p) => p && p.sellerId === sellerId) : list;

  const bySeller = {};
  const ensure = (uid, uname) => {
    if (!bySeller[uid]) {
      const rateInfo = getSubSellerRate(uid);
      bySeller[uid] = {
        sellerId: uid,
        sellerName: uname || 'SubSeller',
        ratePer100: rateInfo.ratePer100,
        rateIsDefault: rateInfo.isDefault,
        pendingPayout: 0,
        pendingOrders: 0,
        pendingRobux: 0,
        pendingRevenue: 0,
        pendingProfit: 0,
        settledPayout: 0,
        settledOrders: 0,
        settledRobux: 0,
        totalProfit: 0,
        rateMissingCount: 0,
        unsettledEntries: [],
        allEntries: [],
      };
    }
    return bySeller[uid];
  };

  for (const p of filtered) {
    if (!p || !p.sellerId) continue;
    const row = ensure(p.sellerId, p.sellerName);
    if (p.sellerName) row.sellerName = p.sellerName;
    row.allEntries.push(p);
    row.totalProfit = Math.round((row.totalProfit + (Number(p.profitAmount) || 0)) * 100) / 100;

    if (p.settled) {
      row.settledPayout = Math.round((row.settledPayout + (Number(p.payoutAmount) || 0)) * 100) / 100;
      row.settledOrders += 1;
      row.settledRobux += Number(p.robuxAmount) || 0;
    } else {
      row.pendingPayout = Math.round((row.pendingPayout + (Number(p.payoutAmount) || 0)) * 100) / 100;
      row.pendingOrders += 1;
      row.pendingRobux += Number(p.robuxAmount) || 0;
      row.pendingRevenue = Math.round((row.pendingRevenue + (Number(p.customerPrice) || 0)) * 100) / 100;
      row.pendingProfit = Math.round((row.pendingProfit + (Number(p.profitAmount) || 0)) * 100) / 100;
      if (p.rateMissing) row.rateMissingCount += 1;
      row.unsettledEntries.push(p);
    }
  }

  if (sellerId && !bySeller[sellerId]) {
    ensure(sellerId, null);
  }

  return Object.values(bySeller).sort((a, b) => b.pendingPayout - a.pendingPayout || b.settledPayout - a.settledPayout);
}

function settleSubSellerPayouts(sellerId, settledByUser, { note = '', proofUrl = null } = {}) {
  const list = Array.isArray(data.subSellerPayouts) ? data.subSellerPayouts : [];
  const unsettled = list.filter((p) => p && p.sellerId === sellerId && !p.settled);
  if (unsettled.length === 0) return null;

  const now = Date.now();
  let totalPaid = 0;
  let robuxTotal = 0;
  let sellerName = 'SubSeller';

  for (const p of unsettled) {
    if (p.sellerName) sellerName = p.sellerName;
    totalPaid += Number(p.payoutAmount) || 0;
    robuxTotal += Number(p.robuxAmount) || 0;
    p.settled = true;
    p.settledAt = now;
    p.settledById = settledByUser ? settledByUser.id : null;
    p.settledByName = settledByUser ? settledByUser.username : 'Staff';
    p.settlementNote = String(note || '').trim().slice(0, 200);
  }

  totalPaid = Math.round(totalPaid * 100) / 100;

  if (!Array.isArray(data.subSellerSettlements)) data.subSellerSettlements = [];
  const settlement = {
    id: `set_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    sellerId,
    sellerName,
    totalPaid,
    robuxTotal,
    orderCount: unsettled.length,
    note: String(note || '').trim().slice(0, 200),
    proofUrl: proofUrl || null,
    settledById: settledByUser ? settledByUser.id : null,
    settledByName: settledByUser ? settledByUser.username : 'Staff',
    settledAt: now,
  };
  data.subSellerSettlements.push(settlement);
  if (data.subSellerSettlements.length > 1000) {
    data.subSellerSettlements = data.subSellerSettlements.slice(-1000);
  }
  saveData();

  return {
    totalPaid,
    robuxTotal,
    orderCount: unsettled.length,
    settlement,
  };
}

const SUB_SELLER_MARKUP = 2; // +₱2 per 100 R$ added on top of a sub-seller's supplier rate

function getSubSellerCustomerRate(userId) {
  const rateInfo = getSubSellerRate(userId);
  if (rateInfo.ratePer100 != null && rateInfo.ratePer100 > 0) {
    const supplierRate = Math.round(rateInfo.ratePer100 * 100) / 100;
    const customerRate = Math.round((supplierRate + SUB_SELLER_MARKUP) * 100) / 100;
    return {
      supplierRate,
      customerRate,
      isDefault: rateInfo.isDefault,
      hasCustomRate: !rateInfo.isDefault,
    };
  }
  const shopRate = Number(data.rate) || 0;
  if (shopRate > 0) {
    const supplierRate = Math.max(0, Math.round((shopRate - SUB_SELLER_MARKUP) * 100) / 100);
    return {
      supplierRate,
      customerRate: shopRate,
      isDefault: true,
      hasCustomRate: false,
    };
  }
  return {
    supplierRate: null,
    customerRate: null,
    isDefault: false,
    hasCustomRate: false,
  };
}

function getReservedForSubSeller(sellerId, excludeChannelId = null) {
  if (!sellerId || !Array.isArray(data.queue)) return 0;
  let total = 0;
  for (const e of data.queue) {
    if (!e || e.onHold || e.type === 'game' || e.type === 'giftcard') continue;
    if (excludeChannelId && e.channelId === excludeChannelId) continue;
    if (Array.isArray(e.subSellerPlan) && e.subSellerPlan.length > 0) {
      for (const s of e.subSellerPlan) {
        if (s && s.sellerId === sellerId && !s.sent) {
          total += Math.max(0, Number(s.amount) || 0);
        }
      }
    } else if (e.isSubSeller && !e.subSellerSent && e.subSellerId === sellerId) {
      const baseAmt = e.isSplitOrder ? Number(e.subSellerAmount) || 0 : Number(e.amount) || 0;
      const delivered = Math.max(0, Number(e.subSellerDeliveredAmount) || 0);
      total += Math.max(0, baseAmt - delivered);
    }
  }
  return total;
}

function getSubSellerListings(excludeChannelId = null, { includeOffline = false } = {}) {
  const balances = getSubSellerBalances();
  const listings = [];
  for (const b of balances) {
    const totalStock = Math.max(0, Number(b.stock) || 0);
    if (totalStock <= 0) continue;
    const statusInfo = getSubSellerStatus(b.userId);
    if (!includeOffline && statusInfo.status === 'offline') continue;
    const reserved = getReservedForSubSeller(b.userId, excludeChannelId);
    const available = Math.max(0, totalStock - reserved);
    const rateInfo = getSubSellerCustomerRate(b.userId);
    listings.push({
      userId: b.userId,
      username: b.username || 'SubSeller',
      stock: totalStock,
      reserved,
      available,
      supplierRate: rateInfo.supplierRate,
      customerRate: rateInfo.customerRate,
      hasCustomRate: rateInfo.hasCustomRate,
      availability: statusInfo.status,
      updatedAt: b.updatedAt || 0,
    });
  }
  // Sort by lowest customer rate first, then highest available stock
  listings.sort((a, b) => {
    const rA = a.customerRate != null ? a.customerRate : 999999;
    const rB = b.customerRate != null ? b.customerRate : 999999;
    if (rA !== rB) return rA - rB;
    return b.available - a.available;
  });
  return listings;
}

function buildSubSellerAllocationPlan(amount, preferredSellerId = null, excludeChannelId = null) {
  const target = Math.max(0, Math.floor(Number(amount) || 0));
  const listings = getSubSellerListings(excludeChannelId).filter((s) => s.available > 0 && s.customerRate != null);
  const poolStock = Math.max(0, Number(data.subSellerPoolStock) || 0);

  // Put preferred seller first, then remaining sellers sorted by lowest customer rate
  const ordered = [];
  if (preferredSellerId) {
    const pref = listings.find((s) => s.userId === preferredSellerId);
    if (pref) ordered.push(pref);
  }
  for (const s of listings) {
    if (!preferredSellerId || s.userId !== preferredSellerId) {
      ordered.push(s);
    }
  }

  let totalAvailable = ordered.reduce((sum, s) => sum + s.available, 0);
  if (poolStock > 0 && Number(data.rate) > 0) {
    totalAvailable += poolStock;
  }

  if (target <= 0 || target > totalAvailable) {
    return {
      enough: false,
      available: totalAvailable,
      totalCustomerPrice: 0,
      totalPayout: 0,
      slices: [],
    };
  }

  let remaining = target;
  const slices = [];

  for (const s of ordered) {
    if (remaining <= 0) break;
    const take = Math.min(s.available, remaining);
    if (take <= 0) continue;
    const customerPrice = Math.round(((take * s.customerRate) / 100) * 100) / 100;
    const payoutAmount = Math.round(((take * s.supplierRate) / 100) * 100) / 100;
    slices.push({
      sellerId: s.userId,
      sellerName: s.username,
      amount: take,
      supplierRate: s.supplierRate,
      customerRate: s.customerRate,
      customerPrice,
      payoutAmount,
      sent: false,
      recordId: null,
    });
    remaining -= take;
  }

  if (remaining > 0 && poolStock >= remaining && Number(data.rate) > 0) {
    const cRate = Number(data.rate);
    const sRate = Math.max(0, Math.round((cRate - SUB_SELLER_MARKUP) * 100) / 100);
    slices.push({
      sellerId: null,
      sellerName: 'Sub-Seller Pool',
      amount: remaining,
      supplierRate: sRate,
      customerRate: cRate,
      customerPrice: Math.round(((remaining * cRate) / 100) * 100) / 100,
      payoutAmount: Math.round(((remaining * sRate) / 100) * 100) / 100,
      sent: false,
      recordId: null,
    });
    remaining = 0;
  }

  const totalCustomerPrice = Math.round(slices.reduce((sum, sl) => sum + sl.customerPrice, 0));
  const totalPayout = Math.round(slices.reduce((sum, sl) => sum + sl.payoutAmount, 0) * 100) / 100;

  return {
    enough: remaining === 0 && slices.length > 0,
    available: totalAvailable,
    totalCustomerPrice,
    totalPayout,
    slices,
  };
}

function computeRobuxForBudgetViaSubSellers(budgetPhp, excludeChannelId = null) {
  const budget = Number(budgetPhp) || 0;
  const listings = getSubSellerListings(excludeChannelId).filter((s) => s.available > 0 && s.customerRate > 0);
  const poolStock = Math.max(0, Number(data.subSellerPoolStock) || 0);
  const lowestRate =
    listings.length > 0
      ? listings[0].customerRate
      : poolStock > 0 && Number(data.rate) > 0
      ? Number(data.rate)
      : null;

  if (budget <= 0 || lowestRate == null) {
    return { totalRobux: 0, totalCustomerPrice: 0, slices: [], lowestRate };
  }

  let remainingPhp = budget;
  const slices = [];

  for (const s of listings) {
    if (remainingPhp <= 0) break;
    const maxAfford = Math.floor((remainingPhp * 100) / s.customerRate);
    const take = Math.min(s.available, maxAfford);
    if (take <= 0) continue;
    const cost = Math.round(((take * s.customerRate) / 100) * 100) / 100;
    slices.push({
      sellerId: s.userId,
      sellerName: s.username,
      amount: take,
      supplierRate: s.supplierRate,
      customerRate: s.customerRate,
      customerPrice: cost,
      payoutAmount: Math.round(((take * s.supplierRate) / 100) * 100) / 100,
    });
    remainingPhp = Math.max(0, Math.round((remainingPhp - cost) * 100) / 100);
  }

  if (remainingPhp > 0 && poolStock > 0 && Number(data.rate) > 0) {
    const cRate = Number(data.rate);
    const sRate = Math.max(0, Math.round((cRate - SUB_SELLER_MARKUP) * 100) / 100);
    const maxAfford = Math.floor((remainingPhp * 100) / cRate);
    const take = Math.min(poolStock, maxAfford);
    if (take > 0) {
      const cost = Math.round(((take * cRate) / 100) * 100) / 100;
      slices.push({
        sellerId: null,
        sellerName: 'Sub-Seller Pool',
        amount: take,
        supplierRate: sRate,
        customerRate: cRate,
        customerPrice: cost,
        payoutAmount: Math.round(((take * sRate) / 100) * 100) / 100,
      });
    }
  }

  const totalRobux = slices.reduce((sum, sl) => sum + sl.amount, 0);
  const totalCustomerPrice = Math.round(slices.reduce((sum, sl) => sum + sl.customerPrice, 0));

  return {
    totalRobux,
    totalCustomerPrice,
    slices,
    lowestRate,
  };
}

recomputeSubSellerStock();

module.exports = {
  data,
  saveData,
  robuxPrice,
  formatPrice,
  formatPeso,
  orderPriceText,
  recordStaffAction,
  recordCompletedOrder,
  recordCompletedOrderFromEntry,
  recordCompletionDuration,
  getAverageETA,
  isBlacklisted,
  syncStaffStats,
  generateOrderId,
  getExpressFee,
  getLowStockThreshold,
  recordRating,
  recordOcrOutcome,
  shouldEscalateProviderToVision,
  getGiftCards,
  findGiftCard,
  upsertGiftCard,
  removeGiftCard,
  deductGiftCardStock,
  getGiftCardImagePath,
  saveGiftCardImageFile,
  getSavedAccount,
  saveUserAccount,
  clearSavedAccount,
  recomputeSubSellerStock,
  getSubSellerBalances,
  setSubSellerBalance,
  setSubSellerPoolStock,
  deductSubSellerStock,
  getConciergeConfig,
  updateConciergeConfig,
  getBuyerRank,
  getBuyerStats,
  getSubSellerStatus,
  setSubSellerStatus,
  getSubSellerRate,
  setSubSellerRate,
  setDefaultSubSellerRate,
  recordSubSellerPayout,
  getSubSellerLedger,
  settleSubSellerPayouts,
  SUB_SELLER_MARKUP,
  getSubSellerCustomerRate,
  getReservedForSubSeller,
  getSubSellerListings,
  buildSubSellerAllocationPlan,
  computeRobuxForBudgetViaSubSellers,
};