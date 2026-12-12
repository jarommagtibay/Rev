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
const { COLOR, SUB_SELLER_CHANNEL_ID, SUB_SELLER_ROLE_ID, AUDIT_CHANNEL_ID, STAFF_ROLE_ID } = require('../config');
const client = require('../core/client');
const { data, saveData, formatPeso, orderPriceText } = require('../core/data');
const { EPHEMERAL, isStaff, orderLabel } = require('../core/helpers');
const { refreshQueue } = require('../core/queue');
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
];

function cleanFieldValue(val) {
  return String(val || '')
    .replace(/```\n?/g, '')
    .trim();
}

async function resolveTicketDetails(interaction) {
  const channel = interaction.channel;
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
  const payoutText =
    typeof record.payout === 'number'
      ? formatPeso(record.payout)
      : record.priceText || formatPeso(record.priceValue || 0);

  const lines = [
    `• **Order ID:** \`#${record.orderId}\``,
    record.ticketChannelId ? `• **Ticket:** <#${record.ticketChannelId}>` : null,
    `• **Item / Robux:** **${record.itemText}**`,
    `• **Order Price:** **${record.priceText || formatPeso(record.priceValue || 0)}**`,
    typeof record.payout === 'number' ? `• **Sub-Seller Payout:** **${payoutText}**` : null,
    record.subSellerId ? `• **Assigned Sub-Seller:** <@${record.subSellerId}>` : null,
    `• **Stock Source:** ${record.useShopStock ? 'Shop Stock' : 'Sub-Seller Stock (Shop stock not deducted)'}`,
    record.note ? `• **Note:** ${record.note}` : null,
    `• **Forwarded by:** <@${record.forwardedById}>`,
    `• **Status:** ${isDelivered ? `Delivered by <@${record.deliveredById}>` : 'Pending Delivery'}`,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setColor(isDelivered ? 0x00c853 : COLOR)
    .setTitle(isDelivered ? `Sub-Seller Order Delivered (#${record.orderId})` : `Sub-Seller Order (#${record.orderId})`)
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

function buildSubSellerButtons(recordId, delivered = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`subseller_copy:${recordId}`)
      .setLabel('Copy Info')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`subseller_sent:${recordId}`)
      .setLabel('Sent')
      .setStyle(ButtonStyle.Success)
      .setDisabled(delivered)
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

  const resolved = await resolveTicketDetails(interaction);

  const username = usernameOpt || resolved.username;
  const accountName = accountNameOpt || resolved.accountName || username;
  const amount = robuxOpt || resolved.amount;
  const itemText = robuxOpt ? `${robuxOpt.toLocaleString()} Robux` : resolved.itemText || (amount > 0 ? `${amount.toLocaleString()} Robux` : '');
  const priceValue = priceOpt !== null ? priceOpt : resolved.priceValue;
  const priceText = priceValue !== null && !isNaN(priceValue) ? formatPeso(priceValue) : resolved.priceText;

  if (!username || !itemText || !priceText) {
    return interaction.editReply({
      content:
        '⚠️ Missing buyer details. Run `/subseller` inside a ticket channel, or provide `username`, `robux`, and `price` manually.',
    });
  }

  const subChannel = await client.channels.fetch(SUB_SELLER_CHANNEL_ID).catch(() => null);
  if (!subChannel) {
    return interaction.editReply({
      content: `⚠️ Could not access the sub-seller channel (<#${SUB_SELLER_CHANNEL_ID}>). Check the channel ID and bot permissions.`,
    });
  }

  const recordId = `${resolved.isTicket ? interaction.channel.id : 'manual'}_${Date.now().toString(36)}`;
  const record = {
    id: recordId,
    orderId: resolved.orderId,
    ticketChannelId: resolved.isTicket ? interaction.channel.id : null,
    ticketMessageId: resolved.mainMsgId || null,
    username,
    accountName,
    amount: amount || 0,
    itemText,
    priceValue: priceValue || 0,
    priceText,
    payout: payoutOpt !== null ? payoutOpt : null,
    note: noteOpt,
    subSellerId: sellerUser ? sellerUser.id : null,
    subSellerName: sellerUser ? sellerUser.username : null,
    useShopStock,
    forwardedById: interaction.user.id,
    forwardedByName: interaction.user.username,
    status: 'pending',
    deliveredById: null,
    deliveredAt: null,
    channelId: subChannel.id,
    messageId: null,
    createdAt: Date.now(),
  };

  const embed = buildSubSellerEmbed(record);
  const row = buildSubSellerButtons(recordId, false);

  const pingContent = sellerUser
    ? `${sellerUser} — New order ready for fulfillment:`
    : SUB_SELLER_ROLE_ID
    ? `<@&${SUB_SELLER_ROLE_ID}> — New order ready for fulfillment:`
    : undefined;

  const payload = {
    content: pingContent,
    embeds: [embed],
    components: [row],
    allowedMentions: sellerUser
      ? { users: [sellerUser.id] }
      : SUB_SELLER_ROLE_ID
      ? { roles: [SUB_SELLER_ROLE_ID] }
      : { parse: [] },
  };

  let sentMsg;
  try {
    sentMsg = await subChannel.send(payload);
  } catch (err) {
    console.error('[subseller] Failed to post to sub-seller channel:', err);
    return interaction.editReply({
      content: `⚠️ Could not post to <#${SUB_SELLER_CHANNEL_ID}>. Make sure I have **Send Messages** and **Embed Links** permissions there.`,
    });
  }

  record.messageId = sentMsg.id;
  if (!data.subSellerOrders || typeof data.subSellerOrders !== 'object') {
    data.subSellerOrders = {};
  }
  data.subSellerOrders[recordId] = record;

  // Trim old records if the object grows large
  const keys = Object.keys(data.subSellerOrders);
  if (keys.length > 500) {
    for (const oldKey of keys.slice(0, keys.length - 500)) {
      delete data.subSellerOrders[oldKey];
    }
  }

  let stockNote = '';
  if (resolved.entry && !useShopStock) {
    resolved.entry.isSubSeller = true;
    resolved.entry.subSellerId = sellerUser ? sellerUser.id : null;
    resolved.entry.subSellerName = sellerUser ? sellerUser.username : null;
    resolved.entry.subSellerPayout = payoutOpt !== null ? payoutOpt : null;
    resolved.entry.subSellerRecordId = recordId;
    stockNote = '\n• Shop stock reservation released (`data.stock` will not be deducted on Sent/Complete).';
  }
  saveData();

  if (resolved.entry && !useShopStock) {
    await refreshQueue(interaction.guild).catch(() => {});
    postStockBoard().catch(() => {});
  }

  const unpaidWarning =
    resolved.embed && !isPaid(EmbedBuilder.from(resolved.embed))
      ? '\n• ⚠️ Payment is not marked Received in this ticket yet — click **Payment Received** so the sub-seller can use **Sent**.'
      : '';

  return interaction.editReply({
    content:
      `Sent order **#${record.orderId}** to <#${SUB_SELLER_CHANNEL_ID}> ([Jump to Message](${sentMsg.url})).\n` +
      `• **Username:** \`${username}\`\n` +
      `• **Account Name:** \`${accountName}\`\n` +
      `• **Item:** **${itemText}** — **${priceText}**` +
      (payoutOpt !== null ? ` *(Payout: ${formatPeso(payoutOpt)})*` : '') +
      stockNote +
      unpaidWarning,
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

async function completeSubSellerCard(interaction, record, proofAttachment = null, deliveryNote = '', deliveredToTicket = false) {
  record.status = 'delivered';
  record.deliveredById = interaction.user.id;
  record.deliveredByName = interaction.user.username;
  record.deliveredAt = Date.now();
  if (deliveryNote) {
    record.note = record.note ? `${record.note} | Delivery: ${deliveryNote}` : `Delivery: ${deliveryNote}`;
  }
  saveData();

  const updatedEmbed = buildSubSellerEmbed(record);
  const updatedRow = buildSubSellerButtons(record.id, true);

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
              ? `\nProof and vouch prompt were automatically sent to <#${record.ticketChannelId}>.`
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
    if (record.ticketChannelId) {
      const target = await fetchTargetTicketMessage(record);
      if (target.error) return interaction.editReply(`⚠️ ${target.error}`);
      const res = await markSent(target.mainMsg, target.ticketChannel, target.ticketChannel.guild, interaction.user, null);
      if (res && res.error) return interaction.editReply(res.error);
    }
    await completeSubSellerCard(interaction, record, null, '', Boolean(record.ticketChannelId));
    return interaction.editReply(
      record.ticketChannelId
        ? `Sent order **#${record.orderId}** directly to <#${record.ticketChannelId}>.`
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
  if (record.ticketChannelId) {
    const target = await fetchTargetTicketMessage(record);
    if (target.error) {
      return interaction.editReply(`⚠️ ${target.error}`);
    }
    const proofs = validFiles.map((a) => ({ url: a.url, name: a.name }));
    const res = await markSent(target.mainMsg, target.ticketChannel, target.ticketChannel.guild, interaction.user, proofs);
    if (res && res.error) {
      return interaction.editReply(res.error);
    }
    deliveredToTicket = true;
  }

  await completeSubSellerCard(interaction, record, validFiles[0] || null, deliveryNote, deliveredToTicket);
  return interaction.editReply(
    deliveredToTicket
      ? `Sent order **#${record.orderId}** with ${validFiles.length} proof picture${validFiles.length === 1 ? '' : 's'} directly to <#${record.ticketChannelId}>!`
      : `Marked order **#${record.orderId}** as sent.`
  );
}

async function handle(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'subseller') {
    await runSubSellerCommand(interaction);
    return true;
  }

  if (interaction.isButton()) {
    if (interaction.customId.startsWith('subseller_copy:')) {
      await handleCopyInfo(interaction);
      return true;
    }
    if (interaction.customId.startsWith('subseller_sent:') || interaction.customId.startsWith('subseller_done:')) {
      await handleSentButton(interaction);
      return true;
    }
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId.startsWith('subseller_copy_modal:')) {
      await interaction.reply({ content: 'Closed.', flags: EPHEMERAL });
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

module.exports = { commands, handle };
