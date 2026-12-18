// Queue helpers
const { EmbedBuilder } = require('discord.js');
const { COLOR } = require('../config');
const { data, saveData, getSubSellerBalances, getSubSellerStatus } = require('./data');
const M = require('../messages');
const { baseName, fill } = require('./helpers');
const { setPositionField } = require('./ticket');

// Discord allows about 2 channel renames per 10 minutes per channel. Renaming a ticket more often
// than this only fills Discord's queue with waiting requests, so position renames are spaced out.
// (Hold <-> active changes are always renamed at once. The embed always shows the real position.)
const RENAME_COOLDOWN = 5 * 60 * 1000;

async function getTicketChannel(guild, channelId) {
  return guild.channels.cache.get(channelId) || (await guild.channels.fetch(channelId));
}

// Brings one ticket up to date: the position in its embed (only if it changed) and the channel name.
// Returns true if something was changed that needs saving.
async function syncTicket(guild, entry, positionText, nameFor) {
  const channel = await getTicketChannel(guild, entry.channelId);
  const wantedName = nameFor(channel);
  let changed = false;

  if (entry.shownPosition !== positionText) {
    const message = await channel.messages.fetch({ message: entry.messageId, force: true });
    const embed = EmbedBuilder.from(message.embeds[0]);
    setPositionField(embed, positionText);
    await message.edit({ embeds: [embed] });
    entry.shownPosition = positionText;
    changed = true;
  }

  if (channel.name !== wantedName) {
    const stateChange = channel.name.startsWith('hold-') !== wantedName.startsWith('hold-');
    if (stateChange || Date.now() - (entry.renamedAt || 0) >= RENAME_COOLDOWN) {
      entry.renamedAt = Date.now();
      changed = true;
      // not awaited: a rename that Discord delays must not slow the queue down
      channel.setName(wantedName).catch(() => { });
    }
  }

  return { channel, changed };
}

async function refreshQueueNow(guild) {
  let needsSave = false;

  // Sort queue: Express orders first, then regular orders
  data.queue.sort((a, b) => {
    if (a.isExpress && !b.isExpress) return -1;
    if (!a.isExpress && b.isExpress) return 1;
    return 0;
  });

  const activeQueue = data.queue.filter((e) => !e.onHold);

  // Active queue: calculate #1, #2, #3... (express orders marked with ⚡ EXPRESS)
  for (let i = 0; i < activeQueue.length; i++) {
    const entry = activeQueue[i];
    const isExp = Boolean(entry.isExpress);
    const isGiftCard = entry.type === 'giftcard';
    const posText = isExp ? `#${i + 1} ⚡ EXPRESS` : `#${i + 1}`;
    const namePrefix = isGiftCard
      ? isExp
        ? `giftcard-express-${i + 1}`
        : `giftcard-${i + 1}`
      : isExp
      ? `express-${i + 1}`
      : `queue-${i + 1}`;
    try {
      const { channel, changed } = await syncTicket(
        guild,
        entry,
        posText,
        (ch) => `${namePrefix}-${entry.safeName || baseName(ch.name)}`
      );
      if (changed) needsSave = true;

      // Tell the customer when they reach the front
      if (i === 0 && !entry.notifiedNext) {
        entry.notifiedNext = true;
        needsSave = true;
        saveData();
        await channel.send({
          content: `<@${entry.userId}>`,
          embeds: [
            new EmbedBuilder()
              .setColor(COLOR)
              .setTitle(fill(M.nextInLine.title))
              .setDescription(fill(M.nextInLine.text))
              .setTimestamp(),
          ],
        });
      }
    } catch (err) {
      // channel or message is gone, ignore
    }
  }

  // Held tickets: ⏸️ On Hold
  for (const entry of data.queue.filter((e) => e.onHold)) {
    try {
      const { changed } = await syncTicket(
        guild,
        entry,
        '⏸️ On Hold',
        (ch) => `hold-${entry.safeName || baseName(ch.name)}`
      );
      if (changed) needsSave = true;
    } catch (err) {
      // ignore
    }
  }

  if (needsSave) saveData();
}

// Only one refresh runs at a time. If more changes arrive while it runs, ONE more pass is made
// afterwards (instead of several refreshes editing the same tickets at once).
let running = null;
let rerun = false;

function refreshQueue(guild) {
  if (running) {
    rerun = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        rerun = false;
        await refreshQueueNow(guild);
      } while (rerun);
    } finally {
      running = null;
    }
  })();
  return running;
}

function removeFromQueue(channelId) {
  const before = data.queue.length;
  data.queue = data.queue.filter((e) => e.channelId !== channelId);
  if (data.queue.length !== before) saveData();
  return data.queue.length !== before;
}

function entryShopReserve(e) {
  if (!e || e.type === 'game' || e.type === 'giftcard' || e.onHold) return 0;
  if (e.isSplitOrder) {
    return e.shopSent ? 0 : Math.max(0, Number(e.shopAmount) || 0);
  }
  if (e.isSubSeller) return 0;
  return e.shopSent ? 0 : Math.max(0, Number(e.amount) || 0);
}

function entrySubSellerReserve(e) {
  if (!e || e.type === 'game' || e.type === 'giftcard' || e.onHold) return 0;
  if (Array.isArray(e.subSellerPlan) && e.subSellerPlan.length > 0) {
    return e.subSellerPlan.reduce((sum, s) => sum + (s && !s.sent ? Math.max(0, Number(s.amount) || 0) : 0), 0);
  }
  const delivered = Math.max(0, Number(e.subSellerDeliveredAmount) || 0);
  if (e.isSplitOrder) {
    return e.subSellerSent ? 0 : Math.max(0, (Number(e.subSellerAmount) || 0) - delivered);
  }
  if (!e.isSubSeller) return 0;
  return e.subSellerSent ? 0 : Math.max(0, (Number(e.amount) || 0) - delivered);
}

function queueReservedStock(excludeChannelId = null) {
  return data.queue
    .filter((e) => !excludeChannelId || e.channelId !== excludeChannelId)
    .reduce((sum, e) => sum + entryShopReserve(e), 0);
}

function reservedStock(excludeChannelId = null) {
  if (typeof data.reservedStockOverride === 'number' && !isNaN(data.reservedStockOverride)) {
    if (excludeChannelId) {
      const excluded = data.queue.find((e) => e.channelId === excludeChannelId);
      const exAmt = entryShopReserve(excluded);
      if (exAmt > 0) {
        return Math.max(0, data.reservedStockOverride - exAmt);
      }
    }
    return Math.max(0, data.reservedStockOverride);
  }
  return queueReservedStock(excludeChannelId);
}

// Remaining Robux stock still free to order from shop stock.
// Returns 0 when shop stock is toggled OFF via /shopstock off.
function availableStock(excludeChannelId = null) {
  if (data.shopStockEnabled === false) return 0;
  return Math.max(0, data.stock - reservedStock(excludeChannelId));
}

function reservedSubSellerStock(excludeChannelId = null) {
  return data.queue
    .filter((e) => !excludeChannelId || e.channelId !== excludeChannelId)
    .reduce((sum, e) => sum + entrySubSellerReserve(e), 0);
}

function availableSubSellerStock(excludeChannelId = null) {
  const onlineBalancesSum = getSubSellerBalances().reduce((sum, b) => {
    const stk = Math.max(0, Number(b && b.stock) || 0);
    if (stk <= 0) return sum;
    if (getSubSellerStatus(b.userId).status === 'offline') return sum;
    return sum + stk;
  }, 0);
  const pool = Math.max(0, Number(data.subSellerPoolStock) || 0);
  return Math.max(0, onlineBalancesSum + pool - reservedSubSellerStock(excludeChannelId));
}

function totalAvailableRobux(excludeChannelId = null) {
  return availableStock(excludeChannelId) + availableSubSellerStock(excludeChannelId);
}

// Splits a Robux order across Shop Stock first, then Sub-Seller Stock for any shortfall.
function computeRobuxAllocation(amount, excludeChannelId = null) {
  const cleanAmt = Math.max(0, Math.floor(Number(amount) || 0));
  const availShop = availableStock(excludeChannelId);
  const availSub = availableSubSellerStock(excludeChannelId);
  const totalAvail = availShop + availSub;

  if (cleanAmt <= availShop) {
    return {
      enough: true,
      available: totalAvail,
      shopAmount: cleanAmt,
      subSellerAmount: 0,
      isSubSeller: false,
      isSplitOrder: false,
    };
  }
  if (availShop <= 0 && availSub >= cleanAmt) {
    return {
      enough: true,
      available: totalAvail,
      shopAmount: 0,
      subSellerAmount: cleanAmt,
      isSubSeller: true,
      isSplitOrder: false,
    };
  }
  if (cleanAmt <= totalAvail && availSub > 0) {
    const subAmt = cleanAmt - availShop;
    return {
      enough: true,
      available: totalAvail,
      shopAmount: availShop,
      subSellerAmount: subAmt,
      isSubSeller: true,
      isSplitOrder: availShop > 0 && subAmt > 0,
    };
  }

  return {
    enough: false,
    available: totalAvail,
    shopAmount: 0,
    subSellerAmount: 0,
    isSubSeller: false,
    isSplitOrder: false,
  };
}

function notEnoughStockMessage(available) {
  const maxPool = (data.stock || 0) + (data.subSellerStock || 0);
  const note = maxPool > available ? ' right now (the rest is reserved for orders already in the queue)' : '';
  return `Not enough stock. We only have **${available.toLocaleString()}** Robux available${note}.`;
}

// Counts active (non-held, not yet deducted) gift card orders in the queue for an item.
function reservedGiftCardStock(itemOrId, excludeChannelId = null) {
  if (!itemOrId) return 0;
  const itemId = typeof itemOrId === 'object' ? itemOrId.id : String(itemOrId);
  const itemName = typeof itemOrId === 'object' ? String(itemOrId.name || '').trim().toLowerCase() : '';
  return data.queue.filter((e) => {
    if (e.type !== 'giftcard' || e.onHold || e._stockDeducted) return false;
    if (excludeChannelId && e.channelId === excludeChannelId) return false;
    if (e.itemId && itemId && e.itemId === itemId) return true;
    return !e.itemId && itemName && String(e.label || '').trim().toLowerCase() === itemName;
  }).length;
}

// Remaining gift card stock after subtracting active reserved orders in the queue.
// Returns Infinity for unlimited-stock items (stock == null).
function availableGiftCardStock(item, excludeChannelId = null) {
  if (!item || item.active === false) return 0;
  if (item.stock == null) return Infinity;
  return Math.max(0, Number(item.stock) - reservedGiftCardStock(item, excludeChannelId));
}

module.exports = {
  refreshQueue,
  removeFromQueue,
  queueReservedStock,
  reservedStock,
  availableStock,
  reservedSubSellerStock,
  availableSubSellerStock,
  totalAvailableRobux,
  computeRobuxAllocation,
  notEnoughStockMessage,
  reservedGiftCardStock,
  availableGiftCardStock,
};