// /subseller -> Staff forwards a buyer's order details (username, account name, Robux, price)
// to SUB_SELLER_CHANNEL_ID so sub-sellers can fulfill external-stock orders cleanly without hassle.
const path = require('path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  Events,
  FileUploadBuilder,
  LabelBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { COLOR, CURRENCY, SUB_SELLER_CHANNEL_ID, SUB_SELLER_ROLE_ID, AUDIT_CHANNEL_ID, STAFF_ROLE_ID } = require('../config');
const client = require('../core/client');
const {
  data,
  saveData,
  robuxPrice,
  formatPeso,
  formatPrice,
  orderPriceText,
  getSubSellerBalances,
  setSubSellerBalance,
  getSubSellerStatus,
  setSubSellerStatus,
  deductSubSellerStock,
  getSubSellerRate,
  setSubSellerRate,
  setDefaultSubSellerRate,
  recordSubSellerPayout,
  getSubSellerLedger,
  settleSubSellerPayouts,
  SUB_SELLER_MARKUP,
  getSubSellerCustomerRate,
} = require('../core/data');
const { EPHEMERAL, isStaff, orderLabel } = require('../core/helpers');
const { refreshQueue, availableSubSellerStock, reservedSubSellerStock } = require('../core/queue');
const { isPaid, stageFromEmbed } = require('../core/ticket');
const { markSent, PAYMENT_REQUIRED_MESSAGE } = require('../core/orderActions');
const { postStockBoard } = require('./stock');

const commands = [
  new SlashCommandBuilder()
    .setName('subseller')
    .setDescription('Staff only: forward buyer order details to the sub-seller channel')
    .addUserOption((o) =>
      o
        .setName('seller')
        .setDescription('Sub-seller to assign and ping (optional)')
        .setRequired(false)
    )
    .addNumberOption((o) =>
      o
        .setName('payout')
        .setDescription('Sub-seller payout/price in PHP if different from customer price (optional)')
        .setRequired(false)
        .setMinValue(0)
    )
    .addStringOption((o) =>
      o
        .setName('note')
        .setDescription('Extra instructions for the sub-seller (optional)')
        .setRequired(false)
        .setMaxLength(300)
    )
    .addBooleanOption((o) =>
      o
        .setName('use_shop_stock')
        .setDescription('Deduct from your own shop stock? (default: false = uses sub-seller stock)')
        .setRequired(false)
    )
    .addStringOption((o) =>
      o
        .setName('username')
        .setDescription('Manual override for buyer Roblox @username (optional)')
        .setRequired(false)
        .setMaxLength(60)
    )
    .addStringOption((o) =>
      o
        .setName('account_name')
        .setDescription('Manual override for buyer Account Name / Display Name (optional)')
        .setRequired(false)
        .setMaxLength(60)
    )
    .addIntegerOption((o) =>
      o
        .setName('robux')
        .setDescription('Manual override for Robux amount (optional)')
        .setRequired(false)
        .setMinValue(1)
    )
    .addNumberOption((o) =>
      o
        .setName('price')
        .setDescription('Manual override for customer price in PHP (optional)')
        .setRequired(false)
        .setMinValue(0)
    ),
  new SlashCommandBuilder()
    .setName('mystock')
    .setDescription('Sub-sellers & staff: view or update your available Robux stock')
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('View your Robux stock and sub-seller pool total')
    )
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Set your available Robux stock')
        .addIntegerOption((o) =>
          o
            .setName('amount')
            .setDescription('Exact Robux stock you currently have available')
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(10000000)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add Robux to your current sub-seller stock')
        .addIntegerOption((o) =>
          o
            .setName('amount')
            .setDescription('Robux amount to add')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(10000000)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Subtract Robux from your current sub-seller stock')
        .addIntegerOption((o) =>
          o
            .setName('amount')
            .setDescription('Robux amount to subtract')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(10000000)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('rate')
        .setDescription('Set your own supplier rate per 100 Robux (+₱2 shop fee added for buyers)')
        .addNumberOption((o) =>
          o
            .setName('rate_per_100')
            .setDescription(`Your payout rate per 100 R$ in ${CURRENCY} (e.g. 40 → buyers pay 42)`)
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(1000)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('roster')
        .setDescription('Staff only: post or refresh the live Sub-Seller Stock Roster in #sub-seller-channel')
    ),
  new SlashCommandBuilder()
    .setName('subduty')
    .setDescription('Sub-sellers & staff: set availability status (staff only for offline)')
    .addSubcommand((sub) =>
      sub
        .setName('ready')
        .setDescription('Mark Ready (staff can pass a seller to turn them back online)')
        .addUserOption((o) =>
          o.setName('seller').setDescription('Staff only: sub-seller to mark Ready').setRequired(false)
        )
        .addStringOption((o) =>
          o.setName('note').setDescription('Optional note (e.g. Fast online now)').setRequired(false).setMaxLength(100)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('busy')
        .setDescription('Mark Busy / Slow (only pinged if no Ready seller can cover)')
        .addUserOption((o) =>
          o.setName('seller').setDescription('Staff only: sub-seller to mark Busy').setRequired(false)
        )
        .addStringOption((o) =>
          o.setName('note').setDescription('Optional note (e.g. Slow replies, in class)').setRequired(false).setMaxLength(100)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('offline')
        .setDescription('Staff only: turn a sub-seller Offline (hides their stock from buyers & pings)')
        .addUserOption((o) =>
          o.setName('seller').setDescription('Sub-seller to turn Offline (leave blank for yourself)').setRequired(false)
        )
        .addStringOption((o) =>
          o.setName('note').setDescription('Optional note (e.g. Not available right now)').setRequired(false).setMaxLength(100)
        )
    )
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('View availability status of all sub-sellers')
    ),
  new SlashCommandBuilder()
    .setName('mypayout')
    .setDescription('Sub-sellers & staff: view your pending payout earnings, supplier rate, and order breakdown'),
  new SlashCommandBuilder()
    .setName('payouts')
    .setDescription('Staff only: manage sub-seller supplier rates, unpaid payouts, profit margins, and settlements')
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('View pending sub-seller payouts, profit margins, and rates')
        .addUserOption((o) =>
          o.setName('seller').setDescription('View detailed ledger for one sub-seller (optional)').setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('rate')
        .setDescription('Set a sub-seller’s supplier rate per 100 Robux')
        .addUserOption((o) =>
          o.setName('seller').setDescription('Sub-seller user').setRequired(true)
        )
        .addNumberOption((o) =>
          o
            .setName('rate_per_100')
            .setDescription(`Supplier rate per 100 R$ in ${CURRENCY} (0 = remove custom rate)`)
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(1000)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('default_rate')
        .setDescription('Set a fallback default supplier rate per 100 Robux for sub-sellers without a custom rate')
        .addNumberOption((o) =>
          o
            .setName('rate_per_100')
            .setDescription(`Default supplier rate per 100 R$ in ${CURRENCY} (0 = clear default)`)
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(1000)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('settle')
        .setDescription('Mark all pending payouts for a sub-seller as paid and log settlement')
        .addUserOption((o) =>
          o.setName('seller').setDescription('Sub-seller to pay / settle').setRequired(true)
        )
        .addStringOption((o) =>
          o.setName('note').setDescription('Optional payment ref or GCash note').setRequired(false).setMaxLength(150)
        )
        .addAttachmentOption((o) =>
          o.setName('proof').setDescription('Optional GCash/Maya payout receipt screenshot').setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('reset')
        .setDescription('Reset/clear a sub-seller’s pending payout to ₱0 after staff has paid them')
        .addUserOption((o) =>
          o.setName('seller').setDescription('Sub-seller whose payout was paid').setRequired(true)
        )
        .addStringOption((o) =>
          o.setName('note').setDescription('Optional payment ref or note').setRequired(false).setMaxLength(150)
        )
    ),
];

const STATUS_META = {
  ready: { emoji: '🟢', label: 'Ready' },
  busy: { emoji: '🟡', label: 'Busy' },
  offline: { emoji: '🌙', label: 'Offline' },
};

function statusBadge(userId) {
  const st = getSubSellerStatus(userId);
  const meta = STATUS_META[st.status] || STATUS_META.ready;
  return { ...meta, status: st.status, note: st.note };
}

function getEligibleSubSellers(requiredAmount) {
  const amt = Math.max(0, Math.floor(Number(requiredAmount) || 0));
  const balances = getSubSellerBalances();
  const canCover = [];
  const partial = [];
  for (const b of balances) {
    const stk = Math.max(0, Number(b.stock) || 0);
    if (stk <= 0) continue;
    const st = getSubSellerStatus(b.userId);
    const enriched = { ...b, availability: st.status, statusNote: st.note };
    if (amt > 0 && stk >= amt) canCover.push(enriched);
    else partial.push(enriched);
  }
  const rankOrder = { ready: 0, busy: 1, offline: 2 };
  const sorter = (a, b) =>
    (rankOrder[a.availability] ?? 0) - (rankOrder[b.availability] ?? 0) ||
    (Number(b.stock) || 0) - (Number(a.stock) || 0);
  canCover.sort(sorter);
  partial.sort(sorter);

  const readyCover = canCover.filter((b) => b.availability === 'ready');
  const busyCover = canCover.filter((b) => b.availability === 'busy');
  const onlinePartial = partial.filter((b) => b.availability !== 'offline');

  return {
    canCover,
    partial,
    readyCover,
    busyCover,
    onlinePartial,
  };
}

function buildSubSellerRosterPayload() {
  const balances = getSubSellerBalances();
  const totalSub = data.subSellerStock || 0;
  const availSub = availableSubSellerStock();
  const reservedSub = reservedSubSellerStock();
  const pool = Math.max(0, Number(data.subSellerPoolStock) || 0);

  const activeLines = balances
    .filter((b) => (Number(b.stock) || 0) > 0)
    .map((b) => {
      const badge = statusBadge(b.userId);
      const rateInfo = getSubSellerCustomerRate(b.userId);
      const rateBadge =
        rateInfo.supplierRate != null
          ? ` • \`${CURRENCY}${rateInfo.supplierRate} → ${CURRENCY}${rateInfo.customerRate}/100\``
          : '';
      const updated = b.updatedAt ? ` *(<t:${Math.floor(b.updatedAt / 1000)}:R>)*` : '';
      const noteText = badge.note ? ` — *"${badge.note}"*` : '';
      return `${badge.emoji} <@${b.userId}> \`${badge.label}\` — **${Number(b.stock).toLocaleString()} R$**${rateBadge}${noteText}${updated}`;
    });

  const emptySellers = balances.filter((b) => (Number(b.stock) || 0) <= 0);
  if (emptySellers.length > 0) {
    activeLines.push(
      `⚫ **Out of Stock:** ${emptySellers
        .slice(0, 10)
        .map((b) => `${statusBadge(b.userId).emoji} <@${b.userId}>`)
        .join(', ')}` + (emptySellers.length > 10 ? ` *+${emptySellers.length - 10} more*` : '')
    );
  }

  if (pool > 0) {
    activeLines.push(`📦 **General / Unassigned Pool:** **${pool.toLocaleString()} R$**`);
  }

  const pendingOrders = Object.values(data.subSellerOrders || {}).filter((o) => o && o.status !== 'delivered');

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('📊  Live Sub-Seller Stock Roster')
    .setDescription(
      activeLines.length > 0
        ? activeLines.join('\n').slice(0, 3900)
        : '*No sub-seller stock recorded yet. Click **Update My Stock** below or run `/mystock set`!*'
    )
    .addFields(
      {
        name: 'Available Pool',
        value: `**${availSub.toLocaleString()} R$**`,
        inline: true,
      },
      {
        name: 'Reserved in Queue',
        value: `**${reservedSub.toLocaleString()} R$**`,
        inline: true,
      },
      {
        name: 'Total / Pending',
        value: `**${totalSub.toLocaleString()} R$** • \`${pendingOrders.length}\` pending`,
        inline: true,
      }
    )
    .setFooter({ text: 'Private to #sub-seller-channel • Use /subduty or buttons below' })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('subseller_roster_mystock')
      .setLabel('Update Stock & Rate')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('subseller_roster_duty')
      .setLabel('Toggle Status (🟢/🟡/🌙)')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('open_subseller_help')
      .setLabel('Help / Payouts')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('subseller_roster_refresh')
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

let refreshingRoster = false;
async function refreshSubSellerRoster({ repost = false } = {}) {
  try {
    require('./statschannels').refreshStatChannels().catch(() => {});
  } catch {}
  if (!SUB_SELLER_CHANNEL_ID || refreshingRoster) return null;
  refreshingRoster = true;
  try {
    const subChannel = await client.channels.fetch(SUB_SELLER_CHANNEL_ID).catch(() => null);
    if (!subChannel) return null;

    const payload = buildSubSellerRosterPayload();

    if (!repost && data.subSellerRosterMessageId) {
      const existingMsg = await subChannel.messages.fetch(data.subSellerRosterMessageId).catch(() => null);
      if (existingMsg) {
        await existingMsg.edit(payload);
        return existingMsg;
      }
    }

    if (repost && data.subSellerRosterMessageId) {
      const oldMsg = await subChannel.messages.fetch(data.subSellerRosterMessageId).catch(() => null);
      if (oldMsg) await oldMsg.delete().catch(() => {});
    }

    const posted = await subChannel.send(payload);
    data.subSellerRosterMessageId = posted.id;
    saveData();
    return posted;
  } catch (err) {
    console.warn('[subseller] Could not refresh sub-seller roster:', err.message || err);
    return null;
  } finally {
    refreshingRoster = false;
  }
}

function cleanFieldValue(val) {
  return String(val || '')
    .replace(/```\n?/g, '')
    .trim();
}

async function resolveTicketDetails(channel) {
  if (!channel) {
    return {
      isTicket: false,
      entry: null,
      mainMsgId: null,
      embed: null,
      orderId: 'MANUAL',
      accountName: '',
      username: '',
      amount: 0,
      itemText: '',
      priceValue: null,
      priceText: '',
    };
  }
  const isTicket = (channel.topic || '').startsWith('ticket:');
  const entry = data.queue.find((e) => e.channelId === channel.id) || null;
  const logEntry = !entry ? (data.ordersLog || []).find((o) => o.channelId === channel.id) || null : null;

  let embed = null;
  let mainMsgId = (entry && entry.messageId) || null;
  if (isTicket) {
    let mainMsg = null;
    if (entry && entry.messageId) {
      mainMsg = await channel.messages.fetch({ message: entry.messageId, force: true }).catch(() => null);
    }
    if (!mainMsg) {
      const msgs = await channel.messages.fetch({ limit: 15 }).catch(() => null);
      if (msgs) {
        mainMsg = msgs.find(
          (m) =>
            m.embeds &&
            m.embeds.length > 0 &&
            (m.embeds[0].data?.fields || m.embeds[0].fields || []).some(
              (f) => f.name === 'Order ID' || f.name === 'Queue Position'
            )
        );
      }
    }
    if (mainMsg && mainMsg.embeds.length > 0) {
      mainMsgId = mainMsg.id;
      embed = mainMsg.embeds[0];
    }
  }

  const fields = embed ? (embed.data?.fields || embed.fields || []) : [];
  const getField = (name) => {
    const match = fields.find((f) => f.name === name);
    return match ? cleanFieldValue(match.value) : '';
  };

  const orderIdRaw = (entry && entry.orderId) || (logEntry && logEntry.orderId) || getField('Order ID') || 'MANUAL';
  const orderId = orderIdRaw.replace(/[`#]/g, '').trim() || 'MANUAL';

  const accountName =
    (entry && entry.name) ||
    getField('Account Name') ||
    getField('In-game name') ||
    getField('Recipient') ||
    '';

  const username =
    (entry && entry.username) ||
    (logEntry && logEntry.username) ||
    getField('Account Username') ||
    getField('Recipient') ||
    getField('User ID') ||
    getField('Player ID') ||
    getField('UID') ||
    '';

  let amount = 0;
  if (entry && typeof entry.amount === 'number' && entry.amount > 0) {
    amount = entry.amount;
  } else if (logEntry && typeof logEntry.amount === 'number' && logEntry.amount > 0) {
    amount = logEntry.amount;
  } else {
    const robuxStr = getField('Robux Amount').replace(/,/g, '');
    if (/^\d+$/.test(robuxStr)) amount = Number(robuxStr);
  }

  let itemText = '';
  if (amount > 0) {
    itemText = `${amount.toLocaleString()} Robux`;
  } else if (entry) {
    itemText = orderLabel(entry);
  } else if (logEntry) {
    itemText = logEntry.label || 'Order';
  } else if (getField('Package')) {
    const g = getField('Game');
    itemText = g ? `${g} - ${getField('Package')}` : getField('Package');
  }

  let priceValue = null;
  let priceText = '';
  if (entry && typeof entry.price === 'number') {
    priceValue = entry.price;
    priceText = orderPriceText(entry);
  } else if (logEntry && typeof logEntry.price === 'number') {
    priceValue = logEntry.price;
    priceText = formatPeso(logEntry.price);
  } else {
    const rawPrice = getField('Price').split('\n')[0].trim();
    const numMatch = rawPrice.replace(/,/g, '').match(/([0-9]+(?:\.[0-9]+)?)/);
    if (numMatch) {
      priceValue = parseFloat(numMatch[1]);
      priceText = formatPeso(priceValue);
    }
  }

  return {
    isTicket,
    entry,
    mainMsgId,
    embed,
    orderId,
    accountName,
    username,
    amount,
    itemText,
    priceValue,
    priceText,
  };
}

function getSplitProgress(record) {
  const splits = Array.isArray(record?.splits) ? record.splits : [];
  const total = Math.max(0, Number(record?.amount) || 0);
  const claimedOrSent = splits.reduce((sum, s) => sum + (Number(s.amount) || 0), 0);
  const sentTotal = splits
    .filter((s) => s.status === 'sent')
    .reduce((sum, s) => sum + (Number(s.amount) || 0), 0);
  const unclaimed = Math.max(0, total - claimedOrSent);
  const remainingToDeliver = Math.max(0, total - sentTotal);
  return { splits, total, claimedOrSent, sentTotal, unclaimed, remainingToDeliver };
}

function buildSubSellerEmbed(record) {
  const isDelivered = record.status === 'delivered';
  const splits = Array.isArray(record.splits) ? record.splits : [];
  const hasSplits = splits.length > 0;
  const isClaimed = !isDelivered && (Boolean(record.claimedById) || hasSplits);
  const payoutText =
    typeof record.payout === 'number'
      ? formatPeso(record.payout)
      : record.priceText || formatPeso(record.priceValue || 0);

  const splitProg = getSplitProgress(record);
  const statusText = isDelivered
    ? hasSplits
      ? `Completed across ${splits.length} split deliveries`
      : `Sent by <@${record.deliveredById}>`
    : hasSplits
    ? `Split In Progress (${splitProg.sentTotal.toLocaleString()} / ${splitProg.total.toLocaleString()} R$ sent • ${splitProg.unclaimed.toLocaleString()} R$ unclaimed)`
    : isClaimed
    ? `Claimed by <@${record.claimedById}> — In Progress`
    : 'Pending Delivery';

  let stockMatchLine = null;
  if (!isDelivered && !record.useShopStock && record.amount > 0) {
    const targetNeeded = hasSplits ? splitProg.unclaimed : record.amount;
    if (targetNeeded > 0) {
      const { canCover, partial } = getEligibleSubSellers(targetNeeded);
      if (canCover.length > 0) {
        const list = canCover
          .slice(0, 6)
          .map((b) => `${(STATUS_META[b.availability] || STATUS_META.ready).emoji} <@${b.userId}> (${Number(b.stock).toLocaleString()} R$)`)
          .join(', ');
        stockMatchLine = `• **Have Enough Stock:** ${list}${canCover.length > 6 ? ` *+${canCover.length - 6} more*` : ''}`;
      } else if (partial.length > 0) {
        const list = partial
          .slice(0, 5)
          .map((b) => `${(STATUS_META[b.availability] || STATUS_META.ready).emoji} <@${b.userId}> (${Number(b.stock).toLocaleString()} R$)`)
          .join(', ');
        stockMatchLine = `• **Stock Match:** 🟡 No single seller has ${targetNeeded.toLocaleString()} R$ (Use **Claim Partial**: ${list})`;
      }
    }
  }

  let splitLines = null;
  if (hasSplits) {
    const itemLines = splits.map((s) => {
      const badge = s.status === 'sent' ? '✅ Sent' : '⏳ Claimed';
      return `  ${badge} — <@${s.userId}>: **${Number(s.amount).toLocaleString()} R$**`;
    });
    if (!isDelivered && splitProg.unclaimed > 0) {
      itemLines.push(`  ⚪ Unclaimed: **${splitProg.unclaimed.toLocaleString()} R$**`);
    }
    splitLines = `• **Split Claims (${splitProg.claimedOrSent.toLocaleString()} / ${splitProg.total.toLocaleString()} R$):**\n${itemLines.join('\n')}`;
  }

  const lines = [
    `• **Order ID:** \`#${record.orderId}\``,
    record.ticketChannelId ? `• **Ticket:** <#${record.ticketChannelId}>` : null,
    record.isSplitOrder
      ? `• **Item / Robux:** **${record.itemText}** *(Split Order: ${(record.shopAmount || 0).toLocaleString()} R$ Shop + ${(record.amount || 0).toLocaleString()} R$ Sub-Seller of ${(record.totalOrderAmount || record.amount || 0).toLocaleString()} R$)*`
      : `• **Item / Robux:** **${record.itemText}**`,
    record.isSplitOrder
      ? `• **Sub-Seller Portion Price:** **${record.priceText || formatPeso(record.priceValue || 0)}**`
      : `• **Order Price:** **${record.priceText || formatPeso(record.priceValue || 0)}**`,
    typeof record.payout === 'number' ? `• **Sub-Seller Payout:** **${payoutText}**` : null,
    record.subSellerId ? `• **Assigned Sub-Seller:** <@${record.subSellerId}>` : null,
    stockMatchLine,
    !hasSplits && isClaimed ? `• **Claimed By:** <@${record.claimedById}>` : null,
    splitLines,
    `• **Stock Source:** ${record.useShopStock ? 'Shop Stock' : 'Sub-Seller Stock (Shop stock not deducted)'}`,
    record.note ? `• **Note:** ${record.note}` : null,
    `• **Forwarded by:** <@${record.forwardedById}>`,
    `• **Status:** ${statusText}`,
  ].filter(Boolean);

  const embedColor = isDelivered ? 0x00c853 : isClaimed ? 0xff9900 : COLOR;
  const embedTitle = isDelivered
    ? `Sub-Seller Order Sent (#${record.orderId})`
    : hasSplits
    ? `Sub-Seller Split Order (#${record.orderId})`
    : isClaimed
    ? `Sub-Seller Order Claimed (#${record.orderId})`
    : `Sub-Seller Order (#${record.orderId})`;

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setTitle(embedTitle)
    .setDescription(lines.join('\n'))
    .addFields(
      {
        name: 'Account Username (tap to copy)',
        value: `\`\`\`\n${record.username || '-'}\n\`\`\``,
        inline: true,
      },
      {
        name: 'Account Name (tap to copy)',
        value: `\`\`\`\n${record.accountName || '-'}\n\`\`\``,
        inline: true,
      }
    )
    .setFooter({ text: `Order #${record.orderId} • Reveux Sub-Seller Dispatch` })
    .setTimestamp(record.createdAt || Date.now());

  return embed;
}

function buildSubSellerButtons(recordOrId, delivered = false) {
  const isObj = recordOrId && typeof recordOrId === 'object';
  const recordId = isObj ? recordOrId.id : recordOrId;
  const isDelivered = isObj ? recordOrId.status === 'delivered' : Boolean(delivered);
  const splits = isObj && Array.isArray(recordOrId.splits) ? recordOrId.splits : [];
  const hasSplits = splits.length > 0;
  const isClaimed = isObj ? !isDelivered && Boolean(recordOrId.claimedById) : false;
  const canSplitClaim = isObj ? !isDelivered && !recordOrId.claimedById && Number(recordOrId.amount) > 1 && !recordOrId.useShopStock : false;
  const splitProg = isObj ? getSplitProgress(recordOrId) : { unclaimed: 0 };

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`subseller_copy:${recordId}`)
      .setLabel('Copy Info')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`subseller_claim:${recordId}`)
      .setLabel(isClaimed ? 'Unclaim' : 'Claim')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(isDelivered || hasSplits)
  );

  if (canSplitClaim) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`subseller_split:${recordId}`)
        .setLabel(hasSplits && splitProg.unclaimed === 0 ? 'My Split' : 'Claim Partial')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(isDelivered)
    );
  }

  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`subseller_sent:${recordId}`)
      .setLabel(hasSplits ? 'Send My Split' : 'Sent')
      .setStyle(ButtonStyle.Success)
      .setDisabled(isDelivered)
  );

  return row;
}

function isAuthorizedSubSeller(member, userId, record) {
  if (!member) return false;
  if (isStaff(member)) return true;
  if (SUB_SELLER_ROLE_ID && member.roles.cache.has(SUB_SELLER_ROLE_ID)) return true;
  if (record && record.subSellerId && userId === record.subSellerId) return true;
  return false;
}

async function fetchTargetTicketMessage(record) {
  if (!record || !record.ticketChannelId) return { error: 'No ticket channel is linked to this sub-seller order.' };
  const ticketChannel = await client.channels.fetch(record.ticketChannelId).catch(() => null);
  if (!ticketChannel) {
    return { error: `Ticket channel (<#${record.ticketChannelId}>) no longer exists or could not be found.` };
  }

  let mainMsg = null;
  const entry = data.queue.find((e) => e.channelId === ticketChannel.id) || null;
  const targetMsgId = record.ticketMessageId || (entry && entry.messageId) || null;

  if (targetMsgId) {
    mainMsg = await ticketChannel.messages.fetch({ message: targetMsgId, force: true }).catch(() => null);
  }
  if (!mainMsg) {
    const msgs = await ticketChannel.messages.fetch({ limit: 15 }).catch(() => null);
    if (msgs) {
      mainMsg = msgs.find(
        (m) =>
          m.embeds &&
          m.embeds.length > 0 &&
          (m.embeds[0].data?.fields || m.embeds[0].fields || []).some(
            (f) => f.name === 'Order ID' || f.name === 'Queue Position'
          )
      );
    }
  }
  if (!mainMsg || !mainMsg.embeds.length) {
    return { error: `Could not find the main order embed inside <#${ticketChannel.id}>.`, ticketChannel };
  }

  return { ticketChannel, mainMsg, entry };
}

async function forwardTicketToSubSeller(channel, forwardedByUser, opts = {}) {
  if (!SUB_SELLER_CHANNEL_ID) {
    return { error: '⚠️ `SUB_SELLER_CHANNEL_ID` is not configured.' };
  }

  const {
    sellerUser = null,
    payoutOpt = null,
    noteOpt = '',
    useShopStock = false,
    usernameOpt = '',
    accountNameOpt = '',
    robuxOpt = null,
    priceOpt = null,
    planSliceIndex = null,
    skipAutoFlags = false,
  } = opts;

  const resolved = await resolveTicketDetails(channel);

  const isSplitForward = Boolean(
    resolved.entry && resolved.entry.isSplitOrder && resolved.entry.subSellerAmount > 0 && robuxOpt === null
  );
  const username = usernameOpt || resolved.username;
  const accountName = accountNameOpt || resolved.accountName || username;
  const amount = robuxOpt !== null
    ? robuxOpt
    : isSplitForward
    ? resolved.entry.subSellerAmount
    : resolved.amount;
  const itemText = robuxOpt
    ? `${robuxOpt.toLocaleString()} Robux`
    : isSplitForward
    ? `${amount.toLocaleString()} Robux`
    : resolved.itemText || (amount > 0 ? `${amount.toLocaleString()} Robux` : '');

  let priceValue;
  let priceText;
  if (priceOpt !== null) {
    priceValue = priceOpt;
    priceText = formatPeso(priceValue);
  } else if (isSplitForward) {
    const subtotal = Math.max(0, (resolved.entry.price || 0) - (resolved.entry.expressFee || 0));
    priceValue =
      resolved.entry.amount > 0 && subtotal > 0
        ? Math.round(subtotal * (amount / resolved.entry.amount) * 100) / 100
        : robuxPrice(amount);
    priceText = formatPeso(priceValue);
  } else {
    priceValue = resolved.priceValue;
    priceText = resolved.priceText;
  }

  if (!username || !itemText || !priceText) {
    return {
      error:
        '⚠️ Missing buyer details. Run `/subseller` inside a ticket channel, or provide `username`, `robux`, and `price` manually.',
    };
  }

  const subChannel = await client.channels.fetch(SUB_SELLER_CHANNEL_ID).catch(() => null);
  if (!subChannel) {
    return {
      error: `⚠️ Could not access the sub-seller channel (<#${SUB_SELLER_CHANNEL_ID}>). Check the channel ID and bot permissions.`,
    };
  }

  const recordId = `${resolved.isTicket && channel ? channel.id : 'manual'}_${Date.now().toString(36)}`;
  const record = {
    id: recordId,
    orderId: resolved.orderId,
    ticketChannelId: resolved.isTicket && channel ? channel.id : null,
    ticketMessageId: resolved.mainMsgId || null,
    username,
    accountName,
    amount: amount || 0,
    itemText,
    priceValue: priceValue || 0,
    priceText,
    isSplitOrder: isSplitForward,
    shopAmount: isSplitForward ? resolved.entry.shopAmount || 0 : 0,
    totalOrderAmount: isSplitForward ? resolved.entry.amount || amount || 0 : amount || 0,
    payout: payoutOpt !== null ? payoutOpt : null,
    note: noteOpt,
    subSellerId: sellerUser ? sellerUser.id : null,
    subSellerName: sellerUser ? sellerUser.username : null,
    claimedById: null,
    claimedByName: null,
    useShopStock,
    planSliceIndex,
    forwardedById: forwardedByUser.id,
    forwardedByName: forwardedByUser.username,
    status: 'pending',
    deliveredById: null,
    deliveredAt: null,
    channelId: subChannel.id,
    messageId: null,
    createdAt: Date.now(),
  };

  const embed = buildSubSellerEmbed(record);
  const row = buildSubSellerButtons(record);

  const matchInfo = !sellerUser && !useShopStock && amount > 0 ? getEligibleSubSellers(amount) : null;
  let eligibleUsers = [];
  if (matchInfo) {
    if (matchInfo.readyCover.length > 0) {
      eligibleUsers = matchInfo.readyCover.map((b) => b.userId);
    } else if (matchInfo.busyCover.length > 0) {
      eligibleUsers = matchInfo.busyCover.map((b) => b.userId);
    } else if (matchInfo.canCover.length === 0 && matchInfo.onlinePartial.length > 0) {
      eligibleUsers = matchInfo.onlinePartial.map((b) => b.userId);
    }
  }

  const isPartialPing =
    matchInfo && matchInfo.canCover.length === 0 && matchInfo.onlinePartial.length > 0 && eligibleUsers.length > 0;

  const pingContent = sellerUser
    ? `${sellerUser} — New order ready for fulfillment:`
    : eligibleUsers.length > 0
    ? isPartialPing
      ? `${eligibleUsers.map((id) => `<@${id}>`).join(' ')} — Big order (**${amount.toLocaleString()} R$**) ready for **Split Claiming**:`
      : `${eligibleUsers.map((id) => `<@${id}>`).join(' ')} — New order ready (**${amount.toLocaleString()} R$**):`
    : SUB_SELLER_ROLE_ID
    ? `<@&${SUB_SELLER_ROLE_ID}> — New order ready for fulfillment:`
    : undefined;

  const payload = {
    content: pingContent,
    embeds: [embed],
    components: [row],
    allowedMentions: sellerUser
      ? { users: [sellerUser.id] }
      : eligibleUsers.length > 0
      ? { users: eligibleUsers }
      : SUB_SELLER_ROLE_ID
      ? { roles: [SUB_SELLER_ROLE_ID] }
      : { parse: [] },
  };

  let sentMsg;
  try {
    sentMsg = await subChannel.send(payload);
  } catch (err) {
    console.error('[subseller] Failed to post to sub-seller channel:', err);
    return {
      error: `⚠️ Could not post to <#${SUB_SELLER_CHANNEL_ID}>. Make sure I have **Send Messages** and **Embed Links** permissions there.`,
    };
  }

  record.messageId = sentMsg.id;
  if (!data.subSellerOrders || typeof data.subSellerOrders !== 'object') {
    data.subSellerOrders = {};
  }
  data.subSellerOrders[recordId] = record;

  const keys = Object.keys(data.subSellerOrders);
  if (keys.length > 500) {
    for (const oldKey of keys.slice(0, keys.length - 500)) {
      delete data.subSellerOrders[oldKey];
    }
  }

  let stockNote = '';
  if (resolved.entry && !useShopStock && !skipAutoFlags) {
    resolved.entry.isSubSeller = true;
    if (sellerUser) {
      resolved.entry.subSellerId = sellerUser.id;
      resolved.entry.subSellerName = sellerUser.username;
    }
    resolved.entry.subSellerPayout =
      payoutOpt !== null ? payoutOpt : isSplitForward ? priceValue : null;
    resolved.entry.subSellerRecordId = recordId;
    stockNote = isSplitForward
      ? `\n• Split order: **${(resolved.entry.shopAmount || 0).toLocaleString()} R$** shop + **${amount.toLocaleString()} R$** sub-seller.`
      : '\n• Shop stock reservation released (`data.stock` will not be deducted on Sent/Complete).';
  }
  saveData();

  if (resolved.entry && !useShopStock && !skipAutoFlags && channel && channel.guild) {
    await refreshQueue(channel.guild).catch(() => {});
    postStockBoard().catch(() => {});
  }
  refreshSubSellerRoster().catch(() => {});

  const unpaidWarning =
    resolved.embed && !isPaid(EmbedBuilder.from(resolved.embed))
      ? '\n• ⚠️ Payment is not marked Received in this ticket yet — click **Payment Received** so the sub-seller can use **Sent**.'
      : '';

  return {
    record,
    sentMsg,
    subMsg: sentMsg,
    stockNote,
    unpaidWarning,
  };
}

// Dispatches separate sub-seller cards for each slice in entry.subSellerPlan (auto-overflow split orders)
async function forwardSubSellerPlan(channel, forwardedByUser) {
  const entry = data.queue.find((e) => e.channelId === channel.id);
  if (!entry || !Array.isArray(entry.subSellerPlan) || entry.subSellerPlan.length === 0) {
    return { error: 'No sub-seller allocation plan found for this ticket.' };
  }

  const records = [];
  let firstUrl = '';
  const totalSlices = entry.subSellerPlan.length;

  for (let i = 0; i < totalSlices; i++) {
    const slice = entry.subSellerPlan[i];
    if (!slice || slice.sent || slice.recordId) continue;

    const sellerUser = slice.sellerId
      ? { id: slice.sellerId, username: slice.sellerName || 'SubSeller' }
      : null;

    const sliceNote =
      totalSlices > 1
        ? `Auto-split part ${i + 1}/${totalSlices} (${CURRENCY}${slice.supplierRate}/100 R$ supplier rate)`
        : `Assigned order (${CURRENCY}${slice.supplierRate}/100 R$ supplier rate)`;

    const res = await forwardTicketToSubSeller(channel, forwardedByUser, {
      sellerUser,
      robuxOpt: slice.amount,
      priceOpt: slice.customerPrice,
      payoutOpt: slice.payoutAmount,
      noteOpt: sliceNote,
      useShopStock: false,
      planSliceIndex: i,
      skipAutoFlags: true,
    });

    if (res && !res.error && res.record) {
      slice.recordId = res.record.id;
      records.push(res.record);
      if (!firstUrl && res.sentMsg && res.sentMsg.url) firstUrl = res.sentMsg.url;
    }
  }

  if (records.length === 0) {
    return { error: 'Could not dispatch any sub-seller plan cards.' };
  }

  saveData();
  if (channel && channel.guild) {
    await refreshQueue(channel.guild).catch(() => {});
    postStockBoard().catch(() => {});
  }
  refreshSubSellerRoster().catch(() => {});

  return { records, firstUrl };
}

// Cancels any pending/claimed (not yet completed) sub-seller dispatch cards for a ticket
// when staff reassigns the order to a different sub-seller or switches back to Shop Stock.
async function cancelPendingSubSellerCards(ticketChannelId, reason = 'Reassigned by staff', staffUser = null) {
  if (!ticketChannelId || !data.subSellerOrders || typeof data.subSellerOrders !== 'object') {
    return { cancelledCount: 0 };
  }
  let cancelledCount = 0;
  for (const rec of Object.values(data.subSellerOrders)) {
    if (!rec || rec.ticketChannelId !== ticketChannelId) continue;
    if (rec.status === 'completed' || rec.status === 'cancelled') continue;

    rec.status = 'cancelled';
    rec.cancelledAt = Date.now();
    rec.cancelledBy = staffUser ? staffUser.username : 'Staff';
    rec.cancelReason = reason;
    cancelledCount += 1;

    if (rec.channelId && rec.messageId) {
      try {
        const ch = await client.channels.fetch(rec.channelId).catch(() => null);
        if (ch) {
          const msg = await ch.messages.fetch(rec.messageId).catch(() => null);
          if (msg && msg.embeds && msg.embeds.length > 0) {
            const updatedEmbed = EmbedBuilder.from(msg.embeds[0])
              .setColor(0x6e7681)
              .setTitle(`❌  Order Reassigned / Cancelled (#${rec.orderId || 'ORDER'})`)
              .setFooter({
                text: `${reason}${staffUser ? ` by ${staffUser.username}` : ''} • Do not send`,
              })
              .setTimestamp();
            await msg.edit({
              content: `~~${msg.content || ''}~~\n❌ **Cancelled:** ${reason}${staffUser ? ` by ${staffUser}` : ''}. Do **not** deliver this order.`.trim(),
              embeds: [updatedEmbed],
              components: [],
            }).catch(() => {});
          }
        }
      } catch {
        // ignore if message was already deleted
      }
    }
  }
  if (cancelledCount > 0) saveData();
  return { cancelledCount };
}

async function runSubSellerCommand(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can use `/subseller`.',
      flags: EPHEMERAL,
    });
  }

  if (!SUB_SELLER_CHANNEL_ID) {
    return interaction.reply({
      content: '⚠️ `SUB_SELLER_CHANNEL_ID` is not configured.',
      flags: EPHEMERAL,
    });
  }

  const sellerUser = interaction.options.getUser('seller');
  const payoutOpt = interaction.options.getNumber('payout');
  const noteOpt = (interaction.options.getString('note') || '').trim();
  const useShopStock = interaction.options.getBoolean('use_shop_stock') || false;
  const usernameOpt = (interaction.options.getString('username') || '').trim();
  const accountNameOpt = (interaction.options.getString('account_name') || '').trim();
  const robuxOpt = interaction.options.getInteger('robux');
  const priceOpt = interaction.options.getNumber('price');

  await interaction.deferReply({ flags: EPHEMERAL });

  const res = await forwardTicketToSubSeller(interaction.channel, interaction.user, {
    sellerUser,
    payoutOpt,
    noteOpt,
    useShopStock,
    usernameOpt,
    accountNameOpt,
    robuxOpt,
    priceOpt,
  });

  if (res.error) {
    return interaction.editReply({ content: res.error });
  }

  const { record, sentMsg, stockNote, unpaidWarning } = res;
  return interaction.editReply({
    content:
      `Sent order **#${record.orderId}** to <#${SUB_SELLER_CHANNEL_ID}> ([Jump to Message](${sentMsg.url})).\n` +
      `• **Username:** \`${record.username}\`\n` +
      `• **Account Name:** \`${record.accountName}\`\n` +
      `• **Item:** **${record.itemText}** — **${record.priceText}**` +
      (payoutOpt !== null ? ` *(Payout: ${formatPeso(payoutOpt)})*` : '') +
      stockNote +
      unpaidWarning,
  });
}

async function runMyStockCommand(interaction) {
  const authorized = isAuthorizedSubSeller(interaction.member, interaction.user.id, null);
  if (!authorized) {
    return interaction.reply({
      content: 'Only sub-sellers or staff can use `/mystock`.',
      flags: EPHEMERAL,
    });
  }

  const sub = interaction.options.getSubcommand();
  const existing = (data.subSellerBalances && data.subSellerBalances[interaction.user.id]) || null;
  const currentOwn = existing ? Math.max(0, Number(existing.stock) || 0) : 0;

  if (sub === 'rate') {
    const rate = interaction.options.getNumber('rate_per_100');
    const saved = setSubSellerRate(interaction.user.id, interaction.user.username, rate);
    const customerRate = Math.round((saved.ratePer100 + SUB_SELLER_MARKUP) * 100) / 100;
    postStockBoard().catch(() => {});
    refreshSubSellerRoster().catch(() => {});
    return interaction.reply({
      content:
        `✅ Updated your sub-seller rate:\n` +
        `• **Your Payout Rate:** **${CURRENCY}${saved.ratePer100} / 100 R$**\n` +
        `• **Buyer Rate on Stock Board (+${CURRENCY}${SUB_SELLER_MARKUP} shop fee):** **${CURRENCY}${customerRate} / 100 R$**`,
      flags: EPHEMERAL,
    });
  }

  if (sub === 'roster') {
    if (!isStaff(interaction.member)) {
      return interaction.reply({
        content: 'Only staff can post or repost the Sub-Seller Stock Roster.',
        flags: EPHEMERAL,
      });
    }
    if (!SUB_SELLER_CHANNEL_ID) {
      return interaction.reply({
        content: '⚠️ `SUB_SELLER_CHANNEL_ID` is not configured.',
        flags: EPHEMERAL,
      });
    }
    await interaction.deferReply({ flags: EPHEMERAL });
    const msg = await refreshSubSellerRoster({ repost: true });
    if (!msg) {
      return interaction.editReply('⚠️ Could not post the Sub-Seller Stock Roster. Check channel permissions.');
    }
    return interaction.editReply(`✅ Posted live Sub-Seller Stock Roster in <#${SUB_SELLER_CHANNEL_ID}> (${msg.url}).`);
  }

  if (sub === 'set' || sub === 'add' || sub === 'remove') {
    const amt = interaction.options.getInteger('amount');
    let nextStock = currentOwn;
    if (sub === 'set') nextStock = amt;
    else if (sub === 'add') nextStock = currentOwn + amt;
    else if (sub === 'remove') nextStock = Math.max(0, currentOwn - amt);

    setSubSellerBalance(interaction.user.id, interaction.user.username, nextStock);
    postStockBoard().catch(() => {});
    refreshSubSellerRoster().catch(() => {});

    const valueNote = data.rate > 0 ? ` (${formatPrice(nextStock)} at shop rate ${CURRENCY}${data.rate}/100 R$)` : '';
    return interaction.reply({
      content:
        `Updated your sub-seller stock: \`${currentOwn.toLocaleString()} R$\` ➔ **\`${nextStock.toLocaleString()} R$\`**${valueNote}.\n` +
        `• **Total Sub-Seller Stock:** **${(data.subSellerStock || 0).toLocaleString()} R$** *(${availableSubSellerStock().toLocaleString()} R$ available)*`,
      flags: EPHEMERAL,
    });
  }

  // sub === 'view'
  const balances = getSubSellerBalances();
  const totalSub = data.subSellerStock || 0;
  const availSub = availableSubSellerStock();
  const reservedSub = reservedSubSellerStock();
  const pool = Math.max(0, Number(data.subSellerPoolStock) || 0);

  const ownValue = data.rate > 0 ? ` (${formatPrice(currentOwn)} at ${CURRENCY}${data.rate}/100 R$)` : '';
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('Sub-Seller Stock Overview')
    .addFields(
      {
        name: 'Your Stock',
        value: `**${currentOwn.toLocaleString()} R$**${ownValue}`,
        inline: true,
      },
      {
        name: 'Total Sub-Seller Stock',
        value:
          reservedSub > 0
            ? `**${availSub.toLocaleString()} R$** free *(${reservedSub.toLocaleString()} reserved • ${totalSub.toLocaleString()} total)*`
            : `**${totalSub.toLocaleString()} R$**`,
        inline: true,
      },
      {
        name: 'Current Shop Rate',
        value: `**${CURRENCY}${data.rate || 0}** / 100 Robux`,
        inline: true,
      }
    )
    .setTimestamp();

  if (isStaff(interaction.member)) {
    const lines = balances
      .filter((b) => (Number(b.stock) || 0) > 0)
      .map((b) => `${statusBadge(b.userId).emoji} <@${b.userId}>: **${Number(b.stock).toLocaleString()} R$**`);
    if (pool > 0) {
      lines.push(`• *General / Unassigned Pool:* **${pool.toLocaleString()} R$**`);
    }
    embed.addFields({
      name: 'Per-Sub-Seller Breakdown (Staff)',
      value: lines.length > 0 ? lines.join('\n').slice(0, 1024) : 'No sub-seller stock set yet.',
      inline: false,
    });
  }

  return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
}

async function runSubDutyCommand(interaction) {
  if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, null)) {
    return interaction.reply({
      content: 'Only sub-sellers or staff can use `/subduty`.',
      flags: EPHEMERAL,
    });
  }

  const sub = interaction.options.getSubcommand();
  if (sub === 'view') {
    const balances = getSubSellerBalances();
    const seenIds = new Set([
      ...balances.map((b) => b.userId),
      ...Object.keys(data.subSellerStatus || {}),
    ]);
    const lines = [...seenIds].map((uid) => {
      const badge = statusBadge(uid);
      const bal = data.subSellerBalances && data.subSellerBalances[uid];
      const stk = bal ? Math.max(0, Number(bal.stock) || 0) : 0;
      const noteText = badge.note ? ` — *"${badge.note}"*` : '';
      return `${badge.emoji} <@${uid}> \`${badge.label}\` • **${stk.toLocaleString()} R$**${noteText}`;
    });

    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle('🟢  Sub-Seller Availability')
          .setDescription(lines.length > 0 ? lines.join('\n').slice(0, 3900) : '*No sub-sellers recorded yet.*')
          .setFooter({ text: 'Ready sellers are prioritized for dispatch pings' })
          .setTimestamp(),
      ],
      flags: EPHEMERAL,
    });
  }

  const staffUser = isStaff(interaction.member);
  const sellerOpt = interaction.options.getUser('seller');
  const targetUser = sellerOpt || interaction.user;

  if (sub === 'offline' && !staffUser) {
    return interaction.reply({
      content: 'Only staff can turn a sub-seller **Offline**. Use `/subduty busy` if you are slow, or ask staff to turn you offline.',
      flags: EPHEMERAL,
    });
  }

  if (sellerOpt && sellerOpt.id !== interaction.user.id && !staffUser) {
    return interaction.reply({
      content: 'Only staff can change another sub-seller’s availability status.',
      flags: EPHEMERAL,
    });
  }

  if (!staffUser && getSubSellerStatus(interaction.user.id).status === 'offline') {
    return interaction.reply({
      content: '🌙 Your status was set to **Offline** by staff. Please ask staff to run `/subduty ready` when you are back!',
      flags: EPHEMERAL,
    });
  }

  const note = (interaction.options.getString('note') || '').trim();
  setSubSellerStatus(targetUser.id, targetUser.username, sub, note);
  refreshSubSellerRoster().catch(() => {});
  postStockBoard().catch(() => {});

  const meta = STATUS_META[sub] || STATUS_META.ready;
  const noteInfo = note ? `\n> Note: *"${note}"*` : '';
  const whoText = targetUser.id === interaction.user.id ? 'Your' : `${targetUser}'s`;
  const boardNote =
    sub === 'offline'
      ? '\n*(Hidden from public Stock Board, buyer dropdown, and dispatch pings until turned back on by staff.)*'
      : '\n*(Public Stock Board & Live Roster updated.)*';

  return interaction.reply({
    content: `${meta.emoji} ${whoText} sub-seller status is now **${meta.label}**.${noteInfo}${boardNote}`,
    flags: EPHEMERAL,
  });
}

function recordPayoutForDispatch(record, sellerUser, splitSlice = null) {
  if (!record || !sellerUser) return null;
  const robuxAmt = splitSlice ? Number(splitSlice.amount) || 0 : Number(record.amount) || 0;
  const totalOrderRobux = Number(record.amount) || robuxAmt || 1;
  const fullPrice = Number(record.priceValue) || 0;

  let slicePrice = fullPrice;
  let manualSlicePayout = typeof record.payout === 'number' ? record.payout : null;

  if (splitSlice && totalOrderRobux > 0) {
    const ratio = robuxAmt / totalOrderRobux;
    slicePrice = Math.round(fullPrice * ratio * 100) / 100;
    if (typeof manualSlicePayout === 'number') {
      manualSlicePayout = Math.round(manualSlicePayout * ratio * 100) / 100;
    }
  }

  const payoutKey = splitSlice
    ? `${record.id}:split:${sellerUser.id}:${splitSlice.sentAt || splitSlice.claimedAt || Date.now()}`
    : `${record.id}:full:${sellerUser.id}`;

  return recordSubSellerPayout({
    sellerId: sellerUser.id,
    sellerName: sellerUser.username,
    orderId: record.orderId,
    recordId: record.id,
    payoutKey,
    robuxAmount: robuxAmt,
    customerPrice: slicePrice,
    manualPayout: manualSlicePayout,
    useShopStock: Boolean(record.useShopStock),
  });
}

async function runMyPayoutCommand(interaction) {
  if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, null)) {
    return interaction.reply({
      content: 'Only sub-sellers or staff can use `/mypayout`.',
      flags: EPHEMERAL,
    });
  }

  const [ledger] = getSubSellerLedger(interaction.user.id);
  const rateInfo = getSubSellerRate(interaction.user.id);
  const rateLabel =
    rateInfo.ratePer100 != null
      ? `**${CURRENCY}${rateInfo.ratePer100} / 100 R$**${rateInfo.isDefault ? ' *(default rate)*' : ''}`
      : '*Not set yet (ask staff to set via `/payouts rate`)*';

  const recentUnpaid = (ledger?.unsettledEntries || [])
    .slice(-6)
    .reverse()
    .map((p) => {
      const amtText = p.rateMissing ? '*Rate unset*' : `**${formatPeso(p.payoutAmount)}**`;
      return `• \`#${p.orderId}\` — **${p.robuxAmount.toLocaleString()} R$** → ${amtText} *(<t:${Math.floor(p.createdAt / 1000)}:R>)*`;
    });

  const recentSettlements = (data.subSellerSettlements || [])
    .filter((s) => s && s.sellerId === interaction.user.id)
    .slice(-3)
    .reverse()
    .map((s) => `• ✅ **${formatPeso(s.totalPaid)}** (${s.orderCount} orders • ${s.robuxTotal.toLocaleString()} R$) — <t:${Math.floor(s.settledAt / 1000)}:R>`);

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`💰  My Sub-Seller Payouts — ${interaction.user.username}`)
    .addFields(
      {
        name: 'Pending Payout Owed',
        value: `**${formatPeso(ledger?.pendingPayout || 0)}**\n*(${ledger?.pendingOrders || 0} orders • ${(ledger?.pendingRobux || 0).toLocaleString()} R$)*`,
        inline: true,
      },
      {
        name: 'Lifetime Settled',
        value: `**${formatPeso(ledger?.settledPayout || 0)}**\n*(${ledger?.settledOrders || 0} orders • ${(ledger?.settledRobux || 0).toLocaleString()} R$)*`,
        inline: true,
      },
      {
        name: 'Supplier Rate',
        value: rateLabel,
        inline: true,
      },
      {
        name: 'Unsettled Orders (Recent)',
        value: recentUnpaid.length > 0 ? recentUnpaid.join('\n').slice(0, 1024) : '*No unsettled orders right now!*',
        inline: false,
      }
    )
    .setFooter({ text: 'Auto-tracked when you deliver orders in #sub-seller-channel' })
    .setTimestamp();

  if (recentSettlements.length > 0) {
    embed.addFields({
      name: 'Recent Settlements',
      value: recentSettlements.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
}

async function runPayoutsCommand(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can manage `/payouts`.',
      flags: EPHEMERAL,
    });
  }

  const sub = interaction.options.getSubcommand();

  if (sub === 'rate') {
    const seller = interaction.options.getUser('seller');
    const rate = interaction.options.getNumber('rate_per_100');
    const res = setSubSellerRate(seller.id, seller.username, rate);
    postStockBoard().catch(() => {});
    refreshSubSellerRoster().catch(() => {});
    if (!res) {
      return interaction.reply({
        content: `Cleared custom supplier rate for ${seller}. ${
          data.subSellerDefaultRate ? `They will use the default rate (**${CURRENCY}${data.subSellerDefaultRate}/100 R$**).` : ''
        }`,
        flags: EPHEMERAL,
      });
    }
    const custRate = Math.round((res.ratePer100 + SUB_SELLER_MARKUP) * 100) / 100;
    return interaction.reply({
      content: `✅ Set supplier rate for ${seller}: **${CURRENCY}${res.ratePer100}/100 R$** *(Buyer rate: **${CURRENCY}${custRate}/100 R$** with +${CURRENCY}${SUB_SELLER_MARKUP} markup)*.`,
      flags: EPHEMERAL,
    });
  }

  if (sub === 'default_rate') {
    const rate = interaction.options.getNumber('rate_per_100');
    const res = setDefaultSubSellerRate(rate);
    postStockBoard().catch(() => {});
    refreshSubSellerRoster().catch(() => {});
    if (!res) {
      return interaction.reply({
        content: 'Cleared the default sub-seller supplier rate.',
        flags: EPHEMERAL,
      });
    }
    const custRate = Math.round((res + SUB_SELLER_MARKUP) * 100) / 100;
    return interaction.reply({
      content: `✅ Set default sub-seller supplier rate to **${CURRENCY}${res}/100 R$** *(Buyer rate: **${CURRENCY}${custRate}/100 R$**)*.`,
      flags: EPHEMERAL,
    });
  }

  if (sub === 'settle' || sub === 'reset') {
    const seller = interaction.options.getUser('seller');
    const note = (interaction.options.getString('note') || '').trim();
    const proof = sub === 'settle' ? interaction.options.getAttachment('proof') : null;
    if (proof && !(proof.contentType || '').startsWith('image/')) {
      return interaction.reply({
        content: 'Proof attachment must be an image (PNG or JPG).',
        flags: EPHEMERAL,
      });
    }

    await interaction.deferReply({ flags: EPHEMERAL });
    const settled = settleSubSellerPayouts(seller.id, interaction.user, {
      note,
      proofUrl: proof ? proof.url : null,
    });

    if (!settled) {
      return interaction.editReply(`ℹ️ ${seller} has **no unsettled payout orders** right now.`);
    }

    const slipEmbed = new EmbedBuilder()
      .setColor(0x00c853)
      .setTitle('💸  Sub-Seller Payout Settled')
      .setDescription(
        `Your pending sub-seller payouts have been settled by **${interaction.user.username}**!\n\n` +
          `• **Total Paid:** **${formatPeso(settled.totalPaid)}**\n` +
          `• **Orders Settled:** \`${settled.orderCount}\` (${settled.robuxTotal.toLocaleString()} R$)\n` +
          (note ? `• **Note / Ref:** ${note}\n` : '')
      )
      .setFooter({ text: `Settlement #${settled.settlement.id}` })
      .setTimestamp();

    const dmOpts = { embeds: [slipEmbed] };
    if (proof) {
      const ext = (path.extname(proof.name || '') || '.png').toLowerCase();
      const fileName = `payout-proof${ext}`;
      slipEmbed.setImage(`attachment://${fileName}`);
      dmOpts.files = [new AttachmentBuilder(proof.url, { name: fileName })];
    }

    let dmSent = false;
    try {
      await seller.send(dmOpts);
      dmSent = true;
    } catch {
      dmSent = false;
    }

    return interaction.editReply(
      `✅ Settled **${formatPeso(settled.totalPaid)}** for ${seller} (**${settled.orderCount}** orders • **${settled.robuxTotal.toLocaleString()} R$**).` +
        (dmSent ? '\n📩 Sent payout receipt slip via DM.' : '\n*(Could not DM seller — DMs may be closed.)*')
    );
  }

  // sub === 'view'
  const sellerFilter = interaction.options.getUser('seller');
  const rows = getSubSellerLedger(sellerFilter ? sellerFilter.id : null);

  if (sellerFilter) {
    const r = rows[0];
    const rateText =
      r.ratePer100 != null
        ? `${CURRENCY}${r.ratePer100}/100 R$${r.rateIsDefault ? ' *(default)*' : ''}`
        : '*Unset*';
    const orderLines = r.unsettledEntries
      .slice(-10)
      .reverse()
      .map(
        (p) =>
          `• \`#${p.orderId}\` — ${p.robuxAmount.toLocaleString()} R$ • Payout: ${
            p.rateMissing ? '*No rate*' : `**${formatPeso(p.payoutAmount)}**`
          } • Profit: **${formatPeso(p.profitAmount)}**`
      );

    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle(`📒  Sub-Seller Ledger — ${sellerFilter.username}`)
          .addFields(
            { name: 'Pending Payout', value: `**${formatPeso(r.pendingPayout)}** (${r.pendingOrders} orders)`, inline: true },
            { name: 'Pending Shop Profit', value: `**${formatPeso(r.pendingProfit)}**`, inline: true },
            { name: 'Supplier Rate', value: rateText, inline: true },
            { name: 'Total Settled', value: `**${formatPeso(r.settledPayout)}** (${r.settledRobux.toLocaleString()} R$)`, inline: true },
            { name: 'Lifetime Profit', value: `**${formatPeso(r.totalProfit)}**`, inline: true },
            {
              name: 'Unsettled Orders (Latest 10)',
              value: orderLines.length > 0 ? orderLines.join('\n').slice(0, 1024) : '*All caught up — no pending orders!*',
              inline: false,
            }
          )
          .setTimestamp(),
      ],
      flags: EPHEMERAL,
    });
  }

  let totalPendingPayout = 0;
  let totalPendingProfit = 0;
  let totalPendingRevenue = 0;
  let missingRateSellers = 0;

  const lines = rows
    .filter((r) => r.pendingOrders > 0 || r.settledOrders > 0 || r.ratePer100 != null)
    .slice(0, 15)
    .map((r) => {
      totalPendingPayout += r.pendingPayout;
      totalPendingProfit += r.pendingProfit;
      totalPendingRevenue += r.pendingRevenue;
      if (r.rateMissingCount > 0) missingRateSellers += 1;
      const rateBadge = r.ratePer100 != null ? `${CURRENCY}${r.ratePer100}/100` : 'No rate';
      return (
        `• <@${r.sellerId}> \`${rateBadge}\` — Pending: **${formatPeso(r.pendingPayout)}** ` +
        `(${r.pendingOrders} orders • ${r.pendingRobux.toLocaleString()} R$) • Profit: **${formatPeso(r.pendingProfit)}**`
      );
    });

  const defaultNote = data.subSellerDefaultRate
    ? `${CURRENCY}${data.subSellerDefaultRate}/100 R$`
    : '*Not set*';
  const warnNote =
    missingRateSellers > 0
      ? `\n\n⚠️ *${missingRateSellers} seller(s) have deliveries with no supplier rate — run \`/payouts rate\` or \`/payouts default_rate\`.*`
      : '';

  return interaction.reply({
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle('💰  Sub-Seller Payouts & Profit Ledger')
        .setDescription(
          (lines.length > 0 ? lines.join('\n') : '*No sub-seller deliveries logged in the ledger yet.*') + warnNote
        )
        .addFields(
          { name: 'Total Unpaid Payouts', value: `**${formatPeso(Math.round(totalPendingPayout * 100) / 100)}**`, inline: true },
          { name: 'Shop Profit (Unsettled)', value: `**${formatPeso(Math.round(totalPendingProfit * 100) / 100)}**`, inline: true },
          { name: 'Default Rate', value: defaultNote, inline: true }
        )
        .setFooter({ text: 'Use /payouts settle @seller to mark paid' })
        .setTimestamp(),
    ],
    flags: EPHEMERAL,
  });
}

async function handleCopyInfo(interaction) {
  const recordId = interaction.customId.slice('subseller_copy:'.length);
  const record = data.subSellerOrders && data.subSellerOrders[recordId];

  if (!record) {
    return interaction.reply({
      content: 'Order details for this button are no longer cached.',
      flags: EPHEMERAL,
    });
  }

  const modal = new ModalBuilder()
    .setCustomId(`subseller_copy_modal:${recordId}`)
    .setTitle(`Order #${record.orderId}`.slice(0, 45));

  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('copy_username')
        .setLabel('Account Username (tap to copy)')
        .setStyle(TextInputStyle.Short)
        .setValue(String(record.username || '-').slice(0, 100))
        .setRequired(false)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('copy_acc_name')
        .setLabel('Account Name (tap to copy)')
        .setStyle(TextInputStyle.Short)
        .setValue(String(record.accountName || '-').slice(0, 100))
        .setRequired(false)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('copy_item')
        .setLabel('Item / Robux Amount (tap to copy)')
        .setStyle(TextInputStyle.Short)
        .setValue(String(record.itemText || '-').slice(0, 100))
        .setRequired(false)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('copy_price')
        .setLabel('Price (tap to copy)')
        .setStyle(TextInputStyle.Short)
        .setValue(
          String(
            typeof record.payout === 'number'
              ? `${record.priceText} (Payout: ${formatPeso(record.payout)})`
              : record.priceText || '-'
          ).slice(0, 100)
        )
        .setRequired(false)
    )
  );

  return interaction.showModal(modal);
}

async function completeSubSellerCard(
  interaction,
  record,
  proofAttachment = null,
  deliveryNote = '',
  deliveredToTicket = false,
  partialRemainingShop = 0
) {
  record.status = 'delivered';
  record.deliveredById = interaction.user.id;
  record.deliveredByName = interaction.user.username;
  record.deliveredAt = Date.now();
  if (deliveryNote) {
    record.note = record.note ? `${record.note} | Delivery: ${deliveryNote}` : `Delivery: ${deliveryNote}`;
  }
  saveData();

  if (!Array.isArray(record.splits) || record.splits.length === 0) {
    recordPayoutForDispatch(record, interaction.user, null);
  }

  const updatedEmbed = buildSubSellerEmbed(record);
  const updatedRow = buildSubSellerButtons(record);

  let proofFile = null;
  const subPayload = { embeds: [updatedEmbed], components: [updatedRow] };
  if (proofAttachment) {
    const ext = (path.extname(proofAttachment.name || '') || '.png').toLowerCase();
    const proofName = `subseller-proof${ext}`;
    updatedEmbed.setImage(`attachment://${proofName}`);
    proofFile = new AttachmentBuilder(proofAttachment.url, { name: proofName });
    subPayload.files = [proofFile];
  }

  try {
    const msg = await interaction.channel.messages.fetch(record.messageId).catch(() => null);
    if (msg) {
      try {
        await msg.edit(subPayload);
      } catch (uploadErr) {
        if (!proofAttachment) throw uploadErr;
        updatedEmbed.setImage(proofAttachment.url);
        await msg.edit({ embeds: [updatedEmbed], components: [updatedRow] });
      }
    }
  } catch (err) {
    console.warn('[subseller] Could not update sub-seller embed:', err.message || err);
  }

  if (AUDIT_CHANNEL_ID) {
    try {
      const auditChan = await client.channels.fetch(AUDIT_CHANNEL_ID).catch(() => null);
      if (auditChan) {
        const auditEmbed = new EmbedBuilder()
          .setColor(0x00c853)
          .setTitle(`Sub-Seller Sent Order: #${record.orderId}`)
          .setDescription(
            `Sub-seller order **#${record.orderId}** was marked **Sent** by ${interaction.user} (@${interaction.user.username}).\n\n` +
            `• **Username:** \`${record.username}\`\n` +
            `• **Item:** **${record.itemText}** (${record.priceText})\n` +
            (record.ticketChannelId ? `• **Ticket:** <#${record.ticketChannelId}>\n` : '') +
            (deliveryNote ? `• **Note:** ${deliveryNote}\n` : '') +
            (deliveredToTicket
              ? partialRemainingShop > 0
                ? `\nSub-seller proof (${record.itemText}) sent to <#${record.ticketChannelId}> (waiting on **${partialRemainingShop.toLocaleString()} R$** from shop stock).`
                : `\nProof and vouch prompt were automatically sent to <#${record.ticketChannelId}>.`
              : '\nMarked delivered in sub-seller channel.')
          )
          .setTimestamp();

        const auditOpts = {
          content: STAFF_ROLE_ID ? `<@&${STAFF_ROLE_ID}> Sub-seller sent **#${record.orderId}**` : undefined,
          embeds: [auditEmbed],
          allowedMentions: STAFF_ROLE_ID ? { roles: [STAFF_ROLE_ID] } : { parse: [] },
        };

        if (proofAttachment) {
          const ext = (path.extname(proofAttachment.name || '') || '.png').toLowerCase();
          const auditProofName = `subseller-proof${ext}`;
          auditEmbed.setImage(`attachment://${auditProofName}`);
          auditOpts.files = [new AttachmentBuilder(proofAttachment.url, { name: auditProofName })];
        }

        try {
          await auditChan.send(auditOpts);
        } catch (auditUploadErr) {
          if (!proofAttachment) throw auditUploadErr;
          auditEmbed.setImage(proofAttachment.url);
          delete auditOpts.files;
          await auditChan.send(auditOpts);
        }
      }
    } catch (err) {
      console.warn('[subseller] Could not notify audit channel:', err.message || err);
    }
  }

  refreshSubSellerRoster().catch(() => {});
}

async function handleSentButton(interaction) {
  const prefix = interaction.customId.startsWith('subseller_sent:') ? 'subseller_sent:' : 'subseller_done:';
  const recordId = interaction.customId.slice(prefix.length);
  const record = data.subSellerOrders && data.subSellerOrders[recordId];

  if (!record) {
    return interaction.reply({
      content: 'This sub-seller order record was not found.',
      flags: EPHEMERAL,
    });
  }

  if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, record)) {
    return interaction.reply({
      content: 'Only staff or members with the Sub-Seller role can send this order.',
      flags: EPHEMERAL,
    });
  }

  if (record.status === 'delivered') {
    return interaction.reply({
      content: 'This sub-seller order has already been sent.',
      flags: EPHEMERAL,
    });
  }

  if (record.claimedById && record.claimedById !== interaction.user.id && !isStaff(interaction.member)) {
    return interaction.reply({
      content: `This order is currently claimed by <@${record.claimedById}> (@${record.claimedByName || 'sub-seller'}).`,
      flags: EPHEMERAL,
    });
  }

  const splits = Array.isArray(record.splits) ? record.splits : [];
  const hasSplits = splits.length > 0;
  let activeSplit = null;
  if (hasSplits) {
    activeSplit = splits.find((s) => s.userId === interaction.user.id && s.status === 'claimed') || null;
    if (!activeSplit) {
      const prog = getSplitProgress(record);
      return interaction.reply({
        content:
          prog.unclaimed > 0
            ? `This is a **Split Claim** order (**${prog.unclaimed.toLocaleString()} R$** still unclaimed). Click **Claim Partial** first to claim your portion before clicking **Send My Split**!`
            : `All portions of this split order are already claimed or sent by their assigned sub-sellers.`,
        flags: EPHEMERAL,
      });
    }
  }

  if (record.ticketChannelId) {
    const check = await fetchTargetTicketMessage(record);
    if (check.error) {
      return interaction.reply({ content: `⚠️ ${check.error}`, flags: EPHEMERAL });
    }
    const ticketEmbed = EmbedBuilder.from(check.mainMsg.embeds[0]);
    const stage = stageFromEmbed(ticketEmbed);
    if (stage === 'sent' || stage === 'completed') {
      return interaction.reply({
        content: `This order (<#${record.ticketChannelId}>) was already marked as sent or completed.`,
        flags: EPHEMERAL,
      });
    }
    if (!isPaid(ticketEmbed)) {
      return interaction.reply({ content: PAYMENT_REQUIRED_MESSAGE, flags: EPHEMERAL });
    }
  }

  if (!FileUploadBuilder || !LabelBuilder) {
    await interaction.deferReply({ flags: EPHEMERAL });
    let partialRemainingShop = 0;
    let multiSplitRemaining = 0;
    if (record.ticketChannelId) {
      const target = await fetchTargetTicketMessage(record);
      if (target.error) return interaction.editReply(`⚠️ ${target.error}`);
      if (target.entry) {
        target.entry.subSellerId = interaction.user.id;
        target.entry.subSellerName = interaction.user.username;
        if (!record.useShopStock) target.entry.isSubSeller = true;
        saveData();
      }
      const res = await markSent(target.mainMsg, target.ticketChannel, target.ticketChannel.guild, interaction.user, null, {
        fulfillmentSource: 'subseller',
        splitAmount: activeSplit ? activeSplit.amount : record.planSliceIndex != null ? record.amount : null,
        planSliceIndex: record.planSliceIndex != null ? record.planSliceIndex : null,
      });
      if (res && res.error) return interaction.editReply(res.error);
      if (res && res.multiSellerSplit) multiSplitRemaining = res.remainingAmount || 0;
      else if (res && res.partial) partialRemainingShop = res.remainingAmount || 0;
    } else if (activeSplit && !record.useShopStock) {
      deductSubSellerStock(activeSplit.amount, interaction.user.id);
    }

    if (activeSplit) {
      activeSplit.status = 'sent';
      activeSplit.sentAt = Date.now();
      saveData();
      recordPayoutForDispatch(record, interaction.user, activeSplit);
      const prog = getSplitProgress(record);
      if (prog.remainingToDeliver > 0 || multiSplitRemaining > 0) {
        const msg = await interaction.channel.messages.fetch(record.messageId).catch(() => null);
        if (msg) {
          await msg.edit({ embeds: [buildSubSellerEmbed(record)], components: [buildSubSellerButtons(record)] }).catch(() => {});
        }
        refreshSubSellerRoster().catch(() => {});
        return interaction.editReply(
          `✅ Sent your **${activeSplit.amount.toLocaleString()} R$** split! (**${prog.remainingToDeliver.toLocaleString()} R$** remaining on **#${record.orderId}**.)`
        );
      }
    }

    await completeSubSellerCard(interaction, record, null, '', Boolean(record.ticketChannelId), partialRemainingShop);
    return interaction.editReply(
      record.ticketChannelId
        ? partialRemainingShop > 0
          ? `Sent **${record.itemText}** proof directly to <#${record.ticketChannelId}>! (Waiting on **${partialRemainingShop.toLocaleString()} R$** from shop stock)`
          : `Sent order **#${record.orderId}** directly to <#${record.ticketChannelId}>.`
        : `Marked order **#${record.orderId}** as sent.`
    );
  }

  const proofUpload = new FileUploadBuilder()
    .setCustomId('subseller_proof')
    .setRequired(Boolean(record.ticketChannelId));
  if (typeof proofUpload.setMinValues === 'function') proofUpload.setMinValues(record.ticketChannelId ? 1 : 0);
  if (typeof proofUpload.setMaxValues === 'function') proofUpload.setMaxValues(10);

  const noteInput = new TextInputBuilder()
    .setCustomId('subseller_note')
    .setPlaceholder('Optional delivery note (e.g. Sent via gamepass)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(150);

  const modalTitle = activeSplit
    ? `Send ${activeSplit.amount.toLocaleString()} R$ (#${record.orderId})`
    : `Send Order #${record.orderId}`;

  const modal = new ModalBuilder()
    .setCustomId(`subseller_sent_modal:${recordId}`)
    .setTitle(modalTitle.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Proof of delivery')
        .setDescription(
          record.ticketChannelId
            ? 'Attach proof picture(s) — sent straight to the buyer ticket'
            : 'Attach delivery proof screenshot (optional)'
        )
        .setFileUploadComponent(proofUpload),
      new LabelBuilder()
        .setLabel('Delivery Note (optional)')
        .setTextInputComponent(noteInput)
    );

  return interaction.showModal(modal);
}

async function handleSentModal(interaction) {
  const prefix = interaction.customId.startsWith('subseller_sent_modal:')
    ? 'subseller_sent_modal:'
    : 'subseller_done_modal:';
  const recordId = interaction.customId.slice(prefix.length);
  const record = data.subSellerOrders && data.subSellerOrders[recordId];

  if (!record) {
    return interaction.reply({
      content: 'This sub-seller order record was not found.',
      flags: EPHEMERAL,
    });
  }

  if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, record)) {
    return interaction.reply({
      content: 'Only staff or members with the Sub-Seller role can send this order.',
      flags: EPHEMERAL,
    });
  }

  if (record.status === 'delivered') {
    return interaction.reply({
      content: 'This sub-seller order has already been sent.',
      flags: EPHEMERAL,
    });
  }

  if (record.claimedById && record.claimedById !== interaction.user.id && !isStaff(interaction.member)) {
    return interaction.reply({
      content: `This order is currently claimed by <@${record.claimedById}> (@${record.claimedByName || 'sub-seller'}).`,
      flags: EPHEMERAL,
    });
  }

  const splits = Array.isArray(record.splits) ? record.splits : [];
  const hasSplits = splits.length > 0;
  let activeSplit = null;
  if (hasSplits) {
    activeSplit = splits.find((s) => s.userId === interaction.user.id && s.status === 'claimed') || null;
    if (!activeSplit) {
      return interaction.reply({
        content: 'You do not have an active claimed split on this order. Click **Claim Partial** first!',
        flags: EPHEMERAL,
      });
    }
  }

  let validFiles = [];
  try {
    const files = interaction.fields.getUploadedFiles('subseller_proof');
    if (files && files.size > 0) {
      validFiles = [...files.values()].filter((f) => (f.contentType || '').startsWith('image/'));
      if (validFiles.length === 0) {
        return interaction.reply({
          content: 'Proof must be an image file (PNG or JPG). Please try again.',
          flags: EPHEMERAL,
        });
      }
    }
  } catch {
    validFiles = [];
  }

  if (record.ticketChannelId && validFiles.length === 0) {
    return interaction.reply({
      content: 'Please attach at least one proof picture (PNG or JPG) to send to the buyer ticket.',
      flags: EPHEMERAL,
    });
  }

  let deliveryNote = '';
  try {
    deliveryNote = (interaction.fields.getTextInputValue('subseller_note') || '').trim();
  } catch {
    deliveryNote = '';
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  let deliveredToTicket = false;
  let partialRemainingShop = 0;
  let multiSplitRemaining = 0;
  if (record.ticketChannelId) {
    const target = await fetchTargetTicketMessage(record);
    if (target.error) {
      return interaction.editReply(`⚠️ ${target.error}`);
    }
    if (target.entry) {
      target.entry.subSellerId = interaction.user.id;
      target.entry.subSellerName = interaction.user.username;
      if (!record.useShopStock) target.entry.isSubSeller = true;
      saveData();
    }
    const proofs = validFiles.map((a) => ({ url: a.url, name: a.name }));
    const res = await markSent(target.mainMsg, target.ticketChannel, target.ticketChannel.guild, interaction.user, proofs, {
      fulfillmentSource: 'subseller',
      splitAmount: activeSplit ? activeSplit.amount : record.planSliceIndex != null ? record.amount : null,
      planSliceIndex: record.planSliceIndex != null ? record.planSliceIndex : null,
    });
    if (res && res.error) {
      return interaction.editReply(res.error);
    }
    if (res && res.multiSellerSplit) multiSplitRemaining = res.remainingAmount || 0;
    else if (res && res.partial) partialRemainingShop = res.remainingAmount || 0;
    deliveredToTicket = true;
  } else if (activeSplit && !record.useShopStock) {
    deductSubSellerStock(activeSplit.amount, interaction.user.id);
  }

  if (activeSplit) {
    activeSplit.status = 'sent';
    activeSplit.sentAt = Date.now();
    if (deliveryNote) activeSplit.deliveryNote = deliveryNote;
    saveData();
    recordPayoutForDispatch(record, interaction.user, activeSplit);

    const prog = getSplitProgress(record);
    if (prog.remainingToDeliver > 0 || multiSplitRemaining > 0) {
      const msg = await interaction.channel.messages.fetch(record.messageId).catch(() => null);
      if (msg) {
        await msg.edit({ embeds: [buildSubSellerEmbed(record)], components: [buildSubSellerButtons(record)] }).catch(() => {});
      }
      refreshSubSellerRoster().catch(() => {});
      return interaction.editReply(
        `✅ Sent your **${activeSplit.amount.toLocaleString()} R$** split${
          deliveredToTicket ? ` directly to <#${record.ticketChannelId}>` : ''
        }! (**${prog.remainingToDeliver.toLocaleString()} R$** remaining on **#${record.orderId}**.)`
      );
    }
  }

  await completeSubSellerCard(
    interaction,
    record,
    validFiles[0] || null,
    deliveryNote,
    deliveredToTicket,
    partialRemainingShop
  );
  return interaction.editReply(
    deliveredToTicket
      ? partialRemainingShop > 0
        ? `Sent **${record.itemText}** with ${validFiles.length} proof picture${validFiles.length === 1 ? '' : 's'} directly to <#${record.ticketChannelId}>! (Waiting on **${partialRemainingShop.toLocaleString()} R$** from shop stock)`
        : `Sent order **#${record.orderId}** with ${validFiles.length} proof picture${validFiles.length === 1 ? '' : 's'} directly to <#${record.ticketChannelId}>!`
      : `Marked order **#${record.orderId}** as sent.`
  );
}

async function handleClaimButton(interaction) {
  const recordId = interaction.customId.slice('subseller_claim:'.length);
  const record = data.subSellerOrders && data.subSellerOrders[recordId];

  if (!record) {
    return interaction.reply({
      content: 'This sub-seller order record was not found.',
      flags: EPHEMERAL,
    });
  }

  if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, record)) {
    return interaction.reply({
      content: 'Only staff or members with the Sub-Seller role can claim this order.',
      flags: EPHEMERAL,
    });
  }

  if (record.status === 'delivered') {
    return interaction.reply({
      content: 'This sub-seller order has already been sent.',
      flags: EPHEMERAL,
    });
  }

  if (Array.isArray(record.splits) && record.splits.length > 0) {
    return interaction.reply({
      content: 'This order is using **Multi-Seller Split Claiming**. Use **Claim Partial** or **Send My Split** instead.',
      flags: EPHEMERAL,
    });
  }

  if (record.claimedById) {
    if (record.claimedById === interaction.user.id || isStaff(interaction.member)) {
      delete record.claimedById;
      delete record.claimedByName;
      delete record.claimedAt;
      saveData();
      return interaction.update({
        embeds: [buildSubSellerEmbed(record)],
        components: [buildSubSellerButtons(record)],
      });
    }
    return interaction.reply({
      content: `Already claimed by <@${record.claimedById}> (@${record.claimedByName || 'sub-seller'}).`,
      flags: EPHEMERAL,
    });
  }

  record.claimedById = interaction.user.id;
  record.claimedByName = interaction.user.username;
  record.claimedAt = Date.now();
  saveData();

  await interaction.update({
    embeds: [buildSubSellerEmbed(record)],
    components: [buildSubSellerButtons(record)],
  });

  if (!record.useShopStock && record.amount > 0) {
    const ownEntry = data.subSellerBalances && data.subSellerBalances[interaction.user.id];
    const ownStock = ownEntry ? Math.max(0, Number(ownEntry.stock) || 0) : 0;
    if (ownStock < record.amount) {
      await interaction.followUp({
        content:
          `⚠️ Reminder: Your recorded \`/mystock\` is **${ownStock.toLocaleString()} R$**, which is less than this order's **${record.amount.toLocaleString()} R$**.\n` +
          `If you actually have enough stock, update it with \`/mystock set\` (or click **Update My Stock** on the roster) so staff knows!`,
        flags: EPHEMERAL,
      }).catch(() => {});
    }
  }
}

async function handleSplitButton(interaction) {
  const recordId = interaction.customId.slice('subseller_split:'.length);
  const record = data.subSellerOrders && data.subSellerOrders[recordId];

  if (!record) {
    return interaction.reply({ content: 'This sub-seller order record was not found.', flags: EPHEMERAL });
  }
  if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, record)) {
    return interaction.reply({ content: 'Only staff or members with the Sub-Seller role can split-claim this order.', flags: EPHEMERAL });
  }
  if (record.status === 'delivered') {
    return interaction.reply({ content: 'This sub-seller order has already been sent.', flags: EPHEMERAL });
  }
  if (record.claimedById) {
    return interaction.reply({
      content: `This order was already fully claimed by <@${record.claimedById}>.`,
      flags: EPHEMERAL,
    });
  }

  if (!Array.isArray(record.splits)) record.splits = [];

  // If caller already has an active claimed split, clicking releases their unclaimed split
  const existingClaimedIdx = record.splits.findIndex(
    (s) => s.userId === interaction.user.id && s.status === 'claimed'
  );
  if (existingClaimedIdx !== -1) {
    const removed = record.splits.splice(existingClaimedIdx, 1)[0];
    saveData();
    await interaction.update({
      embeds: [buildSubSellerEmbed(record)],
      components: [buildSubSellerButtons(record)],
    });
    await interaction.followUp({
      content: `Released your **${Number(removed.amount).toLocaleString()} R$** split claim on **#${record.orderId}**.`,
      flags: EPHEMERAL,
    }).catch(() => {});
    return;
  }

  const prog = getSplitProgress(record);
  if (prog.unclaimed <= 0) {
    return interaction.reply({
      content: `All **${prog.total.toLocaleString()} R$** of this order are already claimed!`,
      flags: EPHEMERAL,
    });
  }

  const ownBal = (data.subSellerBalances && data.subSellerBalances[interaction.user.id]?.stock) || 0;
  const defaultAmt = ownBal > 0 ? Math.min(prog.unclaimed, ownBal) : prog.unclaimed;

  const modal = new ModalBuilder()
    .setCustomId(`subseller_split_modal:${recordId}`)
    .setTitle(`Split Claim #${record.orderId} (${prog.unclaimed.toLocaleString()} R$ left)`.slice(0, 45));

  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('split_robux_amount')
        .setLabel(`How much Robux will you send? (Max ${prog.unclaimed.toLocaleString()})`)
        .setPlaceholder(`e.g. ${defaultAmt}`)
        .setValue(String(defaultAmt))
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(10)
    )
  );

  return interaction.showModal(modal);
}

async function handleSplitModal(interaction) {
  const recordId = interaction.customId.slice('subseller_split_modal:'.length);
  const record = data.subSellerOrders && data.subSellerOrders[recordId];

  if (!record) {
    return interaction.reply({ content: 'This sub-seller order record was not found.', flags: EPHEMERAL });
  }
  if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, record)) {
    return interaction.reply({ content: 'Only staff or members with the Sub-Seller role can split-claim this order.', flags: EPHEMERAL });
  }
  if (record.status === 'delivered' || record.claimedById) {
    return interaction.reply({ content: 'This order is no longer available for split claiming.', flags: EPHEMERAL });
  }

  const raw = (interaction.fields.getTextInputValue('split_robux_amount') || '').replace(/,/g, '').trim();
  if (!/^\d+$/.test(raw)) {
    return interaction.reply({ content: 'Please enter a valid whole Robux number.', flags: EPHEMERAL });
  }
  const splitAmt = parseInt(raw, 10);
  if (splitAmt < 1) {
    return interaction.reply({ content: 'Split amount must be at least **1 Robux**.', flags: EPHEMERAL });
  }

  if (!Array.isArray(record.splits)) record.splits = [];
  const prog = getSplitProgress(record);
  if (splitAmt > prog.unclaimed) {
    return interaction.reply({
      content: `Only **${prog.unclaimed.toLocaleString()} R$** remains unclaimed on this order!`,
      flags: EPHEMERAL,
    });
  }

  const alreadyClaimed = record.splits.find((s) => s.userId === interaction.user.id && s.status === 'claimed');
  if (alreadyClaimed) {
    alreadyClaimed.amount += splitAmt;
    alreadyClaimed.claimedAt = Date.now();
  } else {
    record.splits.push({
      userId: interaction.user.id,
      username: interaction.user.username,
      amount: splitAmt,
      status: 'claimed',
      claimedAt: Date.now(),
    });
  }
  saveData();

  const msg = await interaction.channel.messages.fetch(record.messageId).catch(() => null);
  if (msg) {
    await msg.edit({
      embeds: [buildSubSellerEmbed(record)],
      components: [buildSubSellerButtons(record)],
    }).catch(() => {});
  }

  const ownBal = (data.subSellerBalances && data.subSellerBalances[interaction.user.id]?.stock) || 0;
  const stockWarn =
    !record.useShopStock && ownBal < splitAmt
      ? `\n⚠️ Reminder: your recorded \`/mystock\` is **${ownBal.toLocaleString()} R$** (less than **${splitAmt.toLocaleString()} R$**).`
      : '';

  const newProg = getSplitProgress(record);
  return interaction.reply({
    content:
      `✅ Claimed **${splitAmt.toLocaleString()} R$** on **#${record.orderId}**! ` +
      `Click **Send My Split** once delivered. (*${newProg.unclaimed.toLocaleString()} R$ still unclaimed*)${stockWarn}`,
    flags: EPHEMERAL,
  });
}

async function handleForwardButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can forward tickets to sub-sellers.',
      flags: EPHEMERAL,
    });
  }

  const channelId = interaction.customId.slice('forward_subseller:'.length);
  const targetChannel = await client.channels.fetch(channelId).catch(() => null);
  if (!targetChannel) {
    return interaction.reply({
      content: 'Could not find that ticket channel anymore.',
      flags: EPHEMERAL,
    });
  }

  const existingEntry = data.queue.find((e) => e.channelId === targetChannel.id);
  if (
    existingEntry &&
    existingEntry.subSellerRecordId &&
    data.subSellerOrders &&
    data.subSellerOrders[existingEntry.subSellerRecordId]
  ) {
    const existingRec = data.subSellerOrders[existingEntry.subSellerRecordId];
    return interaction.reply({
      content: `This ticket was already forwarded to <#${SUB_SELLER_CHANNEL_ID}> (**Order #${existingRec.orderId}**).`,
      flags: EPHEMERAL,
    });
  }

  await interaction.deferReply({ flags: EPHEMERAL });
  const res = await forwardTicketToSubSeller(targetChannel, interaction.user, { useShopStock: false });
  if (res.error) {
    return interaction.editReply(res.error);
  }

  return interaction.editReply(
    `Forwarded **#${res.record.orderId}** (${res.record.itemText}, \`${res.record.priceText}\`) to <#${SUB_SELLER_CHANNEL_ID}> (${res.subMsg.url}).`
  );
}

async function handle(interaction) {
  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === 'subseller') {
      await runSubSellerCommand(interaction);
      return true;
    }
    if (interaction.commandName === 'mystock') {
      await runMyStockCommand(interaction);
      return true;
    }
    if (interaction.commandName === 'subduty') {
      await runSubDutyCommand(interaction);
      return true;
    }
    if (interaction.commandName === 'mypayout') {
      await runMyPayoutCommand(interaction);
      return true;
    }
    if (interaction.commandName === 'payouts') {
      await runPayoutsCommand(interaction);
      return true;
    }
  }

  if (interaction.isButton()) {
    if (interaction.customId.startsWith('subseller_copy:')) {
      await handleCopyInfo(interaction);
      return true;
    }
    if (interaction.customId.startsWith('subseller_claim:')) {
      await handleClaimButton(interaction);
      return true;
    }
    if (interaction.customId.startsWith('subseller_split:')) {
      await handleSplitButton(interaction);
      return true;
    }
    if (interaction.customId.startsWith('subseller_sent:') || interaction.customId.startsWith('subseller_done:')) {
      await handleSentButton(interaction);
      return true;
    }
    if (interaction.customId.startsWith('forward_subseller:')) {
      await handleForwardButton(interaction);
      return true;
    }
    if (interaction.customId === 'subseller_roster_duty') {
      if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, null)) {
        await interaction.reply({ content: 'Only sub-sellers or staff can toggle availability status.', flags: EPHEMERAL });
        return true;
      }
      const staffUser = isStaff(interaction.member);
      const cur = getSubSellerStatus(interaction.user.id).status;
      if (!staffUser && cur === 'offline') {
        await interaction.reply({
          content: '🌙 Your status is currently **Offline** (set by staff). Ask staff to turn you back online with `/subduty ready`.',
          flags: EPHEMERAL,
        });
        return true;
      }
      const order = staffUser ? ['ready', 'busy', 'offline'] : ['ready', 'busy'];
      const next = order[(order.indexOf(cur) + 1) % order.length];
      setSubSellerStatus(interaction.user.id, interaction.user.username, next, '');
      postStockBoard().catch(() => {});
      await interaction.update(buildSubSellerRosterPayload());
      return true;
    }
    if (interaction.customId === 'subseller_roster_mystock') {
      if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, null)) {
        await interaction.reply({ content: 'Only sub-sellers or staff can update sub-seller stock.', flags: EPHEMERAL });
        return true;
      }
      const cur = (data.subSellerBalances && data.subSellerBalances[interaction.user.id]?.stock) || 0;
      const curRate = getSubSellerRate(interaction.user.id);
      const modal = new ModalBuilder()
        .setCustomId('subseller_roster_modal')
        .setTitle('Update Your Stock & Rate');
      const stockInput = new TextInputBuilder()
        .setCustomId('roster_stock_amount')
        .setLabel('Your Available Robux Stock')
        .setPlaceholder('e.g. 2500')
        .setValue(String(cur))
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(10);
      const rateInput = new TextInputBuilder()
        .setCustomId('roster_rate_per_100')
        .setLabel(`Your Rate / 100 R$ (optional, +${CURRENCY}${SUB_SELLER_MARKUP} buyer fee)`)
        .setPlaceholder('e.g. 40 (buyers pay 42)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(8);
      if (curRate.ratePer100 != null && !curRate.isDefault) {
        rateInput.setValue(String(curRate.ratePer100));
      }
      modal.addComponents(
        new ActionRowBuilder().addComponents(stockInput),
        new ActionRowBuilder().addComponents(rateInput)
      );
      await interaction.showModal(modal);
      return true;
    }
    if (interaction.customId === 'subseller_roster_refresh') {
      if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, null)) {
        await interaction.reply({ content: 'Only sub-sellers or staff can refresh this roster.', flags: EPHEMERAL });
        return true;
      }
      await interaction.update(buildSubSellerRosterPayload());
      return true;
    }
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId.startsWith('subseller_copy_modal:')) {
      await interaction.reply({ content: 'Closed.', flags: EPHEMERAL });
      return true;
    }
    if (interaction.customId === 'subseller_roster_modal') {
      if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, null)) {
        await interaction.reply({ content: 'Only sub-sellers or staff can update sub-seller stock.', flags: EPHEMERAL });
        return true;
      }
      const raw = (interaction.fields.getTextInputValue('roster_stock_amount') || '').replace(/,/g, '').trim();
      if (!/^\d+$/.test(raw)) {
        await interaction.reply({ content: 'Please enter a valid whole number (0 or higher).', flags: EPHEMERAL });
        return true;
      }
      const nextStock = Math.min(10000000, parseInt(raw, 10));
      const prev = (data.subSellerBalances && data.subSellerBalances[interaction.user.id]?.stock) || 0;
      setSubSellerBalance(interaction.user.id, interaction.user.username, nextStock);

      let rateNote = '';
      let rawRate = '';
      try {
        rawRate = (interaction.fields.getTextInputValue('roster_rate_per_100') || '').replace(/,/g, '').trim();
      } catch {
        rawRate = '';
      }
      if (rawRate) {
        const parsedRate = parseFloat(rawRate);
        if (!Number.isFinite(parsedRate) || parsedRate <= 0 || parsedRate > 1000) {
          await interaction.reply({
            content: '⚠️ Stock was updated, but rate must be a valid number between 1 and 1000.',
            flags: EPHEMERAL,
          });
          postStockBoard().catch(() => {});
          refreshSubSellerRoster().catch(() => {});
          return true;
        }
        const savedRate = setSubSellerRate(interaction.user.id, interaction.user.username, parsedRate);
        const buyerRate = Math.round((savedRate.ratePer100 + SUB_SELLER_MARKUP) * 100) / 100;
        rateNote = `\n• **Your Rate:** **${CURRENCY}${savedRate.ratePer100}/100 R$** ➔ Buyers pay **${CURRENCY}${buyerRate}/100 R$** (+${CURRENCY}${SUB_SELLER_MARKUP} shop fee)`;
      }

      postStockBoard().catch(() => {});
      refreshSubSellerRoster().catch(() => {});
      await interaction.reply({
        content: `✅ Updated your sub-seller stock: \`${prev.toLocaleString()} R$\` ➔ **\`${nextStock.toLocaleString()} R$\`**.${rateNote}`,
        flags: EPHEMERAL,
      });
      return true;
    }
    if (interaction.customId.startsWith('subseller_split_modal:')) {
      await handleSplitModal(interaction);
      return true;
    }
    if (
      interaction.customId.startsWith('subseller_sent_modal:') ||
      interaction.customId.startsWith('subseller_done_modal:')
    ) {
      await handleSentModal(interaction);
      return true;
    }
  }

  return false;
}

// ---------- Zero-Command Mobile-Friendly Quick Updates in #sub-sellers ----------
// Lets sub-sellers type short messages directly in SUB_SELLER_CHANNEL_ID instead of slash commands:
//   "500 @ 40" / "500 at 40" -> set stock to 500 R$ & supplier rate to ₱40/100 (buyers pay ₱42/100)
//   "+300" / "-200"          -> add/remove Robux stock
//   "stock 500" / "500 r$"   -> set stock to 500 R$
//   "@40" / "rate 40"        -> set supplier rate to ₱40/100
//   "ready" / "busy"         -> switch availability status
//   "off @seller" (staff)    -> staff-only offline toggle
//   "mystock" / "mypayout"   -> quick status check
function parseQuickSubSellerMessage(raw) {
  const text = String(raw || '').trim();
  if (!text || text.length > 60 || text.includes('\n') || /https?:\/\//i.test(text)) return null;

  // 1. Stock + Rate: "500 @ 40", "1,200 r$ @ 42", "500 at 40"
  let m = text.match(/^(\d[\d,]*)\s*(?:r\$|robux)?\s*(?:@|at)\s*₱?\s*(\d+(?:\.\d{1,2})?)$/i);
  if (m) {
    return {
      kind: 'stock_and_rate',
      stock: parseInt(m[1].replace(/,/g, ''), 10),
      rate: parseFloat(m[2]),
    };
  }

  // 2. Delta Stock: "+300", "-200", "+500 r$"
  m = text.match(/^([+-])\s*(\d[\d,]*)\s*(?:r\$|robux)?$/i);
  if (m) {
    return {
      kind: 'delta_stock',
      sign: m[1] === '+' ? 1 : -1,
      amount: parseInt(m[2].replace(/,/g, ''), 10),
    };
  }

  // 3. Set Stock only: "stock 500", "set 500", "=500", "500 r$", "500 robux"
  m = text.match(/^(?:(?:stock|set)\s+|=)(\d[\d,]*)\s*(?:r\$|robux)?$/i) || text.match(/^(\d[\d,]*)\s*(?:r\$|robux)$/i);
  if (m) {
    return {
      kind: 'set_stock',
      stock: parseInt(m[1].replace(/,/g, ''), 10),
    };
  }

  // 4. Set Rate only: "@40", "@ 42.5", "rate 40"
  m = text.match(/^(?:@|rate\s+)₱?\s*(\d+(?:\.\d{1,2})?)$/i);
  if (m) {
    return {
      kind: 'set_rate',
      rate: parseFloat(m[1]),
    };
  }

  // 5. Status switch: "ready", "busy", "off", "off @user"
  m = text.match(/^(ready|on|online|available|busy|brb|off|offline)(?:\s+<@!?(\d+)>)?$/i);
  if (m) {
    const word = m[1].toLowerCase();
    const status =
      word === 'busy' || word === 'brb'
        ? 'busy'
        : word === 'off' || word === 'offline'
        ? 'offline'
        : 'ready';
    return {
      kind: 'status',
      status,
      targetUserId: m[2] || null,
    };
  }

  // 6. Quick info: "mystock" / "mypayout"
  m = text.match(/^(mystock|mypayout|payout)$/i);
  if (m) {
    return { kind: m[1].toLowerCase() === 'mystock' ? 'check_stock' : 'check_payout' };
  }

  return null;
}

function sendTempQuickReply(message, content, deleteAfterMs = 12000) {
  message
    .reply({ content, allowedMentions: { repliedUser: false, parse: [] } })
    .then((m) => {
      const t = setTimeout(() => m.delete().catch(() => {}), deleteAfterMs);
      if (typeof t.unref === 'function') t.unref();
    })
    .catch(() => {});
}

client.on(Events.MessageCreate, async (message) => {
  if (!SUB_SELLER_CHANNEL_ID) return;
  if (!message.guild || message.author.bot) return;
  if (message.channel.id !== SUB_SELLER_CHANNEL_ID) return;

  const parsed = parseQuickSubSellerMessage(message.content);
  if (!parsed) return;

  const staff = isStaff(message.member);
  if (!isAuthorizedSubSeller(message.member, message.author.id, null)) return;

  try {
    if (parsed.kind === 'stock_and_rate') {
      if (!Number.isFinite(parsed.stock) || parsed.stock < 0 || parsed.stock > 10000000) {
        return sendTempQuickReply(message, '⚠️ Stock must be between `0` and `10,000,000`.', 8000);
      }
      if (!Number.isFinite(parsed.rate) || parsed.rate <= 0 || parsed.rate > 1000) {
        return sendTempQuickReply(message, '⚠️ Rate must be between `1` and `1000` per 100 R$.', 8000);
      }
      const prev = (data.subSellerBalances && data.subSellerBalances[message.author.id]?.stock) || 0;
      setSubSellerBalance(message.author.id, message.author.username, parsed.stock);
      const savedRate = setSubSellerRate(message.author.id, message.author.username, parsed.rate);
      const buyerRate = Math.round((savedRate.ratePer100 + SUB_SELLER_MARKUP) * 100) / 100;
      postStockBoard().catch(() => {});
      refreshSubSellerRoster().catch(() => {});
      message.react('✅').catch(() => {});
      return sendTempQuickReply(
        message,
        `✅ **${message.author.username}** updated: Stock \`${prev.toLocaleString()} R$\` ➔ **\`${parsed.stock.toLocaleString()} R$\`** • Rate **${CURRENCY}${savedRate.ratePer100}/100** *(Buyers: **${CURRENCY}${buyerRate}/100**)*`
      );
    }

    if (parsed.kind === 'set_stock') {
      if (!Number.isFinite(parsed.stock) || parsed.stock < 0 || parsed.stock > 10000000) {
        return sendTempQuickReply(message, '⚠️ Stock must be between `0` and `10,000,000`.', 8000);
      }
      const prev = (data.subSellerBalances && data.subSellerBalances[message.author.id]?.stock) || 0;
      setSubSellerBalance(message.author.id, message.author.username, parsed.stock);
      postStockBoard().catch(() => {});
      refreshSubSellerRoster().catch(() => {});
      message.react('✅').catch(() => {});
      return sendTempQuickReply(
        message,
        `✅ **${message.author.username}** stock: \`${prev.toLocaleString()} R$\` ➔ **\`${parsed.stock.toLocaleString()} R$\`**`
      );
    }

    if (parsed.kind === 'delta_stock') {
      if (!Number.isFinite(parsed.amount) || parsed.amount <= 0 || parsed.amount > 10000000) {
        return sendTempQuickReply(message, '⚠️ Enter a valid positive Robux amount.', 8000);
      }
      const prev = (data.subSellerBalances && data.subSellerBalances[message.author.id]?.stock) || 0;
      const next = Math.max(0, Math.min(10000000, prev + parsed.sign * parsed.amount));
      setSubSellerBalance(message.author.id, message.author.username, next);
      postStockBoard().catch(() => {});
      refreshSubSellerRoster().catch(() => {});
      message.react('✅').catch(() => {});
      const signStr = parsed.sign > 0 ? `+${parsed.amount.toLocaleString()}` : `-${parsed.amount.toLocaleString()}`;
      return sendTempQuickReply(
        message,
        `✅ **${message.author.username}** stock (${signStr} R$): \`${prev.toLocaleString()} R$\` ➔ **\`${next.toLocaleString()} R$\`**`
      );
    }

    if (parsed.kind === 'set_rate') {
      if (!Number.isFinite(parsed.rate) || parsed.rate <= 0 || parsed.rate > 1000) {
        return sendTempQuickReply(message, '⚠️ Rate must be between `1` and `1000` per 100 R$.', 8000);
      }
      const savedRate = setSubSellerRate(message.author.id, message.author.username, parsed.rate);
      const buyerRate = Math.round((savedRate.ratePer100 + SUB_SELLER_MARKUP) * 100) / 100;
      postStockBoard().catch(() => {});
      refreshSubSellerRoster().catch(() => {});
      message.react('✅').catch(() => {});
      return sendTempQuickReply(
        message,
        `✅ **${message.author.username}** rate set to **${CURRENCY}${savedRate.ratePer100}/100 R$** *(Buyers pay **${CURRENCY}${buyerRate}/100 R$**)*`
      );
    }

    if (parsed.kind === 'status') {
      if (parsed.status === 'offline' && !staff) {
        return sendTempQuickReply(
          message,
          '🔒 Only **staff** can turn a sub-seller **Offline**. Type `busy` instead, or ask staff to turn you off.',
          9000
        );
      }
      if (parsed.targetUserId && parsed.targetUserId !== message.author.id && !staff) {
        return sendTempQuickReply(message, '🔒 Only **staff** can change another sub-seller’s status.', 8000);
      }
      const targetId = parsed.targetUserId || message.author.id;
      let targetName = message.author.username;
      if (parsed.targetUserId && parsed.targetUserId !== message.author.id) {
        const mentioned = message.mentions.users.get(targetId);
        targetName = (mentioned && mentioned.username) || (data.subSellerBalances?.[targetId]?.username) || 'SubSeller';
      }
      setSubSellerStatus(targetId, targetName, parsed.status, '');
      postStockBoard().catch(() => {});
      refreshSubSellerRoster().catch(() => {});
      message.react('✅').catch(() => {});
      const badge = parsed.status === 'ready' ? '🟢 Ready' : parsed.status === 'busy' ? '🟡 Busy' : '🌙 Offline';
      return sendTempQuickReply(message, `✅ **${targetName}** status is now **${badge}**.`);
    }

    if (parsed.kind === 'check_stock') {
      const stk = (data.subSellerBalances && data.subSellerBalances[message.author.id]?.stock) || 0;
      const st = getSubSellerStatus(message.author.id).status;
      const badge = st === 'ready' ? '🟢 Ready' : st === 'busy' ? '🟡 Busy' : '🌙 Offline';
      const rateInfo = getSubSellerCustomerRate(message.author.id);
      const rateTxt =
        rateInfo.supplierRate != null
          ? `${CURRENCY}${rateInfo.supplierRate}/100 (Buyers: ${CURRENCY}${rateInfo.customerRate}/100)`
          : 'Not set';
      return sendTempQuickReply(
        message,
        `📦 **${message.author.username}:** \`${stk.toLocaleString()} R$\` • Rate: **${rateTxt}** • Status: **${badge}**`,
        15000
      );
    }

    if (parsed.kind === 'check_payout') {
      const ledger = getSubSellerLedger(message.author.id);
      const row = ledger.sellers && ledger.sellers[0];
      if (!row || row.unsettledOrders === 0) {
        return sendTempQuickReply(message, `💸 **${message.author.username}:** No unpaid payouts right now.`, 15000);
      }
      return sendTempQuickReply(
        message,
        `💸 **${message.author.username}** unpaid payout: **${formatPeso(row.unsettledPayout)}** across **${row.unsettledOrders}** order(s) (${row.unsettledRobux.toLocaleString()} R$).`,
        15000
      );
    }
  } catch (err) {
    console.error('[subseller] Quick-update chat error:', err.message || err);
  }
});

module.exports = { commands, handle, forwardTicketToSubSeller, forwardSubSellerPlan, cancelPendingSubSellerCards, refreshSubSellerRoster };
