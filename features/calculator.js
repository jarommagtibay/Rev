// /c -> Robux calculator for everyone. Only the person who used it can see the answer.
// Give robux = see the price. Give price = see how much Robux you get.
// Automatically uses live sub-seller rates (+₱2 markup) & auto-overflow splits when shop stock is OFF or 0.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  SlashCommandBuilder,
} = require('discord.js');
const { CURRENCY, COLOR } = require('../config');
const M = require('../messages');
const {
  data,
  robuxPrice,
  formatPrice,
  formatPeso,
  getSubSellerListings,
  buildSubSellerAllocationPlan,
  computeRobuxForBudgetViaSubSellers,
} = require('../core/data');
const { EPHEMERAL, fill, parseOrderAmount } = require('../core/helpers');
const {
  availableStock,
  availableSubSellerStock,
  totalAvailableRobux,
  reservedStock,
  reservedSubSellerStock,
} = require('../core/queue');
const { showForm } = require('./buy');

const commands = [
  new SlashCommandBuilder()
    .setName(M.commandNames.calc)
    .setDescription('Robux calculator: Robux to price, or price to Robux (only you can see it)')
    .addIntegerOption((o) =>
      o.setName('robux').setDescription('How much Robux? (shows the price)').setMinValue(1)
    )
    .addNumberOption((o) =>
      o
        .setName('price')
        .setDescription(`How much do you want to pay (${CURRENCY})? (shows the Robux)`)
        .setMinValue(1)
    ),
];

function formatSliceLines(slices, shopAmount = 0) {
  const lines = [];
  if (shopAmount > 0 && data.rate > 0) {
    lines.push(
      `• **Shop Stock:** **${shopAmount.toLocaleString()} R$** (${CURRENCY}${data.rate}/100 R$ = **${formatPrice(shopAmount)}**)`
    );
  }
  for (const s of slices || []) {
    const who = s.sellerId ? `<@${s.sellerId}>` : s.sellerName;
    lines.push(
      `• ${who}: **${s.amount.toLocaleString()} R$** (${CURRENCY}${s.customerRate}/100 R$ = **${formatPeso(s.customerPrice)}**)`
    );
  }
  return lines;
}

async function runCalc(interaction) {
  const T = M.calculator;

  const availShop = availableStock();
  const availSub = availableSubSellerStock();
  const shopEnabled = data.shopStockEnabled !== false;
  const shopActive = shopEnabled && availShop > 0 && data.rate > 0;
  const subListings = getSubSellerListings().filter((s) => s.available > 0 && s.customerRate != null);
  const lowestSubRate = subListings.length > 0 ? subListings[0].customerRate : null;

  if (data.rate <= 0 && lowestSubRate == null) {
    return interaction.reply({ content: fill(T.noRate), flags: EPHEMERAL });
  }

  const robux = interaction.options.getInteger('robux');
  const price = interaction.options.getNumber('price');

  // Exactly one of the two must be given
  if ((robux === null && price === null) || (robux !== null && price !== null)) {
    return interaction.reply({ content: fill(T.usage), flags: EPHEMERAL });
  }

  let amount = 0;
  let priceDisplay = '';
  let rateDisplay = '';
  let breakdownLines = [];
  let sourceNote = '';

  if (!shopActive) {
    // Shop stock is OFF or 0 -> quote directly from live sub-seller rates (+₱2 markup) with auto-overflow
    sourceNote = !shopEnabled
      ? '⚠️ *Shop Stock is currently OFF — priced using live Sub-Seller rates*'
      : '🤝 *Priced using live Sub-Seller rates*';

    if (robux !== null) {
      amount = robux;
      const plan = buildSubSellerAllocationPlan(amount, null);
      if (plan.enough) {
        priceDisplay = formatPeso(plan.totalCustomerPrice);
        if (plan.slices.length === 1) {
          rateDisplay = `${CURRENCY}${plan.slices[0].customerRate} / 100 Robux`;
        } else {
          rateDisplay = `Split (from ${CURRENCY}${plan.slices[0].customerRate}/100)`;
        }
        breakdownLines = formatSliceLines(plan.slices, 0);
      } else {
        const estRate = lowestSubRate != null ? lowestSubRate : data.rate;
        priceDisplay = formatPeso(Math.round((amount * estRate) / 100));
        rateDisplay = `${CURRENCY}${estRate} / 100 Robux`;
      }
    } else {
      const budgetPlan = computeRobuxForBudgetViaSubSellers(price);
      if (budgetPlan.totalRobux > 0) {
        amount = budgetPlan.totalRobux;
        priceDisplay = formatPeso(budgetPlan.totalCustomerPrice);
        if (budgetPlan.slices.length === 1) {
          rateDisplay = `${CURRENCY}${budgetPlan.slices[0].customerRate} / 100 Robux`;
        } else {
          rateDisplay = `Split (from ${CURRENCY}${budgetPlan.slices[0].customerRate}/100)`;
        }
        breakdownLines = formatSliceLines(budgetPlan.slices, 0);
      } else {
        const estRate = lowestSubRate != null ? lowestSubRate : data.rate;
        amount = Math.floor((price * 100) / estRate);
        if (amount < 1) {
          return interaction.reply({
            content: `That amount is too small for even 1 Robux at the current rate (${CURRENCY}${estRate}/100 R$).`,
            flags: EPHEMERAL,
          });
        }
        priceDisplay = formatPeso(price);
        rateDisplay = `${CURRENCY}${estRate} / 100 Robux`;
      }
    }
  } else {
    // Shop stock is ON and available -> use shop stock first, overflow to sub-sellers if order exceeds availShop
    const parsed = parseOrderAmount(
      robux !== null ? String(robux) : '',
      price !== null ? String(price) : ''
    );
    if (parsed.error) {
      return interaction.reply({ content: parsed.error, flags: EPHEMERAL });
    }
    amount = parsed.amount;

    if (amount <= availShop) {
      priceDisplay = formatPrice(amount);
      rateDisplay = `${CURRENCY}${data.rate} / 100 Robux`;
    } else {
      const overflowAmt = amount - availShop;
      const subPlan = buildSubSellerAllocationPlan(overflowAmt, null);
      if (subPlan.enough) {
        const combined = robuxPrice(availShop) + subPlan.totalCustomerPrice;
        priceDisplay = formatPeso(combined);
        rateDisplay = `Shop + Sub-Seller Split`;
        breakdownLines = formatSliceLines(subPlan.slices, availShop);
      } else {
        priceDisplay = formatPrice(amount);
        rateDisplay = `${CURRENCY}${data.rate} / 100 Robux`;
      }
    }
  }

  const avail = totalAvailableRobux();
  const reserved = (shopEnabled ? reservedStock() : 0) + reservedSubSellerStock();
  const totalConfiguredStock = (shopEnabled ? data.stock || 0 : 0) + (data.subSellerStock || 0);

  let availability;
  if (amount <= avail) {
    availability = fill(T.inStock);
  } else if (avail === 0 && totalConfiguredStock > 0 && reserved > 0) {
    availability = `⏳ All ${totalConfiguredStock.toLocaleString()} Robux in stock is currently reserved for customers in line`;
  } else if (reserved > 0) {
    availability = `⚠️ Over available stock (${avail.toLocaleString()} Robux free • ${reserved.toLocaleString()} R$ reserved in line)`;
  } else {
    availability = fill(T.overStock, { stock: avail.toLocaleString() });
  }

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(fill(T.title))
    .addFields(
      { name: T.robuxLabel, value: `\`\`\`${amount.toLocaleString()} Robux\`\`\``, inline: true },
      { name: T.priceLabel, value: `\`\`\`${priceDisplay}\`\`\``, inline: true },
      { name: T.rateLabel, value: `\`\`\`${rateDisplay}\`\`\``, inline: true },
      { name: T.availabilityLabel, value: availability }
    )
    .setTimestamp();

  if (sourceNote) embed.setDescription(sourceNote);
  if (breakdownLines.length > 0) {
    embed.addFields({
      name: '🤝  Sub-Seller Breakdown',
      value: breakdownLines.join('\n').slice(0, 1024),
      inline: false,
    });
  }
  if (T.footer) embed.setFooter({ text: T.footer });

  const components = [];
  if (data.shopOpen && amount <= avail && amount >= 1) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`calc_order:${amount}`)
          .setLabel('Open Ticket for This')
          .setStyle(ButtonStyle.Success)
      )
    );
  }

  return interaction.reply({ embeds: [embed], components, flags: EPHEMERAL });
}

async function handle(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === M.commandNames.calc) {
    await runCalc(interaction);
    return true;
  }
  if (interaction.isButton() && interaction.customId.startsWith('calc_order:')) {
    const amount = Number(interaction.customId.split(':')[1]);
    if (!Number.isFinite(amount) || amount < 1) {
      await interaction.reply({ content: 'Invalid Robux amount.', flags: EPHEMERAL });
      return true;
    }
    const useSubSeller = data.shopStockEnabled === false || availableStock() <= 0;
    await showForm(interaction, amount, useSubSeller ? 'auto' : null);
    return true;
  }
  return false;
}

module.exports = { commands, handle };
