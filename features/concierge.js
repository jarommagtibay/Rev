// AI Shop Persona ("Rev") — Smart Concierge for #ask-rev, tickets, /ask, /concierge, and big-order hype
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  Events,
  SlashCommandBuilder,
} = require('discord.js');
const {
  BUY_CHANNEL_ID,
  COLOR,
  CURRENCY,
  PAYEES,
} = require('../config');
const { GAMES } = require('../catalog');
const client = require('../core/client');
const {
  data,
  formatPeso,
  getAverageETA,
  getConciergeConfig,
  getExpressFee,
  getGiftCards,
  getSubSellerListings,
  updateConciergeConfig,
} = require('../core/data');
const { EPHEMERAL, isStaff, orderLabel } = require('../core/helpers');
const {
  availableStock,
  availableSubSellerStock,
  totalAvailableRobux,
} = require('../core/queue');
const { isPaid, stageFromEmbed } = require('../core/ticket');
const {
  answerShopConcierge,
  generateBigOrderHype,
  isLLMAvailable,
} = require('../core/ai');

const commands = [
  new SlashCommandBuilder()
    .setName('ask')
    .setDescription('Ask Rev (AI Shop Concierge) anything about prices, stock, tax, or packages')
    .addStringOption((o) =>
      o
        .setName('question')
        .setDescription('e.g. "What can ₱300 get me?" or "How does gamepass tax work?"')
        .setRequired(true)
        .setMaxLength(400)
    )
    .addBooleanOption((o) =>
      o
        .setName('public')
        .setDescription('Show the answer publicly in this channel (default: private)')
        .setRequired(false)
    ),
  new SlashCommandBuilder()
    .setName('concierge')
    .setDescription('Staff only: configure Rev AI Shop Concierge (#ask-rev, ticket help & big-order hype)')
    .addSubcommand((sub) =>
      sub
        .setName('setup')
        .setDescription('Configure #ask-rev channel, hype channel, persona, and toggles')
        .addChannelOption((o) =>
          o
            .setName('ask_channel')
            .setDescription('Channel where Rev automatically answers buyer questions (#ask-rev)')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(false)
        )
        .addChannelOption((o) =>
          o
            .setName('hype_channel')
            .setDescription('Public channel for big-order AI hype shoutouts')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(false)
        )
        .addStringOption((o) =>
          o
            .setName('ask_mode')
            .setDescription('How Rev responds in #ask-rev')
            .setRequired(false)
            .addChoices(
              { name: 'Reply to all questions in #ask-rev', value: 'all' },
              { name: 'Reply only when @mentioned / "Rev"', value: 'mention' }
            )
        )
        .addStringOption((o) =>
          o
            .setName('persona')
            .setDescription('Rev personality tone')
            .setRequired(false)
            .addChoices(
              { name: 'Friendly Shop Concierge (Default)', value: 'friendly' },
              { name: 'Hype & Energetic', value: 'hype' },
              { name: 'Chill & Concise', value: 'chill' }
            )
        )
        .addBooleanOption((o) =>
          o
            .setName('ticket_autoreply')
            .setDescription('Let Rev answer common buyer questions inside tickets')
            .setRequired(false)
        )
        .addBooleanOption((o) =>
          o
            .setName('big_order_hype')
            .setDescription('Generate AI hype shoutouts when big orders are delivered')
            .setRequired(false)
        )
        .addNumberOption((o) =>
          o
            .setName('min_php')
            .setDescription(`Minimum order price (${CURRENCY}) to trigger big-order hype`)
            .setRequired(false)
            .setMinValue(50)
        )
        .addIntegerOption((o) =>
          o
            .setName('min_robux')
            .setDescription('Minimum Robux amount to trigger big-order hype')
            .setRequired(false)
            .setMinValue(100)
        )
    )
    .addSubcommand((sub) =>
      sub.setName('status').setDescription('View Rev AI Concierge settings and live status')
    )
    .addSubcommand((sub) =>
      sub
        .setName('post-welcome')
        .setDescription('Post an interactive welcome & quick-ask card in #ask-rev')
    )
    .addSubcommand((sub) =>
      sub
        .setName('test-hype')
        .setDescription('Preview a big-order AI hype shoutout')
    ),
];

// Short-lived rolling conversation history and cooldown maps (in-memory)
const conversationHistory = new Map(); // key: `${channelId}:${userId}` -> [{ role, text, ts }]
const userCooldowns = new Map(); // key: `${channelId}:${userId}` -> timestamp
const ticketCooldowns = new Map(); // key: channelId -> timestamp
const stats = {
  questionsAnswered: 0,
  hypePosted: 0,
};

const ASK_COOLDOWN_MS = 4000;
const TICKET_COOLDOWN_MS = 20000;

function pushHistory(channelId, userId, role, text) {
  const key = `${channelId}:${userId}`;
  const list = conversationHistory.get(key) || [];
  list.push({ role, text: String(text || '').slice(0, 400), ts: Date.now() });
  if (list.length > 6) list.splice(0, list.length - 6);
  conversationHistory.set(key, list);
}

function getHistory(channelId, userId) {
  const key = `${channelId}:${userId}`;
  const now = Date.now();
  const list = (conversationHistory.get(key) || []).filter((h) => now - h.ts < 20 * 60 * 1000);
  if (list.length === 0) {
    conversationHistory.delete(key);
  } else {
    conversationHistory.set(key, list);
  }
  return list;
}

// Periodically evict expired in-memory conversation history and cooldown entries
const conciergeCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [k, list] of conversationHistory.entries()) {
    const fresh = list.filter((h) => now - h.ts < 20 * 60 * 1000);
    if (fresh.length === 0) conversationHistory.delete(k);
    else if (fresh.length !== list.length) conversationHistory.set(k, fresh);
  }
  for (const [k, ts] of userCooldowns.entries()) {
    if (now - ts > ASK_COOLDOWN_MS * 10) userCooldowns.delete(k);
  }
  for (const [k, ts] of ticketCooldowns.entries()) {
    if (now - ts > TICKET_COOLDOWN_MS * 10) ticketCooldowns.delete(k);
  }
}, 15 * 60 * 1000);
if (typeof conciergeCleanupTimer.unref === 'function') conciergeCleanupTimer.unref();

function buildLiveShopContext() {
  const fd = data.flashDrop;
  const activeFlashDrop =
    fd && fd.active && fd.endsAt > Date.now() && fd.remaining > 0 ? fd : null;

  const publicPromos = (data.promos || []).filter(
    (p) => p.public === true && (p.maxUses == null || (p.used || 0) < p.maxUses)
  );

  const subSellerListings = getSubSellerListings()
    .filter((s) => s.available > 0 && s.customerRate != null)
    .map((s) => ({
      userId: s.userId,
      username: s.username,
      available: s.available,
      customerRate: s.customerRate,
    }));

  return {
    shopOpen: data.shopOpen !== false,
    shopStockEnabled: data.shopStockEnabled !== false,
    rate: Number(data.rate) || 0,
    totalRobux: totalAvailableRobux(),
    shopRobux: availableStock(),
    subSellerRobux: availableSubSellerStock(),
    subSellerListings,
    queueCount: (data.queue || []).filter((e) => !e.onHold).length,
    avgEta: getAverageETA(),
    expressFee: getExpressFee(),
    games: Object.values(GAMES),
    giftCards: getGiftCards(true),
    activeFlashDrop,
    publicPromos,
    payees: PAYEES.map((p) => p.name),
    buyChannelMention: BUY_CHANNEL_ID ? `<#${BUY_CHANNEL_ID}>` : 'the buy channel',
  };
}

function buildConciergeComponents(suggestedRobuxAmount, shopContext) {
  const row = new ActionRowBuilder();
  if (
    suggestedRobuxAmount &&
    suggestedRobuxAmount >= 1 &&
    shopContext.shopOpen &&
    suggestedRobuxAmount <= shopContext.totalRobux
  ) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`calc_order:${Math.floor(suggestedRobuxAmount)}`)
        .setLabel(`Order ${Math.floor(suggestedRobuxAmount).toLocaleString()} R$`.slice(0, 80))
        .setStyle(ButtonStyle.Success)
    );
  }
  if (BUY_CHANNEL_ID) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId('concierge_buy_info')
        .setLabel('How to Order')
        .setStyle(ButtonStyle.Secondary)
    );
  }
  return row.components.length > 0 ? [row] : [];
}

function buildConciergeEmbed(result, { question, author } = {}) {
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({
      name: 'Rev  •  AI Shop Concierge',
      iconURL: client.user ? client.user.displayAvatarURL() : undefined,
    })
    .setDescription(result.reply)
    .setFooter({
      text: `Revéux Concierge (${result.engine}) • Prices & stock are live`,
    })
    .setTimestamp();

  if (question && author) {
    embed.setTitle(`💬 ${question.length > 72 ? question.slice(0, 69) + '…' : question}`);
  }
  return embed;
}

async function resolveTicketContext(channel) {
  const entry = (data.queue || []).find((e) => e.channelId === channel.id);
  if (!entry) return null;

  let stage = 'open';
  let isPaidFlag = false;
  let positionText = entry.onHold ? 'On Hold' : entry.shownPosition || 'In Queue';

  if (entry.messageId) {
    const mainMsg = await channel.messages.fetch({ message: entry.messageId }).catch(() => null);
    if (mainMsg && mainMsg.embeds && mainMsg.embeds[0]) {
      const emb = EmbedBuilder.from(mainMsg.embeds[0]);
      stage = stageFromEmbed(emb);
      isPaidFlag = isPaid(emb);
    }
  }

  return {
    orderId: entry.orderId || 'N/A',
    productText: orderLabel(entry),
    price: entry.price || 0,
    amountPaid: entry.amountPaid || 0,
    stage,
    isPaid: isPaidFlag,
    onHold: Boolean(entry.onHold),
    positionText,
  };
}

function looksLikeTicketQuestion(content) {
  const text = String(content || '').trim();
  if (text.length < 4) return false;
  if (text.includes('?')) return true;
  return /^(how|what|when|where|can|do|does|is|magkano|pano|paano|ilan|san|pwede|meron|kelan)\b/i.test(text) ||
    /\b(tax|gamepass|gcash|maya|receipt|queue|eta|express|refund|remaining|balance|stock|rate|price)\b/i.test(text);
}

// ---------- Automatic Message Listener (#ask-rev + Ticket Questions) ----------
client.on(Events.MessageCreate, async (message) => {
  try {
    if (!message.guild || message.author.bot || message.webhookId) return;

    const rawContent = (message.content || '').trim();
    if (!rawContent) return;
    // Allow staff or users to bypass Rev with `//`
    if (rawContent.startsWith('//')) return;

    const cfg = getConciergeConfig();
    const channelId = message.channel.id;
    const topic = message.channel.topic || '';
    const isAskChannel = Boolean(cfg.askChannelId && channelId === cfg.askChannelId);
    const isTicketChannel = topic.startsWith('ticket:');

    if (!isAskChannel && !isTicketChannel) return;

    const botMentioned = client.user ? message.mentions.has(client.user) : false;
    const addressedRev = /^(?:hey\s+|hi\s+)?rev\b[,:\s]?/i.test(rawContent);
    const cleanQuestion = client.user
      ? rawContent.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim() || rawContent
      : rawContent;

    if (isAskChannel) {
      if (cfg.askMode === 'mention' && !botMentioned && !addressedRev) return;
      // Skip tiny 1-word reactions like "ok", "ty", "lol" unless bot was pinged
      if (!botMentioned && !addressedRev && cleanQuestion.length < 3) return;

      const cdKey = `${channelId}:${message.author.id}`;
      const lastTs = userCooldowns.get(cdKey) || 0;
      if (Date.now() - lastTs < ASK_COOLDOWN_MS) return;
      userCooldowns.set(cdKey, Date.now());

      await message.channel.sendTyping().catch(() => {});

      const shopContext = buildLiveShopContext();
      const history = getHistory(channelId, message.author.id);
      const result = await answerShopConcierge({
        question: cleanQuestion,
        authorName: message.member?.displayName || message.author.username,
        shopContext,
        history,
        persona: cfg.persona,
      });

      pushHistory(channelId, message.author.id, 'user', cleanQuestion);
      pushHistory(channelId, message.author.id, 'assistant', result.reply);
      stats.questionsAnswered += 1;

      const embed = buildConciergeEmbed(result);
      const components = buildConciergeComponents(result.suggestedRobuxAmount, shopContext);

      await message.reply({
        embeds: [embed],
        components,
        allowedMentions: { repliedUser: false },
      }).catch(() => {});
      return;
    }

    // Inside ticket channels: help buyers (non-staff) who ask questions or anyone who @mentions Rev
    if (isTicketChannel) {
      if (!cfg.ticketAutoReply && !botMentioned && !addressedRev) return;
      if (message.attachments && message.attachments.size > 0) return; // never collide with receipt uploads
      if (isStaff(message.member) && !botMentioned && !addressedRev) return;
      if (!botMentioned && !addressedRev && !looksLikeTicketQuestion(cleanQuestion)) return;

      const lastTicketTs = ticketCooldowns.get(channelId) || 0;
      if (!botMentioned && !addressedRev && Date.now() - lastTicketTs < TICKET_COOLDOWN_MS) return;
      ticketCooldowns.set(channelId, Date.now());

      await message.channel.sendTyping().catch(() => {});

      const shopContext = buildLiveShopContext();
      const ticketContext = await resolveTicketContext(message.channel);
      const history = getHistory(channelId, message.author.id);

      const result = await answerShopConcierge({
        question: cleanQuestion,
        authorName: message.member?.displayName || message.author.username,
        shopContext,
        ticketContext,
        history,
        persona: cfg.persona,
      });

      pushHistory(channelId, message.author.id, 'user', cleanQuestion);
      pushHistory(channelId, message.author.id, 'assistant', result.reply);
      stats.questionsAnswered += 1;

      const embed = buildConciergeEmbed(result);
      await message.reply({
        embeds: [embed],
        allowedMentions: { repliedUser: false },
      }).catch(() => {});
    }
  } catch (err) {
    console.warn('[concierge] MessageCreate warning:', err.message || err);
  }
});

// ---------- Big-Order AI Hype Shoutouts ----------
async function maybePostBigOrderHype(entry, guild, ticketChannel = null) {
  try {
    if (!entry || !entry.userId) return false;
    const cfg = getConciergeConfig();
    if (!cfg.bigOrderHype) return false;

    const price = Number(entry.price) || 0;
    const amount = Number(entry.amount) || 0;
    const isRobux = !entry.type || entry.type === 'robux';
    const qualifies =
      price >= cfg.bigOrderMinPhp || (isRobux && amount >= cfg.bigOrderMinRobux);
    if (!qualifies) return false;

    const hype = await generateBigOrderHype({
      orderId: entry.orderId,
      userId: entry.userId,
      productText: orderLabel(entry),
      amount,
      price,
      isExpress: Boolean(entry.isExpress),
      isFlashDrop: Boolean(entry.isFlashDrop),
    });

    const hypeEmbed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(hype.title)
      .setDescription(hype.message)
      .setFooter({
        text: `Revéux Big Order Shoutout • ${hype.engine}`,
      })
      .setTimestamp();

    let targetChannel = null;
    if (cfg.hypeChannelId && guild) {
      targetChannel =
        guild.channels.cache.get(cfg.hypeChannelId) ||
        (await guild.channels.fetch(cfg.hypeChannelId).catch(() => null));
    }

    if (targetChannel) {
      await targetChannel.send({
        content: `🎉 <@${entry.userId}>`,
        embeds: [hypeEmbed],
      }).catch(() => {});
      stats.hypePosted += 1;
      return true;
    }

    // Fallback: if no separate hype channel is configured, drop the shoutout in the ticket
    if (ticketChannel) {
      await ticketChannel.send({ embeds: [hypeEmbed] }).catch(() => {});
      stats.hypePosted += 1;
      return true;
    }
    return false;
  } catch (err) {
    console.warn('[concierge] Big-order hype warning:', err.message || err);
    return false;
  }
}

// ---------- Slash Commands & Buttons ----------
async function handleAskCommand(interaction) {
  const question = interaction.options.getString('question').trim();
  const isPublic = Boolean(interaction.options.getBoolean('public'));

  await interaction.deferReply(isPublic ? {} : { flags: EPHEMERAL });

  const cfg = getConciergeConfig();
  const shopContext = buildLiveShopContext();
  const isTicket = (interaction.channel?.topic || '').startsWith('ticket:');
  const ticketContext = isTicket ? await resolveTicketContext(interaction.channel) : null;

  const result = await answerShopConcierge({
    question,
    authorName: interaction.member?.displayName || interaction.user.username,
    shopContext,
    ticketContext,
    history: getHistory(interaction.channelId, interaction.user.id),
    persona: cfg.persona,
  });

  stats.questionsAnswered += 1;
  const embed = buildConciergeEmbed(result, { question, author: interaction.user });
  const components = buildConciergeComponents(result.suggestedRobuxAmount, shopContext);

  return interaction.editReply({ embeds: [embed], components });
}

async function handleConciergeCommand(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can configure the AI Concierge.',
      flags: EPHEMERAL,
    });
  }

  const sub = interaction.options.getSubcommand();

  if (sub === 'setup') {
    const askChan = interaction.options.getChannel('ask_channel');
    const hypeChan = interaction.options.getChannel('hype_channel');
    const askMode = interaction.options.getString('ask_mode');
    const persona = interaction.options.getString('persona');
    const ticketAutoReply = interaction.options.getBoolean('ticket_autoreply');
    const bigOrderHype = interaction.options.getBoolean('big_order_hype');
    const minPhp = interaction.options.getNumber('min_php');
    const minRobux = interaction.options.getInteger('min_robux');

    const patch = {};
    if (askChan) patch.askChannelId = askChan.id;
    if (hypeChan) patch.hypeChannelId = hypeChan.id;
    if (askMode) patch.askMode = askMode;
    if (persona) patch.persona = persona;
    if (ticketAutoReply !== null) patch.ticketAutoReply = ticketAutoReply;
    if (bigOrderHype !== null) patch.bigOrderHype = bigOrderHype;
    if (minPhp !== null) patch.bigOrderMinPhp = minPhp;
    if (minRobux !== null) patch.bigOrderMinRobux = minRobux;

    const updated = updateConciergeConfig(patch);

    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle('🤖  Rev AI Concierge Updated')
          .addFields(
            {
              name: '💬  #ask-rev Channel',
              value: updated.askChannelId ? `<#${updated.askChannelId}>` : '*Not set*',
              inline: true,
            },
            {
              name: '🎉  Big-Order Hype Channel',
              value: updated.hypeChannelId ? `<#${updated.hypeChannelId}>` : '*Ticket fallback*',
              inline: true,
            },
            {
              name: '🎭  Persona & Mode',
              value: `\`${updated.persona}\` • \`${updated.askMode}\``,
              inline: true,
            },
            {
              name: '🎫  Ticket Auto-Reply',
              value: updated.ticketAutoReply ? '✅ Enabled' : '❌ Off',
              inline: true,
            },
            {
              name: '🔥  Big-Order Hype',
              value: updated.bigOrderHype
                ? `✅ On (≥ ${CURRENCY}${updated.bigOrderMinPhp} or ≥ ${updated.bigOrderMinRobux.toLocaleString()} R$)`
                : '❌ Off',
              inline: true,
            }
          )
          .setTimestamp(),
      ],
      flags: EPHEMERAL,
    });
  }

  if (sub === 'status') {
    const cfg = getConciergeConfig();
    return interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle('🤖  Rev AI Shop Concierge — Status')
          .setDescription(
            `• **AI Engine:** ${isLLMAvailable() ? '✨ Live LLM + Verified Shop Math' : '🧠 Smart Rules Concierge *(Set GEMINI_API_KEY or OPENAI_API_KEY for full LLM)*'}\n` +
            `• **#ask-rev Channel:** ${cfg.askChannelId ? `<#${cfg.askChannelId}>` : '*Disabled*'}\n` +
            `• **Hype Channel:** ${cfg.hypeChannelId ? `<#${cfg.hypeChannelId}>` : '*Not set (posts in ticket on big orders)*'}\n` +
            `• **Mode / Persona:** \`${cfg.askMode}\` / \`${cfg.persona}\`\n` +
            `• **Ticket Auto-Reply:** ${cfg.ticketAutoReply ? '✅ On' : '❌ Off'}\n` +
            `• **Big-Order Hype:** ${cfg.bigOrderHype ? `✅ On (≥ ${CURRENCY}${cfg.bigOrderMinPhp} or ≥ ${cfg.bigOrderMinRobux.toLocaleString()} R$)` : '❌ Off'}\n` +
            `• **Session Stats:** \`${stats.questionsAnswered}\` questions answered • \`${stats.hypePosted}\` hype shoutouts`
          )
          .setTimestamp(),
      ],
      flags: EPHEMERAL,
    });
  }

  if (sub === 'post-welcome') {
    const cfg = getConciergeConfig();
    const targetId = cfg.askChannelId || interaction.channelId;
    const targetChan =
      interaction.guild.channels.cache.get(targetId) ||
      (await interaction.guild.channels.fetch(targetId).catch(() => null));
    if (!targetChan) {
      return interaction.reply({ content: 'Could not find the `#ask-rev` channel.', flags: EPHEMERAL });
    }

    const welcomeEmbed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle('🤖  Ask Rev — AI Shop Concierge')
      .setDescription(
        `Got a question before ordering? Just **type your question right here** (or use \`/ask\` anywhere) and I'll reply with live prices, stock & recommendations!\n\n` +
        `**Things you can ask me:**\n` +
        `• *"What can ₱300 get me?"*\n` +
        `• *"How much is 1,000 Robux?"*\n` +
        `• *"How does Roblox 30% gamepass tax work?"*\n` +
        `• *"What Mobile Legends / HOK / CODM packages do you have?"*\n` +
        `• *"Is Express Priority worth it? How long is the queue?"*\n\n` +
        `*(Staff tip: start a message with \`//\` if you don't want Rev to reply.)*`
      )
      .setFooter({ text: 'Revéux Shop Assistant • Always synced with live stock & rates' })
      .setTimestamp();

    const quickRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('concierge_quick:stock')
        .setLabel('📦 Live Stock & ETA')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('concierge_quick:tax')
        .setLabel('🧮 30% Tax Guide')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('concierge_quick:budget300')
        .setLabel(`💰 Best for ${CURRENCY}300`)
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('concierge_quick:payment')
        .setLabel('💳 Payment & Rules')
        .setStyle(ButtonStyle.Secondary)
    );

    await targetChan.send({ embeds: [welcomeEmbed], components: [quickRow] });
    return interaction.reply({
      content: `✅ Posted the **Ask Rev** welcome card in <#${targetChan.id}>!`,
      flags: EPHEMERAL,
    });
  }

  if (sub === 'test-hype') {
    await interaction.deferReply({ flags: EPHEMERAL });
    const hype = await generateBigOrderHype({
      orderId: 'REV-TEST',
      userId: interaction.user.id,
      productText: '2,500 Robux',
      amount: 2500,
      price: 1250,
      isExpress: true,
      isFlashDrop: false,
    });
    return interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle(hype.title)
          .setDescription(hype.message)
          .setFooter({ text: `Preview • ${hype.engine}` })
          .setTimestamp(),
      ],
    });
  }

  return false;
}

async function handleQuickButton(interaction) {
  const topic = interaction.customId.split(':')[1];
  const promptMap = {
    stock: 'What is the current live Robux stock, rate, active flash drops, and queue ETA?',
    tax: 'How does Roblox 30% gamepass tax work, and how much should a gamepass cost for 1000 Robux?',
    budget300: `What can ${CURRENCY}300 get me right now across Robux, games, and gift cards?`,
    payment: 'What payment methods do you accept, how do receipts work, and what is your refund policy?',
  };
  const question = promptMap[topic];
  if (!question) return false;

  await interaction.deferReply({ flags: EPHEMERAL });
  const cfg = getConciergeConfig();
  const shopContext = buildLiveShopContext();
  const result = await answerShopConcierge({
    question,
    authorName: interaction.member?.displayName || interaction.user.username,
    shopContext,
    persona: cfg.persona,
  });

  const embed = buildConciergeEmbed(result);
  const components = buildConciergeComponents(result.suggestedRobuxAmount, shopContext);
  await interaction.editReply({ embeds: [embed], components });
  return true;
}

async function handle(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === 'ask') {
    await handleAskCommand(interaction);
    return true;
  }

  if (interaction.isChatInputCommand() && interaction.commandName === 'concierge') {
    await handleConciergeCommand(interaction);
    return true;
  }

  if (interaction.isButton() && interaction.customId.startsWith('concierge_quick:')) {
    return handleQuickButton(interaction);
  }

  if (interaction.isButton() && interaction.customId === 'concierge_buy_info') {
    const buyMention = BUY_CHANNEL_ID ? `<#${BUY_CHANNEL_ID}>` : 'the buy channel';
    await interaction.reply({
      content: `🛒 Head over to ${buyMention} and click **Roblox**, **Mobile Legends**, **Honor of Kings**, **CODM**, or **Roblox Gift Card** to open your private order ticket!`,
      flags: EPHEMERAL,
    });
    return true;
  }

  return false;
}

module.exports = {
  commands,
  handle,
  maybePostBigOrderHype,
};
