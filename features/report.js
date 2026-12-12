// /report -> Staff only: generate sales and revenue report for today or all-time
const { EmbedBuilder, SlashCommandBuilder } = require('discord.js');
const { COLOR, CURRENCY } = require('../config');
const { data, formatPeso } = require('../core/data');
const { EPHEMERAL, isStaff } = require('../core/helpers');

const commands = [
  new SlashCommandBuilder()
    .setName('report')
    .setDescription('Staff only: generate a sales and revenue report')
    .addStringOption((o) =>
      o
        .setName('timeframe')
        .setDescription('Report period')
        .setRequired(false)
        .addChoices(
          { name: 'Today (Last 24 Hours)', value: 'today' },
          { name: 'Last 7 Days', value: 'week' },
          { name: 'All Time', value: 'all' }
        )
    ),
];

async function handle(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'report') {
    return false;
  }

  if (!isStaff(interaction.member)) {
    await interaction.reply({
      content: 'Only staff can view sales reports.',
      flags: EPHEMERAL,
    });
    return true;
  }

  const timeframe = interaction.options.getString('timeframe') || 'today';
  const now = Date.now();
  let cutoff = 0;
  let titleTimeframe = 'All Time';

  if (timeframe === 'today') {
    cutoff = now - 24 * 60 * 60 * 1000;
    titleTimeframe = 'Last 24 Hours';
  } else if (timeframe === 'week') {
    cutoff = now - 7 * 24 * 60 * 60 * 1000;
    titleTimeframe = 'Last 7 Days';
  }

  const orders = (data.ordersLog || []).filter((o) => (o.completedAt || 0) >= cutoff);

  let totalRevenue = 0;
  let robuxRevenue = 0;
  let gameRevenue = 0;
  let giftcardRevenue = 0;
  let totalRobux = 0;
  let robuxOrders = 0;
  let gameOrders = 0;
  let giftcardOrders = 0;
  let totalTips = 0;
  let tipCount = 0;
  let totalExpressFees = 0;
  let expressCount = 0;
  let totalPromoDiscounts = 0;
  let promoCount = 0;
  let subSellerOrders = 0;
  let totalSubSellerPayout = 0;
  const packageCounts = {};
  const giftcardCounts = {};
  const payeeTotals = {};

  for (const o of orders) {
    const price = Number(o.price) || 0;
    const tip = Number(o.tipAmount) || 0;
    const express = Number(o.expressFee) || 0;
    const discount = Number(o.promoDiscount) || 0;

    totalRevenue += price;
    if (tip > 0) {
      totalTips += tip;
      tipCount++;
    }
    if (express > 0) {
      totalExpressFees += express;
      expressCount++;
    }
    if (discount > 0) {
      totalPromoDiscounts += discount;
      promoCount++;
    }
    if (o.isSubSeller) {
      subSellerOrders++;
      totalSubSellerPayout +=
        typeof o.subSellerPayout === 'number' ? o.subSellerPayout : price;
    }

    const payeeLabel = o.payeeName || o.payeeKey || 'Unassigned';
    if (!payeeTotals[payeeLabel]) {
      payeeTotals[payeeLabel] = { count: 0, revenue: 0 };
    }
    payeeTotals[payeeLabel].count += 1;
    payeeTotals[payeeLabel].revenue += price + tip;

    if (o.type === 'giftcard' || o.gameName === 'Roblox Gift Card') {
      giftcardOrders++;
      giftcardRevenue += price;
      const gcKey = o.label || 'Gift Card';
      giftcardCounts[gcKey] = (giftcardCounts[gcKey] || 0) + 1;
    } else if (o.type === 'game' || (o.gameName && o.gameName !== 'Roblox' && !(Number(o.amount) > 0))) {
      gameOrders++;
      gameRevenue += price;
      const pkgKey = `${o.gameName || 'Game'} - ${o.label || 'Pkg'}`;
      packageCounts[pkgKey] = (packageCounts[pkgKey] || 0) + 1;
    } else {
      robuxOrders++;
      robuxRevenue += price;
      totalRobux += Number(o.amount) || 0;
    }
  }

  // Top selling game packages & gift cards
  const topPackages = Object.entries(packageCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([pkg, count]) => `• **${pkg}**: \`${count}\` sold`);

  const topGiftCards = Object.entries(giftcardCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([item, count]) => `• **${item}**: \`${count}\` sold`);

  const payeeLines = Object.entries(payeeTotals)
    .sort((a, b) => b[1].revenue - a[1].revenue)
    .map(([name, stat]) => `• **${name}**: **${formatPeso(stat.revenue)}** (${stat.count} order${stat.count === 1 ? '' : 's'})`);

  // Customer ratings during period
  const periodRatings = (data.ratings || []).filter((r) => (r.timestamp || 0) >= cutoff);
  const totalRatingPoints = periodRatings.reduce((sum, r) => sum + (Number(r.rating) || 5), 0);
  const avgRating = periodRatings.length > 0 ? (totalRatingPoints / periodRatings.length).toFixed(1) : null;

  const grossCollected = totalRevenue + totalTips;

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`📊  Revéux Sales Report — ${titleTimeframe}`)
    .setDescription(
      `Summary of confirmed orders delivered during this period.` +
      (totalTips > 0 ? `\n**Gross Collected (incl. Tips):** **${formatPeso(grossCollected)}**` : '')
    )
    .addFields(
      {
        name: '💰 Order Revenue',
        value: `\`\`\`${formatPeso(totalRevenue)}\`\`\``,
        inline: true,
      },
      {
        name: '📦 Completed Orders',
        value: `\`\`\`${orders.length} orders\`\`\``,
        inline: true,
      },
      {
        name: '⭐ Customer Satisfaction',
        value: avgRating
          ? `\`\`\`${avgRating} / 5.0 ⭐ (${periodRatings.length} reviews)\`\`\``
          : '```No ratings yet```',
        inline: true,
      },
      {
        name: '💎 Robux Delivered',
        value: `\`\`\`${totalRobux.toLocaleString()} R$\`\`\``,
        inline: true,
      },
      {
        name: '📋 Order Breakdown',
        value:
          `• **Robux:** \`${robuxOrders}\` (${formatPeso(robuxRevenue)})\n` +
          `• **Game Credits:** \`${gameOrders}\` (${formatPeso(gameRevenue)})\n` +
          `• **Gift Cards:** \`${giftcardOrders}\` (${formatPeso(giftcardRevenue)})`,
        inline: true,
      },
      {
        name: '💳 Fees, Tips & Promos',
        value:
          `• **Express Fees:** ${formatPeso(totalExpressFees)} (\`${expressCount}\`)\n` +
          `• **Tips Collected:** ${formatPeso(totalTips)} (\`${tipCount}\`)\n` +
          `• **Promo Discounts:** -${formatPeso(totalPromoDiscounts)} (\`${promoCount}\`)` +
          (subSellerOrders > 0
            ? `\n• **Sub-Seller Orders:** \`${subSellerOrders}\` (Payout: ${formatPeso(totalSubSellerPayout)})`
            : ''),
        inline: true,
      },
      {
        name: '🏦 Per-Payee Totals',
        value: payeeLines.length > 0 ? payeeLines.join('\n').slice(0, 1024) : 'No completed orders in this timeframe',
        inline: true,
      },
      {
        name: '🏆 Top Game Packages',
        value: topPackages.length > 0 ? topPackages.join('\n').slice(0, 1024) : 'No game packages sold',
        inline: true,
      },
      {
        name: '🎁 Top Gift Cards',
        value: topGiftCards.length > 0 ? topGiftCards.join('\n').slice(0, 1024) : 'No gift cards sold',
        inline: true,
      }
    )
    .setFooter({ text: `Generated by @${interaction.user.username} • Reveux Financials` })
    .setTimestamp();

  await interaction.reply({ embeds: [embed] });
  return true;
}

module.exports = { commands, handle };
