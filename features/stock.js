// /stock -> private reply, everyone can use it
// /publicstock -> good-looking public stock board, staff only
// (all wording of the public board is in messages.js; stock/rate configuration moved to /config)
const fs = require('fs');
const path = require('path');
const {
  AttachmentBuilder,
  EmbedBuilder,
  SlashCommandBuilder,
} = require('discord.js');
const {
  CURRENCY,
  COLOR,
  ROOT,
  SHOP_IMAGES,
  SHOP_PING_ROLE_ID,
  STOCK_CHANNEL_ID,
  AUDIT_CHANNEL_ID,
} = require('../config');
const client = require('../core/client');
const M = require('../messages');
const { data, saveData, formatPrice, getLowStockThreshold, getSubSellerListings } = require('../core/data');
const { EPHEMERAL, isStaff, fill } = require('../core/helpers');
const {
  availableStock,
  reservedStock,
  availableSubSellerStock,
  reservedSubSellerStock,
  totalAvailableRobux,
} = require('../core/queue');

const commands = [
  new SlashCommandBuilder()
    .setName(M.commandNames.stock)
    .setDescription('Check the current Robux stock and price (only you can see it)'),
  new SlashCommandBuilder()
    .setName(M.commandNames.publicstock)
    .setDescription('Staff only: post the Robux stock board publicly in this channel'),
  new SlashCommandBuilder()
    .setName('shopstock')
    .setDescription('Staff only: turn shop stock ON or OFF (even when stock > 0)')
    .addSubcommand((sub) =>
      sub.setName('on').setDescription('Turn shop stock ON so customers can buy from shop stock')
    )
    .addSubcommand((sub) =>
      sub.setName('off').setDescription('Turn shop stock OFF (shows unavailable even if stock > 0)')
    )
    .addSubcommand((sub) =>
      sub.setName('status').setDescription('Check whether shop stock is currently ON or OFF')
    ),
];

function formatSubSellerBoardLines(listings) {
  const active = (listings || []).filter((s) => s.available > 0);
  if (active.length === 0) return [];
  return active.slice(0, 12).map((s) => {
    const rateLabel = s.customerRate != null ? `**${CURRENCY}${s.customerRate} / 100 R$**` : '*Rate unset*';
    return `• <@${s.userId}> — **${s.available.toLocaleString()} R$** • ${rateLabel}`;
  });
}

// Simple stock embed for the private /stock
function buildStockEmbed() {
  const totalOrders = data.totalOrders || 0;
  const totalVouches = data.totalVouches || 0;
  const totalRobux = data.totalRobuxDelivered || 0;
  const avail = availableStock();
  const reserved = reservedStock();
  const subTotal = data.subSellerStock || 0;
  const subAvail = availableSubSellerStock();
  const subReserved = reservedSubSellerStock();

  const shopEnabled = data.shopStockEnabled !== false;
  let stockText;
  if (!shopEnabled) {
    stockText = '🔴 Unavailable (Off)';
  } else if (reserved > 0 && avail === 0 && data.stock > 0) {
    stockText = `0 available\n*(${reserved.toLocaleString()} R$ reserved for customers in line)*`;
  } else if (reserved > 0) {
    stockText = `${avail.toLocaleString()} Robux available\n*(${reserved.toLocaleString()} R$ reserved in line • ${data.stock.toLocaleString()} total)*`;
  } else {
    stockText = `${data.stock.toLocaleString()} Robux`;
  }

  const embed = new EmbedBuilder()
    .setTitle('Robux Stock')
    .setColor(COLOR)
    .addFields(
      {
        name: 'Shop',
        value: data.shopOpen ? 'Open' : 'Closed',
        inline: true,
      },
      {
        name: 'In stock',
        value: stockText,
        inline: true,
      },
      {
        name: 'Rate',
        value: `${CURRENCY}${data.rate} per 100 Robux`,
        inline: true,
      }
    );

  if (subTotal > 0 || subReserved > 0) {
    const listings = getSubSellerListings();
    const sellerLines = formatSubSellerBoardLines(listings);
    const subText =
      sellerLines.length > 0
        ? `${sellerLines.join('\n')}\n*Total free: ${subAvail.toLocaleString()} R$*`
        : subReserved > 0 && subAvail === 0 && subTotal > 0
        ? `0 available\n*(${subReserved.toLocaleString()} R$ reserved)*`
        : subReserved > 0
        ? `${subAvail.toLocaleString()} Robux available\n*(${subReserved.toLocaleString()} R$ reserved • ${subTotal.toLocaleString()} total)*`
        : `${subTotal.toLocaleString()} Robux`;
    embed.addFields({
      name: '🤝  Sub-Seller Stock & Rates',
      value: subText.slice(0, 1024),
      inline: false,
    });
  }

  embed.addFields(
    {
      name: 'Orders in queue',
      value: `${data.queue.length}`,
      inline: true,
    },
    {
      name: '⭐ Shop Record',
      value: `${totalOrders.toLocaleString()} Orders  •  ${totalVouches.toLocaleString()} Vouches  •  ${totalRobux.toLocaleString()} R$ delivered`,
      inline: false,
    }
  );

  return embed;
}

// Good-looking stock board for /publicstock
// ping = false for the automatic reminders, so the shop role is not pinged every hour
function buildPublicStock(ping = true) {
  const T = M.publicStock;
  const open = data.shopOpen;
  const avail = availableStock();
  const reserved = reservedStock();
  const subTotal = data.subSellerStock || 0;
  const subAvail = availableSubSellerStock();
  const subReserved = reservedSubSellerStock();
  const totalAvail = totalAvailableRobux();
  const shopEnabled = data.shopStockEnabled !== false;
  const subListings = getSubSellerListings();
  const hasRatedSubSellers = subListings.some((s) => s.available > 0 && s.customerRate != null);
  const effectiveShopStock = shopEnabled ? data.stock : 0;
  const outOfStock = (effectiveShopStock <= 0 && subTotal <= 0) || (data.rate <= 0 && !hasRatedSubSellers);

  let description;
  if (!open) description = T.descClosed;
  else if (outOfStock) description = T.descOutOfStock;
  else if (!shopEnabled && subAvail > 0) {
    description = `⚠️ **Shop Stock is currently unavailable** — order from our available **Sub-Sellers** below!`;
  } else if (totalAvail === 0 && (reserved > 0 || subReserved > 0)) {
    description = `${T.descOpen}\n\n⏳ **All ${(effectiveShopStock + subTotal).toLocaleString()} Robux in stock is currently reserved for customers in line.**`;
  } else {
    description = T.descOpen;
  }

  let stockBoardText;
  if (!shopEnabled) {
    stockBoardText = 'Unavailable (Off)';
  } else if (reserved > 0 && avail === 0 && data.stock > 0) {
    stockBoardText = `0 available\n(${reserved.toLocaleString()} reserved in line)`;
  } else if (reserved > 0) {
    stockBoardText = `${avail.toLocaleString()} Robux\n(${reserved.toLocaleString()} reserved in line)`;
  } else {
    stockBoardText = `${data.stock.toLocaleString()} Robux`;
  }

  const queueCount = data.queue.length;
  const queueText = queueCount === 0 ? T.queueEmpty : fill(T.queueCount, { count: queueCount });

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: T.author })
    .setTitle(open ? T.titleOpen : T.titleClosed)
    .setDescription(description)
    .addFields(
      {
        name: T.inStockLabel,
        value: `\`\`\`${stockBoardText}\`\`\``,
        inline: true,
      },
      {
        name: T.rateLabel,
        value: `\`\`\`${CURRENCY}${data.rate} / 100 Robux\`\`\``,
        inline: true,
      },
      {
        name: T.queueLabel,
        value: `\`\`\`${queueText}\`\`\``,
        inline: true,
      }
    )
    .setTimestamp();
  if (T.footer) embed.setFooter({ text: T.footer });

  if (subTotal > 0 || subReserved > 0) {
    const sellerLines = formatSubSellerBoardLines(subListings);
    const subBoardText =
      sellerLines.length > 0
        ? `${sellerLines.join('\n')}\n*Total sub-seller available: **${subAvail.toLocaleString()} R$***${
            subReserved > 0 ? ` *(${subReserved.toLocaleString()} R$ reserved)*` : ''
          }`
        : subReserved > 0 && subAvail === 0 && subTotal > 0
        ? `\`\`\`0 available (${subReserved.toLocaleString()} reserved)\`\`\``
        : subReserved > 0
        ? `\`\`\`${subAvail.toLocaleString()} Robux (${subReserved.toLocaleString()} reserved)\`\`\``
        : `\`\`\`${subTotal.toLocaleString()} Robux\`\`\``;
    embed.addFields({
      name: '🤝  Sub-Seller Stock & Rates',
      value: subBoardText.slice(0, 1024),
      inline: false,
    });
  }

  // Price list, only for amounts that are still free to order from shop stock (when shop stock is enabled & rate set)
  if (!outOfStock && shopEnabled && avail > 0 && data.rate > 0) {
    const lines = T.priceListAmounts
      .filter((a) => a <= avail)
      .map((a) => `${a.toLocaleString().padStart(6)} Robux  →  ${formatPrice(a)}`);
    if (lines.length > 0) {
      embed.addFields({
        name: T.priceListLabel,
        value: `\`\`\`${lines.join('\n')}\`\`\``,
      });
    }
  }

  const totalOrders = data.totalOrders || 0;
  const totalVouches = data.totalVouches || 0;
  const totalRobux = data.totalRobuxDelivered || 0;
  embed.addFields({
    name: '⭐ Shop Statistics & Trust',
    value: `\`\`\`${totalOrders.toLocaleString()} Orders Completed  •  ${totalVouches.toLocaleString()} Vouches  •  ${totalRobux.toLocaleString()} R$ Delivered\`\`\``,
  });

  // Shop open / closed picture as a small thumbnail (skipped if the file is missing)
  const files = [];
  const fileName = SHOP_IMAGES[open ? 'open' : 'closed'];
  const file = path.join(ROOT, fileName);
  if (fs.existsSync(file)) {
    embed.setThumbnail(`attachment://${fileName}`);
    files.push(new AttachmentBuilder(file, { name: fileName }));
  }

  const message = { embeds: [embed], files };

  // Ping the shop role (SHOP_PING_ROLE_ID in .env), same role as the /shop announcements
  if (ping && SHOP_PING_ROLE_ID) {
    message.content = `<@&${SHOP_PING_ROLE_ID}>`;
    message.allowedMentions = { roles: [SHOP_PING_ROLE_ID] };
  }

  return message;
}

// ---------- Stock channel: the bot posts the stock board by itself every 1 hour ----------
// It shows if there is stock or not (same board as /publicstock). Only the latest board stays.
// The automatic posting only runs while the shop is OPEN. When staff close the shop with /shop,
// it pauses. When the shop is opened again, it resumes (and posts right away if 1 hour has passed).
// The shop open / closed status itself is NOT touched: staff open and close the shop with /shop.
const STOCK_INTERVAL = 60 * 60 * 1000; // 1 hour
let posting = false;

// Returns true if the board was posted
async function postStockBoard() {
  if (!STOCK_CHANNEL_ID || posting) return false;
  posting = true;
  try {
    const channel = await client.channels.fetch(STOCK_CHANNEL_ID);

    // Delete the previous board so the channel does not fill up
    if (data.stockMessageId) {
      try {
        const old = await channel.messages.fetch(data.stockMessageId);
        await old.delete();
      } catch {
        // already deleted, ignore
      }
    }

    const sent = await channel.send(buildPublicStock(false));
    data.stockMessageId = sent.id;
    data.stockPostedAt = Date.now();
    saveData();
    try {
      require('./statschannels').refreshStatChannels().catch(() => {});
    } catch {}
    return true;
  } catch (err) {
    console.error('Could not post the stock board:', err);
    // try again in 10 minutes instead of every minute
    data.stockPostedAt = Date.now() - STOCK_INTERVAL + 10 * 60 * 1000;
    saveData();
    return false;
  } finally {
    posting = false;
  }
}

// Checks every minute. Because the time of the last post is saved, a restart does not
// reset the 1 hour (and a missed reminder is posted as soon as the bot is back).
// If the shop is closed, nothing is posted.
if (STOCK_CHANNEL_ID) {
  setInterval(() => {
    if (!client.isReady()) return;
    if (!data.shopOpen) return; // shop closed -> automatic stock posting is disabled
    if (Date.now() - (data.stockPostedAt || 0) >= STOCK_INTERVAL) postStockBoard();
  }, 60 * 1000);
} else {
  console.warn('STOCK_CHANNEL_ID is not set in your .env, so no stock reminders will be posted.');
}

// /stock -> private reply, everyone can use it
async function runStock(interaction) {
  return interaction.reply({ embeds: [buildStockEmbed()], flags: EPHEMERAL });
}

// /publicstock -> public reply, staff only
async function runPublicStock(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can use this command.',
      flags: EPHEMERAL,
    });
  }

  return interaction.reply(buildPublicStock());
}

async function handle(interaction) {
  if (!interaction.isChatInputCommand()) return false;

  if (interaction.commandName === M.commandNames.stock) {
    await runStock(interaction);
    return true;
  }
  if (interaction.commandName === M.commandNames.publicstock) {
    await runPublicStock(interaction);
    return true;
  }
  if (interaction.commandName === 'shopstock') {
    if (!isStaff(interaction.member)) {
      await interaction.reply({ content: 'Only staff can toggle shop stock.', flags: EPHEMERAL });
      return true;
    }
    const sub = interaction.options.getSubcommand();
    if (sub === 'status') {
      const enabled = data.shopStockEnabled !== false;
      await interaction.reply({
        content:
          `📦 **Shop Stock Status:** ${enabled ? '🟢 **ON** (customers can buy from shop stock)' : '🔴 **OFF** (shows unavailable to customers)'}\n` +
          `• **Stored Shop Stock:** \`${(data.stock || 0).toLocaleString()} R$\` • **Sub-Seller Stock:** \`${availableSubSellerStock().toLocaleString()} R$\` free`,
        flags: EPHEMERAL,
      });
      return true;
    }
    data.shopStockEnabled = sub === 'on';
    saveData();
    postStockBoard().catch(() => {});
    try {
      require('./statschannels').refreshStatChannels().catch(() => {});
    } catch {}
    await interaction.reply({
      content:
        sub === 'on'
          ? `🟢 **Shop Stock is now ON** (\`${(data.stock || 0).toLocaleString()} R$\` stored). Public stock board updated!`
          : `🔴 **Shop Stock is now OFF** (customers will see Shop Stock as unavailable and can pick from Sub-Sellers instead). Stored stock (\`${(data.stock || 0).toLocaleString()} R$\`) is kept safe.`,
      flags: EPHEMERAL,
    });
    return true;
  }
  return false;
}

// Checks stock levels and alerts staff (warning only — does NOT auto-close the shop,
// because the shop also sells game credits that are unrelated to Robux stock).
async function checkStockAlerts(currentStock) {
  if (!AUDIT_CHANNEL_ID) return;
  try {
    const auditChan = await client.channels.fetch(AUDIT_CHANNEL_ID).catch(() => null);
    if (!auditChan) return;

    const lowThreshold = getLowStockThreshold();
    if (currentStock <= 0 && !data._zeroStockAlerted) {
      data._zeroStockAlerted = true;
      saveData();
      await auditChan.send({
        content: `🚨 **ROBUX OUT OF STOCK**: Shop Robux stock reached **0**! Game credits are unaffected. Use \`/config set stock:<amount>\` to restock.`,
      });
    } else if (currentStock > 0 && currentStock <= lowThreshold && !data._lowStockAlerted) {
      data._lowStockAlerted = true;
      data._zeroStockAlerted = false;
      saveData();
      await auditChan.send({
        content: `⚠️ **LOW STOCK ALERT**: Current Robux stock is **${currentStock.toLocaleString()} R$** (below threshold of ${lowThreshold.toLocaleString()} R$). Please restock soon!`,
      });
    } else if (currentStock > lowThreshold) {
      data._lowStockAlerted = false;
      data._zeroStockAlerted = false;
      saveData();
    }
  } catch (err) {
    console.error('Error checking stock alerts:', err);
  }
}

// postStockBoard is also used by shop.js to refresh the board when the shop opens or closes
module.exports = { commands, handle, postStockBoard, checkStockAlerts };