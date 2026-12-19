// Payment: Payment Received button, /paymentreceived, and the Pay to ... QR buttons
const fs = require('fs');
const path = require('path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  SlashCommandBuilder,
} = require('discord.js');
const { COLOR, CURRENCY, QR_FILES, QR_NAMES, QR_LABELS, QR_DETAILS } = require('../config');
const M = require('../messages');
const { data, saveData, formatPeso, orderPriceText, recordOcrOutcome } = require('../core/data');
const { EPHEMERAL, isStaff, orderLabel } = require('../core/helpers');
const { markPaymentReceived, runOrderCommand } = require('../core/orderActions');
const { setPaymentProgressField, postTipThankYou } = require('../core/ticket');

const commands = [
  new SlashCommandBuilder()
    .setName(M.commandNames.paymentreceived)
    .setDescription('Staff only: mark the payment of this ticket as received'),
  new SlashCommandBuilder()
    .setName('checkreceipt')
    .setDescription('Staff only: view extracted reference number and amount of this ticket receipt'),
  new SlashCommandBuilder()
    .setName('addpayment')
    .setDescription('Staff only: record or adjust a partial/split payment on this ticket')
    .addNumberOption((o) =>
      o
        .setName('amount')
        .setDescription(`Amount paid in this transfer (in ${CURRENCY})`)
        .setRequired(true)
        .setMinValue(0.01)
    )
    .addStringOption((o) =>
      o
        .setName('note')
        .setDescription('Optional reference or method note (e.g. Maya #1234)')
        .setRequired(false)
        .setMaxLength(100)
    )
    .addBooleanOption((o) =>
      o
        .setName('reset')
        .setDescription('Clear previous tracked payments first (use to fix an OCR misread)')
        .setRequired(false)
    ),
];

// Payment Received button -> staff only
async function paymentReceivedButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can use this button.',
      flags: EPHEMERAL,
    });
  }

  await interaction.deferUpdate();
  const result = await markPaymentReceived(
    interaction.message,
    interaction.channel,
    interaction.user
  );
  if (result.error) {
    return interaction.followUp({ content: result.error, flags: EPHEMERAL });
  }
  if (result.autoForwarded && result.subSellerPlanResult) {
    const recs = result.subSellerPlanResult.records || [];
    const firstUrl = result.subSellerPlanResult.firstUrl || '';
    return interaction.followUp({
      content:
        `✅ Payment marked as received.\nAuto-forwarded **${recs.length}** sub-seller card${recs.length === 1 ? '' : 's'}` +
        (firstUrl ? ` to ${firstUrl}.` : '.'),
      flags: EPHEMERAL,
    });
  }
  if (result.autoForwarded && result.subSellerResult) {
    const rec = result.subSellerResult.record;
    const splitInfo = rec.isSplitOrder
      ? ` (split: **${rec.shopAmount.toLocaleString()} R$** shop + **${rec.amount.toLocaleString()} R$** sub-seller)`
      : '';
    return interaction.followUp({
      content: `✅ Payment marked as received.\nAuto-forwarded sub-seller order **#${rec.orderId}**${splitInfo} to ${result.subSellerResult.subMsg.url}.`,
      flags: EPHEMERAL,
    });
  }
  if (result.autoForwardError) {
    return interaction.followUp({
      content: `✅ Payment marked as received.\n⚠️ Sub-seller auto-forward failed: ${result.autoForwardError}`,
      flags: EPHEMERAL,
    });
  }
  if (result.canForwardSubSeller) {
    const forwardRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`forward_subseller:${result.channelId}`)
        .setLabel('Forward to Sub-Seller')
        .setStyle(ButtonStyle.Primary)
    );
    return interaction.followUp({
      content:
        '✅ Payment marked as received.\nNeed a sub-seller to handle this order? Click below to post it to the sub-seller channel.',
      components: [forwardRow],
      flags: EPHEMERAL,
    });
  }
  await interaction.followUp({
    content: '✅ Payment marked as received.',
    flags: EPHEMERAL,
  });
}

// Pay buttons -> staff only, posts the QR of the chosen payee in the ticket
async function payButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can send the payment QR.',
      flags: EPHEMERAL,
    });
  }

  const key = interaction.customId.replace('pay_', '');
  const file = QR_FILES[key];

  if (!file) {
    return interaction.reply({ content: 'That payee is not set up anymore.', flags: EPHEMERAL });
  }
  if (!fs.existsSync(file)) {
    console.warn(`${path.basename(file)} not found.`);
    return interaction.reply({
      content: `The QR for ${QR_NAMES[key]} is not available right now. Please tell staff.`,
      flags: EPHEMERAL,
    });
  }

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (entry) {
    entry.payeeKey = key;
    entry.payeeName = QR_NAMES[key] || key;
    saveData();
  }
  let amountLine = '';
  if (entry && (entry.type === 'game' || entry.type === 'giftcard')) {
    amountLine = `Pay\n## ${formatPeso(entry.price)}\nfor **${entry.label}** (${entry.gameName})\n\n`;
  } else if (entry) {
    amountLine = `Pay\n## ${orderPriceText(entry)}\nfor **${entry.amount.toLocaleString()} Robux**\n\n`;
  }

  const qrName = path.basename(file); // keeps the real file name, so .jpg QR files work too
  const details = QR_DETAILS && QR_DETAILS[key];
  const copyLine = details
    ? `\n\n📱 **Account / GCash (tap to copy on mobile):**\n\`\`\`\n${details}\n\`\`\``
    : '';
  const payTitle = (QR_LABELS && QR_LABELS[key]) || `Pay to ${QR_NAMES[key]}`;

  const qrEmbed = new EmbedBuilder()
    .setTitle(`💳  ${payTitle}`)
    .setColor(COLOR)
    .setDescription(`${amountLine}Send your receipt in this ticket.\n> 🧾  **No receipt = no process!**${copyLine}`)
    .setImage(`attachment://${qrName}`);

  return interaction.reply({
    embeds: [qrEmbed],
    files: [new AttachmentBuilder(file, { name: qrName })],
  });
}

// View scanned receipt details (staff only, ephemeral)
async function runCheckReceipt(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can use this command.',
      flags: EPHEMERAL,
    });
  }

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  const scanned = entry && entry.lastScannedReceipt;

  if (!scanned) {
    return interaction.reply({
      content: 'ℹ️ No receipt screenshot has been scanned in this ticket yet.',
      flags: EPHEMERAL,
    });
  }

  const providerText = scanned.provider || 'E-Wallet / Bank';
  const refText = scanned.refNo
    ? `\`${scanned.refNo}\` *(tap to copy on mobile)*`
    : '*Not detected by OCR*';
  const amountText = scanned.amount ? `**${scanned.amount}**` : '*Not detected*';
  const expectedText =
    scanned.expectedPrice != null
      ? `**₱${Number(scanned.expectedPrice).toFixed(2)}**`
      : entry?.price != null
      ? `**₱${Number(entry.price).toFixed(2)}**`
      : '*Unknown*';
  const comparisonBadge = scanned.comparison
    ? scanned.comparison.badge
    : scanned.amount
    ? '🔍 *Needs manual verification*'
    : '*No amount detected*';
  const dupText = scanned.isDuplicate
    ? '🚨 **DUPLICATE RECEIPT WARNING**'
    : scanned.refNo
    ? '✅ **Unique Reference Number** (First time seen)'
    : '⚠️ **Unique File — Ref No Not Detected** (Verify Ref No manually)';

  const paymentsList =
    entry && Array.isArray(entry.payments) && entry.payments.length > 0
      ? '\n\n**Recorded Transfers:**\n' +
        entry.payments
          .map(
            (p, idx) =>
              `\`#${idx + 1}\` **${CURRENCY}${Number(p.amount).toFixed(2)}** — ${p.provider || 'Manual'}${
                p.refNo ? ` (\`${p.refNo}\`)` : ''
              }`
          )
          .join('\n') +
        `\n• **Total Paid So Far:** **${CURRENCY}${Number(entry.amountPaid || 0).toFixed(2)}**` +
        (entry.price != null
          ? ` • **Remaining:** **${CURRENCY}${Math.max(0, entry.price - (entry.amountPaid || 0)).toFixed(2)}**`
          : '')
      : '';

  const embedColor =
    scanned.isDuplicate ||
    (scanned.forensics && scanned.forensics.riskLevel === 'high') ||
    (scanned.recipientCheck &&
      scanned.recipientCheck.status === 'mismatch' &&
      scanned.recipientCheck.recipientSource === 'vision')
      ? 0xff0000
      : scanned.isFailed ||
        (scanned.comparison && scanned.comparison.status === 'underpaid') ||
        (scanned.forensics && scanned.forensics.riskLevel === 'medium') ||
        (scanned.recipientCheck && scanned.recipientCheck.status === 'wrong_payee')
      ? 0xff9900
      : COLOR;

  const tamperLine = scanned.forensics
    ? `• **Tamper Check:** ${scanned.forensics.badge}${
        scanned.forensics.reasons && scanned.forensics.reasons.length > 0
          ? `\n  ↳ ${scanned.forensics.reasons.join('\n  ↳ ')}`
          : ''
      }\n`
    : '';
  const recipientLine = scanned.recipientCheck
    ? `• **Recipient Check:** ${scanned.recipientCheck.badge}\n`
    : '';
  const visionLines =
    (scanned.recipientName ? `• **Recipient:** \`${scanned.recipientName}\`\n` : '') +
    (scanned.dateTime ? `• **Receipt Time:** \`${scanned.dateTime}\`\n` : '');

  const embed = new EmbedBuilder()
    .setColor(embedColor)
    .setTitle('🧾  Staff Receipt Details (Staff Only)')
    .setDescription(
      `• **Bank / App:** ${providerText}${scanned.parsedBy ? ` *(${scanned.parsedBy})*` : ''}\n` +
      `• **Ref No:** ${refText}\n` +
      `• **Receipt Amount:** ${amountText}\n` +
      `• **Order Total:** ${expectedText}\n` +
      visionLines +
      recipientLine +
      `• **Price Comparison:** ${comparisonBadge}\n` +
      tamperLine +
      `• **Duplicate Check:** ${dupText}\n` +
      (scanned.isFailed ? `• **Status:** ⚠️ **Failed / Incomplete Transfer**\n` : '') +
      `• **Scanned:** <t:${Math.floor(scanned.timestamp / 1000)}:R>` +
      paymentsList
    )
    .setFooter({ text: 'Only you can see this message • Reveux Staff' });

  return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
}

// Staff manual partial/split payment logger (/addpayment)
async function runAddPayment(interaction) {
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

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({
      content: 'Could not find an active order for this ticket.',
      flags: EPHEMERAL,
    });
  }

  const amount = interaction.options.getNumber('amount');
  const note = (interaction.options.getString('note') || '').trim();
  const reset = interaction.options.getBoolean('reset') || false;

  await interaction.deferReply({ flags: EPHEMERAL });

  if (reset || !Array.isArray(entry.payments)) {
    if (reset && entry.lastScannedReceipt && entry.lastScannedReceipt.provider) {
      recordOcrOutcome(entry.lastScannedReceipt.provider, false);
    }
    entry.payments = [];
    if (reset) entry.tipLoggedAmount = 0;
  }

  entry.payments.push({
    amount,
    refNo: note || null,
    provider: `Manual (${interaction.user.username})`,
    source: 'manual',
    staffId: interaction.user.id,
    timestamp: Date.now(),
  });
  entry.amountPaid = entry.payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  saveData();

  const orderTotal = Number(entry.price) || 0;
  const remaining = Math.max(0, orderTotal - entry.amountPaid);

  // Update the Payment Progress field on the main ticket embed
  if (entry.messageId) {
    try {
      const mainMsg = await interaction.channel.messages.fetch({ message: entry.messageId, force: true });
      if (mainMsg && mainMsg.embeds.length > 0) {
        const updatedEmbed = EmbedBuilder.from(mainMsg.embeds[0]);
        setPaymentProgressField(updatedEmbed, entry.amountPaid, orderTotal, entry.payments.length);
        await mainMsg.edit({ embeds: [updatedEmbed] });
      }
    } catch (err) {
      console.warn('Could not update ticket embed with payment progress:', err.message);
    }
  }

  const isComplete = orderTotal > 0 && remaining <= 0.01;
  const excess = orderTotal > 0 ? Math.round((entry.amountPaid - orderTotal) * 100) / 100 : 0;
  if (excess >= 0.01) {
    const alreadyTipped = Number(entry.tipLoggedAmount) || 0;
    const newTip = Math.round((excess - alreadyTipped) * 100) / 100;
    if (newTip >= 0.01) {
      entry.tipLoggedAmount = excess;
      saveData();
      postTipThankYou({
        userId: entry.userId,
        orderId: entry.orderId,
        itemText: orderLabel(entry),
        orderTotal,
        paidTotal: entry.amountPaid,
        tipAmount: newTip,
        ticketChannel: interaction.channel,
      }).catch(() => {});
    }
  }

  const breakdown = entry.payments
    .map(
      (p, idx) =>
        `• **Transfer #${idx + 1}:** ${CURRENCY}${Number(p.amount).toFixed(2)}${
          p.refNo ? ` (\`${p.refNo}\`)` : ''
        }`
    )
    .join('\n');

  await interaction.channel.send({
    embeds: [
      new EmbedBuilder()
        .setColor(isComplete ? 0x00c853 : 0xff9900)
        .setTitle(isComplete ? '✅  Split Payment Complete' : '💳  Partial Payment Recorded')
        .setDescription(
          `${isComplete ? 'Full order balance has been covered!' : 'A partial payment has been recorded by staff:'}\n\n` +
            `${breakdown}\n\n` +
            `• **Paid So Far:** **${CURRENCY}${entry.amountPaid.toFixed(2)}** / **${CURRENCY}${orderTotal.toFixed(2)}**\n` +
            (isComplete
              ? excess >= 0.01
                ? `• **Status:** ✅ **Paid in Full** (+**${CURRENCY}${excess.toFixed(2)}** Tip 💝)`
                : `• **Status:** ✅ **Paid in Full**`
              : `• **Remaining Balance:** **${CURRENCY}${remaining.toFixed(2)}** ⏳`)
        )
        .setFooter({ text: `Recorded by @${interaction.user.username}` })
        .setTimestamp(),
    ],
  });

  return interaction.editReply({
    content: `✅ Recorded **${CURRENCY}${amount.toFixed(2)}**${reset ? ' (previous transfers cleared)' : ''}. Total paid: **${CURRENCY}${entry.amountPaid.toFixed(2)}** / **${CURRENCY}${orderTotal.toFixed(2)}**.`,
  });
}

async function handle(interaction) {
  if (interaction.isButton() && interaction.customId === 'payment_received') {
    await paymentReceivedButton(interaction);
    return true;
  }

  // pay_<key> buttons: one per payee in config.js (PAYEES)
  if (
    interaction.isButton() &&
    interaction.customId.startsWith('pay_') &&
    Object.prototype.hasOwnProperty.call(QR_FILES, interaction.customId.slice(4))
  ) {
    await payButton(interaction);
    return true;
  }

  if (interaction.isChatInputCommand() && interaction.commandName === M.commandNames.paymentreceived) {
    await runOrderCommand(interaction);
    return true;
  }

  if (interaction.isChatInputCommand() && interaction.commandName === 'checkreceipt') {
    await runCheckReceipt(interaction);
    return true;
  }

  if (interaction.isChatInputCommand() && interaction.commandName === 'addpayment') {
    await runAddPayment(interaction);
    return true;
  }

  return false;
}

module.exports = { commands, handle };
