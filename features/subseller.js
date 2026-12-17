// /subseller -> Staff forwards a buyer's order details (username, account name, Robux, price)
// to SUB_SELLER_CHANNEL_ID so sub-sellers can fulfill external-stock orders cleanly without hassle.
const path = require('path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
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
        .setName('roster')
        .setDescription('Staff only: post or refresh the live Sub-Seller Stock Roster in #sub-seller-channel')
    ),
];

function getEligibleSubSellers(requiredAmount) {
  const amt = Math.max(0, Math.floor(Number(requiredAmount) || 0));
  const balances = getSubSellerBalances();
  const canCover = [];
  const partial = [];
  for (const b of balances) {
    const stk = Math.max(0, Number(b.stock) || 0);
    if (stk <= 0) continue;
    if (amt > 0 && stk >= amt) canCover.push(b);
    else partial.push(b);
  }
  return { canCover, partial };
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
      const updated = b.updatedAt ? ` *(<t:${Math.floor(b.updatedAt / 1000)}:R>)*` : '';
      return `🟢 <@${b.userId}> — **${Number(b.stock).toLocaleString()} R$**${updated}`;
    });

  const emptySellers = balances.filter((b) => (Number(b.stock) || 0) <= 0);
  if (emptySellers.length > 0) {
    activeLines.push(
      `⚫ **Out of Stock:** ${emptySellers.slice(0, 10).map((b) => `<@${b.userId}>`).join(', ')}` +
        (emptySellers.length > 10 ? ` *+${emptySellers.length - 10} more*` : '')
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
    .setFooter({ text: 'Private to #sub-seller-channel • Auto-updates on /mystock & deliveries' })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('subseller_roster_mystock')
      .setLabel('Update My Stock')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('subseller_roster_refresh')
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

let refreshingRoster = false;
async function refreshSubSellerRoster({ repost = false } = {}) {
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

function buildSubSellerEmbed(record) {
  const isDelivered = record.status === 'delivered';
  const isClaimed = !isDelivered && Boolean(record.claimedById);
  const payoutText =
    typeof record.payout === 'number'
      ? formatPeso(record.payout)
      : record.priceText || formatPeso(record.priceValue || 0);

  const statusText = isDelivered
    ? `Sent by <@${record.deliveredById}>`
    : isClaimed
    ? `Claimed by <@${record.claimedById}> — In Progress`
    : 'Pending Delivery';

  let stockMatchLine = null;
  if (!isDelivered && !record.useShopStock && record.amount > 0) {
    const { canCover, partial } = getEligibleSubSellers(record.amount);
    if (canCover.length > 0) {
      const list = canCover
        .slice(0, 6)
        .map((b) => `<@${b.userId}> (${Number(b.stock).toLocaleString()} R$)`)
        .join(', ');
      stockMatchLine = `• **Have Enough Stock:** 🟢 ${list}${canCover.length > 6 ? ` *+${canCover.length - 6} more*` : ''}`;
    } else if (partial.length > 0) {
      const list = partial
        .slice(0, 5)
        .map((b) => `<@${b.userId}> (${Number(b.stock).toLocaleString()} R$)`)
        .join(', ');
      stockMatchLine = `• **Stock Match:** 🟡 No single seller has ${record.amount.toLocaleString()} R$ (Split: ${list})`;
    }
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
    isClaimed ? `• **Claimed By:** <@${record.claimedById}>` : null,
    `• **Stock Source:** ${record.useShopStock ? 'Shop Stock' : 'Sub-Seller Stock (Shop stock not deducted)'}`,
    record.note ? `• **Note:** ${record.note}` : null,
    `• **Forwarded by:** <@${record.forwardedById}>`,
    `• **Status:** ${statusText}`,
  ].filter(Boolean);

  const embedColor = isDelivered ? 0x00c853 : isClaimed ? 0xff9900 : COLOR;
  const embedTitle = isDelivered
    ? `Sub-Seller Order Sent (#${record.orderId})`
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
  const isClaimed = isObj ? !isDelivered && Boolean(recordOrId.claimedById) : false;

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`subseller_copy:${recordId}`)
      .setLabel('Copy Info')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`subseller_claim:${recordId}`)
      .setLabel(isClaimed ? 'Unclaim' : 'Claim')
      .setStyle(isClaimed ? ButtonStyle.Secondary : ButtonStyle.Secondary)
      .setDisabled(isDelivered),
    new ButtonBuilder()
      .setCustomId(`subseller_sent:${recordId}`)
      .setLabel('Sent')
      .setStyle(ButtonStyle.Success)
      .setDisabled(isDelivered)
  );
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

  const eligibleUsers =
    !sellerUser && !useShopStock && amount > 0
      ? getEligibleSubSellers(amount).canCover.map((b) => b.userId)
      : [];

  const pingContent = sellerUser
    ? `${sellerUser} — New order ready for fulfillment:`
    : eligibleUsers.length > 0
    ? `${eligibleUsers.map((id) => `<@${id}>`).join(' ')} — New order ready (**${amount.toLocaleString()} R$**):`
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
  if (resolved.entry && !useShopStock) {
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

  if (resolved.entry && !useShopStock && channel && channel.guild) {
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
    stockNote,
    unpaidWarning,
  };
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
      .map((b) => `• <@${b.userId}>: **${Number(b.stock).toLocaleString()} R$**`);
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
      });
      if (res && res.error) return interaction.editReply(res.error);
      if (res && res.partial) partialRemainingShop = res.remainingAmount || 0;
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

  const modal = new ModalBuilder()
    .setCustomId(`subseller_sent_modal:${recordId}`)
    .setTitle(`Send Order #${record.orderId}`.slice(0, 45))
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
    });
    if (res && res.error) {
      return interaction.editReply(res.error);
    }
    if (res && res.partial) partialRemainingShop = res.remainingAmount || 0;
    deliveredToTicket = true;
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
    if (interaction.customId.startsWith('subseller_sent:') || interaction.customId.startsWith('subseller_done:')) {
      await handleSentButton(interaction);
      return true;
    }
    if (interaction.customId.startsWith('forward_subseller:')) {
      await handleForwardButton(interaction);
      return true;
    }
    if (interaction.customId === 'subseller_roster_mystock') {
      if (!isAuthorizedSubSeller(interaction.member, interaction.user.id, null)) {
        await interaction.reply({ content: 'Only sub-sellers or staff can update sub-seller stock.', flags: EPHEMERAL });
        return true;
      }
      const cur = (data.subSellerBalances && data.subSellerBalances[interaction.user.id]?.stock) || 0;
      const modal = new ModalBuilder()
        .setCustomId('subseller_roster_modal')
        .setTitle('Update Your Sub-Seller Stock');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('roster_stock_amount')
            .setLabel('Your Exact Available Robux Stock')
            .setPlaceholder('e.g. 2500')
            .setValue(String(cur))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(10)
        )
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
      postStockBoard().catch(() => {});
      refreshSubSellerRoster().catch(() => {});
      await interaction.reply({
        content: `✅ Updated your sub-seller stock: \`${prev.toLocaleString()} R$\` ➔ **\`${nextStock.toLocaleString()} R$\`**.`,
        flags: EPHEMERAL,
      });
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

module.exports = { commands, handle, forwardTicketToSubSeller, refreshSubSellerRoster };
