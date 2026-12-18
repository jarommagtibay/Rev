// Order actions shared by the buttons and the slash commands:
// payment received, processing, sent (with proof picture)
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
} = require('discord.js');
const { COLOR } = require('../config');
const { data, saveData, formatPrice, formatPeso, recordStaffAction, recordCompletionDuration, recordCompletedOrderFromEntry, recordOcrOutcome, deductGiftCardStock, deductSubSellerStock } = require('./data');
const M = require('../messages');
const {
  EPHEMERAL,
  isStaff,
  ticketMessage,
  fromTemplate,
  getCustomerId,
  baseName,
  tryLock,
  safeRenameChannel,
} = require('./helpers');
const {
  orderHeadline,
  setPositionField,
  setStatusField,
  stageFromEmbed,
  isPaid,
  setPaymentField,
  setPaymentProgressField,
  getAmount,
  isRobuxOrder,
  isGiftCardOrder,
  ticketRows,
  vouchRow,
} = require('./ticket');
const { addUnvouchedBuyer } = require('./unvouched');
const { refreshQueue, removeFromQueue } = require('./queue');
const { checkStockAlerts, postStockBoard } = require('../features/stock');

const PAYMENT_REQUIRED_MESSAGE =
  '⚠️ Payment has not been marked as received yet! Please verify the payment and click **Payment Received** first.';
const BUSY_MESSAGE = 'Another staff member is updating this order right now. Please try again in a moment.';

// Runs one order action while holding the ticket's lock. The ticket message is read again inside the
// lock, because the copy that came with a button click can be a few seconds old.
async function withOrderLock(channel, message, action) {
  const release = tryLock(`order:${channel.id}`);
  if (!release) return { error: BUSY_MESSAGE };
  try {
    let fresh = message;
    try {
      fresh = await channel.messages.fetch({ message: message.id, force: true });
    } catch {
      // keep the copy we have
    }
    return await action(fresh);
  } finally {
    release();
  }
}

// message = the main ticket message (the order embed)
async function markPaymentReceivedUnlocked(message, channel, user) {
  const embed = EmbedBuilder.from(message.embeds[0]);
  const stage = stageFromEmbed(embed);
  if (stage === 'completed') {
    return { error: 'This order is already completed.' };
  }
  if (isPaid(embed)) {
    return { error: 'The payment was already marked as received.' };
  }

  setPaymentField(embed, `Received by ${user}`);
  const entry = data.queue.find((e) => e.channelId === channel.id);
  if (entry) {
    entry.paidAt = Date.now();
    if (entry.lastScannedReceipt && entry.lastScannedReceipt.provider && !entry.lastScannedReceipt.isDuplicate) {
      recordOcrOutcome(entry.lastScannedReceipt.provider, true);
    }
    if (entry.price > 0 && entry.amountPaid > 0 && entry.amountPaid < entry.price) {
      entry.amountPaid = entry.price;
      setPaymentProgressField(embed, entry.amountPaid, entry.price, (entry.payments && entry.payments.length) || 1);
    }
    saveData();
  }
  await message.edit({
    embeds: [embed],
    components: ticketRows(stage, true, isRobuxOrder(embed), Boolean(entry && entry.onHold), Boolean(entry && entry.isExpress), isGiftCardOrder(embed)),
  });

  await channel.send(
    ticketMessage('paymentReceived', {
      userId: getCustomerId(channel),
      ...fromTemplate(M.paymentReceived, { staff: user.username }),
    })
  );

  if (entry && isRobuxOrder(embed) && !entry.subSellerRecordId && !entry._subSellerPlanDispatched) {
    if (entry.isSubSeller) {
      try {
        const { forwardTicketToSubSeller, forwardSubSellerPlan } = require('../features/subseller');
        if (Array.isArray(entry.subSellerPlan) && entry.subSellerPlan.length > 0) {
          const planRes = await forwardSubSellerPlan(channel, user);
          if (planRes && !planRes.error && planRes.records && planRes.records.length > 0) {
            entry._subSellerPlanDispatched = true;
            saveData();
            return { autoForwarded: true, subSellerPlanResult: planRes };
          }
          return {
            autoForwardError: (planRes && planRes.error) || 'Could not auto-forward sub-seller plan.',
          };
        }
        const subSellerResult = await forwardTicketToSubSeller(channel, user, { useShopStock: false });
        if (subSellerResult && !subSellerResult.error) {
          return { autoForwarded: true, subSellerResult };
        }
        return {
          autoForwardError:
            (subSellerResult && subSellerResult.error) || 'Could not auto-forward to sub-seller channel.',
        };
      } catch (err) {
        return { autoForwardError: err.message || 'Could not auto-forward to sub-seller channel.' };
      }
    }
    return { canForwardSubSeller: true, channelId: channel.id };
  }

  return {};
}

async function markProcessingUnlocked(message, channel, user) {
  const embed = EmbedBuilder.from(message.embeds[0]);
  const stage = stageFromEmbed(embed);
  if (stage === 'sent' || stage === 'completed') {
    return { error: 'This order was already sent.' };
  }

  setStatusField(embed, `Processing by ${user}`);
  recordStaffAction(user.id, user.username, 'processed');
  const entry = data.queue.find((e) => e.channelId === channel.id);
  if (entry) {
    entry.processingAt = Date.now();
    saveData();
  }
  await message.edit({
    embeds: [embed],
    components: ticketRows('processing', isPaid(embed), isRobuxOrder(embed), Boolean(entry && entry.onHold), Boolean(entry && entry.isExpress), isGiftCardOrder(embed)),
  });

  await channel.send(
    ticketMessage('processing', {
      userId: getCustomerId(channel),
      ...fromTemplate(M.processing, { staff: user.username }),
    })
  );
  return {};
}

// The queue entry holds the real amount and price (Edit Order saves it there). If the order message still
// shows an older amount, fix it, so the stock, the ticket and the receipt all use the same number.
function syncOrderAmount(embed, amount, price) {
  const priceText = price !== undefined ? formatPeso(price) : formatPrice(amount);
  const fields = (embed.data.fields || []).map((f) => {
    if (f.name === 'Robux Amount') return { ...f, value: amount.toLocaleString() };
    if (f.name === 'Price') return { ...f, value: priceText };
    return f;
  });
  embed.setFields(fields);
  embed.setDescription(orderHeadline(`${amount.toLocaleString()} Robux`, priceText));
}

// Helper: updates ticket embed & sends a partial split-delivery message with proof(s)
async function sendPartialDeliveryUpdate({
  message,
  embed,
  channel,
  guild,
  entry,
  statusText,
  title,
  text,
  footer,
  proofs,
  filePrefix = 'part-proof',
}) {
  setStatusField(embed, statusText);
  await message.edit({
    embeds: [embed],
    components: ticketRows('processing', true, true, Boolean(entry && entry.onHold), Boolean(entry && entry.isExpress), false),
  });

  const partOpts = {
    userId: getCustomerId(channel),
    title,
    text,
    footer,
  };

  if (proofs.length) {
    const partName = (idx, ext) => (proofs.length === 1 ? `${filePrefix}${ext}` : `${filePrefix}-${idx + 1}${ext}`);
    partOpts.extraFiles = proofs.map((p, idx) => {
      const ext = (path.extname(p.name || '') || '.png').toLowerCase();
      return new AttachmentBuilder(p.url, { name: partName(idx, ext) });
    });
    partOpts.extraEmbeds = proofs.map((p, idx) => {
      const ext = (path.extname(p.name || '') || '.png').toLowerCase();
      const b = new EmbedBuilder().setColor(COLOR).setImage(`attachment://${partName(idx, ext)}`);
      if (idx === 0) b.setTitle(M.sent.proofTitle);
      return b;
    });
  }

  try {
    await channel.send(ticketMessage(null, partOpts));
  } catch (err) {
    console.error('Could not upload partial proof picture:', err);
    await channel.send(
      ticketMessage(null, {
        userId: partOpts.userId,
        title: partOpts.title,
        text: partOpts.text,
        footer: partOpts.footer,
        extraEmbeds: proofs.map((p, idx) => {
          const b = new EmbedBuilder().setColor(COLOR).setImage(p.url);
          if (idx === 0) b.setTitle(M.sent.proofTitle);
          return b;
        }),
      })
    );
  }

  await refreshQueue(guild);
}

// Deducts the stock, takes the order out of the queue and posts the Vouch button
async function markSentUnlocked(message, channel, guild, user, proof, opts = {}) {
  const embed = EmbedBuilder.from(message.embeds[0]);
  const stage = stageFromEmbed(embed);
  if (stage === 'sent' || stage === 'completed') {
    return { error: 'This order was already marked as sent.' };
  }

  // Ensure payment has been confirmed before allowing staff to mark as sent
  if (!isPaid(embed)) {
    return { error: PAYMENT_REQUIRED_MESSAGE };
  }

  // Only Robux orders using shop stock deduct from data.stock (sub-seller & game/giftcard orders skip it)
  const robux = isRobuxOrder(embed);
  let amount = getAmount(embed);
  const entry = data.queue.find((e) => e.channelId === channel.id);
  const isSplit = Boolean(robux && entry && entry.isSplitOrder && entry.shopAmount > 0 && entry.subSellerAmount > 0);
  const source = opts.fulfillmentSource || (entry && entry.isSubSeller && !isSplit ? 'subseller' : 'shop');
  const usesShopStock = robux && !isSplit && !(entry && entry.isSubSeller);

  if (robux && entry && entry.amount > 0 && entry.amount !== amount) {
    amount = entry.amount;
    syncOrderAmount(embed, amount, entry.price);
  }

  const proofs = Array.isArray(proof) ? proof : proof ? [proof] : [];

  let subSellerStockUpdated = false;
  const requestedSplitAmt =
    source === 'subseller' && opts.splitAmount && Number(opts.splitAmount) > 0
      ? Math.floor(Number(opts.splitAmount))
      : null;

  if (isSplit) {
    if (source === 'subseller') {
      if (entry.subSellerSent) {
        return { error: `The sub-seller portion (**${entry.subSellerAmount.toLocaleString()} R$**) was already sent.` };
      }
      const alreadySub = Math.max(0, Number(entry.subSellerDeliveredAmount) || 0);
      const remainingSub = Math.max(0, entry.subSellerAmount - alreadySub);
      const deductAmt = requestedSplitAmt ? Math.min(remainingSub, requestedSplitAmt) : remainingSub;
      if (deductAmt <= 0) {
        return { error: `The sub-seller portion (**${entry.subSellerAmount.toLocaleString()} R$**) was already sent.` };
      }
      subSellerStockUpdated = deductSubSellerStock(deductAmt, user.id || entry.subSellerId);
      entry.subSellerDeliveredAmount = alreadySub + deductAmt;
      if (
        opts.planSliceIndex != null &&
        Array.isArray(entry.subSellerPlan) &&
        entry.subSellerPlan[opts.planSliceIndex]
      ) {
        entry.subSellerPlan[opts.planSliceIndex].sent = true;
      }
      if (!Array.isArray(entry.subSellerParts)) entry.subSellerParts = [];
      entry.subSellerParts.push({ userId: user.id, username: user.username, amount: deductAmt, sentAt: Date.now() });

      const leftSub = Math.max(0, entry.subSellerAmount - entry.subSellerDeliveredAmount);
      if (leftSub > 0) {
        saveData();
        postStockBoard().catch(() => {});
        try {
          require('../features/subseller').refreshSubSellerRoster().catch(() => {});
        } catch {}

        const totalDone = (entry.shopSent ? entry.shopAmount : 0) + entry.subSellerDeliveredAmount;
        const totalLeft = Math.max(0, amount - totalDone);
        await sendPartialDeliveryUpdate({
          message,
          embed,
          channel,
          guild,
          entry,
          statusText: `Partial Sent: ${totalDone.toLocaleString()} / ${amount.toLocaleString()} R$ • Waiting ${totalLeft.toLocaleString()} R$`,
          title: `📦  Partial Delivery Sent — ${deductAmt.toLocaleString()} Robux`,
          text:
            `Sent by **${user.username}**!\n` +
            `• **Progress:** **${totalDone.toLocaleString()} / ${amount.toLocaleString()} Robux** delivered\n` +
            `• **Remaining:** **${totalLeft.toLocaleString()} Robux** will be delivered next.`,
          footer: `Order #${entry.orderId || ''} • Split Delivery`,
          proofs,
          filePrefix: 'split-proof',
        });
        return { partial: true, multiSellerSplit: true, part: 'subseller', partAmount: deductAmt, remainingAmount: totalLeft };
      }

      entry.subSellerSent = true;
      entry.subSellerSentAt = Date.now();
      entry.subSellerStaffId = user.id;
      entry.subSellerStaffName = user.username;
    } else {
      if (entry.shopSent) {
        return {
          error: `The shop stock portion (**${entry.shopAmount.toLocaleString()} R$**) was already sent! Waiting for the sub-seller to deliver the remaining **${entry.subSellerAmount.toLocaleString()} R$** in the sub-seller channel.`,
        };
      }
      if (entry.shopAmount > data.stock) {
        return {
          error: `Not enough shop stock to send this portion. Stock is **${data.stock.toLocaleString()}**, shop portion needs **${entry.shopAmount.toLocaleString()}**. Update it with \`/config set\`.`,
        };
      }
      data.stock -= entry.shopAmount;
      entry.shopSent = true;
      entry.shopSentAt = Date.now();
      entry.shopStaffId = user.id;
      entry.shopStaffName = user.username;
    }

    const bothDone = Boolean(entry.shopSent && entry.subSellerSent);
    if (!bothDone) {
      const partAmount = source === 'subseller' ? entry.subSellerAmount : entry.shopAmount;
      const partLabel = source === 'subseller' ? 'Sub-Seller Stock' : 'Shop Stock';
      const remainingAmount = source === 'subseller' ? entry.shopAmount : Math.max(0, entry.subSellerAmount - (entry.subSellerDeliveredAmount || 0));
      const remainingLabel = source === 'subseller' ? 'Shop Stock' : 'Sub-Seller Stock';

      saveData();
      if (source === 'shop') {
        checkStockAlerts(data.stock).catch(() => {});
      } else {
        postStockBoard().catch(() => {});
      }

      await sendPartialDeliveryUpdate({
        message,
        embed,
        channel,
        guild,
        entry,
        statusText: `1/2 Sent: ${partAmount.toLocaleString()} R$ (${partLabel}) • Waiting ${remainingAmount.toLocaleString()} R$ (${remainingLabel})`,
        title: `📦  Part 1/2 Sent — ${partAmount.toLocaleString()} Robux (${partLabel})`,
        text:
          `Sent by **${user.username}**!\n` +
          `The remaining **${remainingAmount.toLocaleString()} Robux** (from **${remainingLabel}**) will be delivered next.`,
        footer: `Order #${entry.orderId || ''} • Split Delivery (1/2)`,
        proofs,
        filePrefix: 'part1-proof',
      });
      return { partial: true, part: source, partAmount, remainingAmount };
    }
  } else {
    if (usesShopStock && amount > data.stock) {
      return {
        error: `Not enough stock to send this order. Stock is **${data.stock.toLocaleString()}**, order needs **${amount.toLocaleString()}**. Update it with \`/config set\`.`,
      };
    }

    if (usesShopStock) {
      data.stock -= amount;
    } else if (robux && entry && entry.isSubSeller) {
      const alreadySub = Math.max(0, Number(entry.subSellerDeliveredAmount) || 0);
      const remainingSub = Math.max(0, amount - alreadySub);
      const deductAmt = requestedSplitAmt ? Math.min(remainingSub, requestedSplitAmt) : remainingSub;
      if (deductAmt > 0) {
        subSellerStockUpdated = deductSubSellerStock(deductAmt, user.id || entry.subSellerId);
        entry.subSellerDeliveredAmount = alreadySub + deductAmt;
        if (
          opts.planSliceIndex != null &&
          Array.isArray(entry.subSellerPlan) &&
          entry.subSellerPlan[opts.planSliceIndex]
        ) {
          entry.subSellerPlan[opts.planSliceIndex].sent = true;
        }
        if (!Array.isArray(entry.subSellerParts)) entry.subSellerParts = [];
        entry.subSellerParts.push({ userId: user.id, username: user.username, amount: deductAmt, sentAt: Date.now() });
      }
      const leftSub = Math.max(0, amount - (entry.subSellerDeliveredAmount || 0));
      if (leftSub > 0) {
        saveData();
        postStockBoard().catch(() => {});
        try {
          require('../features/subseller').refreshSubSellerRoster().catch(() => {});
        } catch {}

        await sendPartialDeliveryUpdate({
          message,
          embed,
          channel,
          guild,
          entry,
          statusText: `Partial Sent: ${entry.subSellerDeliveredAmount.toLocaleString()} / ${amount.toLocaleString()} R$ • Waiting ${leftSub.toLocaleString()} R$`,
          title: `📦  Partial Delivery Sent — ${deductAmt.toLocaleString()} Robux`,
          text:
            `Sent by **${user.username}**!\n` +
            `• **Progress:** **${entry.subSellerDeliveredAmount.toLocaleString()} / ${amount.toLocaleString()} Robux** delivered\n` +
            `• **Remaining:** **${leftSub.toLocaleString()} Robux** will be delivered next.`,
          footer: `Order #${entry.orderId || ''} • Split Delivery`,
          proofs,
          filePrefix: 'split-proof',
        });
        return { partial: true, multiSellerSplit: true, part: 'subseller', partAmount: deductAmt, remainingAmount: leftSub };
      }
      entry.subSellerSent = true;
    }
  }
  if (entry) {
    if (entry.type === 'giftcard') {
      deductGiftCardStock(entry);
      try {
        require('../features/giftcard').refreshGiftCardPanel().catch(() => {});
      } catch {}
    }
    entry.sentAt = Date.now();
    if (entry.paidAt) {
      const durationMins = (entry.sentAt - entry.paidAt) / (1000 * 60);
      recordCompletionDuration(durationMins);
    }
    const loggedOrderId = recordCompletedOrderFromEntry(entry, user, {
      channelId: channel.id,
      sentAt: entry.sentAt,
      paidAt: entry.paidAt,
    });
    addUnvouchedBuyer(entry.userId, entry.username, entry.orderId || loggedOrderId, channel.id);
  }
  removeFromQueue(channel.id);
  recordStaffAction(user.id, user.username, 'sent');
  recordStaffAction(user.id, user.username, 'completed');
  saveData();

  if (isSplit) {
    checkStockAlerts(data.stock).catch(() => {});
    postStockBoard().catch(() => {});
    if (subSellerStockUpdated) {
      try {
        require('../features/subseller').refreshSubSellerRoster().catch(() => {});
      } catch {}
    }
  } else if (usesShopStock) {
    checkStockAlerts(data.stock).catch(() => {});
  } else if (subSellerStockUpdated) {
    postStockBoard().catch(() => {});
    try {
      require('../features/subseller').refreshSubSellerRoster().catch(() => {});
    } catch {}
  }

  setPositionField(embed, 'Sent');
  setStatusField(embed, `Sent by ${user}`);
  await message.edit({ embeds: [embed], components: ticketRows('sent', true, true, false, Boolean(entry && entry.isExpress), isGiftCardOrder(embed)) });

  // Rename the ticket to sent-username
  safeRenameChannel(channel, `sent-${baseName(channel.name)}`);

  // Order sent message (text inside the embed, proof picture under it),
  // then a new message at the bottom with the Vouch button
  const hasMultiSellerSplits = Boolean(
    entry && Array.isArray(entry.subSellerParts) && entry.subSellerParts.length > 1
  );
  const finalPartAmount = isSplit
    ? source === 'subseller'
      ? requestedSplitAmt || entry.subSellerAmount
      : entry.shopAmount
    : requestedSplitAmt || amount;
  const finalPartLabel = source === 'subseller' ? 'Sub-Seller Stock' : 'Shop Stock';
  const sentOptions = isSplit
    ? {
        userId: getCustomerId(channel),
        title: `📦  Part 2/2 Sent — ${finalPartAmount.toLocaleString()} Robux (${finalPartLabel})`,
        text:
          `Remaining **${finalPartAmount.toLocaleString()} Robux** sent by **${user.username}**!\n\n` +
          `Both parts (**${entry.shopAmount.toLocaleString()} R$** Shop + **${entry.subSellerAmount.toLocaleString()} R$** Sub-Seller = **${amount.toLocaleString()} Robux**) have now been delivered. ` +
          `Please double-check your Roblox account and leave a vouch below!`,
        footer: `Order #${entry.orderId || ''} • Split Delivery Complete (2/2)`,
      }
    : hasMultiSellerSplits
    ? {
        userId: getCustomerId(channel),
        title: `📦  Final Split Sent — ${finalPartAmount.toLocaleString()} Robux (100% Delivered)`,
        text:
          `Remaining **${finalPartAmount.toLocaleString()} Robux** sent by **${user.username}**!\n\n` +
          `All **${amount.toLocaleString()} Robux** have now been delivered across ${entry.subSellerParts.length} sub-seller parts. ` +
          `Please double-check your Roblox account and leave a vouch below!`,
        footer: `Order #${entry.orderId || ''} • Multi-Seller Split Complete`,
      }
    : {
        userId: getCustomerId(channel),
        ...fromTemplate(M.sent, { staff: user.username, item: robux ? 'Robux' : 'order' }),
      };

  if (proofs.length) {
    const proofName = (idx, ext) => (proofs.length === 1 ? `proof${ext}` : `proof-${idx + 1}${ext}`);
    sentOptions.extraFiles = proofs.map((p, idx) => {
      const ext = (path.extname(p.name || '') || '.png').toLowerCase();
      return new AttachmentBuilder(p.url, { name: proofName(idx, ext) });
    });
    sentOptions.extraEmbeds = proofs.map((p, idx) => {
      const ext = (path.extname(p.name || '') || '.png').toLowerCase();
      const b = new EmbedBuilder().setColor(COLOR).setImage(`attachment://${proofName(idx, ext)}`);
      if (idx === 0) b.setTitle(M.sent.proofTitle);
      return b;
    });
  }

  try {
    await channel.send(ticketMessage('sent', sentOptions));
  } catch (err) {
    // If the proof picture could not be re-uploaded, link it directly instead (no uploads)
    console.error('Could not upload the proof picture:', err);
    await channel.send(
      ticketMessage(null, {
        userId: sentOptions.userId,
        title: sentOptions.title,
        text: sentOptions.text,
        footer: sentOptions.footer,
        extraEmbeds: proofs.map((p, idx) => {
          const b = new EmbedBuilder().setColor(COLOR).setImage(p.url);
          if (idx === 0) b.setTitle(M.sent.proofTitle);
          return b;
        }),
      })
    );
  }
  await channel.send(
    ticketMessage('vouch', {
      ...fromTemplate(M.vouchPrompt),
      components: [vouchRow(message.id)],
    })
  );

  // Celebratory AI hype shoutout for big orders (non-blocking)
  if (entry) {
    try {
      require('../features/concierge').maybePostBigOrderHype(entry, guild, channel).catch(() => {});
    } catch {}
  }

  // Move everyone else up
  await refreshQueue(guild);
  try {
    require('../features/statschannels').refreshStatChannels().catch(() => {});
  } catch {}
  return isSplit ? { partial: false, finalOfSplit: true, part: source, partAmount: finalPartAmount } : {};
}

// The three actions staff can take on an order. Each one holds the ticket's lock (see withOrderLock).
function markPaymentReceived(message, channel, user) {
  return withOrderLock(channel, message, (m) => markPaymentReceivedUnlocked(m, channel, user));
}
function markProcessing(message, channel, user) {
  return withOrderLock(channel, message, (m) => markProcessingUnlocked(m, channel, user));
}
function markSent(message, channel, guild, user, proof, opts = {}) {
  return withOrderLock(channel, message, (m) => markSentUnlocked(m, channel, guild, user, proof, opts));
}

// Popup where staff attach the proof picture(s) when marking an order as sent
function buildSentModal() {
  const upload = new FileUploadBuilder().setCustomId('proof').setRequired(true);
  if (typeof upload.setMinValues === 'function') upload.setMinValues(1);
  if (typeof upload.setMaxValues === 'function') upload.setMaxValues(10);

  const label = new LabelBuilder()
    .setLabel('Proof of delivery')
    .setDescription('Attach picture(s) showing the order was sent to the account')
    .setFileUploadComponent(upload);

  return new ModalBuilder()
    .setCustomId('sent_form')
    .setTitle('Mark Order as Sent')
    .addLabelComponents(label);
}

// Used by the Sent button and the /sent command (staff check is done before calling this)
async function showSentModal(interaction) {
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({
      content: 'This order is not in the queue anymore (it may already be sent or completed).',
      flags: EPHEMERAL,
    });
  }

  if (entry.type !== 'game' && entry.type !== 'giftcard') {
    if (entry.isSplitOrder && entry.shopAmount > 0) {
      if (entry.shopSent) {
        return interaction.reply({
          content: `The shop portion (**${entry.shopAmount.toLocaleString()} R$**) was already sent! Waiting for the sub-seller to deliver the remaining **${(entry.subSellerAmount || 0).toLocaleString()} R$** via **Sent** in the sub-seller channel.`,
          flags: EPHEMERAL,
        });
      }
      if (entry.shopAmount > data.stock) {
        return interaction.reply({
          content: `Not enough shop stock to send this portion. Stock is **${data.stock.toLocaleString()}**, shop portion needs **${entry.shopAmount.toLocaleString()}**. Update it with \`/config set\`.`,
          flags: EPHEMERAL,
        });
      }
    } else if (!entry.isSubSeller && entry.amount > data.stock) {
      return interaction.reply({
        content: `Not enough stock to send this order. Stock is **${data.stock.toLocaleString()}**, order needs **${entry.amount.toLocaleString()}**. Update it with \`/config set\`.`,
        flags: EPHEMERAL,
      });
    }
  }

  // Check the payment BEFORE the popup opens, so staff don't attach proof pictures just to be rejected.
  // (markSent checks again when the popup is submitted.)
  try {
    const mainMessage =
      interaction.isButton() && interaction.message.id === entry.messageId
        ? interaction.message
        : await interaction.channel.messages.fetch({ message: entry.messageId });
    if (!isPaid(EmbedBuilder.from(mainMessage.embeds[0]))) {
      return interaction.reply({ content: PAYMENT_REQUIRED_MESSAGE, flags: EPHEMERAL });
    }
  } catch (err) {
    // could not read the ticket message: let markSent do the check
  }

  // Older discord.js versions can't show a file upload popup: mark as sent without proof
  if (!FileUploadBuilder || !LabelBuilder) {
    console.warn('This discord.js version has no file upload popup. Run: npm install discord.js@latest');
    await interaction.deferReply({ flags: EPHEMERAL });
    const message = await interaction.channel.messages.fetch({ message: entry.messageId, force: true });
    const result = await markSent(message, interaction.channel, interaction.guild, interaction.user, null, { fulfillmentSource: 'shop' });
    return interaction.editReply(
      result.error || 'Order marked as sent. (No proof popup: discord.js needs updating.)'
    );
  }

  return interaction.showModal(buildSentModal());
}

// Handles /paymentreceived, /processing and /sent (staff only, inside a ticket channel)
async function runOrderCommand(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can use this command.',
      flags: EPHEMERAL,
    });
  }

  if (!(interaction.channel.topic || '').startsWith('ticket:')) {
    return interaction.reply({
      content: 'This command only works inside a ticket channel.',
      flags: EPHEMERAL,
    });
  }

  // /sent opens the proof popup (a popup must be the first response)
  if (interaction.commandName === M.commandNames.sent) {
    return showSentModal(interaction);
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.editReply(
      'This order is not in the queue anymore (it may already be sent or completed).'
    );
  }

  const message = await interaction.channel.messages.fetch({ message: entry.messageId, force: true });
  const cmd = interaction.commandName;

  let result;
  let doneText;
  if (cmd === M.commandNames.paymentreceived) {
    result = await markPaymentReceived(message, interaction.channel, interaction.user);
    if (result.error) return interaction.editReply(result.error);
    if (result.autoForwarded && result.subSellerPlanResult) {
      const pr = result.subSellerPlanResult;
      const summary = pr.records
        .map((r) => `${r.subSellerId ? `<@${r.subSellerId}>` : 'Pool'} (**${r.amount.toLocaleString()} R$**)`)
        .join(' + ');
      return interaction.editReply(
        `✅ Payment marked as received.\nAuto-forwarded **${pr.records.length}** separate sub-seller card${pr.records.length === 1 ? '' : 's'}: ${summary}${pr.firstUrl ? ` (${pr.firstUrl})` : ''}.`
      );
    }
    if (result.autoForwarded && result.subSellerResult) {
      const rec = result.subSellerResult.record;
      const splitInfo = rec.isSplitOrder
        ? ` (split: **${rec.shopAmount.toLocaleString()} R$** shop + **${rec.amount.toLocaleString()} R$** sub-seller)`
        : '';
      const msgUrl = (result.subSellerResult.subMsg || result.subSellerResult.sentMsg || {}).url || '';
      return interaction.editReply(
        `✅ Payment marked as received.\nAuto-forwarded sub-seller order **#${rec.orderId}**${splitInfo}${msgUrl ? ` to ${msgUrl}` : ''}.`
      );
    }
    if (result.autoForwardError) {
      return interaction.editReply(
        `✅ Payment marked as received.\n⚠️ Sub-seller auto-forward failed: ${result.autoForwardError}`
      );
    }
    if (result.canForwardSubSeller) {
      const forwardRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`forward_subseller:${result.channelId}`)
          .setLabel('Forward to Sub-Seller')
          .setStyle(ButtonStyle.Primary)
      );
      return interaction.editReply({
        content:
          '✅ Payment marked as received.\nNeed a sub-seller to handle this order? Click below to post it to the sub-seller channel.',
        components: [forwardRow],
      });
    }
    return interaction.editReply('✅ Payment marked as received.');
  }

  result = await markProcessing(message, interaction.channel, interaction.user);
  doneText = '⏳ Order marked as processing.';
  return interaction.editReply(result.error || doneText);
}

module.exports = {
  PAYMENT_REQUIRED_MESSAGE,
  BUSY_MESSAGE,
  syncOrderAmount,
  markPaymentReceived,
  markProcessing,
  markSent,
  showSentModal,
  runOrderCommand,
};