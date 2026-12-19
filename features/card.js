// /card -> Collectible Revéux VIP Buyer Card with Roblox avatar, rank, stats, and AI buyer title
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  SlashCommandBuilder,
} = require('discord.js');
const { data, saveData, getBuyerStats } = require('../core/data');
const { EPHEMERAL } = require('../core/helpers');
const { getRobloxProfile } = require('../core/roblox');
const { generateBuyerTitle } = require('../core/ai');
const { generateVipBuyerCard } = require('../core/buyerCard');

const commands = [
  new SlashCommandBuilder()
    .setName('card')
    .setDescription('Generate your collectible Revéux VIP Buyer Card')
    .addUserOption((o) =>
      o
        .setName('user')
        .setDescription('View another member’s VIP Buyer Card (optional)')
        .setRequired(false)
    )
    .addBooleanOption((o) =>
      o
        .setName('private')
        .setDescription('Only show the card to you (default: public)')
        .setRequired(false)
    ),
];

const rerollCooldowns = new Map();
const REROLL_COOLDOWN_MS = 10000;

async function resolveBuyerTitle(user, stats, forceRefresh = false) {
  if (!data.buyerTitles || typeof data.buyerTitles !== 'object') data.buyerTitles = {};
  const cached = data.buyerTitles[user.id];

  if (
    !forceRefresh &&
    cached &&
    cached.title &&
    cached.orderCount === stats.totalOrders
  ) {
    return cached.title;
  }

  const generated = await generateBuyerTitle({
    username: user.username,
    totalOrders: stats.totalOrders,
    totalRobux: stats.totalRobux,
    totalSpent: stats.totalSpent,
    totalTips: stats.totalTips,
    expressOrders: stats.expressOrders,
    nightOrders: stats.nightOrders,
    favoriteCategory: stats.favoriteCategory,
    rankName: stats.rank.name,
  });

  data.buyerTitles[user.id] = {
    title: generated.title,
    orderCount: stats.totalOrders,
    updatedAt: Date.now(),
  };
  saveData();
  return generated.title;
}

async function renderUserCardPayload(targetUser, targetMember, forceTitleRefresh = false) {
  const stats = getBuyerStats(targetUser.id);
  const [buyerTitle, robloxProfile] = await Promise.all([
    resolveBuyerTitle(targetUser, stats, forceTitleRefresh),
    stats.robloxUsername ? getRobloxProfile(stats.robloxUsername).catch(() => null) : Promise.resolve(null),
  ]);

  const robloxAvatarUrl =
    robloxProfile && !robloxProfile.notFound && robloxProfile.avatarUrl
      ? robloxProfile.avatarUrl
      : null;

  const avatarUrl = targetUser.displayAvatarURL({ extension: 'png', size: 256 });
  const displayName = targetMember?.displayName || targetUser.globalName || targetUser.username;

  const { attachment, embed } = await generateVipBuyerCard({
    userId: targetUser.id,
    username: targetUser.username,
    displayName,
    avatarUrl,
    robloxAvatarUrl,
    robloxUsername: stats.robloxUsername,
    buyerTitle,
    stats,
  });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`card_reroll:${targetUser.id}`)
      .setLabel('🔄 Reroll AI Title')
      .setStyle(ButtonStyle.Secondary)
  );

  return {
    embeds: [embed],
    files: attachment ? [attachment] : [],
    components: [row],
  };
}

async function handle(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'card') {
    const targetUser = interaction.options.getUser('user') || interaction.user;
    const isPrivate = Boolean(interaction.options.getBoolean('private'));

    await interaction.deferReply(isPrivate ? { flags: EPHEMERAL } : {});

    const targetMember =
      interaction.guild && targetUser.id === interaction.user.id
        ? interaction.member
        : interaction.guild
        ? await interaction.guild.members.fetch(targetUser.id).catch(() => null)
        : null;

    const payload = await renderUserCardPayload(targetUser, targetMember, false);
    await interaction.editReply(payload);
    return true;
  }

  if (interaction.isButton() && interaction.customId.startsWith('card_reroll:')) {
    const ownerId = interaction.customId.split(':')[1];
    if (interaction.user.id !== ownerId) {
      await interaction.reply({
        content: `Only <@${ownerId}> can reroll their VIP card title! Use \`/card\` to generate yours.`,
        flags: EPHEMERAL,
      });
      return true;
    }

    const now = Date.now();
    const last = rerollCooldowns.get(ownerId) || 0;
    if (now - last < REROLL_COOLDOWN_MS) {
      await interaction.reply({
        content: '⏳ Give it a few seconds before rerolling your title again!',
        flags: EPHEMERAL,
      });
      return true;
    }
    for (const [uid, ts] of rerollCooldowns.entries()) {
      if (now - ts >= REROLL_COOLDOWN_MS) rerollCooldowns.delete(uid);
    }
    rerollCooldowns.set(ownerId, now);

    await interaction.deferUpdate();
    const payload = await renderUserCardPayload(interaction.user, interaction.member, true);
    await interaction.editReply(payload);
    return true;
  }

  return false;
}

module.exports = { commands, handle };
