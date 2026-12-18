// /config -> Staff only: configure shop stock, sub-seller stock, rate, express fee, low-stock threshold, reserved stock, and gift cards
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, SlashCommandBuilder } = require('discord.js');
const { COLOR, CURRENCY, STOCK_CHANNEL_ID } = require('../config');
const {
  data,
  saveData,
  formatPeso,
  getExpressFee,
  getLowStockThreshold,
  upsertGiftCard,
  getSubSellerBalances,
  setSubSellerBalance,
  setSubSellerPoolStock,
} = require('../core/data');
const {
  availableStock,
  queueReservedStock,
  reservedStock,
  availableSubSellerStock,
  reservedSubSellerStock,
} = require('../core/queue');
const { EPHEMERAL, isStaff } = require('../core/helpers');
const { postStockBoard, checkStockAlerts } = require('./stock');

const commands = [
  new SlashCommandBuilder()
    .setName('config')
    .setDescription('Staff only: view or configure stock, sub-seller stock, rate, fees, and gift cards')
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('View current live shop configuration')
    )
    .addSubcommand((sub) =>
      sub
        .setName('set')
        .setDescription('Update shop stock, sub-seller stock, rate, fees, reserved stock, or gift cards')
        .addIntegerOption((o) =>
          o
            .setName('stock')
            .setDescription('Robux currently in shop stock')
            .setRequired(false)
            .setMinValue(0)
            .setMaxValue(10000000)
        )
        .addIntegerOption((o) =>
          o
            .setName('subseller_stock')
            .setDescription('Robux currently in sub-seller stock')
            .setRequired(false)
            .setMinValue(0)
            .setMaxValue(10000000)
        )
        .addUserOption((o) =>
          o
            .setName('subseller')
            .setDescription('Optional sub-seller user to set subseller_stock for')
            .setRequired(false)
        )
        .addNumberOption((o) =>
          o
            .setName('rate')
            .setDescription('New Robux rate per 100 R$ (e.g. 55, 60)')
            .setRequired(false)
            .setMinValue(0)
            .setMaxValue(1000)
        )
        .addNumberOption((o) =>
          o
            .setName('express')
            .setDescription(`New express delivery fee in ${CURRENCY} (e.g. 15, 20)`)
            .setRequired(false)
            .setMinValue(0)
            .setMaxValue(500)
        )
        .addNumberOption((o) =>
          o
            .setName('lowstock')
            .setDescription('New low-stock alert threshold in R$ (e.g. 500, 1000)')
            .setRequired(false)
            .setMinValue(0)
            .setMaxValue(1000000)
        )
        .addIntegerOption((o) =>
          o
            .setName('reserved')
            .setDescription('Reserved shop Robux stock (-1 = auto from queue, 0+ = manual reserved amount)')
            .setRequired(false)
            .setMinValue(-1)
            .setMaxValue(10000000)
        )
        .addStringOption((o) =>
          o
            .setName('item')
            .setDescription('Add/update a Roblox Gift Card item name (e.g. $10 Roblox Gift Card)')
            .setRequired(false)
            .setMaxLength(80)
        )
        .addNumberOption((o) =>
          o
            .setName('item_price')
            .setDescription(`Price in ${CURRENCY} for the Roblox Gift Card item`)
            .setRequired(false)
            .setMinValue(1)
        )
        .addStringOption((o) =>
          o
            .setName('item_note')
            .setDescription('Optional note/description for the gift card item')
            .setRequired(false)
            .setMaxLength(90)
        )
    ),
];

async function runConfigView(interaction) {
  const effectiveReserved = reservedStock();
  const autoReserved = queueReservedStock();
  const hasOverride = typeof data.reservedStockOverride === 'number' && !isNaN(data.reservedStockOverride);
  const reservedValueText = hasOverride
    ? `**${effectiveReserved.toLocaleString()} R$**\n*(Manual override • Queue: ${autoReserved.toLocaleString()} R$)*`
    : `**${effectiveReserved.toLocaleString()} R$**\n*(Auto from active queue)*`;

  const subTotal = data.subSellerStock || 0;
  const subAvail = availableSubSellerStock();
  const subReserved = reservedSubSellerStock();
  const balances = getSubSellerBalances().filter((b) => b.stock > 0);
  const poolStock = Math.max(0, data.subSellerPoolStock || 0);
  let subValueText =
    subReserved > 0
      ? `**${subTotal.toLocaleString()} R$** *(${subAvail.toLocaleString()} R$ free • ${subReserved.toLocaleString()} R$ reserved)*`
      : `**${subTotal.toLocaleString()} R$**`;
  if (balances.length > 0) {
    const lines = balances.slice(0, 6).map((b) => `• <@${b.userId}>: **${b.stock.toLocaleString()} R$**`);
    if (balances.length > 6) lines.push(`• *+${balances.length - 6} more*`);
    if (poolStock > 0) lines.push(`• Pool: **${poolStock.toLocaleString()} R$**`);
    subValueText += `\n${lines.join('\n')}`;
  }

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('⚙️  Shop Live Configuration')
    .setDescription('Current live shop parameters in memory and `data.json`:')
    .addFields(
      {
        name: '💎  Robux Rate',
        value: `**${CURRENCY}${data.rate || 0}** per 100 Robux`,
        inline: true,
      },
      {
        name: '📦  Shop Robux Stock',
        value: `**${(data.stock || 0).toLocaleString()} R$** *(${availableStock().toLocaleString()} R$ free)*`,
        inline: true,
      },
      {
        name: '🤝  Sub-Seller Stock',
        value: subValueText,
        inline: true,
      },
      {
        name: '🔒  Reserved Stock',
        value: reservedValueText,
        inline: true,
      },
      {
        name: '⚡  Express Delivery Fee',
        value: `**${CURRENCY}${getExpressFee()}**`,
        inline: true,
      },
      {
        name: '⚠️  Low Stock Threshold',
        value: `**${getLowStockThreshold().toLocaleString()} R$**`,
        inline: true,
      },
      {
        name: '🏬  Shop Status',
        value: data.shopOpen ? '🟢 **Open**' : '🔴 **Closed**',
        inline: true,
      }
    )
    .setFooter({ text: 'Changes applied via /config take effect instantly without restarting.' })
    .setTimestamp();

  return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
}

async function runConfigSet(interaction) {
  const newStock = interaction.options.getInteger('stock');
  const newSubSellerStock = interaction.options.getInteger('subseller_stock');
  const targetSubSeller = interaction.options.getUser('subseller');
  const newRate = interaction.options.getNumber('rate');
  const newExpress = interaction.options.getNumber('express');
  const newLowStock = interaction.options.getNumber('lowstock');
  const newReserved = interaction.options.getInteger('reserved');
  const itemName = interaction.options.getString('item');
  const itemPrice = interaction.options.getNumber('item_price');
  const itemNote = interaction.options.getString('item_note');

  if (targetSubSeller !== null && newSubSellerStock === null) {
    return interaction.reply({
      content: '⚠️ Please provide `subseller_stock` along with `subseller` to set that sub-seller\'s stock.',
      flags: EPHEMERAL,
    });
  }

  if ((itemName !== null && itemPrice === null) || (itemName === null && itemPrice !== null)) {
    return interaction.reply({
      content: '⚠️ To add or price a Roblox Gift Card item in `/config set`, provide **both** `item` and `item_price` (or use `/giftcard add`).',
      flags: EPHEMERAL,
    });
  }

  if (
    newStock === null &&
    newSubSellerStock === null &&
    newRate === null &&
    newExpress === null &&
    newLowStock === null &&
    newReserved === null &&
    itemName === null
  ) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('gc_btn_add')
        .setLabel('Add Gift Card Item (Window)')
        .setStyle(ButtonStyle.Danger)
    );
    return interaction.reply({
      content:
        `Provide at least one option to update (e.g. \`/config set stock:5000 subseller_stock:2000 rate:35\`), or click **Add Gift Card Item (Window)** below.\n` +
        `Current: **${(data.stock || 0).toLocaleString()}** shop R$ • **${(data.subSellerStock || 0).toLocaleString()}** sub-seller R$ • **${CURRENCY}${data.rate}** per 100 R$.`,
      components: [row],
      flags: EPHEMERAL,
    });
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  const changes = [];

  if (newStock !== null) {
    const oldStock = data.stock || 0;
    data.stock = newStock;
    changes.push(`• **Shop Stock:** \`${oldStock.toLocaleString()} R$\` ➔ **\`${newStock.toLocaleString()} R$\`**`);
  }

  if (newSubSellerStock !== null) {
    const oldSub = data.subSellerStock || 0;
    if (targetSubSeller) {
      const res = setSubSellerBalance(targetSubSeller.id, targetSubSeller.username, newSubSellerStock);
      changes.push(
        `• **Sub-Seller (${targetSubSeller.username}):** **\`${newSubSellerStock.toLocaleString()} R$\`** *(Total sub-seller stock: \`${(res ? res.total : data.subSellerStock || 0).toLocaleString()} R$\`)*`
      );
    } else {
      const newTotal = setSubSellerPoolStock(newSubSellerStock);
      changes.push(
        `• **Sub-Seller Stock:** \`${oldSub.toLocaleString()} R$\` ➔ **\`${newTotal.toLocaleString()} R$\`**`
      );
    }
  }

  if (newRate !== null) {
    const oldRate = data.rate;
    data.rate = newRate;
    changes.push(`• **Robux Rate:** \`${CURRENCY}${oldRate}/100 R$\` ➔ **\`${CURRENCY}${newRate}/100 R$\`**`);
  }

  if (newExpress !== null) {
    const oldExpress = getExpressFee();
    data.expressFee = newExpress;
    changes.push(`• **Express Fee:** \`${CURRENCY}${oldExpress}\` ➔ **\`${CURRENCY}${newExpress}\`**`);
  }

  if (newLowStock !== null) {
    const oldLowStock = getLowStockThreshold();
    data.lowStockThreshold = newLowStock;
    changes.push(
      `• **Low-Stock Alert:** \`${oldLowStock.toLocaleString()} R$\` ➔ **\`${newLowStock.toLocaleString()} R$\`**`
    );
  }

  if (newReserved !== null) {
    const oldReserved = reservedStock();
    if (newReserved < 0) {
      data.reservedStockOverride = null;
      const autoReserved = queueReservedStock();
      changes.push(
        `• **Reserved Stock:** \`${oldReserved.toLocaleString()} R$\` ➔ **Auto (${autoReserved.toLocaleString()} R$ from queue)**`
      );
    } else {
      data.reservedStockOverride = newReserved;
      changes.push(
        `• **Reserved Stock:** \`${oldReserved.toLocaleString()} R$\` ➔ **\`${newReserved.toLocaleString()} R$\`** *(Manual override — use \`reserved:-1\` to revert to auto)*`
      );
    }
  }

  if (itemName !== null && itemPrice !== null) {
    const res = upsertGiftCard({
      name: itemName,
      price: itemPrice,
      description: itemNote !== null ? itemNote : undefined,
    });
    if (res) {
      try {
        require('./giftcard').refreshGiftCardPanel().catch(() => {});
      } catch {}
      changes.push(
        `• **Gift Card (${res.created ? 'Added' : 'Updated'}):** **${res.item.name}** — **${formatPeso(res.item.price)}**`
      );
    }
  }

  saveData();

  try {
    require('./statschannels').refreshStatChannels().catch(() => {});
  } catch {}

  if (newStock !== null) {
    checkStockAlerts(data.stock).catch(() => {});
  }
  if (newSubSellerStock !== null) {
    try {
      require('./subseller').refreshSubSellerRoster().catch(() => {});
    } catch {}
  }

  // Refresh public stock board whenever stock, sub-seller stock, rate, or reserved changes
  let boardNote = '';
  if (STOCK_CHANNEL_ID && (newStock !== null || newSubSellerStock !== null || newRate !== null || newReserved !== null)) {
    const posted = await postStockBoard();
    boardNote = posted
      ? '\n\n📢 The public stock board was updated.'
      : '\n\n⚠️ Could not update the stock board. Check `STOCK_CHANNEL_ID` and bot permissions.';
  }

  const embed = new EmbedBuilder()
    .setColor(0x00ff88)
    .setTitle('✅  Configuration Updated Successfully')
    .setDescription(
      `The following settings have been updated live in memory and saved to disk:\n\n` +
        changes.join('\n') +
        `\n\n*All active forms, ticket calculations, and alerts will use these new values immediately.*${boardNote}`
    )
    .setTimestamp();

  return interaction.editReply({ embeds: [embed] });
}

async function handle(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'config') {
    if (!isStaff(interaction.member)) {
      await interaction.reply({
        content: 'Only staff can view or edit shop configuration.',
        flags: EPHEMERAL,
      });
      return true;
    }

    const sub = interaction.options.getSubcommand();
    if (sub === 'view') {
      await runConfigView(interaction);
      return true;
    }
    if (sub === 'set') {
      await runConfigSet(interaction);
      return true;
    }
  }
  return false;
}

module.exports = { commands, handle };
