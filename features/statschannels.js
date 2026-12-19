// /statschannels -> Staff-managed auto-updating locked voice channel counters in the server sidebar.
// Displays live shop open/closed status, shop stock & rate, sub-seller total stock,
// ALL active rates (shop + every online sub-seller +₱2 rate), completed orders,
// and optional per-sub-seller live stock & rate channels.
//
// Respects Discord's channel rename rate limit (2 renames per 10 minutes per channel)
// using a per-channel cooldown tracker + automatic deferred catch-up timer.
const {
  ChannelType,
  EmbedBuilder,
  Events,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const { COLOR, GUILD_ID } = require('../config');
const client = require('../core/client');
const { data, saveData, formatPeso, getSubSellerListings } = require('../core/data');
const { availableStock, availableSubSellerStock } = require('../core/queue');
const { refreshBotPresence } = require('../core/presence');
const { EPHEMERAL, isStaff } = require('../core/helpers');

const MIN_RENAME_INTERVAL_MS = 5.5 * 60 * 1000; // 5.5 min (safe under Discord's 2/10min limit)
const PERIODIC_SYNC_INTERVAL_MS = 6 * 60 * 1000; // 6 min safety-net sync
const MAX_SELLER_CHANNELS = 6;
const DEFAULT_CATEGORY_NAME = '📊 REVÉUX LIVE STATS';

const lastRenamedAt = new Map(); // channelId -> timestamp ms
let deferredTimer = null;
let syncing = false;
let rerunRequested = false;

const commands = [
  new SlashCommandBuilder()
    .setName('statschannels')
    .setDescription('Staff only: manage live auto-updating sidebar stat voice channels')
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Create locked sidebar voice channels showing live shop & sub-seller stocks/rates')
        .addChannelOption((o) =>
          o
            .setName('category')
            .setDescription('Existing category to place the stat channels in (leave blank to auto-create)')
            .addChannelTypes(ChannelType.GuildCategory)
            .setRequired(false)
        )
        .addBooleanOption((o) =>
          o
            .setName('show_sellers')
            .setDescription('Also create live per-sub-seller stock & rate channels (default: true)')
            .setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('refresh')
        .setDescription('Force an immediate refresh of all sidebar stat channels')
    )
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('View currently configured sidebar stat channels and last sync time')
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Delete all managed sidebar stat channels and disable auto-updating')
    ),
];

function clampChannelName(name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= 100) return clean;
  return `${clean.slice(0, 97)}...`;
}

function formatCompactRate(rate) {
  const num = Number(rate);
  if (!Number.isFinite(num) || num <= 0) return '0';
  return formatPeso(num);
}

function buildAllRatesChannelName(listings) {
  const shopOn = data.shopStockEnabled !== false && Number(data.rate) > 0;
  const shopRatePart = shopOn ? `Shop ₱${formatCompactRate(data.rate)}` : null;

  const uniqueSubRates = [
    ...new Set(
      listings
        .map((l) => Number(l.customerRate))
        .filter((r) => Number.isFinite(r) && r > 0)
    ),
  ].sort((a, b) => a - b);

  if (!shopRatePart && uniqueSubRates.length === 0) {
    return '💰 Rates: None active';
  }

  if (shopRatePart && uniqueSubRates.length === 0) {
    return clampChannelName(`💰 Rate: ${shopRatePart}/100`);
  }

  const prefix = shopRatePart ? `💰 Rates: ${shopRatePart} | Sub ` : '💰 Rates: ';
  const parts = [];
  for (let i = 0; i < uniqueSubRates.length; i += 1) {
    const token = `₱${formatCompactRate(uniqueSubRates[i])}`;
    const remaining = uniqueSubRates.length - i - 1;
    const candidate = prefix + [...parts, token].join(', ') + (remaining > 0 ? ` +${remaining}` : '');
    if (candidate.length > 100) {
      const left = uniqueSubRates.length - i;
      return clampChannelName(`${prefix}${parts.join(', ')} +${left}`);
    }
    parts.push(token);
  }
  return clampChannelName(prefix + parts.join(', '));
}

function buildCoreChannelNames(listings) {
  const statusName = data.shopOpen ? '🟢 Shop: OPEN' : '🔴 Shop: CLOSED';

  const shopStockAvail = availableStock();
  let shopStockName;
  if (data.shopStockEnabled === false) {
    shopStockName = '🔴 Shop Stock: OFF';
  } else if (Number(data.rate) > 0) {
    shopStockName = `💎 Shop: ${shopStockAvail.toLocaleString()} R$ (₱${formatCompactRate(data.rate)})`;
  } else {
    shopStockName = `💎 Shop: ${shopStockAvail.toLocaleString()} R$`;
  }

  const subStockAvail = availableSubSellerStock();
  const subStockName = `🤝 Sub-Sellers: ${subStockAvail.toLocaleString()} R$`;

  const allRatesName = buildAllRatesChannelName(listings);
  const ordersName = `⭐ Orders: ${(Number(data.totalOrders) || 0).toLocaleString()}`;

  return {
    status: clampChannelName(statusName),
    shopStock: clampChannelName(shopStockName),
    subStock: clampChannelName(subStockName),
    allRates: clampChannelName(allRatesName),
    orders: clampChannelName(ordersName),
  };
}

async function resolveSellerShortName(guild, listing) {
  let rawName = '';
  try {
    const member =
      guild.members.cache.get(listing.userId) ||
      (await guild.members.fetch(listing.userId).catch(() => null));
    if (member) {
      rawName = member.displayName || member.user.username || '';
    }
  } catch {
    // ignore
  }
  if (!rawName && listing.tag) {
    rawName = String(listing.tag).replace(/#0$/, '');
  }
  const clean = String(rawName || 'Seller').replace(/\s+/g, ' ').trim();
  return clean.length > 14 ? `${clean.slice(0, 13)}…` : clean;
}

async function buildSellerChannelName(guild, listing) {
  const dot = listing.status === 'busy' ? '🟡' : '🟢';
  const name = await resolveSellerShortName(guild, listing);
  const rateStr = listing.customerRate ? ` (₱${formatCompactRate(listing.customerRate)})` : '';
  return clampChannelName(`${dot} ${name}: ${listing.available.toLocaleString()} R$${rateStr}`);
}

function buildLockedVoiceOverwrites(guild) {
  const overwrites = [
    {
      id: guild.roles.everyone.id,
      allow: [PermissionFlagsBits.ViewChannel],
      deny: [PermissionFlagsBits.Connect],
    },
  ];
  if (client.user) {
    overwrites.push({
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.Connect,
        PermissionFlagsBits.ManageChannels,
      ],
    });
  }
  return overwrites;
}

function scheduleDeferredSync(delayMs) {
  const safeDelay = Math.max(5000, Math.min(delayMs, MIN_RENAME_INTERVAL_MS + 5000));
  if (deferredTimer) return;
  deferredTimer = setTimeout(() => {
    deferredTimer = null;
    refreshStatChannels({ force: false }).catch((err) => {
      console.error('Deferred stat channels sync failed:', err);
    });
  }, safeDelay);
}

async function safeRenameChannel(channel, desiredName, { force = false } = {}) {
  if (!channel || channel.name === desiredName) {
    return { status: 'unchanged' };
  }
  const now = Date.now();
  const last = lastRenamedAt.get(channel.id) || 0;
  const elapsed = now - last;

  if (!force && elapsed < MIN_RENAME_INTERVAL_MS) {
    return { status: 'deferred', waitMs: MIN_RENAME_INTERVAL_MS - elapsed + 1000 };
  }

  try {
    await channel.setName(desiredName, 'Revéux live stat counter update');
    lastRenamedAt.set(channel.id, Date.now());
    return { status: 'updated' };
  } catch (err) {
    console.error(`Could not rename stat channel ${channel.id}:`, err.message || err);
    return { status: 'error' };
  }
}

async function refreshStatChannels({ force = false } = {}) {
  // Always keep the bot's live member-list status in sync (even if sidebar voice channels aren't set up)
  try {
    refreshBotPresence();
  } catch {}

  const cfg = data.statsChannels;
  if (!cfg || !client.isReady()) {
    return { skipped: true, updated: 0, deferred: 0, created: 0, deleted: 0 };
  }

  if (syncing) {
    rerunRequested = true;
    return { skipped: true, updated: 0, deferred: 0, created: 0, deleted: 0 };
  }

  syncing = true;
  // Prune expired rename cooldown timestamps
  const pruneNow = Date.now();
  for (const [id, ts] of lastRenamedAt.entries()) {
    if (pruneNow - ts >= MIN_RENAME_INTERVAL_MS * 2) lastRenamedAt.delete(id);
  }
  let updated = 0;
  let deferred = 0;
  let created = 0;
  let deleted = 0;
  let minWaitMs = Infinity;
  let configChanged = false;

  try {
    const guildId = cfg.guildId || GUILD_ID;
    const guild = client.guilds.cache.get(guildId) || (await client.guilds.fetch(guildId).catch(() => null));
    if (!guild) {
      return { skipped: true, updated: 0, deferred: 0, created: 0, deleted: 0 };
    }

    const listings = getSubSellerListings(null);
    const coreNames = buildCoreChannelNames(listings);
    const coreKeys = ['status', 'shopStock', 'subStock', 'allRates', 'orders'];

    for (const key of coreKeys) {
      const channelId = cfg.channels && cfg.channels[key];
      if (!channelId) continue;
      const ch =
        guild.channels.cache.get(channelId) ||
        (await guild.channels.fetch(channelId).catch(() => null));
      if (!ch) continue;

      const res = await safeRenameChannel(ch, coreNames[key], { force });
      if (res.status === 'updated') updated += 1;
      else if (res.status === 'deferred') {
        deferred += 1;
        if (res.waitMs < minWaitMs) minWaitMs = res.waitMs;
      }
    }

    // Dynamic per-sub-seller live stock & rate channels
    if (cfg.showSellers) {
      if (!Array.isArray(cfg.sellerChannelIds)) {
        cfg.sellerChannelIds = [];
        configChanged = true;
      }

      // Prune any seller channels that were manually deleted
      const existingSellerChannels = [];
      for (const chId of cfg.sellerChannelIds) {
        const ch =
          guild.channels.cache.get(chId) ||
          (await guild.channels.fetch(chId).catch(() => null));
        if (ch) {
          existingSellerChannels.push(ch);
        } else {
          configChanged = true;
        }
      }

      const activeListings = listings.slice(0, MAX_SELLER_CHANNELS);
      const desiredSellerNames = [];
      for (const listing of activeListings) {
        desiredSellerNames.push(await buildSellerChannelName(guild, listing));
      }

      // Update existing slots
      const keepCount = Math.min(existingSellerChannels.length, desiredSellerNames.length);
      for (let i = 0; i < keepCount; i += 1) {
        const res = await safeRenameChannel(existingSellerChannels[i], desiredSellerNames[i], { force });
        if (res.status === 'updated') updated += 1;
        else if (res.status === 'deferred') {
          deferred += 1;
          if (res.waitMs < minWaitMs) minWaitMs = res.waitMs;
        }
      }

      // Create extra slots if more sellers came online
      if (desiredSellerNames.length > existingSellerChannels.length) {
        const parentCategory = cfg.categoryId
          ? guild.channels.cache.get(cfg.categoryId) ||
            (await guild.channels.fetch(cfg.categoryId).catch(() => null))
          : null;
        const overwrites = buildLockedVoiceOverwrites(guild);

        for (let i = existingSellerChannels.length; i < desiredSellerNames.length; i += 1) {
          try {
            const ch = await guild.channels.create({
              name: desiredSellerNames[i],
              type: ChannelType.GuildVoice,
              parent: parentCategory ? parentCategory.id : undefined,
              permissionOverwrites: overwrites,
              reason: 'Revéux live sub-seller stat channel',
            });
            existingSellerChannels.push(ch);
            lastRenamedAt.set(ch.id, Date.now());
            created += 1;
            configChanged = true;
          } catch (err) {
            console.error('Could not create seller stat channel:', err.message || err);
            break;
          }
        }
      }

      // Delete surplus slots if fewer sellers are online
      if (existingSellerChannels.length > desiredSellerNames.length) {
        const toRemove = existingSellerChannels.splice(desiredSellerNames.length);
        for (const ch of toRemove) {
          try {
            await ch.delete('Revéux sub-seller went offline or out of stock');
            lastRenamedAt.delete(ch.id);
            deleted += 1;
            configChanged = true;
          } catch (err) {
            console.error(`Could not delete surplus seller stat channel ${ch.id}:`, err.message || err);
          }
        }
      }

      const nextIds = existingSellerChannels.map((c) => c.id);
      if (
        nextIds.length !== cfg.sellerChannelIds.length ||
        nextIds.some((id, idx) => id !== cfg.sellerChannelIds[idx])
      ) {
        cfg.sellerChannelIds = nextIds;
        configChanged = true;
      }
    }

    if (updated > 0 || created > 0 || deleted > 0 || configChanged) {
      cfg.lastSyncedAt = Date.now();
      saveData();
    }

    if (deferred > 0 && Number.isFinite(minWaitMs)) {
      scheduleDeferredSync(minWaitMs);
    }

    return { skipped: false, updated, deferred, created, deleted };
  } finally {
    syncing = false;
    if (rerunRequested) {
      rerunRequested = false;
      scheduleDeferredSync(10000);
    }
  }
}

async function handleSetup(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });

  const guild = interaction.guild;
  if (!guild) {
    return interaction.editReply({ content: 'This command can only be used inside a server.' });
  }

  // Check if stat channels are already configured and still exist
  if (data.statsChannels && data.statsChannels.channels) {
    const existingIds = Object.values(data.statsChannels.channels).filter(Boolean);
    let aliveCount = 0;
    for (const id of existingIds) {
      const ch = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
      if (ch) aliveCount += 1;
    }
    if (aliveCount > 0) {
      return interaction.editReply({
        content:
          `⚠️ Live stat channels are already set up (${aliveCount} active).\n` +
          'Use `/statschannels refresh` to update them now, or `/statschannels remove` first if you want to recreate them.',
      });
    }
  }

  const chosenCategory = interaction.options.getChannel('category');
  const showSellersOpt = interaction.options.getBoolean('show_sellers');
  const showSellers = showSellersOpt === null ? true : showSellersOpt;
  const overwrites = buildLockedVoiceOverwrites(guild);

  let category = chosenCategory;
  let createdCategory = false;

  if (!category) {
    try {
      category = await guild.channels.create({
        name: DEFAULT_CATEGORY_NAME,
        type: ChannelType.GuildCategory,
        position: 0,
        permissionOverwrites: overwrites,
        reason: 'Revéux live sidebar stat channels',
      });
      createdCategory = true;
    } catch (err) {
      console.error('Could not create stats category:', err);
      return interaction.editReply({
        content: '❌ I could not create the stats category. Make sure I have the **Manage Channels** permission.',
      });
    }
  }

  const listings = getSubSellerListings(null);
  const coreNames = buildCoreChannelNames(listings);
  const createdChannels = {};
  const coreOrder = ['status', 'shopStock', 'subStock', 'allRates', 'orders'];

  try {
    for (const key of coreOrder) {
      const ch = await guild.channels.create({
        name: coreNames[key],
        type: ChannelType.GuildVoice,
        parent: category.id,
        permissionOverwrites: overwrites,
        reason: 'Revéux live sidebar stat channel',
      });
      createdChannels[key] = ch.id;
      lastRenamedAt.set(ch.id, Date.now());
    }

    const sellerChannelIds = [];
    if (showSellers) {
      const activeListings = listings.slice(0, MAX_SELLER_CHANNELS);
      for (const listing of activeListings) {
        const chName = await buildSellerChannelName(guild, listing);
        const ch = await guild.channels.create({
          name: chName,
          type: ChannelType.GuildVoice,
          parent: category.id,
          permissionOverwrites: overwrites,
          reason: 'Revéux live sub-seller stat channel',
        });
        sellerChannelIds.push(ch.id);
        lastRenamedAt.set(ch.id, Date.now());
      }
    }

    data.statsChannels = {
      guildId: guild.id,
      categoryId: category.id,
      createdCategory,
      showSellers,
      channels: createdChannels,
      sellerChannelIds,
      lastSyncedAt: Date.now(),
    };
    saveData();

    const summaryLines = [
      `• **Shop Status:** <#${createdChannels.status}>`,
      `• **Shop Stock & Rate:** <#${createdChannels.shopStock}>`,
      `• **Sub-Sellers Stock:** <#${createdChannels.subStock}>`,
      `• **All Active Rates:** <#${createdChannels.allRates}>`,
      `• **Completed Orders:** <#${createdChannels.orders}>`,
    ];

    if (showSellers) {
      if (sellerChannelIds.length > 0) {
        summaryLines.push(
          `• **Per-Seller Live Channels (${sellerChannelIds.length}):** ${sellerChannelIds.map((id) => `<#${id}>`).join(', ')}`
        );
      } else {
        summaryLines.push('• **Per-Seller Live Channels:** Enabled (channels will auto-appear when sub-sellers have online stock)');
      }
    }

    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle('📊 Live Sidebar Stat Channels Ready!')
      .setDescription(
        summaryLines.join('\n') +
        '\n\nAll channels are locked so members can view them without joining.\n' +
        'They auto-update whenever shop status, stocks, rates, sub-sellers, or orders change (rate-limit protected to respect Discord’s 2 renames / 10 min limit).'
      )
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] });
  } catch (err) {
    console.error('Error setting up stat channels:', err);
    return interaction.editReply({
      content: '❌ Something went wrong while creating the stat channels. Make sure I have **Manage Channels** and **Connect** permissions.',
    });
  }
}

async function handleRefresh(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  if (!data.statsChannels) {
    return interaction.editReply({
      content: 'Live stat channels are not set up yet. Run `/statschannels setup` first.',
    });
  }
  const res = await refreshStatChannels({ force: true });
  return interaction.editReply({
    content:
      `✅ Stat channels refreshed.\n` +
      `• Updated: **${res.updated}**\n` +
      `• Seller channels created: **${res.created}** | removed: **${res.deleted}**` +
      (res.deferred > 0 ? `\n• Deferred (rate-limit cooldown): **${res.deferred}**` : ''),
  });
}

async function handleStatus(interaction) {
  const cfg = data.statsChannels;
  if (!cfg) {
    return interaction.reply({
      content: 'Live stat channels are not configured. Run `/statschannels setup` to create them.',
      flags: EPHEMERAL,
    });
  }

  const ch = cfg.channels || {};
  const sellerIds = Array.isArray(cfg.sellerChannelIds) ? cfg.sellerChannelIds : [];
  const lastSync = cfg.lastSyncedAt ? `<t:${Math.floor(cfg.lastSyncedAt / 1000)}:R>` : 'Never';

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('📊 Live Sidebar Stat Channels — Status')
    .setDescription(
      `• **Category:** ${cfg.categoryId ? `<#${cfg.categoryId}>` : 'None'}\n` +
      `• **Shop Status:** ${ch.status ? `<#${ch.status}>` : '—'}\n` +
      `• **Shop Stock & Rate:** ${ch.shopStock ? `<#${ch.shopStock}>` : '—'}\n` +
      `• **Sub-Sellers Stock:** ${ch.subStock ? `<#${ch.subStock}>` : '—'}\n` +
      `• **All Active Rates:** ${ch.allRates ? `<#${ch.allRates}>` : '—'}\n` +
      `• **Completed Orders:** ${ch.orders ? `<#${ch.orders}>` : '—'}\n` +
      `• **Per-Seller Channels:** ${cfg.showSellers ? `Enabled (${sellerIds.length} active)` : 'Disabled'}\n` +
      (sellerIds.length > 0 ? `  ${sellerIds.map((id) => `<#${id}>`).join(', ')}\n` : '') +
      `• **Last Synced:** ${lastSync}`
    )
    .setTimestamp();

  return interaction.reply({ embeds: [embed], flags: EPHEMERAL });
}

async function handleRemove(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const cfg = data.statsChannels;
  if (!cfg) {
    return interaction.editReply({ content: 'No live stat channels are currently configured.' });
  }

  const guild = interaction.guild;
  const idsToDelete = [
    ...Object.values(cfg.channels || {}).filter(Boolean),
    ...(Array.isArray(cfg.sellerChannelIds) ? cfg.sellerChannelIds : []),
  ];

  let deletedCount = 0;
  for (const id of idsToDelete) {
    try {
      const ch = guild.channels.cache.get(id) || (await guild.channels.fetch(id).catch(() => null));
      if (ch) {
        await ch.delete('Revéux live stat channels removed by staff');
        lastRenamedAt.delete(id);
        deletedCount += 1;
      }
    } catch (err) {
      console.error(`Could not delete stat channel ${id}:`, err.message || err);
    }
  }

  // Delete the auto-created category if it is now empty
  if (cfg.createdCategory && cfg.categoryId) {
    try {
      const cat = guild.channels.cache.get(cfg.categoryId) || (await guild.channels.fetch(cfg.categoryId).catch(() => null));
      if (cat && cat.type === ChannelType.GuildCategory && cat.children.cache.size === 0) {
        await cat.delete('Revéux live stat channels category removed by staff');
      }
    } catch {
      // ignore if not empty or already deleted
    }
  }

  data.statsChannels = null;
  saveData();

  return interaction.editReply({
    content: `🗑️ Removed **${deletedCount}** live stat channel(s) and disabled sidebar auto-updating.`,
  });
}

async function handle(interaction) {
  if (!interaction.isChatInputCommand()) return false;
  if (interaction.commandName !== 'statschannels') return false;

  if (!isStaff(interaction.member)) {
    await interaction.reply({ content: 'Only staff can manage live stat channels.', flags: EPHEMERAL });
    return true;
  }

  const sub = interaction.options.getSubcommand();
  if (sub === 'setup') {
    await handleSetup(interaction);
    return true;
  }
  if (sub === 'refresh') {
    await handleRefresh(interaction);
    return true;
  }
  if (sub === 'status') {
    await handleStatus(interaction);
    return true;
  }
  if (sub === 'remove') {
    await handleRemove(interaction);
    return true;
  }
  return false;
}

// Periodic safety-net sync once the bot is ready
client.once(Events.ClientReady, () => {
  setTimeout(() => {
    refreshStatChannels({ force: false }).catch((err) => {
      console.error('Initial stat channels sync failed:', err);
    });
  }, 5000);

  setInterval(() => {
    refreshStatChannels({ force: false }).catch((err) => {
      console.error('Periodic stat channels sync failed:', err);
    });
  }, PERIODIC_SYNC_INTERVAL_MS);
});

module.exports = {
  commands,
  handle,
  refreshStatChannels,
};
