// Order progress: Processing, Sent (with proof), Edit Order (button + /edit command), Complete Order
const {
  ActionRowBuilder,
  EmbedBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { CURRENCY, COLOR } = require('../config');
const M = require('../messages');
const { GAMES } = require('../catalog');
const { generateReceiptCard } = require('../core/receiptCard');
const {
  data,
  saveData,
  formatPeso,
  robuxPrice,
  orderPriceText,
  recordStaffAction,
  recordCompletedOrderFromEntry,
  getGiftCards,
  findGiftCard,
  deductGiftCardStock,
  deductSubSellerStock,
} = require('../core/data');
const {
  EPHEMERAL,
  isStaff,
  ticketMessage,
  fromTemplate,
  fill,
  baseName,
  getCustomerId,
  parseOrderAmount,
  tryLock,
  safeRenameChannel,
} = require('../core/helpers');
const {
  orderHeadline,
  setPositionField,
  setStatusField,
  setPaymentProgressField,
  stageFromEmbed,
  getAmount,
  isPaid,
  isRobuxOrder,
  isGiftCardOrder,
  ticketRows,
  vouchRow,
  postReceipt,
} = require('../core/ticket');
const { refreshQueue, removeFromQueue, totalAvailableRobux, computeRobuxAllocation, notEnoughStockMessage, availableGiftCardStock } = require('../core/queue');
const { updateTicketLogOrder, updateTicketLogGameOrder } = require('../core/audit');
const { addUnvouchedBuyer } = require('../core/unvouched');
const {
  syncOrderAmount,
  markProcessing,
  markSent,
  showSentModal,
  runOrderCommand,
  PAYMENT_REQUIRED_MESSAGE,
  BUSY_MESSAGE,
} = require('../core/orderActions');

// Command name. You can change it in messages.js by adding  editorder: 'edit',  to commandNames.
const EDIT_COMMAND = M.commandNames.editorder || 'edit';

const commands = [
  new SlashCommandBuilder()
    .setName(M.commandNames.processing)
    .setDescription('Staff only: mark this ticket\'s order as processing'),
  new SlashCommandBuilder()
    .setName(M.commandNames.sent)
    .setDescription('Staff only: mark this ticket\'s order as sent (attach proof picture)'),
  new SlashCommandBuilder()
    .setName(EDIT_COMMAND)
    .setDescription('Staff only: edit this ticket\'s order (Robux or game credits)'),
];

// Processing button -> staff only
async function processingButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can use this button.',
      flags: EPHEMERAL,
    });
  }

  await interaction.deferUpdate();
  const result = await markProcessing(interaction.message, interaction.channel, interaction.user);
  await interaction.followUp({
    content: result.error || '⏳ Order marked as processing.',
    flags: EPHEMERAL,
  });
}

// Sent button -> staff only. Opens a popup to attach the proof picture.
async function sentButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can use this button.',
      flags: EPHEMERAL,
    });
  }

  return showSentModal(interaction);
}

// Proof popup submitted -> mark as sent (deducts stock, leaves the queue)
async function sentForm(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can mark orders as sent.',
      flags: EPHEMERAL,
    });
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.editReply(
      'This order is not in the queue anymore (it may already be sent or completed).'
    );
  }

  const files = interaction.fields.getUploadedFiles('proof');
  const validFiles = files ? files.filter((f) => (f.contentType || '').startsWith('image/')) : null;
  if (!validFiles || validFiles.size === 0) {
    return interaction.editReply(
      'Please attach at least one picture (PNG or JPG). Press **Sent** again and try once more.'
    );
  }

  const proofs = validFiles.map((attachment) => ({
    url: attachment.url,
    name: attachment.name,
  }));

  const message = await interaction.channel.messages.fetch({ message: entry.messageId, force: true });
  const result = await markSent(
    message,
    interaction.channel,
    interaction.guild,
    interaction.user,
    proofs,
    { fulfillmentSource: 'shop' }
  );

  if (result.error) {
    return interaction.editReply(result.error);
  }
  if (result.partial) {
    return interaction.editReply(
      `📦 Sent **${result.partAmount.toLocaleString()} Robux** (shop stock, 1/2) with ${proofs.length} proof picture${proofs.length === 1 ? '' : 's'} to the ticket.\n` +
      `Waiting on sub-seller to deliver the remaining **${result.remainingAmount.toLocaleString()} Robux**.`
    );
  }
  return interaction.editReply(
    `📦 Order marked as sent with ${proofs.length} proof picture${proofs.length === 1 ? '' : 's'}.`
  );
}

// Builds the Edit popup for a ticket (Robux popup or game popup).
// Used by the Edit Order button and the /edit command (staff check is done before calling this).
async function showEditModal(interaction) {
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({
      content: 'This order is no longer in the queue, so it can\'t be edited.',
      flags: EPHEMERAL,
    });
  }

  // ----- Roblox Gift Card order: pick from configured gift card items -----
  if (entry.type === 'giftcard') {
    const items = getGiftCards(true).filter((item) => availableGiftCardStock(item, interaction.channel.id) > 0);
    if (items.length === 0) {
      return interaction.reply({
        content: 'No active Roblox Gift Card items with available stock right now. Add items with `/giftcard add`.',
        flags: EPHEMERAL,
      });
    }

    const menu = new StringSelectMenuBuilder()
      .setCustomId('edit_giftcard_pkg')
      .setPlaceholder(`Current: ${entry.label}. Choose the new item`)
      .addOptions(
        items.slice(0, 25).map((item) => ({
          label: item.name.slice(0, 100),
          description: formatPeso(item.price),
          value: item.id,
        }))
      );

    return interaction.reply({
      content: `**Edit Roblox Gift Card order**\nCurrent: **${entry.label}** for **${formatPeso(entry.price)}**\nChoose the new gift card item.`,
      components: [new ActionRowBuilder().addComponents(menu)],
      flags: EPHEMERAL,
    });
  }

  // ----- Game credits order: package, price and the ID fields -----
  if (entry.type === 'game') {
    const game = GAMES[entry.game];
    if (!game) {
      return interaction.reply({
        content: 'This game is not in catalog.js anymore, so the order can\'t be edited.',
        flags: EPHEMERAL,
      });
    }

    // Same dropdown as the buy part: pick the new package, the price comes from catalog.js
    const menu = new StringSelectMenuBuilder()
      .setCustomId('edit_game_pkg')
      .setPlaceholder(`Current: ${entry.label}. Choose the new package`)
      .addOptions(
        game.packages.slice(0, 25).map((p, i) => ({
          label: p.label,
          description: formatPeso(p.price),
          value: String(i),
        }))
      );

    return interaction.reply({
      content: `**Edit ${game.name} order**\nCurrent: **${entry.label}** for **${formatPeso(entry.price)}**\nChoose the new package.`,
      components: [new ActionRowBuilder().addComponents(menu)],
      flags: EPHEMERAL,
    });
  }

  // ----- Robux order: amount or price -----
  const modal = new ModalBuilder()
    .setCustomId('edit_order_form')
    .setTitle('Edit Order');

  const amountInput = new TextInputBuilder()
    .setCustomId('robux_amount')
    .setLabel('New Robux amount (or leave blank)')
    .setPlaceholder(`Current: ${entry.amount}`)
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(10);

  const priceInput = new TextInputBuilder()
    .setCustomId('price_amount')
    .setLabel(`New price in ${CURRENCY} (or leave blank)`)
    .setPlaceholder(`Current: ${orderPriceText(entry)}`)
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(10);

  modal.addComponents(
    new ActionRowBuilder().addComponents(amountInput),
    new ActionRowBuilder().addComponents(priceInput)
  );

  return interaction.showModal(modal);
}

// Edit Order button -> staff only
async function editOrderButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can edit orders.',
      flags: EPHEMERAL,
    });
  }

  return showEditModal(interaction);
}

// Shared helper to apply a package/gift card change to the ticket embed, queue entry, and audit log
async function applyPackageEdit(interaction, entry, { gameName, newLabel, newPrice, itemId = null, icon = '🎮' }) {
  if (newLabel === entry.label && Number(newPrice) === Number(entry.price)) {
    return interaction.update({ content: 'Nothing was changed (same package).', components: [] });
  }

  await interaction.deferUpdate();

  const message = await interaction.channel.messages.fetch({ message: entry.messageId, force: true });
  const embed = EmbedBuilder.from(message.embeds[0]);
  const fields = (embed.data.fields || []).map((f) => {
    if (f.name === 'Package') return { ...f, value: newLabel };
    if (f.name === 'Price') return { ...f, value: formatPeso(newPrice) };
    return f;
  });
  embed.setFields(fields);
  if (entry.amountPaid > 0) {
    setPaymentProgressField(embed, entry.amountPaid, newPrice, (entry.payments && entry.payments.length) || 1);
  }
  embed.setDescription(orderHeadline(`${newLabel}  •  ${gameName}`, formatPeso(newPrice), icon));
  await message.edit({ embeds: [embed] });

  // Keep the first package so the ticket log can show "originally ..."
  if (!entry.originalLabel) {
    entry.originalLabel = entry.label;
    entry.originalPrice = entry.price;
  }
  entry.label = newLabel;
  entry.price = newPrice;
  if (itemId) entry.itemId = itemId;
  saveData();
  if (entry.type === 'giftcard') {
    try {
      require('./giftcard').refreshGiftCardPanel().catch(() => {});
    } catch {}
  }

  // Update the ticket log (audit channel), not awaited, never blocks
  updateTicketLogGameOrder(
    entry,
    `${newLabel}  •  ${gameName}`,
    formatPeso(newPrice),
    `${entry.originalLabel} (${formatPeso(entry.originalPrice)})`
  );

  await interaction.channel.send({
    content: `<@${entry.userId}>`,
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(fill(M.orderUpdated.title))
        .setDescription(
          fill(M.orderUpdated.text, { staff: `${interaction.user}` }) +
          '\n\n' +
          orderHeadline(`${newLabel}  •  ${gameName}`, formatPeso(newPrice), icon)
        )
        .setTimestamp(),
    ],
  });

  return interaction.editReply({ content: '✏️ Order updated.', components: [] });
}

// New package picked in the Edit dropdown -> update the order, the ticket log and tell the customer
async function editGameSelect(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can edit orders.',
      flags: EPHEMERAL,
    });
  }

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry || entry.type !== 'game') {
    return interaction.update({
      content: 'This order is no longer in the queue, so it can\'t be edited.',
      components: [],
    });
  }
  const game = GAMES[entry.game];
  const pkg = game && game.packages[Number(interaction.values[0])];
  if (!pkg) {
    return interaction.update({
      content: 'That package is not available anymore. Press Edit Order again.',
      components: [],
    });
  }

  return applyPackageEdit(interaction, entry, {
    gameName: game.name,
    newLabel: pkg.label,
    newPrice: pkg.price,
    icon: '🎮',
  });
}

async function editGiftCardSelect(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can edit orders.',
      flags: EPHEMERAL,
    });
  }

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry || entry.type !== 'giftcard') {
    return interaction.update({
      content: 'This order is no longer in the queue, so it can\'t be edited.',
      components: [],
    });
  }

  const item = findGiftCard(interaction.values[0]);
  if (!item || availableGiftCardStock(item, interaction.channel.id) <= 0) {
    return interaction.update({
      content: 'That gift card item is out of stock or no longer available. Press Edit Order again.',
      components: [],
    });
  }

  return applyPackageEdit(interaction, entry, {
    gameName: 'Roblox Gift Card',
    newLabel: item.name,
    newPrice: item.price,
    itemId: item.id,
    icon: '🎁',
  });
}

// Edit form submitted -> update the order amount and price
async function editOrderForm(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can edit orders.',
      flags: EPHEMERAL,
    });
  }

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({
      content: 'This order is no longer in the queue, so it can\'t be edited.',
      flags: EPHEMERAL,
    });
  }

  if (entry.type === 'game' || entry.type === 'giftcard') {
    return interaction.reply({
      content: 'Use the Edit Order button for game or gift card orders.',
      flags: EPHEMERAL,
    });
  }

  const parsed = parseOrderAmount(
    interaction.fields.getTextInputValue('robux_amount'),
    interaction.fields.getTextInputValue('price_amount')
  );
  if (parsed.error) {
    return interaction.reply({ content: parsed.error, flags: EPHEMERAL });
  }
  const amount = parsed.amount;
  // An edit prices the order again at the current rate and saves it on the entry
  const price = robuxPrice(amount);

  // Stock left after every OTHER waiting order (recompute split if neither side sent yet)
  const alloc = computeRobuxAllocation(amount, interaction.channel.id);
  if (!entry.isSubSeller && !alloc.enough) {
    return interaction.reply({ content: notEnoughStockMessage(alloc.available), flags: EPHEMERAL });
  }
  if (!entry.subSellerRecordId && !entry.shopSent && !entry.subSellerSent && alloc.enough) {
    entry.isSubSeller = alloc.isSubSeller;
    entry.isSplitOrder = alloc.isSplitOrder;
    entry.shopAmount = alloc.shopAmount;
    entry.subSellerAmount = alloc.subSellerAmount;
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  const message = await interaction.channel.messages.fetch({ message: entry.messageId, force: true });
  const embed = EmbedBuilder.from(message.embeds[0]);
  const fields = (embed.data.fields || []).map((f) => {
    if (f.name === 'Robux Amount') return { ...f, value: amount.toLocaleString() };
    if (f.name === 'Price') return { ...f, value: formatPeso(price) };
    return f;
  });
  embed.setFields(fields);
  if (entry.amountPaid > 0) {
    setPaymentProgressField(embed, entry.amountPaid, price, (entry.payments && entry.payments.length) || 1);
  }
  embed.setDescription(orderHeadline(`${amount.toLocaleString()} Robux`, formatPeso(price)));
  embed.setFooter({ text: `Rate: ${CURRENCY}${data.rate} per 100 Robux` });
  await message.edit({ embeds: [embed] });

  // Keep the first amount so the ticket log can show "originally ..."
  if (!entry.originalAmount) entry.originalAmount = entry.amount;
  entry.amount = amount;
  entry.price = price;
  saveData();

  // Update the ticket log (audit channel) with the new amount (not awaited, never blocks)
  updateTicketLogOrder(entry, amount, formatPeso(price));

  await interaction.channel.send({
    content: `<@${entry.userId}>`,
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(fill(M.orderUpdated.title))
        .setDescription(
          fill(M.orderUpdated.text, { staff: `${interaction.user}` }) +
          '\n\n' +
          orderHeadline(`${amount.toLocaleString()} Robux`, formatPeso(price))
        )
        .setTimestamp(),
    ],
  });

  return interaction.editReply('✏️ Order updated.');
}

// Complete Order -> staff only. Holds the ticket's lock, so a double-click (or a vouch at the same
// moment) can't complete the order twice and count it twice in the shop stats.
async function completeOrderButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can complete orders.',
      flags: EPHEMERAL,
    });
  }

  const release = tryLock(`order:${interaction.channel.id}`);
  if (!release) {
    return interaction.reply({ content: BUSY_MESSAGE, flags: EPHEMERAL });
  }
  try {
    await completeOrder(interaction);
  } finally {
    release();
  }
}

// Deducts stock only if "Sent" was not pressed yet.
async function completeOrder(interaction) {
  // Read the ticket message again: the copy that came with the click can be a few seconds old
  let mainMessage = interaction.message;
  try {
    mainMessage = await interaction.channel.messages.fetch({
      message: interaction.message.id,
      force: true,
    });
  } catch {
    // keep the copy we have
  }

  const embed = EmbedBuilder.from(mainMessage.embeds[0]);
  const stage = stageFromEmbed(embed);
  if (stage === 'completed') {
    return interaction.reply({
      content: 'This order is already completed.',
      flags: EPHEMERAL,
    });
  }

  // Same safety as the Sent button: no completing an order that was never marked as paid
  // (after "Sent" the payment was already checked)
  if (stage !== 'sent' && !isPaid(embed)) {
    return interaction.reply({ content: PAYMENT_REQUIRED_MESSAGE, flags: EPHEMERAL });
  }

  let amount = getAmount(embed);
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (isRobuxOrder(embed) && entry && entry.amount > 0 && entry.amount !== amount) {
    amount = entry.amount;
    syncOrderAmount(embed, amount, entry.price);
  }

  // Stock was already deducted when the order was marked as Sent
  // (only Robux orders use stock, game orders skip it)
  if (stage !== 'sent') {
    if (isRobuxOrder(embed)) {
      if (entry && entry.isSplitOrder && entry.shopAmount > 0 && entry.subSellerAmount > 0) {
        if (!entry.shopSent) {
          if (entry.shopAmount > data.stock) {
            return interaction.reply({
              content: `Not enough shop stock to complete this order. Stock is **${data.stock.toLocaleString()}**, shop portion needs **${entry.shopAmount.toLocaleString()}**. Update it with \`/config set\`.`,
              flags: EPHEMERAL,
            });
          }
          data.stock -= entry.shopAmount;
          entry.shopSent = true;
        }
        if (!entry.subSellerSent && deductSubSellerStock(entry.subSellerAmount, entry.subSellerId)) {
          entry.subSellerSent = true;
          try {
            require('./stock').postStockBoard().catch(() => {});
          } catch {}
        }
      } else if (!(entry && entry.isSubSeller)) {
        if (amount > data.stock) {
          return interaction.reply({
            content: `Not enough stock to complete this order. Stock is **${data.stock.toLocaleString()}**, order needs **${amount.toLocaleString()}**. Update it with \`/config set\`.`,
            flags: EPHEMERAL,
          });
        }
        data.stock -= amount;
      } else if (deductSubSellerStock(amount, entry && entry.subSellerId)) {
        try {
          require('./stock').postStockBoard().catch(() => {});
        } catch {}
      }
    } else if (entry && entry.type === 'giftcard') {
      deductGiftCardStock(entry);
      try {
        require('./giftcard').refreshGiftCardPanel().catch(() => {});
      } catch {}
    }
    removeFromQueue(interaction.channel.id);

    // Record order in completion log and credit staff
    const custId = (entry && entry.userId) || getCustomerId(interaction.channel);
    const completedOrderId = recordCompletedOrderFromEntry(entry, interaction.user, {
      channelId: interaction.channel.id,
      userId: custId,
      type: isRobuxOrder(embed) ? 'robux' : (entry && entry.type) || 'game',
      amount: amount || 0,
      label: (entry && entry.label) || `${amount} Robux`,
      sentAt: Date.now(),
    });
    addUnvouchedBuyer(custId, (entry && entry.username) || '', (entry && entry.orderId) || completedOrderId, interaction.channel.id);
    recordStaffAction(interaction.user.id, interaction.user.username, 'completed');
  }

  // Track shop stats
  data.totalOrders = (data.totalOrders || 0) + 1;
  if (isRobuxOrder(embed) && amount > 0) {
    data.totalRobuxDelivered = (data.totalRobuxDelivered || 0) + amount;
  }
  saveData();

  embed.setColor(COLOR);
  setPositionField(embed, 'Done');
  setStatusField(embed, `Completed by ${interaction.user}`);

  await interaction.update({
    embeds: [embed],
    components: ticketRows('completed', true, true, false, Boolean(entry && entry.isExpress), isGiftCardOrder(embed)),
  });
  await interaction.followUp({
    content: '✅ Order completed.',
    flags: EPHEMERAL,
  });

  // Post the receipt in the receipt channel
  await postReceipt(embed, interaction.channel);

  // Rename the finished ticket to done-username with automatic rate-limit backoff
  safeRenameChannel(interaction.channel, `done-${baseName(interaction.channel.name)}`);

  const customerId = getCustomerId(interaction.channel);

  // Send Sleek Digital Graphic Receipt Card in the ticket channel
  try {
    const fields = embed.data ? embed.data.fields || [] : embed.fields || [];
    const getField = (name) => (fields.find((f) => f.name === name) || {}).value || '';
    const clean = (val) => val.replace(/```\n?/g, '').trim();
    const orderIdVal = getField('Order ID').replace(/[`#]/g, '').trim();
    const accountVal = clean(getField('Account Username') || getField('Recipient') || getField('Account Name') || getField('Player ID') || getField('User ID') || getField('UID') || '-');
    const priceVal = (getField('Price') || getField('Flash Price') || '').split('\n')[0].trim();
    const customer = customerId ? await interaction.guild.members.fetch(customerId).catch(() => null) : null;

    const receiptResult = await generateReceiptCard({
      orderId: (entry && entry.orderId) || orderIdVal || 'REV-XXXX',
      customerName: customer ? customer.user.username : (entry && entry.username) || 'Customer',
      customerId: customerId || '',
      customerAvatar: customer ? customer.user.displayAvatarURL({ extension: 'png', size: 128 }) : undefined,
      productName: isRobuxOrder(embed) ? `${amount.toLocaleString()} Robux` : (entry && entry.label) || 'Gaming Top-Up',
      priceText: priceVal || formatPeso((entry && entry.price) || 0),
      accountInfo: accountVal,
      gameName: isRobuxOrder(embed) ? 'Roblox' : (entry && entry.gameName) || 'Mobile Games',
      staffName: interaction.user.username,
      timestamp: Date.now(),
    });

    if (receiptResult && receiptResult.embed) {
      const msgOpts = { embeds: [receiptResult.embed] };
      if (receiptResult.attachment) msgOpts.files = [receiptResult.attachment];
      await interaction.channel.send(msgOpts);
    }
  } catch (err) {
    console.error('Could not send graphic receipt in ticket:', err);
  }

  await interaction.channel.send(
    ticketMessage('thanks', {
      userId: customerId,
      ...fromTemplate(M.complete, { staff: interaction.user.username }),
    })
  );
  if (stage !== 'sent') {
    // The customer did not get the Vouch button from a Sent message yet
    await interaction.channel.send(
      ticketMessage('vouch', {
        ...fromTemplate(M.vouchReminder),
        components: [vouchRow(interaction.message.id)],
      })
    );
  }

  // Move everyone else up
  await refreshQueue(interaction.guild);
}

// Copy Info button -> staff only. Opens a modal popup with prefilled fields so iPhone and mobile users can easily tap and copy.
async function copyInfoButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can use this button.',
      flags: EPHEMERAL,
    });
  }

  const embed = interaction.message.embeds[0];
  const fields = embed ? embed.fields || [] : [];
  const clean = (val) => (val || '').replace(/```\n?/g, '').trim();

  const isRobux = isRobuxOrder(embed);
  const modal = new ModalBuilder()
    .setCustomId('copy_info_modal')
    .setTitle(isRobux ? 'Robux Order Details' : 'Game Order Details');

  if (isRobux) {
    const nameField = fields.find((f) => f.name === 'Account Name');
    const userField = fields.find((f) => f.name === 'Account Username');
    const name = nameField ? clean(nameField.value) : '-';
    const username = userField ? clean(userField.value) : '-';

    const nameInput = new TextInputBuilder()
      .setCustomId('copy_name')
      .setLabel('Account Name (tap to copy)')
      .setStyle(TextInputStyle.Short)
      .setValue(name)
      .setRequired(false);

    const userInput = new TextInputBuilder()
      .setCustomId('copy_username')
      .setLabel('Account Username (tap to copy)')
      .setStyle(TextInputStyle.Short)
      .setValue(username)
      .setRequired(false);

    modal.addComponents(
      new ActionRowBuilder().addComponents(nameInput),
      new ActionRowBuilder().addComponents(userInput)
    );
  } else {
    const skip = new Set([
      'Game',
      'Package',
      'Price',
      'Queue Position',
      'Opened by',
      'Payment',
      'Status',
      'Vouch',
      'Done',
    ]);
    const detailFields = fields.filter((f) => !skip.has(f.name)).slice(0, 5); // Discord allows up to 5 inputs

    for (const f of detailFields) {
      const input = new TextInputBuilder()
        .setCustomId(`copy_${f.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`)
        .setLabel(`${f.name} (tap to copy)`.slice(0, 45))
        .setStyle(TextInputStyle.Short)
        .setValue(clean(f.value))
        .setRequired(false);

      modal.addComponents(new ActionRowBuilder().addComponents(input));
    }
  }

  return interaction.showModal(modal);
}

async function handle(interaction) {
  if (interaction.isButton()) {
    switch (interaction.customId) {
      case 'order_processing':
        await processingButton(interaction);
        return true;
      case 'order_sent':
        await sentButton(interaction);
        return true;
      case 'edit_order':
        await editOrderButton(interaction);
        return true;
      case 'complete_order':
        await completeOrderButton(interaction);
        return true;
      case 'copy_info':
        await copyInfoButton(interaction);
        return true;
    }
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'copy_info_modal') {
      await interaction.reply({ content: '✅ Copied / closed.', flags: EPHEMERAL });
      return true;
    }
    if (interaction.customId === 'sent_form') {
      await sentForm(interaction);
      return true;
    }
    if (interaction.customId === 'edit_order_form') {
      await editOrderForm(interaction);
      return true;
    }
  }

  if (interaction.isStringSelectMenu() && interaction.customId === 'edit_game_pkg') {
    await editGameSelect(interaction);
    return true;
  }

  if (interaction.isStringSelectMenu() && interaction.customId === 'edit_giftcard_pkg') {
    await editGiftCardSelect(interaction);
    return true;
  }

  // /edit -> same popup as the Edit Order button (staff only, inside a ticket)
  if (interaction.isChatInputCommand() && interaction.commandName === EDIT_COMMAND) {
    if (!isStaff(interaction.member)) {
      await interaction.reply({ content: 'Only staff can use this command.', flags: EPHEMERAL });
      return true;
    }
    if (!(interaction.channel.topic || '').startsWith('ticket:')) {
      await interaction.reply({
        content: 'This command only works inside a ticket channel.',
        flags: EPHEMERAL,
      });
      return true;
    }
    await showEditModal(interaction);
    return true;
  }

  if (
    interaction.isChatInputCommand() &&
    (interaction.commandName === M.commandNames.processing ||
      interaction.commandName === M.commandNames.sent)
  ) {
    await runOrderCommand(interaction);
    return true;
  }

  return false;
}

module.exports = { commands, handle };