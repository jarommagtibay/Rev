// Ticket embed fields, buttons, receipt, and shared ticket creation helpers
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
} = require('discord.js');
const { COLOR, CURRENCY, RECEIPT_CHANNEL_ID, STAFF_ROLE_ID, CATEGORY_ID, PAYEES, TIP_CHANNEL_ID } = require('../config');
const client = require('./client');
const M = require('../messages');
const { baseName, fill } = require('./helpers');
const { generateReceiptCard } = require('./receiptCard');
const { data, formatPeso, getExpressFee } = require('./data');

// Big headline at the top of the order card: what was bought + the price, large and easy to see.
// Only decoration: nothing in the bot reads the description, the fields below stay the real data.
// itemText e.g. "1,000 Robux" or "Mobile Legends  •  112 Diamonds", priceText e.g. "₱117"
function orderHeadline(itemText, priceText, icon = '💎') {
  return `### ${icon}  ${itemText}\n## ${priceText}\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬`;
}

function setPositionField(embed, value) {
  const fields = (embed.data.fields || []).filter((f) => f.name !== 'Queue Position');
  // Put it right after the Price field
  const priceIndex = fields.findIndex((f) => f.name === 'Price');
  const field = { name: 'Queue Position', value, inline: true };
  if (priceIndex === -1) fields.push(field);
  else fields.splice(priceIndex + 1, 0, field);
  embed.setFields(fields);
}

function setStatusField(embed, value) {
  const fields = (embed.data.fields || []).filter((f) => f.name !== 'Status');
  const field = { name: 'Status', value };
  const vouchIndex = fields.findIndex((f) => f.name === 'Vouch');
  if (vouchIndex === -1) fields.push(field);
  else fields.splice(vouchIndex, 0, field);
  embed.setFields(fields);
}

function stageFromEmbed(embed) {
  const status = ((embed.data.fields || []).find((f) => f.name === 'Status') || {}).value || '';
  if (status.startsWith('Completed')) return 'completed';
  if (status.startsWith('Sent')) return 'sent';
  if (status.startsWith('Processing')) return 'processing';
  return 'open';
}

function isVouched(embed) {
  return (embed.data.fields || []).some((f) => f.name === 'Vouch');
}

function isPaid(embed) {
  return (embed.data.fields || []).some((f) => f.name === 'Payment');
}

// true for Robux orders, false for game credit orders (ML / HOK / CODM) or gift cards
function isRobuxOrder(embed) {
  return (embed.data.fields || []).some((f) => f.name === 'Robux Amount');
}

// true for Roblox Gift Card orders
function isGiftCardOrder(embed) {
  const fields = (embed && (embed.data ? embed.data.fields : embed.fields)) || [];
  return fields.some((f) => f.name === 'Game' && String(f.value).trim() === 'Roblox Gift Card');
}

// Adds the Payment field (kept before Status and Vouch)
function setPaymentField(embed, value) {
  const fields = (embed.data.fields || []).filter((f) => f.name !== 'Payment');
  const field = { name: 'Payment', value };
  let index = fields.findIndex((f) => f.name === 'Status');
  if (index === -1) index = fields.findIndex((f) => f.name === 'Vouch');
  if (index === -1) fields.push(field);
  else fields.splice(index, 0, field);
  embed.setFields(fields);
}

// Updates or removes the Payment Progress field (tracks partial/split transfers vs remaining balance)
function setPaymentProgressField(embed, amountPaid, orderTotal, paymentCount = 1) {
  const fields = (embed.data.fields || []).filter((f) => f.name !== 'Payment Progress');
  const paid = Number(amountPaid) || 0;
  const total = Number(orderTotal) || 0;

  if (paid > 0 && total > 0) {
    const remaining = Math.max(0, total - paid);
    const countNote = paymentCount > 1 ? ` (${paymentCount} transfers)` : '';
    let value;
    if (remaining > 0.01) {
      value = `Paid: **${CURRENCY}${paid.toFixed(2)}** / **${CURRENCY}${total.toFixed(2)}**${countNote}\nRemaining: **${CURRENCY}${remaining.toFixed(2)}** ⏳`;
    } else if (paid > total + 0.01) {
      value = `Paid: **${CURRENCY}${paid.toFixed(2)}** / **${CURRENCY}${total.toFixed(2)}**${countNote} ✅ (+${CURRENCY}${(paid - total).toFixed(2)})`;
    } else {
      value = `Paid: **${CURRENCY}${paid.toFixed(2)}** / **${CURRENCY}${total.toFixed(2)}**${countNote} ✅ Paid in Full`;
    }

    const field = { name: 'Payment Progress', value, inline: false };
    let index = fields.findIndex((f) => f.name === 'Payment');
    if (index === -1) index = fields.findIndex((f) => f.name === 'Status');
    if (index === -1) index = fields.findIndex((f) => f.name === 'Vouch');
    if (index === -1) fields.push(field);
    else fields.splice(index, 0, field);
  }

  embed.setFields(fields);
}

function getAmount(embed) {
  const field = (embed.data.fields || []).find((f) => f.name === 'Robux Amount');
  return field ? Number(field.value.replace(/,/g, '')) : 0;
}

// Buttons shown in the ticket depending on the order stage
// paid = true once staff marked the payment as received (hides that button)
// canEdit is not used anymore: Edit Order now shows for Robux AND game orders
function ticketRows(stage, paid, canEdit = true, onHold = false, isExpress = false, isGiftCard = false) {
  const btn = (id, label, style) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

  const giftCardRow = isGiftCard
    ? new ActionRowBuilder().addComponents(
        ...(stage !== 'completed'
          ? [
              new ButtonBuilder()
                .setCustomId('gc_put_code')
                .setLabel('Put Gift Code')
                .setEmoji('🔑')
                .setStyle(ButtonStyle.Primary),
            ]
          : []),
        new ButtonBuilder()
          .setCustomId('gc_copy_code')
          .setLabel('Copy Gift Code')
          .setEmoji('📋')
          .setStyle(ButtonStyle.Success)
      )
    : null;

  // After the order is completed only Close remains (plus Copy Gift Code for gift card orders)
  if (stage === 'completed') {
    const rows = [
      new ActionRowBuilder().addComponents(
        btn('copy_info', 'Copy Info', ButtonStyle.Danger),
        btn('close_ticket', 'Close Ticket', ButtonStyle.Danger)
      ),
    ];
    if (giftCardRow) rows.push(giftCardRow);
    return rows;
  }

  // After the order is sent: Complete (staff) or Close (plus Gift Code buttons if gift card)
  if (stage === 'sent') {
    const rows = [
      new ActionRowBuilder().addComponents(
        btn('complete_order', 'Complete Order (Staff)', ButtonStyle.Danger),
        btn('copy_info', 'Copy Info', ButtonStyle.Danger),
        btn('close_ticket', 'Close Ticket', ButtonStyle.Danger)
      ),
    ];
    if (giftCardRow) rows.push(giftCardRow);
    return rows;
  }

  const staffButtons = [];
  if (!paid) staffButtons.push(btn('payment_received', 'Payment Received', ButtonStyle.Danger));
  staffButtons.push(
    btn('order_processing', 'Processing', ButtonStyle.Danger),
    btn('order_sent', 'Sent', ButtonStyle.Danger)
  );
  staffButtons.push(btn('edit_order', 'Edit Order', ButtonStyle.Danger));
  staffButtons.push(btn('complete_order', 'Complete Order (Staff)', ButtonStyle.Danger));

  const row2 = new ActionRowBuilder().addComponents(
    btn(onHold ? 'unhold_ticket' : 'hold_ticket', onHold ? 'Resume' : 'Hold', ButtonStyle.Danger),
    btn('copy_info', 'Copy Info', ButtonStyle.Danger),
    btn('close_ticket', 'Close Ticket', ButtonStyle.Danger)
  );
  if (!isExpress) {
    row2.addComponents(
      btn('upgrade_express', `⚡ Upgrade to Express (+${CURRENCY}${getExpressFee()})`, ButtonStyle.Success)
    );
  }

  const rows = [
    new ActionRowBuilder().addComponents(staffButtons),
    row2,
  ];
  if (giftCardRow) rows.push(giftCardRow);
  return rows;
}

// The Rating / Vouch buttons sent as a NEW message at the bottom of the ticket.
// mainMessageId is the id of the main ticket message (the order embed).
function vouchRow(mainMessageId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`vouch_star:1:${mainMessageId}`)
      .setLabel('⭐ 1')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`vouch_star:2:${mainMessageId}`)
      .setLabel('⭐ 2')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`vouch_star:3:${mainMessageId}`)
      .setLabel('⭐ 3')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`vouch_star:4:${mainMessageId}`)
      .setLabel('⭐ 4')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`vouch_star:5:${mainMessageId}`)
      .setLabel('⭐ 5')
      .setStyle(ButtonStyle.Success)
  );
}

// Posts a sleek, redesigned receipt of a completed order in the receipt channel (if RECEIPT_CHANNEL_ID is set)
async function postReceipt(embed, ticketChannel) {
  if (!RECEIPT_CHANNEL_ID) return;
  try {
    const fields = embed.data ? embed.data.fields || [] : embed.fields || [];
    const get = (name) => {
      const lower = name.toLowerCase();
      const match = fields.find((f) => f.name.toLowerCase() === lower || f.name.toLowerCase().includes(lower));
      return match ? match.value : '-';
    };
    const clean = (val) => val.replace(/```\n?/g, '').trim();

    const orderIdRaw = get('Order ID');
    const orderId = orderIdRaw !== '-' ? orderIdRaw.replace(/[`#]/g, '').trim() : 'REV-XXXX';
    const customer = get('Opened by');
    const payment = get('Payment');
    const status = get('Status');
    const ticketName = baseName(ticketChannel.name);

    let productName = 'Robux';
    let priceText = get('Price');
    if (priceText === '-') priceText = get('Flash Price');

    // Fallback search in data.ordersLog or data.queue for price
    const cleanOrderId = orderId.replace(/[`#]/g, '').trim();
    const logMatch =
      (data.ordersLog || []).find((o) => o.orderId === cleanOrderId || o.channelId === ticketChannel.id) ||
      (data.queue || []).find((q) => q.orderId === cleanOrderId || q.channelId === ticketChannel.id);
    if ((priceText === '-' || !priceText) && logMatch && logMatch.price) {
      priceText = formatPeso(logMatch.price);
    }
    // Also check description for currency match if still missing
    if ((priceText === '-' || !priceText) && embed.data && embed.data.description) {
      const match = embed.data.description.match(/(?:₱|PHP|\$)\s*[0-9,]+(?:\.[0-9]{2})?/i);
      if (match) priceText = match[0].trim();
    }
    if (!priceText || priceText === '-') priceText = '₱0.00';

    let accountInfo = '-';
    let gameName = 'Roblox';

    if (isRobuxOrder(embed)) {
      const amount = get('Robux Amount');
      productName = `${Number(amount.replace(/,/g, '') || 0).toLocaleString()} Robux`;
      const accUser = clean(get('Account Username'));
      const accName = clean(get('Account Name'));
      accountInfo = accUser !== '-' ? accUser : accName;
      if (accName !== '-' && accName !== accUser) {
        accountInfo += ` (${accName})`;
      }
    } else {
      gameName = get('Game') !== '-' ? get('Game') : 'Mobile Games';
      productName = `${get('Package')} (${gameName})`;
      const skip = new Set(['Opened by', 'Queue Position', 'Payment', 'Payment Progress', 'Status', 'Vouch', 'Game', 'Package', 'Price', 'Order ID']);
      const details = fields
        .filter((f) => !skip.has(f.name))
        .map((f) => `${f.name}: ${clean(f.value)}`);
      accountInfo = details.join(' • ') || '-';
    }

    // Resolve customer and staff real usernames and avatar
    const custIdMatch = (customer || '').match(/\d+/);
    const customerId = custIdMatch ? custIdMatch[0] : '';
    let customerName = customerId ? 'Customer' : 'Customer';
    let customerAvatar = undefined;

    if (customerId && ticketChannel.guild) {
      try {
        const member = await ticketChannel.guild.members.fetch(customerId).catch(() => null);
        if (member) {
          customerName = member.user.username;
          customerAvatar = member.user.displayAvatarURL({ extension: 'png', size: 128 });
        }
      } catch {}
    }

    let staffName = 'Staff';
    const staffIdMatch = (payment || '').match(/<@!?(\d+)>/);
    if (staffIdMatch && ticketChannel.guild) {
      try {
        const staffMember = await ticketChannel.guild.members.fetch(staffIdMatch[1]).catch(() => null);
        if (staffMember) staffName = staffMember.user.username;
      } catch {}
    } else {
      const cleanStaff = payment.replace(/Received by/i, '').replace(/<@!?\d+>/g, '').trim();
      if (cleanStaff && cleanStaff !== '-') staffName = cleanStaff;
    }

    // Try generating the graphic PNG receipt card
    let receiptResult = null;
    try {
      receiptResult = await generateReceiptCard({
        orderId,
        customerName,
        customerId,
        customerAvatar,
        productName,
        priceText,
        accountInfo,
        gameName,
        staffName,
        timestamp: Date.now(),
      });
    } catch (cardErr) {
      console.warn('Could not generate receipt card in postReceipt:', cardErr);
    }

    const receiptChannel = await client.channels.fetch(RECEIPT_CHANNEL_ID).catch(() => null);
    if (!receiptChannel) return;

    // Modern, aesthetic embed layout for #ticket-receipt
    const receiptEmbed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`🧾  Order Receipt ${orderId !== '-' ? orderId : ''}`.trim())
      .setDescription(
        `### ✨ Order Completed & Verified!\n` +
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
        `• **Order ID:** \`${orderId}\`\n` +
        `• **Customer:** ${customer}\n` +
        `• **Product:** **${productName}**\n` +
        `• **Price / Total:** **${priceText}**\n` +
        `• **Account:** \`${accountInfo}\`\n` +
        `• **Ticket:** \`#${ticketName}\`\n` +
        `• **Payment:** ${payment}\n` +
        `• **Status:** ${status}\n` +
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
      )
      .setFooter({ text: `Revéux Shop • Official Receipt ${orderId}` })
      .setTimestamp();

    const sendOpts = { embeds: [receiptEmbed] };

    // Attach high-res PNG invoice if Canvas generated it!
    if (receiptResult && receiptResult.attachment) {
      receiptEmbed.setImage(`attachment://${receiptResult.attachment.name}`);
      sendOpts.files = [receiptResult.attachment];
    } else if (receiptResult && receiptResult.embed && receiptResult.embed.data && receiptResult.embed.data.description) {
      // Append ASCII receipt card if canvas is not installed
      receiptEmbed.setDescription(
        receiptEmbed.data.description + '\n\n' + receiptResult.embed.data.description
      );
    }

    await receiptChannel.send(sendOpts);
  } catch (err) {
    console.error('Could not post receipt:', err);
  }
}

// ---------- Shared by every buying flow (Roblox and games) ----------
function makeSafeName(user) {
  return (
    user.username
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 20) || 'user'
  );
}

// Creates the private ticket channel (customer + staff + bot only)
// product = 'robux' or the game key (e.g. 'ml'), saved in the topic so the bot can count tickets per product
async function createTicketChannel(interaction, position, safeName, product) {
  const prefix = product === 'giftcard' ? `giftcard-${position}` : `queue-${position}`;
  return interaction.guild.channels.create({
    name: `${prefix}-${safeName}`,
    type: ChannelType.GuildText,
    parent: CATEGORY_ID || null,
    topic: `ticket:${interaction.user.id}:${product}`,
    permissionOverwrites: [
      {
        id: interaction.guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: interaction.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
        ],
      },
      {
        id: STAFF_ROLE_ID,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ManageChannels,
        ],
      },
      {
        id: client.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.EmbedLinks,
        ],
      },
    ],
  });
}

// Payment message with one button per payee (staff press a button to send that payee's QR)
// priceText e.g. "₱117", itemText e.g. "112 Diamonds (Mobile Legends)"
// The wording is in messages.js (payment). The defaults here are only a safety net: an empty
// embed footer or description would make Discord reject the whole message.
const PAYMENT_TEXT_DEFAULTS = {
  qrIntro: 'Staff will send you the QR code here. Once you have paid, send your receipt in this ticket.',
  noReceipt: '🧾  **No receipt = no process!**',
  refundNote: '⚠️  **For force refund, 20% of the total will be deducted.**',
  footer: 'Staff will send the payment QR in this ticket',
};

async function sendPaymentMessage(channel, priceText, itemText) {
  try {
    const T = { ...PAYMENT_TEXT_DEFAULTS, ...(M.payment || {}) };
    const payEmbed = new EmbedBuilder()
      .setTitle('💳  ' + fill(M.payment.title))
      .setColor(COLOR)
      .setDescription(
        `You need to pay\n## ${priceText}\nfor **${itemText}**\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬\n` +
        `${fill(T.qrIntro)}\n\n> ${fill(T.noReceipt)}\n> ${fill(T.refundNote)}`
      )
      .setFooter({ text: fill(T.footer) });

    // One button per payee in config.js (Discord: max 5 buttons per row)
    const buttons = PAYEES.map((p) =>
      new ButtonBuilder()
        .setCustomId(`pay_${p.key}`)
        .setLabel(p.buttonLabel || `Pay to ${p.name}`)
        .setStyle(ButtonStyle.Danger)
    );
    const rows = [];
    for (let i = 0; i < buttons.length && rows.length < 5; i += 5) {
      rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
    }

    await channel.send({ embeds: [payEmbed], components: rows });
  } catch (err) {
    console.error('Could not send payment message:', err);
  }
}

// Finds the staff member associated with an order ticket
function findStaffFromEmbed(embed, channelId) {
  if (!embed) return null;
  const { data: storeData } = require('./data');
  const fields = embed.data ? (embed.data.fields || []) : (embed.fields || []);
  const statusField = fields.find((f) => f.name === 'Status');
  const paymentField = fields.find((f) => f.name === 'Payment');

  for (const f of [statusField, paymentField]) {
    if (f && f.value) {
      const match = f.value.match(/<@!?(\d+)>/);
      if (match) {
        const userId = match[1];
        const known = storeData && storeData.staffStats && storeData.staffStats[userId];
        return { userId, username: (known && known.username) || '' };
      }
    }
  }

  if (channelId && storeData && Array.isArray(storeData.ordersLog)) {
    const logged = storeData.ordersLog.find((o) => o.channelId === channelId);
    if (logged) {
      if (logged.staffId) return { userId: logged.staffId, username: logged.staff || '' };
      if (logged.staff && storeData.staffStats) {
        const found = Object.entries(storeData.staffStats).find(([id, s]) => s.username === logged.staff);
        if (found) return { userId: found[0], username: found[1].username };
      }
    }
  }
  return null;
}

// Posts an automatic thank-you message in TIP_CHANNEL_ID when an overpayment is treated as a tip
async function postTipThankYou({ userId, orderId, itemText, orderTotal, paidTotal, tipAmount, ticketChannel }) {
  if (!TIP_CHANNEL_ID || !(Number(tipAmount) >= 0.01)) return false;
  try {
    const tipChannel = await client.channels.fetch(TIP_CHANNEL_ID).catch(() => null);
    if (!tipChannel) return false;

    const tipNum = Number(tipAmount);
    const totalNum = Number(orderTotal) || 0;
    const paidNum = Number(paidTotal) || totalNum + tipNum;

    const embed = new EmbedBuilder()
      .setColor(0xff4d6d)
      .setTitle('💝  Thank You for the Tip!')
      .setDescription(
        `Thank you so much ${userId ? `<@${userId}>` : 'customer'} for your generous tip! ♥\n\n` +
        `• **Tip Amount:** **${CURRENCY}${tipNum.toFixed(2)}**\n` +
        (itemText ? `• **Order:** ${orderId ? `\`#${orderId}\` — ` : ''}${itemText}\n` : '') +
        (totalNum > 0
          ? `• **Order Total:** **${CURRENCY}${totalNum.toFixed(2)}** • **Amount Paid:** **${CURRENCY}${paidNum.toFixed(2)}**\n`
          : '') +
        (ticketChannel ? `• **Ticket:** <#${ticketChannel.id}>` : '')
      )
      .setFooter({ text: 'Revéux Shop • Excess payment appreciated as a tip!' })
      .setTimestamp();

    await tipChannel.send({
      content: userId ? `💝 Thank you for the tip, <@${userId}>!` : undefined,
      embeds: [embed],
      allowedMentions: userId ? { users: [userId] } : { parse: [] },
    });
    return true;
  } catch (err) {
    console.warn('[tip] Could not post thank-you message to TIP_CHANNEL_ID:', err.message || err);
    return false;
  }
}

module.exports = {
  orderHeadline,
  setPositionField,
  setStatusField,
  stageFromEmbed,
  isVouched,
  isPaid,
  isRobuxOrder,
  isGiftCardOrder,
  setPaymentField,
  setPaymentProgressField,
  getAmount,
  ticketRows,
  vouchRow,
  postReceipt,
  makeSafeName,
  createTicketChannel,
  sendPaymentMessage,
  findStaffFromEmbed,
  postTipThankYou,
};