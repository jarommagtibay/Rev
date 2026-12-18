// Roblox buying flow: Roblox button -> choice -> order form -> private ticket + queue
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { CURRENCY, COLOR, STAFF_ROLE_ID, SHOP_CLOSED_TEXT } = require('../config');
const {
  data,
  saveData,
  formatPeso,
  robuxPrice,
  isBlacklisted,
  generateOrderId,
  getExpressFee,
  getSavedAccount,
  saveUserAccount,
  clearSavedAccount,
  getSubSellerListings,
  buildSubSellerAllocationPlan,
} = require('../core/data');
const { EPHEMERAL, parseOrderAmount, ticketLimitMessage } = require('../core/helpers');
const {
  orderHeadline,
  ticketRows,
  makeSafeName,
  createTicketChannel,
  sendPaymentMessage,
} = require('../core/ticket');
const {
  refreshQueue,
  availableStock,
  availableSubSellerStock,
  totalAvailableRobux,
  computeRobuxAllocation,
  notEnoughStockMessage,
} = require('../core/queue');
const { logTicketCreated } = require('../core/audit');
const { applyPromoDiscount, commitPromoUse } = require('./promo');
const { getRobloxProfile } = require('../core/roblox');
const { areAllStaffOffDuty, getOffDutyNote } = require('./duty');
const { hasUnvouchedBuyer, getUnvouchedBuyer, buildUnvouchedBlockEmbed } = require('../core/unvouched');

const commands = [];

// Returns a message if nobody can order right now, otherwise null.
// Stock that is already taken by orders waiting in the queue does not count.
function stockBlockMessage() {
  const availShop = availableStock();
  const availSub = availableSubSellerStock();
  const ratedSubs = getSubSellerListings().filter((s) => s.available > 0 && s.customerRate != null);
  const canBuyShop = availShop > 0 && data.rate > 0;
  const canBuySub = availSub > 0 && (ratedSubs.length > 0 || data.rate > 0);

  if (!canBuyShop && !canBuySub) {
    if ((data.stock > 0 && data.shopStockEnabled !== false) || (data.subSellerStock || 0) > 0) {
      return 'All of our Robux stock is currently reserved by orders in the queue. Please check back later.';
    }
    return 'Sorry, we are out of Robux stock right now. Please check back later.';
  }
  if (totalAvailableRobux() <= 0) {
    return 'All of our Robux stock is already reserved by orders in the queue. Please check back later.';
  }
  return null;
}

function buildSubSellerSelectRow(listings) {
  const options = [
    {
      label: '⚡ Auto-Pick Lowest Rate',
      description: 'Automatically uses the cheapest available sub-seller(s)',
      value: 'auto',
    },
    ...listings.slice(0, 24).map((s) => ({
      label: `${s.username} — ${CURRENCY}${s.customerRate}/100 R$`.slice(0, 100),
      description: `${s.available.toLocaleString()} Robux available • Auto-overflows if order is larger`.slice(0, 100),
      value: s.userId,
    })),
  ];

  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('buy_pick_subseller')
      .setPlaceholder('🤝 Choose a Sub-Seller (sorted by lowest rate)...')
      .addOptions(options)
  );
}

function buildChoicePayload(userId) {
  const saved = getSavedAccount(userId, 'robux');
  const availShop = availableStock();
  const shopEnabled = data.shopStockEnabled !== false;
  const shopUnavailable = !shopEnabled || availShop <= 0 || data.rate <= 0;
  const subListings = getSubSellerListings().filter((s) => s.available > 0 && s.customerRate != null);

  const components = [];
  let content = '';

  if (shopUnavailable && subListings.length > 0) {
    content =
      `⚠️ **Our Shop Stock is currently unavailable.**\n` +
      `You can still order from our **Sub-Sellers** below! Pick a sub-seller, then enter how much Robux you want.\n` +
      `*(If your order is bigger than their stock, the remaining Robux will automatically pick the next cheapest sub-seller!)*`;
    components.push(buildSubSellerSelectRow(subListings));
  } else {
    const choiceRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('buy_by_robux')
        .setLabel('Order by Robux amount')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId('buy_by_price')
        .setLabel(`Order by price (${CURRENCY})`)
        .setStyle(ButtonStyle.Danger)
    );
    components.push(choiceRow);
    content = 'How do you want to order?';

    if (subListings.length > 0) {
      content += `\n*Or pick a specific **Sub-Seller** from the dropdown below:*`;
      components.push(buildSubSellerSelectRow(subListings));
    }
  }

  if (saved && saved.username) {
    const reorderAmount = Number(saved.lastAmount) || 0;
    const reorderPrice = !shopUnavailable && reorderAmount > 0 ? formatPeso(robuxPrice(reorderAmount)) : '';
    content +=
      `\n\n💾 **Saved Roblox Account:** **${saved.name}** (\`@${saved.username}\`)` +
      (reorderPrice
        ? `\n• **Last Order:** **${reorderAmount.toLocaleString()} Robux** (${reorderPrice} at current rate)`
        : '') +
      `\n*Tip: Forms automatically pre-fill your saved account!*`;

    const savedRow = new ActionRowBuilder();
    if (!shopUnavailable && reorderAmount > 0) {
      savedRow.addComponents(
        new ButtonBuilder()
          .setCustomId('buy_robux_reorder')
          .setLabel(`1-Click Reorder (${reorderAmount.toLocaleString()} R$)`.slice(0, 80))
          .setStyle(ButtonStyle.Success)
      );
    }
    savedRow.addComponents(
      new ButtonBuilder()
        .setCustomId('clear_saved_account:robux')
        .setLabel('Forget Saved Account')
        .setStyle(ButtonStyle.Secondary)
    );
    components.push(savedRow);
  }

  return { content, components };
}

// Buy button -> ask how they want to order (Robux amount or price)
async function showChoice(interaction) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  if (isBlacklisted(interaction.user.id)) {
    const entry = (data.blacklist || []).find((b) => b.userId === interaction.user.id);
    const reason = entry && entry.reason ? `\nReason: **${entry.reason}**` : '';
    return interaction.reply({
      content: `🚫 You are blacklisted from opening tickets in this shop.${reason}`,
      flags: EPHEMERAL,
    });
  }

  if (!data.shopOpen) {
    return interaction.reply({ content: SHOP_CLOSED_TEXT, flags: EPHEMERAL });
  }

  const stockMessage = stockBlockMessage();
  if (stockMessage) {
    return interaction.reply({ content: stockMessage, flags: EPHEMERAL });
  }

  const limitMessage = ticketLimitMessage(interaction.guild, interaction.user.id, 'robux', 'Robux');
  if (limitMessage) {
    return interaction.reply({ content: limitMessage, flags: EPHEMERAL });
  }

  return interaction.reply({
    ...buildChoicePayload(interaction.user.id),
    flags: EPHEMERAL,
  });
}

// Choice button -> show the form for the chosen option
async function showForm(interaction, presetRobuxAmount = null, preferredSubSellerId = null) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  if (isBlacklisted(interaction.user.id)) {
    const entry = (data.blacklist || []).find((b) => b.userId === interaction.user.id);
    const reason = entry && entry.reason ? `\nReason: **${entry.reason}**` : '';
    return interaction.reply({
      content: `🚫 You are blacklisted from opening tickets in this shop.${reason}`,
      flags: EPHEMERAL,
    });
  }

  if (!data.shopOpen) {
    return interaction.reply({ content: SHOP_CLOSED_TEXT, flags: EPHEMERAL });
  }

  const stockMessage = stockBlockMessage();
  if (stockMessage) {
    return interaction.reply({ content: stockMessage, flags: EPHEMERAL });
  }

  const limitMessage = ticketLimitMessage(interaction.guild, interaction.user.id, 'robux', 'Robux');
  if (limitMessage) {
    return interaction.reply({ content: limitMessage, flags: EPHEMERAL });
  }

  const isSubPick = preferredSubSellerId !== null;
  const mode = isSubPick
    ? 'subseller'
    : presetRobuxAmount !== null || interaction.customId === 'buy_by_robux'
    ? 'robux'
    : 'price';

  const modalId = isSubPick ? `robux_form:subseller:${preferredSubSellerId}` : `robux_form:${mode}`;
  const modalTitle = isSubPick
    ? 'Order Robux (Sub-Seller)'
    : mode === 'robux'
    ? 'Order by Robux amount'
    : 'Order by price';

  const modal = new ModalBuilder()
    .setCustomId(modalId)
    .setTitle(modalTitle);

  const saved = getSavedAccount(interaction.user.id, 'robux');

  const nameInput = new TextInputBuilder()
    .setCustomId('account_name')
    .setLabel('Account name (display name)')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(50);
  if (saved && saved.name) nameInput.setValue(String(saved.name).slice(0, 50));

  const usernameInput = new TextInputBuilder()
    .setCustomId('account_username')
    .setLabel('Account username')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(50);
  if (saved && saved.username) usernameInput.setValue(String(saved.username).slice(0, 50));

  const valueInput = new TextInputBuilder()
    .setCustomId('amount_value')
    .setLabel(mode === 'price' ? `How much do you want to pay (${CURRENCY})?` : 'How much Robux?')
    .setPlaceholder(mode === 'price' ? 'e.g. 350' : 'e.g. 500')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(10);
  if (presetRobuxAmount !== null) {
    valueInput.setValue(String(presetRobuxAmount));
  }

  const promoInput = new TextInputBuilder()
    .setCustomId('promo_code')
    .setLabel('Promo Code (Optional)')
    .setPlaceholder('Enter discount code if you have one')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(20);

  const expressFee = getExpressFee();
  const expressInput = new TextInputBuilder()
    .setCustomId('express_delivery')
    .setLabel(`⚡ Express Queue (+${CURRENCY}${expressFee})? Type YES`)
    .setPlaceholder('Type YES to skip the line, or leave blank')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(5);

  modal.addComponents(
    new ActionRowBuilder().addComponents(nameInput),
    new ActionRowBuilder().addComponents(usernameInput),
    new ActionRowBuilder().addComponents(valueInput),
    new ActionRowBuilder().addComponents(promoInput),
    new ActionRowBuilder().addComponents(expressInput)
  );

  return interaction.showModal(modal);
}

// Shared ticket creation for both modal form submission and 1-Click Reorder
async function openRobuxTicket(
  interaction,
  { name, username, amount, promoCode = '', isExpress = false, preferredSubSellerId = null }
) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  if (isBlacklisted(interaction.user.id)) {
    const entry = (data.blacklist || []).find((b) => b.userId === interaction.user.id);
    const reason = entry && entry.reason ? `\nReason: **${entry.reason}**` : '';
    return interaction.reply({
      content: `🚫 You are blacklisted from opening tickets in this shop.${reason}`,
      flags: EPHEMERAL,
    });
  }

  // The shop may have been closed while the customer was filling in the form
  if (!data.shopOpen) {
    return interaction.reply({ content: SHOP_CLOSED_TEXT, flags: EPHEMERAL });
  }

  const blockMsg = stockBlockMessage();
  if (blockMsg) {
    return interaction.reply({ content: blockMsg, flags: EPHEMERAL });
  }

  const limitMessage = ticketLimitMessage(interaction.guild, interaction.user.id, 'robux', 'Robux');
  if (limitMessage) {
    return interaction.reply({ content: limitMessage, flags: EPHEMERAL });
  }

  // Decide allocation & pricing (Sub-seller direct pick / shop stock OFF -> per-seller rate + ₱2 auto-overflow)
  const forceSubSeller = preferredSubSellerId !== null || availableStock() <= 0;
  let initialAlloc = null;
  let initialPlan = null;
  let basePrice = 0;

  if (forceSubSeller) {
    const prefId = preferredSubSellerId && preferredSubSellerId !== 'auto' ? preferredSubSellerId : null;
    initialPlan = buildSubSellerAllocationPlan(amount, prefId);
    if (!initialPlan.enough) {
      return interaction.reply({ content: notEnoughStockMessage(initialPlan.available), flags: EPHEMERAL });
    }
    basePrice = initialPlan.totalCustomerPrice;
    initialAlloc = {
      enough: true,
      available: initialPlan.available,
      shopAmount: 0,
      subSellerAmount: amount,
      isSubSeller: true,
      isSplitOrder: false,
    };
  } else {
    initialAlloc = computeRobuxAllocation(amount);
    if (!initialAlloc.enough) {
      return interaction.reply({ content: notEnoughStockMessage(initialAlloc.available), flags: EPHEMERAL });
    }
    if (initialAlloc.isSplitOrder && initialAlloc.subSellerAmount > 0) {
      const subPlan = buildSubSellerAllocationPlan(initialAlloc.subSellerAmount, null);
      if (subPlan.enough) {
        initialPlan = subPlan;
        basePrice = robuxPrice(initialAlloc.shopAmount) + subPlan.totalCustomerPrice;
      } else {
        basePrice = robuxPrice(amount);
      }
    } else {
      basePrice = robuxPrice(amount);
    }
  }

  // Validate promo code discount if provided (do NOT consume uses until ticket is queued)
  let price = basePrice;
  let promoNote = '';
  let appliedPromo = null;
  let promoDiscount = 0;
  if (promoCode) {
    const res = applyPromoDiscount(promoCode, basePrice, interaction.user.id);
    if (res.error) {
      return interaction.reply({ content: `⚠️ Promo Code Error: ${res.error}`, flags: EPHEMERAL });
    }
    price = res.price;
    promoDiscount = res.discount || 0;
    appliedPromo = res.promo;
    if (appliedPromo) {
      promoNote = ` (Discounted from ${formatPeso(basePrice)} via \`${appliedPromo.code}\`)`;
    }
  }

  // Add express fee if selected
  let expressNote = '';
  const expressFee = getExpressFee();
  if (isExpress) {
    price += expressFee;
    expressNote = ` (+${CURRENCY}${expressFee} Express)`;
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  // Lookup and strictly verify Roblox account before opening ticket
  const roblox = await getRobloxProfile(username);
  if (roblox && roblox.notFound) {
    return interaction.editReply({
      content:
        `❌ **Roblox Account Not Found!** No account named \`${username}\` exists on Roblox.\n\n` +
        `Please check your spelling (use your exact Roblox @username, not display name) and try again to prevent wrong deliveries!`,
    });
  }

  const safeName = makeSafeName(interaction.user);
  const orderId = generateOrderId();

  // Position is decided before the channel is created so the name can include it
  const position = data.queue.length + 1;

  const channel = await createTicketChannel(interaction, position, safeName, 'robux');

  let message;
  try {
    const embed = new EmbedBuilder()
      .setAuthor({ name: 'REVÉUX  •  ORDER TICKET' })
      .setTitle('🧾  New Robux Order')
      .setColor(COLOR)
      .setDescription(orderHeadline(`${amount.toLocaleString()} Robux`, formatPeso(price)))
      .setThumbnail(roblox?.avatarUrl || interaction.user.displayAvatarURL())
      .addFields(
        { name: 'Order ID', value: `\`#${orderId}\``, inline: true },
        { name: 'Account Name', value: `\`\`\`\n${name}\n\`\`\``, inline: true },
        { name: 'Account Username', value: `\`\`\`\n${username}\n\`\`\``, inline: true },
        { name: 'Robux Amount', value: amount.toLocaleString(), inline: true },
        { name: 'Price', value: `${formatPeso(price)}${promoNote}${expressNote}`, inline: true },
        { name: 'Queue Position', value: isExpress ? `#1 ⚡ EXPRESS` : `#${position}`, inline: true },
        { name: 'Opened by', value: `${interaction.user}` }
      )
      .setFooter({ text: `Order #${orderId} • Rate: ${CURRENCY}${data.rate} per 100 Robux` })
      .setTimestamp();

    if (initialAlloc.isSplitOrder) {
      embed.addFields({
        name: '📦  Fulfillment Split',
        value: `**${initialAlloc.shopAmount.toLocaleString()} R$** from Shop Stock + **${initialAlloc.subSellerAmount.toLocaleString()} R$** from Sub-Seller Stock`,
        inline: false,
      });
    }

    if (initialPlan && initialPlan.slices.length > 0) {
      const sliceLines = initialPlan.slices.map((s) => {
        const who = s.sellerId ? `<@${s.sellerId}>` : s.sellerName;
        return `• ${who}: **${s.amount.toLocaleString()} R$** (${CURRENCY}${s.customerRate}/100 R$ = **${formatPeso(s.customerPrice)}**)`;
      });
      if (initialPlan.slices.length > 1) {
        sliceLines.push('*Auto-split across sub-sellers — each seller will send their portion separately!*');
      }
      embed.addFields({
        name: '🤝  Sub-Seller Breakdown',
        value: sliceLines.join('\n').slice(0, 1024),
        inline: false,
      });
    }

    if (isExpress) {
      embed.addFields({
        name: '⚡  Priority Level',
        value: `**VIP EXPRESS QUEUE (+${CURRENCY}${expressFee})** — Prioritized at the front of the line!`,
        inline: false,
      });
    }

    if (roblox && !roblox.notFound) {
      embed.addFields({
        name: '👤  Roblox Profile',
        value: `[**${roblox.displayName}** (@${roblox.name})](${roblox.profileUrl})\n*(Avatar verified above)*`,
        inline: false,
      });
    } else if (roblox && roblox.notFound) {
      embed.addFields({
        name: '⚠️  Roblox Warning',
        value: `No account named \`${username}\` found on Roblox! Please verify spelling before sending.`,
        inline: false,
      });
    }

    const staffAlert = isExpress
      ? `<@&${STAFF_ROLE_ID}> ⚡ **VIP EXPRESS ORDER** (prioritize immediately!)`
      : `<@&${STAFF_ROLE_ID}>`;

    message = await channel.send({
      content: `${interaction.user} ${staffAlert}`,
      embeds: [embed],
      components: ticketRows('open', false, true, false, Boolean(isExpress)),
      allowedMentions: { parse: ['users', 'roles'] },
    });

    await sendPaymentMessage(channel, formatPeso(price), `${amount.toLocaleString()} Robux`);
  } catch (err) {
    await channel.delete().catch(() => {});
    console.error('Could not initialize Robux ticket:', err);
    return interaction.editReply('⚠️ Could not create your ticket right now. Please try again.');
  }

  // Check stock & promo availability once more right before committing to the queue
  let alloc = null;
  let finalPlan = null;
  if (forceSubSeller) {
    const prefId = preferredSubSellerId && preferredSubSellerId !== 'auto' ? preferredSubSellerId : null;
    finalPlan = buildSubSellerAllocationPlan(amount, prefId);
    if (!finalPlan.enough) {
      await channel.delete().catch(() => {});
      return interaction.editReply(notEnoughStockMessage(finalPlan.available));
    }
    alloc = {
      enough: true,
      available: finalPlan.available,
      shopAmount: 0,
      subSellerAmount: amount,
      isSubSeller: true,
      isSplitOrder: false,
    };
  } else {
    alloc = computeRobuxAllocation(amount);
    if (!alloc.enough) {
      await channel.delete().catch(() => {});
      return interaction.editReply(notEnoughStockMessage(alloc.available));
    }
    if (alloc.isSplitOrder && alloc.subSellerAmount > 0) {
      const subPlan = buildSubSellerAllocationPlan(alloc.subSellerAmount, null);
      if (subPlan.enough) finalPlan = subPlan;
    }
  }
  if (appliedPromo) {
    const promoRecheck = applyPromoDiscount(promoCode, basePrice, interaction.user.id);
    if (promoRecheck.error) {
      await channel.delete().catch(() => { });
      return interaction.editReply(`⚠️ Promo Code Error: ${promoRecheck.error}`);
    }
    commitPromoUse(appliedPromo, interaction.user.id);
  }

  const planSlices = finalPlan ? finalPlan.slices : null;
  const singlePlanSeller = planSlices && planSlices.length === 1 ? planSlices[0] : null;

  const entry = {
    orderId,
    channelId: channel.id,
    messageId: message.id,
    userId: interaction.user.id,
    name,
    username,
    safeName,
    amount,
    price,
    joinedAt: Date.now(),
    notifiedNext: false,
    shownPosition: isExpress ? `#1 ⚡ EXPRESS` : `#${position}`,
    isExpress,
    expressFee: isExpress ? expressFee : 0,
    promoCode: appliedPromo ? appliedPromo.code : null,
    promoDiscount,
    isSubSeller: alloc.isSubSeller,
    isSplitOrder: alloc.isSplitOrder,
    shopAmount: alloc.shopAmount,
    subSellerAmount: alloc.subSellerAmount,
    subSellerId: singlePlanSeller ? singlePlanSeller.sellerId : null,
    subSellerName: singlePlanSeller ? singlePlanSeller.sellerName : null,
    subSellerPlan: planSlices,
    shopSent: false,
    subSellerSent: false,
  };

  // Express orders are placed at the front of the active queue
  if (isExpress) {
    const insertIdx = data.queue.findIndex((e) => !e.isExpress);
    if (insertIdx === -1) data.queue.push(entry);
    else data.queue.splice(insertIdx, 0, entry);
  } else {
    data.queue.push(entry);
  }
  saveData();

  // Save buyer's Roblox account & last amount for 1-click reorder / pre-filled forms
  saveUserAccount(interaction.user.id, 'robux', {
    name,
    username,
    lastAmount: amount,
  });

  // If all staff are currently off-duty, display off-duty notice
  if (areAllStaffOffDuty()) {
    const note = getOffDutyNote();
    const noteLine = note ? `\n\n**Staff Note:**\n${note}` : '';
    await channel.send({
      embeds: [
        new EmbedBuilder()
          .setColor(0x2b2d31)
          .setTitle('⏸️  Staff Notice: Staff Is Currently Off-Duty')
          .setDescription(
            'Our staff team is currently taking a break or off-duty.\n\n' +
            '📋 **Order Reserved in Queue:** Your order has been placed and saved in the queue.\n' +
            '💳 **Payment QR Code:** As soon as staff is back on-duty, they will send the payment QR code here in this ticket.\n' +
            `⚡ **Fulfillment:** Your order will be prioritized and fulfilled as soon as staff returns online!${noteLine}`
          )
          .setFooter({ text: 'Reveux Shop • Orders are fulfilled in queue order' })
          .setTimestamp(),
      ],
    });
  }

  // Record who opened the ticket in the audit channel (not awaited, never blocks the customer)
  logTicketCreated(interaction, {
    channel,
    item: `${amount.toLocaleString()} Robux${isExpress ? ' (⚡ Express)' : ''}`,
    price: formatPeso(price),
    details: [
      { name: 'Account Name', value: name },
      { name: 'Account Username', value: username },
    ],
  }).then((id) => {
    // Remember the log message, so Edit Order can update the amount in it
    if (id) {
      entry.auditMessageId = id;
      saveData();
    }
  });

  // Greet them with their position (and ping them if they're first)
  await refreshQueue(interaction.guild);

  const posText = isExpress ? '**#1 ⚡ EXPRESS**' : `**#${position}**`;
  return interaction.editReply(
    `Your ticket has been created: ${channel}\nYour position in the queue: ${posText}`
  );
}

// Order form submitted -> create the private ticket channel + join the queue
async function createTicket(interaction) {
  const parts = interaction.customId.split(':');
  const mode = parts[1];
  const preferredSubSellerId = mode === 'subseller' ? parts[2] || 'auto' : null;
  const name = interaction.fields.getTextInputValue('account_name').trim();
  const username = interaction.fields.getTextInputValue('account_username').trim();
  const value = interaction.fields.getTextInputValue('amount_value');
  const promoCode = (interaction.fields.getTextInputValue('promo_code') || '').trim();
  const expressVal = (interaction.fields.getTextInputValue('express_delivery') || '').trim().toUpperCase();
  const isExpress = expressVal === 'YES' || expressVal === 'Y';

  let amount;
  if (mode === 'subseller') {
    const cleanNum = String(value || '').replace(/,/g, '').trim();
    if (!/^\d+$/.test(cleanNum) || parseInt(cleanNum, 10) < 1) {
      return interaction.reply({ content: 'Please enter a valid Robux amount (whole number, e.g. 500).', flags: EPHEMERAL });
    }
    amount = parseInt(cleanNum, 10);
  } else {
    const parsed = parseOrderAmount(
      mode === 'robux' ? value : '',
      mode === 'price' ? value : ''
    );
    if (parsed.error) {
      return interaction.reply({ content: parsed.error, flags: EPHEMERAL });
    }
    amount = parsed.amount;
  }

  return openRobuxTicket(interaction, {
    name,
    username,
    amount,
    promoCode,
    isExpress,
    preferredSubSellerId,
  });
}

// 1-Click Reorder button -> uses saved Roblox display name, @username, and last amount
async function reorderRobux(interaction) {
  const saved = getSavedAccount(interaction.user.id, 'robux');
  if (!saved || !saved.name || !saved.username || !(Number(saved.lastAmount) > 0)) {
    return interaction.reply({
      content: 'ℹ️ No saved Robux order found yet. Place an order once and we will save it for 1-click reorder!',
      flags: EPHEMERAL,
    });
  }

  return openRobuxTicket(interaction, {
    name: saved.name,
    username: saved.username,
    amount: Number(saved.lastAmount),
    promoCode: '',
    isExpress: false,
  });
}

async function handle(interaction) {
  if (interaction.isButton() && interaction.customId === 'buy_robux') {
    await showChoice(interaction);
    return true;
  }

  if (interaction.isButton() && interaction.customId === 'buy_robux_reorder') {
    await reorderRobux(interaction);
    return true;
  }

  if (interaction.isButton() && interaction.customId === 'clear_saved_account:robux') {
    clearSavedAccount(interaction.user.id, 'robux');
    await interaction.update({
      ...buildChoicePayload(interaction.user.id),
    });
    return true;
  }

  if (interaction.isStringSelectMenu() && interaction.customId === 'buy_pick_subseller') {
    const picked = interaction.values[0] || 'auto';
    await showForm(interaction, null, picked);
    return true;
  }

  if (
    interaction.isButton() &&
    (interaction.customId === 'buy_by_robux' || interaction.customId === 'buy_by_price')
  ) {
    await showForm(interaction);
    return true;
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith('robux_form:')) {
    await createTicket(interaction);
    return true;
  }

  return false;
}

module.exports = { commands, handle, showForm };