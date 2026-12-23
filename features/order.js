// Order progress: Processing, Sent (with proof), Edit Order (button + /edit command), Complete Order
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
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
  getSubSellerListings,
  buildSubSellerAllocationPlan,
} = require('../core/data');
const { fetchRobloxUser } = require('../core/roblox');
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
const { refreshQueue, removeFromQueue, availableStock, totalAvailableRobux, computeRobuxAllocation, notEnoughStockMessage, availableGiftCardStock } = require('../core/queue');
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

// Helper: safely fetch the main order message (falls back to searching recent channel messages)
async function fetchTicketOrderMessage(channel, entry) {
  if (!channel || !entry) return null;
  if (entry.messageId) {
    const msg = await channel.messages.fetch({ message: entry.messageId, force: true }).catch(() => null);
    if (msg && msg.embeds && msg.embeds.length > 0) return msg;
  }
  const recent = await channel.messages.fetch({ limit: 25 }).catch(() => null);
  if (recent) {
    const found = recent.find(
      (m) =>
        m.embeds &&
        m.embeds.length > 0 &&
        (m.embeds[0].data?.fields || m.embeds[0].fields || []).some(
          (f) => f.name === 'Order ID' || f.name === 'Queue Position' || f.name === 'Robux Amount' || f.name === 'Package'
        )
    );
    if (found) {
      entry.messageId = found.id;
      saveData();
      return found;
    }
  }
  return null;
}

// Helper: format a price difference string like " (+₱15)" or " (-₱10)" or " (Same price)"
function formatPriceDiff(oldPrice, newPrice) {
  const diff = Math.round((Number(newPrice) - Number(oldPrice)) * 100) / 100;
  if (Math.abs(diff) < 0.01) return ' (Same price)';
  return diff > 0 ? ` (+${formatPeso(diff)})` : ` (-${formatPeso(Math.abs(diff))})`;
}

// Helper: describe current fulfillment (Shop Stock / Sub-Seller(s) / Split)
function describeFulfillment(entry) {
  if (entry.type === 'game' || entry.type === 'giftcard') return 'Shop Fulfillment';
  if (Array.isArray(entry.subSellerPlan) && entry.subSellerPlan.length > 0) {
    const parts = entry.subSellerPlan.map((s) => {
      if (!s) return 'Sub-Seller';
      const who = s.sellerId ? `<@${s.sellerId}>` : s.sellerName || 'Sub-Seller';
      const amt = (Number(s.amount) || 0).toLocaleString();
      const ratePart = s.customerRate != null ? ` @ ${CURRENCY}${s.customerRate}/100` : '';
      return `${who} (${amt} R$${ratePart})`;
    });
    if (entry.isSplitOrder && Number(entry.shopAmount) > 0) {
      return `Shop (${(Number(entry.shopAmount) || 0).toLocaleString()} R$) + ${parts.join(' + ')}`;
    }
    return parts.join(' + ');
  }
  if (entry.isSubSeller) {
    return entry.subSellerId ? `<@${entry.subSellerId}> (Sub-Seller)` : 'Sub-Seller Stock';
  }
  return `Shop Stock (${CURRENCY}${data.rate || 0}/100)`;
}

// Helper: build the Price field string preserving promo & express notes
function buildPriceFieldValue(entry, newPrice) {
  const promoNote =
    entry.promoCode && entry.promoDiscount > 0
      ? ` *(Promo \`${entry.promoCode}\`: -${formatPeso(entry.promoDiscount)})*`
      : '';
  const expressNote = entry.isExpress && entry.expressFee > 0 ? ` *(incl. ⚡ Express)*` : '';
  return `${formatPeso(newPrice)}${promoNote}${expressNote}`;
}

// Helper: update or remove named fields on a ticket embed
function upsertEmbedField(fields, name, value, inline = false) {
  const idx = fields.findIndex((f) => f.name === name);
  if (value === null || value === undefined || value === '') {
    if (idx !== -1) fields.splice(idx, 1);
    return;
  }
  const field = { name, value: String(value).slice(0, 1024), inline };
  if (idx !== -1) fields[idx] = field;
  else {
    const posIdx = fields.findIndex((f) => f.name === 'Status' || f.name === 'Payment' || f.name === 'Vouch');
    if (posIdx !== -1) fields.splice(posIdx, 0, field);
    else fields.push(field);
  }
}

function triggerPostEditRefreshes(guild) {
  if (guild) refreshQueue(guild).catch(() => {});
  try {
    require('./stock').postStockBoard().catch(() => {});
  } catch {}
  try {
    require('./subseller').refreshSubSellerRoster().catch(() => {});
  } catch {}
  try {
    require('./statschannels').refreshStatChannels().catch(() => {});
  } catch {}
}

// Builds the interactive Edit Order Options Hub for a ticket.
// Used by the Edit Order button and the /edit command (staff check is done before calling this).
async function showEditModal(interaction) {
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({
      content: 'This order is no longer in the queue, so it can\'t be edited.',
      flags: EPHEMERAL,
    });
  }

  const isRobux = entry.type !== 'game' && entry.type !== 'giftcard';
  const productLine = isRobux
    ? `**${(entry.amount || 0).toLocaleString()} Robux**`
    : `**${entry.label || 'Order'}** (${entry.gameName || (entry.type === 'giftcard' ? 'Roblox Gift Card' : 'Game')})`;
  const accountLine = entry.username
    ? `\`${entry.name || '—'}\` (@\`${entry.username}\`)`
    : `\`${entry.name || '—'}\``;

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('✏️  Edit Order Options')
    .setDescription(
      `Choose what you want to edit on **Order #${entry.orderId || 'ORDER'}**:\n\n` +
      `• **Account / Names:** ${accountLine}\n` +
      `• **Product / Amount:** ${productLine}\n` +
      `• **Price:** **${orderPriceText(entry)}**\n` +
      (isRobux ? `• **Fulfillment:** ${describeFulfillment(entry)}\n` : '') +
      `\n*Changing the sub-seller or amount will automatically calculate the new rate and update the ticket.*`
    )
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('edit_opt_names')
      .setLabel('Edit Names / Account')
      .setEmoji('👤')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('edit_opt_amount_price')
      .setLabel(isRobux ? 'Edit Amount & Price' : 'Change Package')
      .setEmoji('📦')
      .setStyle(ButtonStyle.Primary)
  );

  if (isRobux) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId('edit_opt_subseller')
        .setLabel('Change Sub-Seller')
        .setEmoji('🤝')
        .setStyle(ButtonStyle.Success)
    );
  } else {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId('edit_opt_custom_price')
        .setLabel('Edit Price')
        .setEmoji('💰')
        .setStyle(ButtonStyle.Secondary)
    );
  }

  return interaction.reply({
    embeds: [embed],
    components: [row],
    flags: EPHEMERAL,
  });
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

// Option 1: Open modal to edit Account Name & Account Username / Game ID
async function openEditNamesModal(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({ content: 'Only staff can edit orders.', flags: EPHEMERAL });
  }
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({ content: 'This order is no longer in the queue.', flags: EPHEMERAL });
  }

  const isRobux = entry.type !== 'game' && entry.type !== 'giftcard';
  const modal = new ModalBuilder()
    .setCustomId('edit_names_form')
    .setTitle('Edit Account / Names');

  const nameInput = new TextInputBuilder()
    .setCustomId('edit_account_name')
    .setLabel(isRobux ? 'Account Display Name' : 'Account / In-Game Name')
    .setPlaceholder('Leave blank to keep current')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(100);
  const currentNameVal = String(entry.name || '').trim().slice(0, 100);
  if (currentNameVal) nameInput.setValue(currentNameVal);

  const userInput = new TextInputBuilder()
    .setCustomId('edit_account_username')
    .setLabel(isRobux ? 'Roblox Username' : 'Username / Player ID (optional)')
    .setPlaceholder('Leave blank to keep current')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(100);
  const currentUserVal = String(entry.username || '').trim().slice(0, 100);
  if (currentUserVal) userInput.setValue(currentUserVal);

  modal.addComponents(
    new ActionRowBuilder().addComponents(nameInput),
    new ActionRowBuilder().addComponents(userInput)
  );

  return interaction.showModal(modal);
}

// Submit Edit Names modal
async function editNamesForm(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({ content: 'Only staff can edit orders.', flags: EPHEMERAL });
  }
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({ content: 'This order is no longer in the queue.', flags: EPHEMERAL });
  }

  const newNameRaw = (interaction.fields.getTextInputValue('edit_account_name') || '').trim();
  const newUserRaw = (interaction.fields.getTextInputValue('edit_account_username') || '').trim();

  const nextName = newNameRaw || entry.name || '';
  const nextUser = newUserRaw || entry.username || '';

  if (nextName === (entry.name || '') && nextUser === (entry.username || '')) {
    return interaction.reply({ content: 'Nothing was changed.', flags: EPHEMERAL });
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  const isRobux = entry.type !== 'game' && entry.type !== 'giftcard';
  const usernameChanged = nextUser !== (entry.username || '');
  const oldName = entry.name || '—';
  const oldUser = entry.username || '—';

  entry.name = nextName;
  entry.username = nextUser;
  saveData();

  const message = await fetchTicketOrderMessage(interaction.channel, entry);
  if (!message) {
    return interaction.editReply('⚠️ Could not find the original ticket order message to update.');
  }
  const embed = EmbedBuilder.from(message.embeds[0]);
  const fields = [...(embed.data.fields || [])];

  for (let i = 0; i < fields.length; i += 1) {
    const f = fields[i];
    if ((f.name === 'Account Name' || f.name === 'In-game name') && nextName) {
      fields[i] = { ...f, value: isRobux ? `\`\`\`\n${nextName}\n\`\`\`` : nextName };
    } else if (f.name === 'Account Username' && nextUser) {
      fields[i] = { ...f, value: isRobux ? `\`\`\`\n${nextUser}\n\`\`\`` : nextUser };
    } else if (!isRobux && nextUser && ['Recipient', 'User ID', 'Player ID', 'UID'].includes(f.name)) {
      fields[i] = { ...f, value: nextUser };
    }
  }

  // Re-verify Roblox profile & avatar if username changed on a Robux ticket
  if (isRobux && usernameChanged && nextUser) {
    const roblox = await fetchRobloxUser(nextUser).catch(() => null);
    if (roblox && !roblox.notFound) {
      if (roblox.avatarUrl) embed.setThumbnail(roblox.avatarUrl);
      upsertEmbedField(fields, '⚠️  Roblox Warning', null);
      upsertEmbedField(
        fields,
        '👤  Roblox Profile',
        `[**${roblox.displayName}** (@${roblox.name})](${roblox.profileUrl})\n*(Avatar verified above)*`,
        false
      );
    } else if (roblox && roblox.notFound) {
      upsertEmbedField(fields, '👤  Roblox Profile', null);
      upsertEmbedField(
        fields,
        '⚠️  Roblox Warning',
        `No account named \`${nextUser}\` found on Roblox! Please verify spelling before sending.`,
        false
      );
    }
  }

  embed.setFields(fields);
  await message.edit({ embeds: [embed] });

  const changes = [];
  if (nextName !== oldName) changes.push(`• **Account Name:** \`${oldName}\` ➔ **\`${nextName}\`**`);
  if (nextUser !== oldUser) changes.push(`• **Username / ID:** \`${oldUser}\` ➔ **\`${nextUser}\`**`);

  await interaction.channel.send({
    content: `<@${entry.userId}>`,
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle('👤  Order Account Details Updated')
        .setDescription(`Updated by ${interaction.user}:\n\n${changes.join('\n')}`)
        .setTimestamp(),
    ],
  });

  return interaction.editReply('✅ Account / name details updated.');
}

// Option 2: Open Amount & Price modal (Robux) or Package selector (Game / Gift Card)
async function openEditAmountPrice(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({ content: 'Only staff can edit orders.', flags: EPHEMERAL });
  }
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({ content: 'This order is no longer in the queue.', flags: EPHEMERAL });
  }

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
      .setPlaceholder(`Current: ${String(entry.label || 'Item').slice(0, 60)}. Choose new item`.slice(0, 150))
      .addOptions(
        items.slice(0, 25).map((item) => ({
          label: String(item.name || 'Gift Card').slice(0, 100),
          description: formatPeso(item.price).slice(0, 100),
          value: String(item.id).slice(0, 100),
        }))
      );
    return interaction.update({
      content: `**Edit Roblox Gift Card order**\nCurrent: **${entry.label}** for **${formatPeso(entry.price)}**\nChoose the new gift card item:`,
      embeds: [],
      components: [new ActionRowBuilder().addComponents(menu)],
    });
  }

  if (entry.type === 'game') {
    const game = GAMES[entry.game];
    if (!game) {
      return interaction.reply({
        content: 'This game is not in catalog.js anymore, so the package can\'t be edited.',
        flags: EPHEMERAL,
      });
    }
    const menu = new StringSelectMenuBuilder()
      .setCustomId('edit_game_pkg')
      .setPlaceholder(`Current: ${String(entry.label || 'Package').slice(0, 60)}. Choose new package`.slice(0, 150))
      .addOptions(
        game.packages.slice(0, 25).map((p, i) => ({
          label: String(p.label || `Package ${i + 1}`).slice(0, 100),
          description: formatPeso(p.price).slice(0, 100),
          value: String(i),
        }))
      );
    return interaction.update({
      content: `**Edit ${game.name} order**\nCurrent: **${entry.label}** for **${formatPeso(entry.price)}**\nChoose the new package:`,
      embeds: [],
      components: [new ActionRowBuilder().addComponents(menu)],
    });
  }

  // Robux order: Amount + Optional Custom Price (auto-calculates at active rate if blank) + Reason
  const modal = new ModalBuilder()
    .setCustomId('edit_order_form')
    .setTitle('Edit Robux Amount & Price');

  const amountInput = new TextInputBuilder()
    .setCustomId('robux_amount')
    .setLabel('New Robux amount (blank = keep current)')
    .setPlaceholder(`Current: ${entry.amount || 0}`.slice(0, 100))
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(10);
  if (Number(entry.amount) > 0) {
    amountInput.setValue(String(entry.amount).slice(0, 10));
  }

  const priceInput = new TextInputBuilder()
    .setCustomId('price_amount')
    .setLabel(`Custom price (${CURRENCY}) — blank = auto`.slice(0, 45))
    .setPlaceholder(`Current: ${orderPriceText(entry)} • Blank = auto-calc`.slice(0, 100))
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(10);

  const reasonInput = new TextInputBuilder()
    .setCustomId('edit_reason')
    .setLabel('Note / Reason (optional)')
    .setPlaceholder('e.g. Buyer added more Robux, promo adjustment')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(120);

  modal.addComponents(
    new ActionRowBuilder().addComponents(amountInput),
    new ActionRowBuilder().addComponents(priceInput),
    new ActionRowBuilder().addComponents(reasonInput)
  );

  return interaction.showModal(modal);
}

// Option 2b (Game / Gift Card): Edit custom price modal
async function openEditCustomPriceModal(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({ content: 'Only staff can edit orders.', flags: EPHEMERAL });
  }
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({ content: 'This order is no longer in the queue.', flags: EPHEMERAL });
  }

  const modal = new ModalBuilder()
    .setCustomId('edit_price_only_form')
    .setTitle('Edit Order Price');

  const priceInput = new TextInputBuilder()
    .setCustomId('custom_price')
    .setLabel(`New Total Price (${CURRENCY})`.slice(0, 45))
    .setPlaceholder(`Current: ${entry.price || 0}`.slice(0, 100))
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(10);
  if (Number(entry.price) > 0) {
    priceInput.setValue(String(entry.price).slice(0, 10));
  }

  const reasonInput = new TextInputBuilder()
    .setCustomId('edit_reason')
    .setLabel('Note / Reason (optional)')
    .setPlaceholder('e.g. Discount applied, rate adjustment')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(120);

  modal.addComponents(
    new ActionRowBuilder().addComponents(priceInput),
    new ActionRowBuilder().addComponents(reasonInput)
  );

  return interaction.showModal(modal);
}

async function editPriceOnlyForm(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({ content: 'Only staff can edit orders.', flags: EPHEMERAL });
  }
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry) {
    return interaction.reply({ content: 'This order is no longer in the queue.', flags: EPHEMERAL });
  }

  const rawPrice = (interaction.fields.getTextInputValue('custom_price') || '').replace(/[^\d.]/g, '');
  const newPrice = Math.round(Number(rawPrice) * 100) / 100;
  const reason = (interaction.fields.getTextInputValue('edit_reason') || '').trim();

  if (!Number.isFinite(newPrice) || newPrice <= 0) {
    return interaction.reply({ content: 'Please enter a valid positive price.', flags: EPHEMERAL });
  }

  const oldPrice = Number(entry.price) || 0;
  if (Math.abs(newPrice - oldPrice) < 0.01) {
    return interaction.reply({ content: 'Price is already the same.', flags: EPHEMERAL });
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  const message = await fetchTicketOrderMessage(interaction.channel, entry);
  if (!message) {
    return interaction.editReply('⚠️ Could not find the original ticket order message to update.');
  }
  const embed = EmbedBuilder.from(message.embeds[0]);
  const fields = (embed.data.fields || []).map((f) =>
    f.name === 'Price' ? { ...f, value: buildPriceFieldValue(entry, newPrice) } : f
  );
  embed.setFields(fields);
  if (entry.amountPaid > 0) {
    setPaymentProgressField(embed, entry.amountPaid, newPrice, (entry.payments && entry.payments.length) || 1);
  }
  const icon = entry.type === 'giftcard' ? '🎁' : '🎮';
  const labelText = `${entry.label || 'Order'}  •  ${entry.gameName || (entry.type === 'giftcard' ? 'Roblox Gift Card' : 'Game')}`;
  embed.setDescription(orderHeadline(labelText, formatPeso(newPrice), icon));
  await message.edit({ embeds: [embed] });

  if (!entry.originalLabel) {
    entry.originalLabel = entry.label;
    entry.originalPrice = oldPrice;
  }
  entry.price = newPrice;
  saveData();

  updateTicketLogGameOrder(
    entry,
    labelText,
    formatPeso(newPrice),
    `${entry.originalLabel} (${formatPeso(entry.originalPrice)})`
  );

  await interaction.channel.send({
    content: `<@${entry.userId}>`,
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle('💰  Order Price Updated')
        .setDescription(
          `Updated by ${interaction.user}:\n\n` +
          `• **Price:** ${formatPeso(oldPrice)} ➔ **${formatPeso(newPrice)}**${formatPriceDiff(oldPrice, newPrice)}` +
          (reason ? `\n• **Note:** ${reason}` : '')
        )
        .setTimestamp(),
    ],
  });

  return interaction.editReply(`✅ Price updated to **${formatPeso(newPrice)}**.`);
}

// Option 3: Change Sub-Seller / Fulfillment Picker (Robux orders)
async function openChangeSubSellerPicker(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({ content: 'Only staff can edit orders.', flags: EPHEMERAL });
  }
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry || entry.type === 'game' || entry.type === 'giftcard') {
    return interaction.reply({ content: 'Sub-seller switching is only available on active Robux orders.', flags: EPHEMERAL });
  }
  if (entry.shopSent && entry.subSellerSent) {
    return interaction.reply({ content: 'This order has already been delivered.', flags: EPHEMERAL });
  }

  const amount = Math.max(0, Number(entry.amount) || 0);
  if (amount <= 0) {
    return interaction.reply({ content: 'This order has no valid Robux amount.', flags: EPHEMERAL });
  }

  const oldPrice = Number(entry.price) || 0;
  const expressFee = entry.isExpress ? Number(entry.expressFee) || 0 : 0;
  const promoDiscount = Number(entry.promoDiscount) || 0;
  const calcFinal = (base) => Math.max(0, Math.round((base + expressFee - promoDiscount) * 100) / 100);

  const options = [];

  // 1. Switch to Shop Stock (if shop stock is ON and enough stock is free)
  const freeShop = availableStock(interaction.channel.id);
  if (data.shopStockEnabled !== false && freeShop >= amount && Number(data.rate) > 0) {
    const shopTotal = calcFinal(robuxPrice(amount));
    options.push({
      label: `🏪 Shop Stock — ${freeShop.toLocaleString()} R$ (${CURRENCY}${data.rate}/100)`.slice(0, 100),
      description: `New total: ${formatPeso(shopTotal)}${formatPriceDiff(oldPrice, shopTotal)}`.slice(0, 100),
      value: 'shop',
    });
  }

  // 2. Auto-pick cheapest active sub-seller(s)
  const autoPlan = buildSubSellerAllocationPlan(amount, null, interaction.channel.id);
  if (autoPlan.enough && autoPlan.slices.length > 0) {
    const autoTotal = calcFinal(autoPlan.totalCustomerPrice);
    const splitTag = autoPlan.slices.length > 1 ? ` (${autoPlan.slices.length}-seller split)` : '';
    options.push({
      label: `⚡ Auto-Pick Cheapest Sub-Seller${splitTag}`.slice(0, 100),
      description: `New total: ${formatPeso(autoTotal)}${formatPriceDiff(oldPrice, autoTotal)}`.slice(0, 100),
      value: 'auto',
    });
  }

  // 3. Individual online sub-sellers with stock
  const listings = getSubSellerListings(interaction.channel.id).filter(
    (s) => s.available > 0 && s.customerRate != null
  );
  for (const s of listings.slice(0, 22)) {
    const plan = buildSubSellerAllocationPlan(amount, s.userId, interaction.channel.id);
    if (!plan.enough) continue;
    const newTotal = calcFinal(plan.totalCustomerPrice);
    const dot = s.availability === 'busy' ? '🟡' : '🟢';
    const isCurrent =
      entry.subSellerId === s.userId ||
      (Array.isArray(entry.subSellerPlan) &&
        entry.subSellerPlan.length === 1 &&
        entry.subSellerPlan[0].sellerId === s.userId);
    const currentTag = isCurrent ? ' [Current]' : '';
    const splitNote = plan.slices.length > 1 ? ' • Auto-overflow split' : '';

    const sellerLabelName = String(s.username || 'SubSeller').trim() || 'SubSeller';
    options.push({
      label: `${dot} ${sellerLabelName}${currentTag} — ${s.available.toLocaleString()} R$ (${CURRENCY}${s.customerRate}/100)`.slice(0, 100),
      description: `New total: ${formatPeso(newTotal)}${formatPriceDiff(oldPrice, newTotal)}${splitNote}`.slice(0, 100),
      value: `seller:${s.userId}`,
    });
  }

  if (options.length === 0) {
    return interaction.reply({
      content: `⚠️ No online sub-sellers (or shop stock) currently have enough stock to cover **${amount.toLocaleString()} Robux**.`,
      flags: EPHEMERAL,
    });
  }

  const menu = new StringSelectMenuBuilder()
    .setCustomId('edit_pick_subseller')
    .setPlaceholder('Choose the new sub-seller (or Shop Stock)')
    .addOptions(options.slice(0, 25));

  return interaction.update({
    content:
      `**🤝 Change Sub-Seller / Fulfillment — ${amount.toLocaleString()} Robux**\n` +
      `• **Current:** ${describeFulfillment(entry)}\n` +
      `• **Current Price:** **${formatPeso(oldPrice)}**\n\n` +
      `Select who should fulfill this order below. The bot will automatically recalculate the price at the new rate, cancel any pending card from the old seller, and dispatch to the new seller if already paid:`,
    embeds: [],
    components: [new ActionRowBuilder().addComponents(menu)],
  });
}

// Apply selected new sub-seller (or Shop Stock), recalculate rate & price, cancel old pending cards, re-dispatch if paid
async function editPickSubSeller(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({ content: 'Only staff can edit orders.', flags: EPHEMERAL });
  }
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (!entry || entry.type === 'game' || entry.type === 'giftcard') {
    return interaction.update({ content: 'This order is no longer in the queue.', components: [] });
  }

  const choice = interaction.values[0];
  const amount = Math.max(0, Number(entry.amount) || 0);
  const oldPrice = Number(entry.price) || 0;
  const oldFulfillment = describeFulfillment(entry);
  const expressFee = entry.isExpress ? Number(entry.expressFee) || 0 : 0;
  const promoDiscount = Number(entry.promoDiscount) || 0;
  const calcFinal = (base) => Math.max(0, Math.round((base + expressFee - promoDiscount) * 100) / 100);

  let newPrice = oldPrice;
  let newPlan = null;
  let switchToShop = false;
  let footerRateText = `Rate: ${CURRENCY}${data.rate} per 100 Robux`;

  if (choice === 'shop') {
    const freeShop = availableStock(interaction.channel.id);
    if (data.shopStockEnabled === false || freeShop < amount) {
      return interaction.update({
        content: `⚠️ Shop Stock is unavailable or doesn't have **${amount.toLocaleString()} R$** free right now.`,
        components: [],
      });
    }
    switchToShop = true;
    newPrice = calcFinal(robuxPrice(amount));
    footerRateText = `Order #${entry.orderId || ''} • Rate: ${CURRENCY}${data.rate} per 100 Robux`;
  } else {
    const preferredSellerId = choice.startsWith('seller:') ? choice.slice('seller:'.length) : null;
    const plan = buildSubSellerAllocationPlan(amount, preferredSellerId, interaction.channel.id);
    if (!plan.enough || plan.slices.length === 0) {
      return interaction.update({
        content: `⚠️ Not enough online sub-seller stock to cover **${amount.toLocaleString()} Robux** (available: ${plan.available.toLocaleString()} R$).`,
        components: [],
      });
    }
    newPlan = plan;
    newPrice = calcFinal(plan.totalCustomerPrice);
    if (plan.slices.length === 1) {
      footerRateText = `Order #${entry.orderId || ''} • Sub-Seller Rate: ${CURRENCY}${plan.slices[0].customerRate} per 100 Robux`;
    } else {
      footerRateText = `Order #${entry.orderId || ''} • Multi-Seller Split (${plan.slices.length} sellers)`;
    }
  }

  await interaction.deferUpdate();

  // Cancel any pending (uncompleted) dispatch cards from the previous sub-seller(s)
  let cancelledCount = 0;
  try {
    const { cancelPendingSubSellerCards } = require('./subseller');
    const cancelRes = await cancelPendingSubSellerCards(
      interaction.channel.id,
      switchToShop ? 'Switched to Shop Stock' : 'Reassigned to another sub-seller',
      interaction.user
    );
    cancelledCount = cancelRes.cancelledCount || 0;
  } catch (err) {
    console.error('Could not cancel pending sub-seller cards:', err);
  }

  // Update queue entry
  if (!entry.originalAmount) entry.originalAmount = entry.amount;
  if (entry.originalPrice == null) entry.originalPrice = oldPrice;

  if (switchToShop) {
    entry.isSubSeller = false;
    entry.isSplitOrder = false;
    entry.shopAmount = amount;
    entry.subSellerAmount = 0;
    entry.subSellerId = null;
    entry.subSellerName = null;
    entry.subSellerPlan = null;
    entry.subSellerRecordId = null;
    entry._subSellerPlanDispatched = false;
    entry.subSellerSent = false;
  } else {
    const slices = newPlan.slices;
    const single = slices.length === 1 ? slices[0] : null;
    entry.isSubSeller = true;
    entry.isSplitOrder = false;
    entry.shopAmount = 0;
    entry.subSellerAmount = amount;
    entry.subSellerId = single ? single.sellerId : null;
    entry.subSellerName = single ? single.sellerName : null;
    entry.subSellerPlan = slices;
    entry.subSellerRecordId = null;
    entry._subSellerPlanDispatched = false;
    entry.subSellerSent = false;
  }
  entry.price = newPrice;
  saveData();

  // Update ticket embed
  const message = await fetchTicketOrderMessage(interaction.channel, entry);
  if (!message) {
    return interaction.editReply('⚠️ Could not find the original ticket order message to update.');
  }
  const embed = EmbedBuilder.from(message.embeds[0]);
  const alreadyPaid = isPaid(embed);
  const fields = (embed.data.fields || []).map((f) => {
    if (f.name === 'Price') return { ...f, value: buildPriceFieldValue(entry, newPrice) };
    return f;
  });

  // Remove old Fulfillment Split field since this is now a clean Shop or Sub-Seller assignment
  upsertEmbedField(fields, '📦  Fulfillment Split', null);

  if (switchToShop) {
    upsertEmbedField(fields, '🤝  Sub-Seller Breakdown', null);
  } else {
    const sliceLines = newPlan.slices.map((s) => {
      const who = s.sellerId ? `<@${s.sellerId}>` : s.sellerName;
      return `• ${who}: **${s.amount.toLocaleString()} R$** (${CURRENCY}${s.customerRate}/100 R$ = **${formatPeso(s.customerPrice)}**)`;
    });
    if (newPlan.slices.length > 1) {
      sliceLines.push('*Auto-split across sub-sellers — each seller will send their portion separately!*');
    }
    upsertEmbedField(fields, '🤝  Sub-Seller Breakdown', sliceLines.join('\n'), false);
  }

  embed.setFields(fields);
  if (entry.amountPaid > 0) {
    setPaymentProgressField(embed, entry.amountPaid, newPrice, (entry.payments && entry.payments.length) || 1);
  }
  embed.setDescription(orderHeadline(`${amount.toLocaleString()} Robux`, formatPeso(newPrice)));
  embed.setFooter({ text: footerRateText });
  await message.edit({ embeds: [embed] });

  updateTicketLogOrder(entry, amount, formatPeso(newPrice));
  triggerPostEditRefreshes(interaction.guild);

  // If payment was already marked received and new fulfillment is a sub-seller, auto-dispatch to the new seller!
  let dispatchNote = '';
  if (alreadyPaid && !switchToShop) {
    try {
      const { forwardSubSellerPlan } = require('./subseller');
      const disp = await forwardSubSellerPlan(interaction.channel, interaction.user);
      if (disp && !disp.error) {
        entry._subSellerPlanDispatched = true;
        saveData();
        dispatchNote = `\n• **Auto-Dispatched:** Sent new fulfillment card(s) to the assigned sub-seller(s) immediately!`;
      }
    } catch (err) {
      console.error('Could not auto-dispatch reassigned sub-seller plan:', err);
    }
  }

  const newFulfillment = describeFulfillment(entry);
  const priceDiff = Math.round((newPrice - oldPrice) * 100) / 100;
  let balanceHint = '';
  if (alreadyPaid && priceDiff > 0.01) {
    balanceHint = `\n\n⚠️ **Rate Difference:** The new seller's rate adds **+${formatPeso(priceDiff)}** to the total.`;
  } else if (alreadyPaid && priceDiff < -0.01) {
    balanceHint = `\n\n💚 **Rate Difference:** The new seller's rate is **${formatPeso(Math.abs(priceDiff))} cheaper** than before.`;
  }

  await interaction.channel.send({
    content: `<@${entry.userId}>`,
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle('🤝  Order Fulfillment Updated')
        .setDescription(
          `Updated by ${interaction.user}:\n\n` +
          `• **Previous:** ${oldFulfillment}\n` +
          `• **New Fulfillment:** ${newFulfillment}\n` +
          `• **Price:** ${formatPeso(oldPrice)} ➔ **${formatPeso(newPrice)}**${formatPriceDiff(oldPrice, newPrice)}` +
          balanceHint
        )
        .setTimestamp(),
    ],
  });

  return interaction.editReply({
    content:
      `✅ Fulfillment switched to **${newFulfillment}**.\n` +
      `• **New Total:** **${formatPeso(newPrice)}**${formatPriceDiff(oldPrice, newPrice)}` +
      (cancelledCount > 0 ? `\n• **Cancelled Old Card(s):** ${cancelledCount} pending card(s) marked cancelled in sub-seller channel.` : '') +
      dispatchNote,
    components: [],
  });
}

// Shared helper to apply a package/gift card change to the ticket embed, queue entry, and audit log
async function applyPackageEdit(interaction, entry, { gameName, newLabel, newPrice, itemId = null, icon = '🎮' }) {
  if (newLabel === entry.label && Number(newPrice) === Number(entry.price)) {
    return interaction.update({ content: 'Nothing was changed (same package).', components: [] });
  }

  await interaction.deferUpdate();

  const message = await fetchTicketOrderMessage(interaction.channel, entry);
  if (!message) {
    return interaction.editReply('⚠️ Could not find the original ticket order message to update.');
  }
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

// Edit form submitted -> update the Robux amount and/or custom price (auto-calculates using active rate if price left blank)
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

  const rawAmount = (interaction.fields.getTextInputValue('robux_amount') || '').trim();
  const rawPrice = (interaction.fields.getTextInputValue('price_amount') || '').trim();
  const reason = (interaction.fields.getTextInputValue('edit_reason') || '').trim();

  let amount = Number(entry.amount) || 0;
  if (rawAmount) {
    const cleanAmt = Number(rawAmount.replace(/[^\d]/g, ''));
    if (!Number.isFinite(cleanAmt) || cleanAmt <= 0) {
      return interaction.reply({ content: 'Please enter a valid positive Robux amount.', flags: EPHEMERAL });
    }
    amount = Math.floor(cleanAmt);
  }

  let customPrice = null;
  if (rawPrice) {
    const cleanPrice = Number(rawPrice.replace(/[^\d.]/g, ''));
    if (!Number.isFinite(cleanPrice) || cleanPrice <= 0) {
      return interaction.reply({ content: 'Please enter a valid positive price (or leave blank to auto-calculate).', flags: EPHEMERAL });
    }
    customPrice = Math.round(cleanPrice * 100) / 100;
  }

  if (!rawAmount && customPrice === null) {
    return interaction.reply({ content: 'Enter a new Robux amount, a custom price, or both.', flags: EPHEMERAL });
  }

  const oldAmount = Number(entry.amount) || 0;
  const oldPrice = Number(entry.price) || 0;
  const expressFee = entry.isExpress ? Number(entry.expressFee) || 0 : 0;
  const promoDiscount = Number(entry.promoDiscount) || 0;
  const calcFinal = (base) => Math.max(0, Math.round((base + expressFee - promoDiscount) * 100) / 100);

  let price = customPrice;
  let updatedPlan = null;
  let footerRateText = `Order #${entry.orderId || ''} • Rate: ${CURRENCY}${data.rate} per 100 Robux`;

  // Re-check stock and compute rate-based price when amount changed or customPrice not provided
  const canReplan = !entry.subSellerRecordId && !entry.shopSent && !entry.subSellerSent;
  if (entry.isSubSeller && !entry.isSplitOrder) {
    const prefId =
      entry.subSellerId ||
      (Array.isArray(entry.subSellerPlan) && entry.subSellerPlan.length > 0
        ? entry.subSellerPlan[0].sellerId
        : null);
    const plan = buildSubSellerAllocationPlan(amount, prefId, interaction.channel.id);
    if (amount !== oldAmount && !plan.enough) {
      return interaction.reply({ content: notEnoughStockMessage(plan.available), flags: EPHEMERAL });
    }
    if (plan.enough && plan.slices.length > 0) {
      if (canReplan) updatedPlan = plan;
      if (price === null) price = calcFinal(plan.totalCustomerPrice);
      footerRateText =
        plan.slices.length === 1
          ? `Order #${entry.orderId || ''} • Sub-Seller Rate: ${CURRENCY}${plan.slices[0].customerRate} per 100 Robux`
          : `Order #${entry.orderId || ''} • Multi-Seller Split (${plan.slices.length} sellers)`;
    } else if (price === null) {
      price = calcFinal(robuxPrice(amount));
    }
  } else {
    const alloc = computeRobuxAllocation(amount, interaction.channel.id);
    if (amount !== oldAmount && !alloc.enough) {
      return interaction.reply({ content: notEnoughStockMessage(alloc.available), flags: EPHEMERAL });
    }
    if (canReplan && alloc.enough) {
      entry.isSubSeller = alloc.isSubSeller;
      entry.isSplitOrder = alloc.isSplitOrder;
      entry.shopAmount = alloc.shopAmount;
      entry.subSellerAmount = alloc.subSellerAmount;
      if (alloc.subSellerAmount > 0) {
        const subPlan = buildSubSellerAllocationPlan(alloc.subSellerAmount, null, interaction.channel.id);
        if (subPlan.enough) updatedPlan = subPlan;
      }
    }
    if (price === null) {
      if (alloc.isSplitOrder && updatedPlan) {
        price = calcFinal(robuxPrice(alloc.shopAmount) + updatedPlan.totalCustomerPrice);
      } else if (alloc.isSubSeller && updatedPlan) {
        price = calcFinal(updatedPlan.totalCustomerPrice);
      } else {
        price = calcFinal(robuxPrice(amount));
      }
    }
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  if (updatedPlan) {
    const single = updatedPlan.slices.length === 1 ? updatedPlan.slices[0] : null;
    entry.subSellerPlan = updatedPlan.slices;
    entry.subSellerId = single ? single.sellerId : null;
    entry.subSellerName = single ? single.sellerName : null;
    if (entry.isSubSeller && !entry.isSplitOrder) {
      entry.shopAmount = 0;
      entry.subSellerAmount = amount;
    }
  }

  const message = await fetchTicketOrderMessage(interaction.channel, entry);
  if (!message) {
    return interaction.editReply('⚠️ Could not find the original ticket order message to update.');
  }
  const embed = EmbedBuilder.from(message.embeds[0]);
  const fields = (embed.data.fields || []).map((f) => {
    if (f.name === 'Robux Amount') return { ...f, value: amount.toLocaleString() };
    if (f.name === 'Price') return { ...f, value: buildPriceFieldValue(entry, price) };
    return f;
  });

  if (updatedPlan && updatedPlan.slices.length > 0) {
    const sliceLines = updatedPlan.slices.map((s) => {
      const who = s.sellerId ? `<@${s.sellerId}>` : s.sellerName;
      return `• ${who}: **${s.amount.toLocaleString()} R$** (${CURRENCY}${s.customerRate}/100 R$ = **${formatPeso(s.customerPrice)}**)`;
    });
    upsertEmbedField(fields, '🤝  Sub-Seller Breakdown', sliceLines.join('\n'), false);
  }

  embed.setFields(fields);
  if (entry.amountPaid > 0) {
    setPaymentProgressField(embed, entry.amountPaid, price, (entry.payments && entry.payments.length) || 1);
  }
  embed.setDescription(orderHeadline(`${amount.toLocaleString()} Robux`, formatPeso(price)));
  embed.setFooter({ text: customPrice !== null ? `Order #${entry.orderId || ''} • Custom Price` : footerRateText });
  await message.edit({ embeds: [embed] });

  // Keep the first amount so the ticket log can show "originally ..."
  if (!entry.originalAmount) entry.originalAmount = oldAmount;
  if (entry.originalPrice == null) entry.originalPrice = oldPrice;
  entry.amount = amount;
  entry.price = price;
  saveData();

  // Update the ticket log (audit channel) with the new amount (not awaited, never blocks)
  updateTicketLogOrder(entry, amount, formatPeso(price));
  triggerPostEditRefreshes(interaction.guild);

  const changeLines = [];
  if (amount !== oldAmount) {
    changeLines.push(`• **Amount:** ${oldAmount.toLocaleString()} R$ ➔ **${amount.toLocaleString()} R$**`);
  }
  if (Math.abs(price - oldPrice) >= 0.01) {
    changeLines.push(`• **Price:** ${formatPeso(oldPrice)} ➔ **${formatPeso(price)}**${formatPriceDiff(oldPrice, price)}`);
  }
  if (reason) changeLines.push(`• **Note:** ${reason}`);

  await interaction.channel.send({
    content: `<@${entry.userId}>`,
    embeds: [
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(fill(M.orderUpdated.title))
        .setDescription(
          fill(M.orderUpdated.text, { staff: `${interaction.user}` }) +
          '\n\n' +
          orderHeadline(`${amount.toLocaleString()} Robux`, formatPeso(price)) +
          (changeLines.length > 0 ? `\n\n${changeLines.join('\n')}` : '')
        )
        .setTimestamp(),
    ],
  });

  return interaction.editReply(`✏️ Order updated (**${amount.toLocaleString()} R$** • **${formatPeso(price)}**).`);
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
    const name = (nameField ? clean(nameField.value) : '') || '-';
    const username = (userField ? clean(userField.value) : '') || '-';

    const nameInput = new TextInputBuilder()
      .setCustomId('copy_name')
      .setLabel('Account Name (tap to copy)')
      .setStyle(TextInputStyle.Short)
      .setValue(name.slice(0, 4000))
      .setRequired(false);

    const userInput = new TextInputBuilder()
      .setCustomId('copy_username')
      .setLabel('Account Username (tap to copy)')
      .setStyle(TextInputStyle.Short)
      .setValue(username.slice(0, 4000))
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
      const cleanedVal = clean(f.value).slice(0, 4000) || '-';
      const input = new TextInputBuilder()
        .setCustomId(`copy_${f.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`)
        .setLabel(`${f.name} (tap to copy)`.slice(0, 45))
        .setStyle(TextInputStyle.Short)
        .setValue(cleanedVal)
        .setRequired(false);

      modal.addComponents(new ActionRowBuilder().addComponents(input));
    }
    if (detailFields.length === 0) {
      return interaction.reply({ content: 'No copyable order details found on this ticket.', flags: EPHEMERAL });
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
      case 'edit_opt_names':
        await openEditNamesModal(interaction);
        return true;
      case 'edit_opt_amount_price':
        await openEditAmountPrice(interaction);
        return true;
      case 'edit_opt_custom_price':
        await openEditCustomPriceModal(interaction);
        return true;
      case 'edit_opt_subseller':
        await openChangeSubSellerPicker(interaction);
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
    if (interaction.customId === 'edit_names_form') {
      await editNamesForm(interaction);
      return true;
    }
    if (interaction.customId === 'edit_price_only_form') {
      await editPriceOnlyForm(interaction);
      return true;
    }
  }

  if (interaction.isStringSelectMenu() && interaction.customId === 'edit_pick_subseller') {
    await editPickSubSeller(interaction);
    return true;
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