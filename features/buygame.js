// Game credits flow (Mobile Legends, Honor of Kings, CODM):
// game button -> package dropdown -> ID form -> private ticket + queue
// Packages, prices and the ID fields are edited in catalog.js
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
const { COLOR, STAFF_ROLE_ID, SHOP_CLOSED_TEXT, CURRENCY } = require('../config');
const { GAMES } = require('../catalog');
const {
  data,
  saveData,
  formatPeso,
  isBlacklisted,
  generateOrderId,
  getExpressFee,
  getSavedAccount,
  saveUserAccount,
  clearSavedAccount,
} = require('../core/data');
const { EPHEMERAL, ticketLimitMessage } = require('../core/helpers');
const {
  orderHeadline,
  ticketRows,
  makeSafeName,
  createTicketChannel,
  sendPaymentMessage,
} = require('../core/ticket');
const { refreshQueue } = require('../core/queue');
const { logTicketCreated } = require('../core/audit');
const { applyPromoDiscount, commitPromoUse } = require('./promo');
const { areAllStaffOffDuty, getOffDutyNote } = require('./duty');
const { hasUnvouchedBuyer, getUnvouchedBuyer, buildUnvouchedBlockEmbed } = require('../core/unvouched');

const commands = [];

// Checks shared by every step. Returns a reply message if the customer can't continue.
// The ticket limit is counted per game (key = the game key from catalog.js, e.g. 'ml').
function blockReason(interaction, game, key) {
  if (isBlacklisted(interaction.user.id)) {
    const entry = (data.blacklist || []).find((b) => b.userId === interaction.user.id);
    const reason = entry && entry.reason ? `\nReason: **${entry.reason}**` : '';
    return `🚫 You are blacklisted from opening tickets in this shop.${reason}`;
  }
  if (!data.shopOpen) return SHOP_CLOSED_TEXT;
  return ticketLimitMessage(interaction.guild, interaction.user.id, key, game.name);
}

function buildPackagesPayload(userId, game, key) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`game_pkg:${key}`)
    .setPlaceholder(`Choose your ${game.currency} package`)
    .addOptions(
      game.packages.slice(0, 25).map((p, i) => ({
        label: p.label,
        description: formatPeso(p.price),
        value: String(i),
      }))
    );

  const components = [new ActionRowBuilder().addComponents(menu)];
  const note = game.note ? `\n**${game.note}**` : '';
  let content = `**${game.name}**\nChoose how many ${game.currency} you want to buy.${note}`;

  const saved = getSavedAccount(userId, key);
  if (saved && saved.fields) {
    const fieldSummary = game.fields
      .filter((f) => saved.fields[f.id])
      .map((f) => `${f.label}: \`${saved.fields[f.id]}\``)
      .join(' • ');

    const hasAllRequired = game.fields.every((f) => saved.fields[f.id]);
    const savedPkg =
      (typeof saved.lastPackageIndex === 'number' && game.packages[saved.lastPackageIndex]) ||
      game.packages.find((p) => p.label === saved.lastPackageLabel) ||
      null;

    if (fieldSummary) {
      content +=
        `\n\n💾 **Saved ${game.name} ID:** ${fieldSummary}` +
        (savedPkg ? `\n• **Last Package:** **${savedPkg.label}** (${formatPeso(savedPkg.price)})` : '') +
        `\n*Tip: Pick any package above to pre-fill your saved ID, or use 1-Click Reorder!*`;

      const savedRow = new ActionRowBuilder();
      if (hasAllRequired && savedPkg) {
        savedRow.addComponents(
          new ButtonBuilder()
            .setCustomId(`game_reorder:${key}`)
            .setLabel(`1-Click Reorder (${savedPkg.label})`.slice(0, 80))
            .setStyle(ButtonStyle.Success)
        );
      }
      savedRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`clear_saved_account:${key}`)
          .setLabel('Forget Saved ID')
          .setStyle(ButtonStyle.Secondary)
      );
      components.push(savedRow);
    }
  }

  return { content, components };
}

// Game button -> dropdown with the packages
async function showPackages(interaction) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  const key = interaction.customId.split(':')[1];
  const game = GAMES[key];
  if (!game) {
    return interaction.reply({ content: 'That game is not available.', flags: EPHEMERAL });
  }

  const blocked = blockReason(interaction, game, key);
  if (blocked) return interaction.reply({ content: blocked, flags: EPHEMERAL });

  return interaction.reply({
    ...buildPackagesPayload(interaction.user.id, game, key),
    flags: EPHEMERAL,
  });
}

// Package picked -> ID form
async function showForm(interaction) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  const key = interaction.customId.split(':')[1];
  const game = GAMES[key];
  const index = Number(interaction.values[0]);
  const pkg = game && game.packages[index];
  if (!pkg) {
    return interaction.reply({
      content: 'That package is not available anymore. Please press the game button again.',
      flags: EPHEMERAL,
    });
  }

  const blocked = blockReason(interaction, game, key);
  if (blocked) return interaction.reply({ content: blocked, flags: EPHEMERAL });

  const modal = new ModalBuilder()
    .setCustomId(`game_form:${key}:${index}`)
    .setTitle(`${game.name} Order`.slice(0, 45));

  const saved = getSavedAccount(interaction.user.id, key);
  for (const f of game.fields) {
    const input = new TextInputBuilder()
      .setCustomId(f.id)
      .setLabel(f.label)
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(50);
    if (f.placeholder) input.setPlaceholder(f.placeholder);
    if (saved && saved.fields && saved.fields[f.id]) {
      input.setValue(String(saved.fields[f.id]).slice(0, 50));
    }
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }

  const promoInput = new TextInputBuilder()
    .setCustomId('game_promo')
    .setLabel('Promo Code (optional)')
    .setPlaceholder('Enter discount code if you have one')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(20);
  modal.addComponents(new ActionRowBuilder().addComponents(promoInput));

  const expressFee = getExpressFee();
  const expressInput = new TextInputBuilder()
    .setCustomId('game_express')
    .setLabel(`⚡ Express Queue (+${CURRENCY}${expressFee})? Type YES`)
    .setPlaceholder('Type YES to skip the line, or leave blank')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(5);
  modal.addComponents(new ActionRowBuilder().addComponents(expressInput));

  return interaction.showModal(modal);
}

// Shared ticket creation for both modal form submission and 1-Click Reorder
async function openGameTicket(interaction, { key, game, pkg, pkgIndex, values, promoCode = '', isExpress = false }) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  const blocked = blockReason(interaction, game, key);
  if (blocked) return interaction.reply({ content: blocked, flags: EPHEMERAL });

  const nameField = game.fields.find((f) => f.isName);
  const name = nameField ? values[nameField.id] : interaction.user.username;

  let price = pkg.price;
  let promoNote = '';
  let appliedPromo = null;
  let promoDiscount = 0;
  if (promoCode) {
    const res = applyPromoDiscount(promoCode, pkg.price, interaction.user.id);
    if (res.error) {
      return interaction.reply({ content: `⚠️ Promo Code Error: ${res.error}`, flags: EPHEMERAL });
    }
    price = res.price;
    promoDiscount = res.discount || 0;
    appliedPromo = res.promo;
    if (appliedPromo) {
      promoNote = ` (Discounted from ${formatPeso(pkg.price)} via \`${appliedPromo.code}\`)`;
    }
  }

  let expressNote = '';
  const expressFee = getExpressFee();
  if (isExpress) {
    price += expressFee;
    expressNote = ` (+${CURRENCY}${expressFee} Express)`;
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  const safeName = makeSafeName(interaction.user);
  const orderId = generateOrderId();

  // Position is decided before the channel is created so the name can include it
  const position = data.queue.length + 1;

  const channel = await createTicketChannel(interaction, position, safeName, key);

  let message;
  try {
    const embed = new EmbedBuilder()
      .setAuthor({ name: 'REVÉUX  •  ORDER TICKET' })
      .setTitle(`🧾  New ${game.name} Order`)
      .setColor(COLOR)
      .setDescription(orderHeadline(`${pkg.label}  •  ${game.name}`, formatPeso(price) + promoNote + expressNote, '🎮'))
      .setThumbnail(interaction.user.displayAvatarURL())
      .addFields(
        { name: 'Order ID', value: `\`#${orderId}\``, inline: true },
        { name: 'Game', value: game.name, inline: true },
        { name: 'Package', value: pkg.label, inline: true },
        { name: 'Price', value: formatPeso(price) + promoNote + expressNote, inline: true },
        { name: 'Queue Position', value: isExpress ? `#1 ⚡ EXPRESS` : `#${position}`, inline: true },
        ...game.fields.map((f) => ({ name: f.label, value: `\`\`\`\n${values[f.id]}\n\`\`\``, inline: true })),
        { name: 'Opened by', value: `${interaction.user}` }
      )
      .setFooter({ text: `Order #${orderId}${game.note ? ` • ${game.note}` : ''}` })
      .setTimestamp();

    if (isExpress) {
      embed.addFields({
        name: '⚡  Priority Level',
        value: `**VIP EXPRESS QUEUE (+${CURRENCY}${expressFee})** — Prioritized at the front of the line!`,
        inline: false,
      });
    }

    if (game.note) embed.setFooter({ text: game.note });

    const staffAlert = isExpress
      ? `<@&${STAFF_ROLE_ID}> ⚡ **VIP EXPRESS ORDER** (prioritize immediately!)`
      : `<@&${STAFF_ROLE_ID}>`;

    message = await channel.send({
      content: `${interaction.user} ${staffAlert}`,
      embeds: [embed],
      components: ticketRows('open', false, true, false, Boolean(isExpress)),
      allowedMentions: { parse: ['users', 'roles'] },
    });

    await sendPaymentMessage(channel, formatPeso(price), `${pkg.label} (${game.name})`);
  } catch (err) {
    await channel.delete().catch(() => {});
    console.error('Could not initialize game ticket:', err);
    return interaction.editReply('⚠️ Could not create your ticket right now. Please try again.');
  }

  if (appliedPromo) {
    const promoRecheck = applyPromoDiscount(promoCode, pkg.price, interaction.user.id);
    if (promoRecheck.error) {
      await channel.delete().catch(() => {});
      return interaction.editReply(`⚠️ Promo Code Error: ${promoRecheck.error}`);
    }
    commitPromoUse(appliedPromo, interaction.user.id);
  }

  const entry = {
    orderId,
    channelId: channel.id,
    messageId: message.id,
    userId: interaction.user.id,
    name,
    username: '',
    safeName,
    type: 'game',
    game: key,
    gameName: game.name,
    label: pkg.label,
    price,
    amount: 0,
    joinedAt: Date.now(),
    notifiedNext: false,
    shownPosition: isExpress ? `#1 ⚡ EXPRESS` : `#${position}`,
    isExpress,
    expressFee: isExpress ? expressFee : 0,
    promoCode: appliedPromo ? appliedPromo.code : null,
    promoDiscount,
  };

  if (isExpress) {
    const insertIdx = data.queue.findIndex((e) => !e.isExpress);
    if (insertIdx === -1) data.queue.push(entry);
    else data.queue.splice(insertIdx, 0, entry);
  } else {
    data.queue.push(entry);
  }
  saveData();

  // Save buyer's game IDs & last package for 1-click reorder / pre-filled forms
  saveUserAccount(interaction.user.id, key, {
    fields: values,
    lastPackageIndex: pkgIndex,
    lastPackageLabel: pkg.label,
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
    item: `${pkg.label}  •  ${game.name}${isExpress ? ' (⚡ Express)' : ''}`,
    price: formatPeso(price),
    details: game.fields.map((f) => ({ name: f.label, value: values[f.id] })),
  }).then((id) => {
    // Remember the log message, so Edit Order can update the package in it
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

// Form submitted -> create the private ticket + join the queue
async function createTicket(interaction) {
  const [, key, indexText] = interaction.customId.split(':');
  const pkgIndex = Number(indexText);
  const game = GAMES[key];
  const pkg = game && game.packages[pkgIndex];
  if (!pkg) {
    return interaction.reply({
      content: 'That package is not available anymore. Please press the game button again.',
      flags: EPHEMERAL,
    });
  }

  // Read and check every field
  const values = {};
  for (const f of game.fields) {
    const v = interaction.fields.getTextInputValue(f.id).trim();
    if (f.digits && !/^\d+$/.test(v)) {
      return interaction.reply({
        content: `**${f.label}** must be numbers only. Please try again.`,
        flags: EPHEMERAL,
      });
    }
    values[f.id] = v;
  }

  let promoCode = '';
  try {
    promoCode = interaction.fields.getTextInputValue('game_promo').trim();
  } catch {
    promoCode = '';
  }

  let expressVal = '';
  try {
    expressVal = (interaction.fields.getTextInputValue('game_express') || '').trim().toUpperCase();
  } catch {
    expressVal = '';
  }
  const isExpress = expressVal === 'YES' || expressVal === 'Y';

  return openGameTicket(interaction, {
    key,
    game,
    pkg,
    pkgIndex,
    values,
    promoCode,
    isExpress,
  });
}

// 1-Click Reorder button -> uses saved game IDs and last package
async function reorderGame(interaction) {
  const key = interaction.customId.split(':')[1];
  const game = GAMES[key];
  if (!game) {
    return interaction.reply({ content: 'That game is not available anymore.', flags: EPHEMERAL });
  }

  const saved = getSavedAccount(interaction.user.id, key);
  if (!saved || !saved.fields || !game.fields.every((f) => saved.fields[f.id])) {
    return interaction.reply({
      content: 'ℹ️ No saved account ID found for this game yet. Place an order once to enable 1-click reorder!',
      flags: EPHEMERAL,
    });
  }

  let pkgIndex = typeof saved.lastPackageIndex === 'number' ? saved.lastPackageIndex : -1;
  let pkg = pkgIndex >= 0 ? game.packages[pkgIndex] : null;
  if (!pkg && saved.lastPackageLabel) {
    pkgIndex = game.packages.findIndex((p) => p.label === saved.lastPackageLabel);
    pkg = pkgIndex >= 0 ? game.packages[pkgIndex] : null;
  }
  if (!pkg) {
    return interaction.reply({
      content: 'Your previous package is no longer in the catalog. Please pick a package from the dropdown!',
      flags: EPHEMERAL,
    });
  }

  return openGameTicket(interaction, {
    key,
    game,
    pkg,
    pkgIndex,
    values: { ...saved.fields },
    promoCode: '',
    isExpress: false,
  });
}

async function handle(interaction) {
  if (interaction.isButton() && interaction.customId.startsWith('buy_game:')) {
    await showPackages(interaction);
    return true;
  }

  if (interaction.isButton() && interaction.customId.startsWith('game_reorder:')) {
    await reorderGame(interaction);
    return true;
  }

  if (interaction.isButton() && interaction.customId.startsWith('clear_saved_account:')) {
    const key = interaction.customId.split(':')[1];
    if (key !== 'robux' && GAMES[key]) {
      clearSavedAccount(interaction.user.id, key);
      await interaction.update({
        ...buildPackagesPayload(interaction.user.id, GAMES[key], key),
      });
      return true;
    }
  }

  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('game_pkg:')) {
    await showForm(interaction);
    return true;
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith('game_form:')) {
    await createTicket(interaction);
    return true;
  }

  return false;
}

module.exports = { commands, handle };