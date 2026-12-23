// Roblox Gift Card buying flow & staff item/price/picture setup window (/giftcard)
const path = require('path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  FileUploadBuilder,
  LabelBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { COLOR, CURRENCY, STAFF_ROLE_ID, SHOP_CLOSED_TEXT, BUY_CHANNEL_ID, SHOP_PING_ROLE_ID } = require('../config');
const client = require('../core/client');
const {
  data,
  saveData,
  formatPeso,
  isBlacklisted,
  generateOrderId,
  getExpressFee,
  getGiftCards,
  findGiftCard,
  upsertGiftCard,
  removeGiftCard,
  getGiftCardImagePath,
  saveGiftCardImageFile,
} = require('../core/data');
const { EPHEMERAL, isStaff, ticketLimitMessage, getCustomerId } = require('../core/helpers');
const {
  orderHeadline,
  ticketRows,
  makeSafeName,
  createTicketChannel,
  sendPaymentMessage,
} = require('../core/ticket');
const { refreshQueue, availableGiftCardStock, reservedGiftCardStock } = require('../core/queue');
const { logTicketCreated } = require('../core/audit');
const { applyPromoDiscount, commitPromoUse } = require('./promo');
const { areAllStaffOffDuty, getOffDutyNote } = require('./duty');
const { hasUnvouchedBuyer, getUnvouchedBuyer, buildUnvouchedBlockEmbed } = require('../core/unvouched');

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const commands = [
  new SlashCommandBuilder()
    .setName('giftcard')
    .setDescription('Staff only: setup, add, edit, price, or remove Roblox Gift Card items (with picture window)')
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Open a window to add a Roblox Gift Card item, price, and picture')
    )
    .addSubcommand((sub) =>
      sub
        .setName('edit')
        .setDescription('Open a window to edit a Roblox Gift Card item, price, or picture')
        .addStringOption((o) =>
          o
            .setName('item')
            .setDescription('Select the gift card item to edit (optional)')
            .setRequired(false)
            .setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('price')
        .setDescription('Quickly update the price of an existing Roblox Gift Card item')
        .addStringOption((o) =>
          o
            .setName('item')
            .setDescription('Select the gift card item')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addNumberOption((o) =>
          o
            .setName('price')
            .setDescription(`New price in ${CURRENCY}`)
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(100000)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('stock')
        .setDescription('Set stock for a Roblox Gift Card item (-1 = unlimited, 0 = out of stock)')
        .addStringOption((o) =>
          o
            .setName('item')
            .setDescription('Select the gift card item')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addIntegerOption((o) =>
          o
            .setName('stock')
            .setDescription('Stock count (-1 = unlimited, 0 = out of stock)')
            .setRequired(true)
            .setMinValue(-1)
            .setMaxValue(10000)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a Roblox Gift Card item from the shop')
        .addStringOption((o) =>
          o
            .setName('item')
            .setDescription('Select the gift card item to remove')
            .setRequired(true)
            .setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('View and manage all configured Roblox Gift Card items')
    )
    .addSubcommand((sub) =>
      sub
        .setName('post')
        .setDescription('Post or update the public Roblox Gift Card shop panel in a channel')
        .addChannelOption((o) =>
          o
            .setName('channel')
            .setDescription('Target channel where the Gift Card panel will be posted')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
        )
        .addBooleanOption((o) =>
          o
            .setName('ping')
            .setDescription('Ping the shop ping role when posting (default: false)')
            .setRequired(false)
        )
    ),
];

function formatStockTag(item) {
  if (item.stock == null) return 'Unlimited';
  return Number(item.stock) > 0 ? `${item.stock} left` : 'Out of stock';
}

function formatAvailableStockNote(item) {
  if (item.stock == null) return '';
  const avail = availableGiftCardStock(item);
  const reserved = reservedGiftCardStock(item);
  return reserved > 0 ? ` *(${avail} left • ${reserved} reserved)*` : ` *(${avail} left)*`;
}

function getAvailableGiftCards() {
  return getGiftCards(true).filter((item) => availableGiftCardStock(item) > 0);
}

function blockReason(interaction) {
  if (isBlacklisted(interaction.user.id)) {
    const entry = (data.blacklist || []).find((b) => b.userId === interaction.user.id);
    const reason = entry && entry.reason ? `\nReason: **${entry.reason}**` : '';
    return `🚫 You are blacklisted from opening tickets in this shop.${reason}`;
  }
  if (!data.shopOpen) return SHOP_CLOSED_TEXT;
  return ticketLimitMessage(interaction.guild, interaction.user.id, 'giftcard', 'Roblox Gift Card');
}

// Builds the staff modal window for adding or editing a Roblox Gift Card item (with optional image upload)
function buildGiftCardSetupModal(existingItem = null) {
  const isEdit = Boolean(existingItem);
  const customId = isEdit ? `giftcard_item_modal:${existingItem.id}` : 'giftcard_item_modal';
  const modal = new ModalBuilder()
    .setCustomId(customId)
    .setTitle(isEdit ? 'Edit Roblox Gift Card Item' : 'Add Roblox Gift Card Item');

  const nameInput = new TextInputBuilder()
    .setCustomId('gc_name')
    .setPlaceholder('e.g. $10 Roblox Gift Card or 800 Robux Card')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(80);

  const priceInput = new TextInputBuilder()
    .setCustomId('gc_price')
    .setPlaceholder('e.g. 550')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(12);

  const descInput = new TextInputBuilder()
    .setCustomId('gc_desc')
    .setPlaceholder('e.g. Digital Code • Fast Delivery (optional)')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(90);

  const stockInput = new TextInputBuilder()
    .setCustomId('gc_stock')
    .setPlaceholder('Leave blank for unlimited, or enter e.g. 10')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(8);

  if (existingItem) {
    const gcName = String(existingItem.name || '').trim().slice(0, 80);
    if (gcName) nameInput.setValue(gcName);
    if (existingItem.price != null && String(existingItem.price).trim()) {
      priceInput.setValue(String(existingItem.price).slice(0, 10));
    }
    if (existingItem.description) descInput.setValue(String(existingItem.description).slice(0, 90));
    if (existingItem.stock != null) stockInput.setValue(String(existingItem.stock));
  }

  // Older discord.js without FileUploadBuilder/LabelBuilder: fall back to classic text inputs
  if (!FileUploadBuilder || !LabelBuilder) {
    nameInput.setLabel('Item Name');
    priceInput.setLabel(`Price (${CURRENCY})`);
    descInput.setLabel('Description / Note (optional)');
    stockInput.setLabel('Stock (optional, blank = unlimited)');
    return modal.addComponents(
      new ActionRowBuilder().addComponents(nameInput),
      new ActionRowBuilder().addComponents(priceInput),
      new ActionRowBuilder().addComponents(descInput),
      new ActionRowBuilder().addComponents(stockInput)
    );
  }

  const imageUpload = new FileUploadBuilder().setCustomId('gc_image').setRequired(false);
  if (typeof imageUpload.setMinValues === 'function') imageUpload.setMinValues(0);
  if (typeof imageUpload.setMaxValues === 'function') imageUpload.setMaxValues(1);

  return modal.addLabelComponents(
    new LabelBuilder().setLabel('Item Name').setTextInputComponent(nameInput),
    new LabelBuilder().setLabel(`Price (${CURRENCY})`).setTextInputComponent(priceInput),
    new LabelBuilder().setLabel('Description / Note (optional)').setTextInputComponent(descInput),
    new LabelBuilder().setLabel('Stock (optional, blank = unlimited)').setTextInputComponent(stockInput),
    new LabelBuilder()
      .setLabel(isEdit ? 'New Picture (optional — keeps old if empty)' : 'Item Picture (optional)')
      .setDescription('Upload an image of the gift card or item')
      .setFileUploadComponent(imageUpload)
  );
}

// Downloads an uploaded Discord image attachment and stores it permanently in giftcard-images/
async function downloadAndSaveUploadedImage(attachment, itemPrefix) {
  if (!attachment || !attachment.url) return { error: null, fileName: null };
  const isImage =
    (attachment.contentType || '').startsWith('image/') ||
    /\.(png|jpe?g|webp|gif)(\?|$)/i.test(attachment.name || '') ||
    /\.(png|jpe?g|webp|gif)(\?|$)/i.test(attachment.url || '');
  if (!isImage) {
    return { error: 'The uploaded picture must be an image file (PNG, JPG, WEBP, or GIF).' };
  }
  if (attachment.size && attachment.size > MAX_IMAGE_BYTES) {
    return { error: 'That picture is too large (max 8 MB).' };
  }

  try {
    const res = await fetch(attachment.url, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) return { error: 'Could not download the uploaded picture from Discord. Please try again.' };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_IMAGE_BYTES) {
      return { error: 'That picture is too large (max 8 MB).' };
    }
    const ext = path.extname(attachment.name || '') || '.png';
    const fileName = saveGiftCardImageFile(itemPrefix, buf, ext);
    return { error: null, fileName };
  } catch {
    return { error: 'Could not save the uploaded picture. Please try again.' };
  }
}

// Handles submission of the Add / Edit Roblox Gift Card modal window
async function handleGiftCardSetupModal(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({ content: 'Only staff can manage Roblox Gift Card items.', flags: EPHEMERAL });
  }

  const editId = interaction.customId.includes(':') ? interaction.customId.split(':')[1] : null;
  const existingItem = editId ? findGiftCard(editId) : null;

  const rawName = (interaction.fields.getTextInputValue('gc_name') || '').trim();
  const rawPrice = (interaction.fields.getTextInputValue('gc_price') || '').trim().replace(/[₱,\s]/g, '');
  const rawDesc = (interaction.fields.getTextInputValue('gc_desc') || '').trim();
  const rawStock = (interaction.fields.getTextInputValue('gc_stock') || '').trim();

  if (!rawName) {
    return interaction.reply({ content: '⚠️ Item Name cannot be empty.', flags: EPHEMERAL });
  }
  const priceNum = Number(rawPrice);
  if (!rawPrice || isNaN(priceNum) || priceNum <= 0) {
    return interaction.reply({
      content: `⚠️ Price must be a number greater than 0 (e.g. \`550\`). You entered: \`${rawPrice || '(empty)'}\`.`,
      flags: EPHEMERAL,
    });
  }

  let stockVal;
  if (rawStock === '') {
    stockVal = -1; // unlimited
  } else {
    const parsedStock = Number(rawStock);
    if (!Number.isInteger(parsedStock) || parsedStock < -1) {
      return interaction.reply({
        content: '⚠️ Stock must be a whole number (`0` or higher), or leave it blank for unlimited.',
        flags: EPHEMERAL,
      });
    }
    stockVal = parsedStock;
  }

  let uploadedAttachment = null;
  try {
    const files = interaction.fields.getUploadedFiles('gc_image');
    uploadedAttachment = (files && files.first()) || null;
  } catch {
    uploadedAttachment = null;
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  let savedImageFile;
  if (uploadedAttachment) {
    const imgRes = await downloadAndSaveUploadedImage(uploadedAttachment, editId || 'gc');
    if (imgRes.error) {
      return interaction.editReply({ content: `⚠️ ${imgRes.error}` });
    }
    savedImageFile = imgRes.fileName;
  }

  const res = upsertGiftCard({
    id: existingItem ? existingItem.id : undefined,
    name: rawName,
    price: priceNum,
    description: rawDesc,
    stock: stockVal,
    imageFile: savedImageFile !== undefined ? savedImageFile : undefined,
  });

  if (!res) {
    return interaction.editReply({ content: '⚠️ Could not save this gift card item. Please check the name and price.' });
  }

  const { item, created } = res;
  await refreshGiftCardPanel().catch(() => {});

  const channelLine = data.giftCardChannelId
    ? `• **Shop Panel Channel:** <#${data.giftCardChannelId}> *(updated automatically)*\n`
    : `• **Shop Panel Channel:** *Not posted yet — click **Post to Channel** below or run \`/giftcard post\`*\n`;

  const embed = new EmbedBuilder()
    .setColor(0x00c853)
    .setTitle(created ? '🎁  Gift Card Item Added' : '✏️  Gift Card Item Updated')
    .setDescription(
      `• **Item:** ${item.name}\n` +
      `• **Price:** **${formatPeso(item.price)}**\n` +
      `• **Stock:** ${formatStockTag(item)}\n` +
      (item.description ? `• **Note:** ${item.description}\n` : '') +
      channelLine +
      `\n*Customers can also order via the **Roblox Gift Card** button on \`/panel\` and view prices in \`/prices\`!*`
    )
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('gc_btn_post_pick')
      .setLabel(data.giftCardChannelId ? 'Post / Change Channel' : 'Post to Channel')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('gc_btn_add')
      .setLabel('Add Another')
      .setStyle(ButtonStyle.Success)
  );

  const payload = { embeds: [embed], components: [row] };
  const imgPath = getGiftCardImagePath(item.imageFile);
  if (imgPath) {
    const attName = path.basename(imgPath);
    embed.setImage(`attachment://${attName}`);
    payload.files = [new AttachmentBuilder(imgPath, { name: attName })];
  }

  return interaction.editReply(payload);
}

// Builds the public Gift Card panel payload (embeds + item pictures + Buy button)
function buildPublicGiftCardPayload() {
  const items = getAvailableGiftCards();
  const allItems = getGiftCards(false);

  let desc;
  if (items.length > 0) {
    const lines = items.slice(0, 25).map((item) => {
      const stockNote = formatAvailableStockNote(item);
      const descNote = item.description ? ` — *${item.description}*` : '';
      return `• **${item.name}** — **${formatPeso(item.price)}**${stockNote}${descNote}`;
    });
    desc =
      `Available **Roblox Gift Card** items:\n\n${lines.join('\n')}\n\n` +
      `Click **🎁 Buy Roblox Gift Card** below to open a private order ticket!`;
  } else if (allItems.length > 0) {
    desc = 'All Roblox Gift Card items are currently **out of stock**. Please check back soon!';
  } else {
    desc = 'No Roblox Gift Card items are listed right now. Staff can add items using `/giftcard add`!';
  }

  const mainEmbed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: 'REVÉUX  •  ROBLOX GIFT CARDS' })
    .setTitle('🎁  Roblox Gift Card Shop')
    .setDescription(desc)
    .setFooter({ text: 'Reveux Shop • Instant ticket ordering' })
    .setTimestamp();

  const embeds = [mainEmbed];
  const files = [];

  for (const item of items.slice(0, 25)) {
    if (files.length >= 9) break;
    const imgPath = getGiftCardImagePath(item.imageFile);
    if (!imgPath) continue;
    const attName = path.basename(imgPath);
    files.push(new AttachmentBuilder(imgPath, { name: attName }));

    if (items.length === 1) {
      mainEmbed.setImage(`attachment://${attName}`);
    } else {
      embeds.push(
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle(item.name)
          .setDescription(
            `Price: **${formatPeso(item.price)}**` +
            (item.stock != null ? ` • ${availableGiftCardStock(item)} left` : '') +
            (item.description ? `\n*${item.description}*` : '')
          )
          .setThumbnail(`attachment://${attName}`)
      );
    }
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('buy_giftcard')
      .setLabel('Buy Roblox Gift Card')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('check_my_order')
      .setLabel('Check My Order')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds, files, components: [row] };
}

// Posts the public Gift Card panel to a channel and saves it for automatic updates
async function postGiftCardPanel(targetChannel, pingRole = false) {
  if (!targetChannel) return null;

  // Delete previous posted panel in that channel so it stays clean
  if (data.giftCardChannelId === targetChannel.id && data.giftCardMessageId) {
    try {
      const old = await targetChannel.messages.fetch(data.giftCardMessageId);
      await old.delete();
    } catch {
      // already deleted, ignore
    }
  }

  const payload = buildPublicGiftCardPayload();
  if (pingRole && SHOP_PING_ROLE_ID) {
    payload.content = `<@&${SHOP_PING_ROLE_ID}>`;
    payload.allowedMentions = { roles: [SHOP_PING_ROLE_ID] };
  }

  const sent = await targetChannel.send(payload);
  data.giftCardChannelId = targetChannel.id;
  data.giftCardMessageId = sent.id;
  saveData();
  return sent;
}

// Automatically refreshes the saved Gift Card panel in-place when items/prices/stock change
async function refreshGiftCardPanel() {
  if (!data.giftCardChannelId || !data.giftCardMessageId) return false;
  try {
    const channel = await client.channels.fetch(data.giftCardChannelId).catch(() => null);
    if (!channel) return false;
    const msg = await channel.messages.fetch(data.giftCardMessageId).catch(() => null);
    if (!msg) return false;
    await msg.edit(buildPublicGiftCardPayload());
    return true;
  } catch (err) {
    console.warn('[giftcard] Could not refresh posted gift card panel:', err.message || err);
    return false;
  }
}

// Customer clicked "Roblox Gift Card" button on Buy panel -> show item cards (with pictures) + dropdown
async function showGiftCardMenu(interaction) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  const blocked = blockReason(interaction);
  if (blocked) return interaction.reply({ content: blocked, flags: EPHEMERAL });

  const available = getAvailableGiftCards();
  if (available.length === 0) {
    const anyConfigured = getGiftCards(false).length > 0;
    return interaction.reply({
      content: anyConfigured
        ? 'Sorry, all Roblox Gift Card items are currently **out of stock** (or reserved by open tickets). Please check back later!'
        : 'No Roblox Gift Card items are set up yet. Staff can add items using `/giftcard add`!',
      flags: EPHEMERAL,
    });
  }

  const lines = available.slice(0, 25).map((item) => {
    const stockNote = formatAvailableStockNote(item);
    const descNote = item.description ? ` — *${item.description}*` : '';
    return `• **${item.name}** — **${formatPeso(item.price)}**${stockNote}${descNote}`;
  });

  const mainEmbed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🎁  Roblox Gift Cards')
    .setDescription(
      `Choose the gift card item you want to buy from the dropdown below:\n\n${lines.join('\n')}`
    );

  const embeds = [mainEmbed];
  const files = [];

  // Attach pictures for items that have one (Discord supports up to 10 embeds & 10 files per message)
  for (const item of available.slice(0, 25)) {
    if (files.length >= 9) break;
    const imgPath = getGiftCardImagePath(item.imageFile);
    if (!imgPath) continue;
    const attName = path.basename(imgPath);
    files.push(new AttachmentBuilder(imgPath, { name: attName }));

    if (available.length === 1) {
      mainEmbed.setImage(`attachment://${attName}`);
    } else {
      embeds.push(
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle(item.name)
          .setDescription(`Price: **${formatPeso(item.price)}**${item.description ? ` • ${item.description}` : ''}`)
          .setThumbnail(`attachment://${attName}`)
      );
    }
  }

  const menu = new StringSelectMenuBuilder()
    .setCustomId('giftcard_pkg')
    .setPlaceholder('Choose a Roblox Gift Card item')
    .addOptions(
      available.slice(0, 25).map((item) => {
        const descParts = [formatPeso(item.price)];
        if (item.stock != null) descParts.push(`${availableGiftCardStock(item)} left`);
        if (item.description) descParts.push(item.description);
        return {
          label: item.name.slice(0, 100),
          description: descParts.join(' • ').slice(0, 100),
          value: item.id,
        };
      })
    );

  return interaction.reply({
    embeds,
    files,
    components: [new ActionRowBuilder().addComponents(menu)],
    flags: EPHEMERAL,
  });
}

// Dropdown picked -> show customer order modal
async function showGiftCardForm(interaction) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  const itemId = interaction.values[0];
  const item = findGiftCard(itemId);
  if (!item || availableGiftCardStock(item) <= 0) {
    return interaction.reply({
      content: 'That Roblox Gift Card item is no longer available or all remaining stock is reserved in open tickets. Please pick another item.',
      flags: EPHEMERAL,
    });
  }

  const blocked = blockReason(interaction);
  if (blocked) return interaction.reply({ content: blocked, flags: EPHEMERAL });

  const modal = new ModalBuilder()
    .setCustomId(`giftcard_form:${item.id}`)
    .setTitle('Roblox Gift Card Order');

  const recipientInput = new TextInputBuilder()
    .setCustomId('recipient')
    .setLabel('Roblox Username / Recipient')
    .setPlaceholder('Your Roblox @username or recipient name')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(60);

  const noteInput = new TextInputBuilder()
    .setCustomId('delivery_note')
    .setLabel('Delivery Note (optional)')
    .setPlaceholder('e.g. Send code in ticket / gift message')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(120);

  const promoInput = new TextInputBuilder()
    .setCustomId('gc_promo')
    .setLabel('Promo Code (optional)')
    .setPlaceholder('Enter discount code if you have one')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(20);

  const expressFee = getExpressFee();
  const expressInput = new TextInputBuilder()
    .setCustomId('gc_express')
    .setLabel(`⚡ Express Queue (+${CURRENCY}${expressFee})? Type YES`)
    .setPlaceholder('Type YES to skip the line, or leave blank')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(5);

  modal.addComponents(
    new ActionRowBuilder().addComponents(recipientInput),
    new ActionRowBuilder().addComponents(noteInput),
    new ActionRowBuilder().addComponents(promoInput),
    new ActionRowBuilder().addComponents(expressInput)
  );

  return interaction.showModal(modal);
}

// Modal submitted -> create private ticket + join queue
async function createGiftCardTicket(interaction) {
  if (hasUnvouchedBuyer(interaction.user.id)) {
    const buyer = getUnvouchedBuyer(interaction.user.id);
    return interaction.reply({
      ...buildUnvouchedBlockEmbed(buyer),
      flags: EPHEMERAL,
    });
  }

  const itemId = interaction.customId.split(':')[1];
  const item = findGiftCard(itemId);
  if (!item || availableGiftCardStock(item) <= 0) {
    return interaction.reply({
      content: 'That Roblox Gift Card item is no longer available or all remaining stock is reserved in open tickets.',
      flags: EPHEMERAL,
    });
  }

  const blocked = blockReason(interaction);
  if (blocked) return interaction.reply({ content: blocked, flags: EPHEMERAL });

  const recipient = (interaction.fields.getTextInputValue('recipient') || '').trim();
  const deliveryNote = (interaction.fields.getTextInputValue('delivery_note') || '').trim();
  const promoCode = (interaction.fields.getTextInputValue('gc_promo') || '').trim();
  const expressVal = (interaction.fields.getTextInputValue('gc_express') || '').trim().toUpperCase();
  const isExpress = expressVal === 'YES' || expressVal === 'Y';

  let price = Number(item.price);
  let promoNote = '';
  let appliedPromo = null;
  let promoDiscount = 0;
  if (promoCode) {
    const res = applyPromoDiscount(promoCode, price, interaction.user.id);
    if (res.error) {
      return interaction.reply({ content: `⚠️ Promo Code Error: ${res.error}`, flags: EPHEMERAL });
    }
    price = res.price;
    promoDiscount = res.discount || 0;
    appliedPromo = res.promo;
    if (appliedPromo) {
      promoNote = ` (Discounted from ${formatPeso(item.price)} via \`${appliedPromo.code}\`)`;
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
  const position = data.queue.length + 1;

  const channel = await createTicketChannel(interaction, position, safeName, 'giftcard');

  let message;
  try {
    const embed = new EmbedBuilder()
      .setAuthor({ name: 'REVÉUX  •  GIFT CARD TICKET' })
      .setTitle('🎁  New Roblox Gift Card Order')
      .setColor(COLOR)
      .setDescription(orderHeadline(`${item.name}  •  Roblox Gift Card`, formatPeso(price) + promoNote + expressNote, '🎁'))
      .setThumbnail(interaction.user.displayAvatarURL())
      .addFields(
        { name: 'Order ID', value: `\`#${orderId}\``, inline: true },
        { name: 'Game', value: 'Roblox Gift Card', inline: true },
        { name: 'Package', value: item.name, inline: true },
        { name: 'Price', value: formatPeso(price) + promoNote + expressNote, inline: true },
        { name: 'Queue Position', value: isExpress ? `#1 ⚡ EXPRESS` : `#${position}`, inline: true },
        { name: 'Recipient', value: `\`\`\`\n${recipient}\n\`\`\``, inline: true }
      );

    if (deliveryNote) {
      embed.addFields({ name: 'Delivery Note', value: `\`\`\`\n${deliveryNote}\n\`\`\``, inline: false });
    }
    embed.addFields({ name: 'Opened by', value: `${interaction.user}` });
    embed.setFooter({ text: `Order #${orderId} • Roblox Gift Card` }).setTimestamp();

    if (isExpress) {
      embed.addFields({
        name: '⚡  Priority Level',
        value: `**VIP EXPRESS QUEUE (+${CURRENCY}${expressFee})** — Prioritized at the front of the line!`,
        inline: false,
      });
    }

    const staffAlert = isExpress
      ? `<@&${STAFF_ROLE_ID}> ⚡ **VIP EXPRESS ORDER** (prioritize immediately!)`
      : `<@&${STAFF_ROLE_ID}>`;

    const ticketMsgOpts = {
      content: `${interaction.user} ${staffAlert}`,
      embeds: [embed],
      components: ticketRows('open', false, true, false, Boolean(isExpress), true),
      allowedMentions: { parse: ['users', 'roles'] },
    };

    const itemImgPath = getGiftCardImagePath(item.imageFile);
    if (itemImgPath) {
      const attName = path.basename(itemImgPath);
      embed.setImage(`attachment://${attName}`);
      ticketMsgOpts.files = [new AttachmentBuilder(itemImgPath, { name: attName })];
    }

    message = await channel.send(ticketMsgOpts);

    await sendPaymentMessage(channel, formatPeso(price), `${item.name} (Roblox Gift Card)`);
  } catch (err) {
    await channel.delete().catch(() => {});
    console.error('Could not initialize gift card ticket:', err);
    return interaction.editReply('⚠️ Could not create your ticket right now. Please try again.');
  }

  // Re-check gift card availability & promo validity right before committing to the queue
  if (availableGiftCardStock(item) <= 0) {
    await channel.delete().catch(() => {});
    return interaction.editReply('⚠️ Sorry! The last available stock for that gift card was just reserved by another ticket.');
  }
  if (appliedPromo) {
    const promoRecheck = applyPromoDiscount(promoCode, Number(item.price), interaction.user.id);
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
    name: recipient,
    username: recipient,
    safeName,
    type: 'giftcard',
    game: 'giftcard',
    gameName: 'Roblox Gift Card',
    label: item.name,
    itemId: item.id,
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
  if (item.stock != null) {
    refreshGiftCardPanel().catch(() => {});
  }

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

  const auditDetails = [{ name: 'Recipient', value: recipient }];
  if (deliveryNote) auditDetails.push({ name: 'Delivery Note', value: deliveryNote });

  logTicketCreated(interaction, {
    channel,
    item: `${item.name}  •  Roblox Gift Card${isExpress ? ' (⚡ Express)' : ''}`,
    price: formatPeso(price),
    details: auditDetails,
  }).then((id) => {
    if (id) {
      entry.auditMessageId = id;
      saveData();
    }
  });

  await refreshQueue(interaction.guild);

  const posText = isExpress ? '**#1 ⚡ EXPRESS**' : `**#${position}**`;
  return interaction.editReply(
    `Your ticket has been created: ${channel}\nYour position in the queue: ${posText}`
  );
}

function buildListPayload() {
  const items = getGiftCards(false);
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('gc_btn_add')
      .setLabel('Add Gift Card Item')
      .setStyle(ButtonStyle.Success)
  );

  if (items.length === 0) {
    return {
      embeds: [
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle('🎁  Roblox Gift Card Items')
          .setDescription(
            'No Roblox Gift Card items are configured yet.\nClick **Add Gift Card Item** below (or run `/giftcard add`) to open the setup window and add an item, price, and picture!'
          ),
      ],
      components: [buttons],
      flags: EPHEMERAL,
    };
  }

  buttons.addComponents(
    new ButtonBuilder()
      .setCustomId('gc_btn_edit')
      .setLabel('Edit Item')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('gc_btn_remove')
      .setLabel('Remove Item')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('gc_btn_post_pick')
      .setLabel(data.giftCardChannelId ? 'Post / Change Channel' : 'Post to Channel')
      .setStyle(ButtonStyle.Secondary)
  );

  const lines = items.map((item, idx) => {
    const picTag = getGiftCardImagePath(item.imageFile) ? '🖼️' : '📄';
    return (
      `\`#${idx + 1}\` ${picTag} **${item.name}** — **${formatPeso(item.price)}** *(${formatStockTag(item)})*` +
      (item.description ? `\n   ↳ *${item.description}*` : '')
    );
  });

  const channelStatus = data.giftCardChannelId
    ? `\n\n📢 **Posted Channel:** <#${data.giftCardChannelId}>`
    : `\n\n📢 **Posted Channel:** *Not posted yet — click **Post to Channel** or run \`/giftcard post\`*`;

  const mainEmbed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🎁  Configured Roblox Gift Card Items')
    .setDescription(lines.join('\n') + channelStatus)
    .setFooter({ text: `${items.length} item(s) • Click a button below to add, edit, remove, or post` })
    .setTimestamp();

  const embeds = [mainEmbed];
  const files = [];
  for (const item of items.slice(0, 25)) {
    if (files.length >= 9) break;
    const imgPath = getGiftCardImagePath(item.imageFile);
    if (!imgPath) continue;
    const attName = path.basename(imgPath);
    files.push(new AttachmentBuilder(imgPath, { name: attName }));
    embeds.push(
      new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(item.name)
        .setDescription(`Price: **${formatPeso(item.price)}** • ${formatStockTag(item)}`)
        .setThumbnail(`attachment://${attName}`)
    );
  }

  return { embeds, files, components: [buttons], flags: EPHEMERAL };
}

// Staff /giftcard command handler
async function runGiftCardCommand(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can manage Roblox Gift Card items.',
      flags: EPHEMERAL,
    });
  }

  const sub = interaction.options.getSubcommand();

  if (sub === 'add') {
    return interaction.showModal(buildGiftCardSetupModal(null));
  }

  if (sub === 'edit') {
    const query = interaction.options.getString('item');
    if (query) {
      const existing = findGiftCard(query);
      if (!existing) {
        return interaction.reply({
          content: `⚠️ Could not find a Roblox Gift Card item matching \`${query}\`.`,
          flags: EPHEMERAL,
        });
      }
      return interaction.showModal(buildGiftCardSetupModal(existing));
    }

    const items = getGiftCards(false);
    if (items.length === 0) {
      return interaction.reply({
        content: 'ℹ️ No Roblox Gift Card items exist yet. Use `/giftcard add` to add one!',
        flags: EPHEMERAL,
      });
    }
    const menu = new StringSelectMenuBuilder()
      .setCustomId('gc_select_edit')
      .setPlaceholder('Choose a Roblox Gift Card item to edit')
      .addOptions(
        items.slice(0, 25).map((g) => ({
          label: g.name.slice(0, 100),
          description: `${formatPeso(g.price)} • ${formatStockTag(g)}`.slice(0, 100),
          value: g.id,
        }))
      );
    return interaction.reply({
      content: '✏️ Select the gift card item you want to edit:',
      components: [new ActionRowBuilder().addComponents(menu)],
      flags: EPHEMERAL,
    });
  }

  if (sub === 'price') {
    const query = interaction.options.getString('item');
    const newPrice = interaction.options.getNumber('price');
    const existing = findGiftCard(query);
    if (!existing) {
      return interaction.reply({
        content: `⚠️ Could not find a Roblox Gift Card item matching \`${query}\`. Use \`/giftcard list\` to see current items.`,
        flags: EPHEMERAL,
      });
    }
    const oldPrice = existing.price;
    existing.price = Math.round(newPrice * 100) / 100;
    existing.updatedAt = Date.now();
    saveData();
    await refreshGiftCardPanel().catch(() => {});

    return interaction.reply({
      content: `✅ Updated **${existing.name}** price: \`${formatPeso(oldPrice)}\` ➔ **${formatPeso(existing.price)}**.`,
      flags: EPHEMERAL,
    });
  }

  if (sub === 'stock') {
    const query = interaction.options.getString('item');
    const stockVal = interaction.options.getInteger('stock');
    const existing = findGiftCard(query);
    if (!existing) {
      return interaction.reply({
        content: `⚠️ Could not find a Roblox Gift Card item matching \`${query}\`.`,
        flags: EPHEMERAL,
      });
    }
    existing.stock = stockVal < 0 ? null : stockVal;
    existing.updatedAt = Date.now();
    saveData();
    await refreshGiftCardPanel().catch(() => {});

    return interaction.reply({
      content: `✅ Updated **${existing.name}** stock to **${formatStockTag(existing)}**.`,
      flags: EPHEMERAL,
    });
  }

  if (sub === 'remove') {
    const query = interaction.options.getString('item');
    const removed = removeGiftCard(query);
    if (!removed) {
      return interaction.reply({
        content: `⚠️ Could not find a Roblox Gift Card item matching \`${query}\`.`,
        flags: EPHEMERAL,
      });
    }
    await refreshGiftCardPanel().catch(() => {});
    return interaction.reply({
      content: `🗑️ Removed **${removed.name}** (${formatPeso(removed.price)}) from Roblox Gift Cards.`,
      flags: EPHEMERAL,
    });
  }

  if (sub === 'list') {
    return interaction.reply(buildListPayload());
  }

  if (sub === 'post') {
    const picked = interaction.options.getChannel('channel');
    const wantPing = interaction.options.getBoolean('ping') || false;

    await interaction.deferReply({ flags: EPHEMERAL });

    let targetChannel = picked;
    if (!targetChannel && data.giftCardChannelId) {
      targetChannel = await client.channels.fetch(data.giftCardChannelId).catch(() => null);
    }
    if (!targetChannel && BUY_CHANNEL_ID) {
      targetChannel = await client.channels.fetch(BUY_CHANNEL_ID).catch(() => null);
    }
    if (!targetChannel) targetChannel = interaction.channel;

    try {
      await postGiftCardPanel(targetChannel, wantPing);
      return interaction.editReply({
        content: `✅ Posted the **Roblox Gift Card Shop** panel in ${targetChannel}!\n*Future edits via \`/giftcard\` will update this message automatically.*`,
      });
    } catch (err) {
      console.error('Could not post gift card panel:', err);
      return interaction.editReply({
        content: `⚠️ Could not post in ${targetChannel}. Check that I have permission to **Send Messages**, **Embed Links**, and **Attach Files** there.`,
      });
    }
  }
}

async function handleAutocomplete(interaction) {
  const focused = (interaction.options.getFocused() || '').toLowerCase();
  const items = getGiftCards(false)
    .filter((g) => g.name.toLowerCase().includes(focused))
    .slice(0, 25)
    .map((g) => ({
      name: `${g.name} (${formatPeso(g.price)} • ${formatStockTag(g)})`.slice(0, 100),
      value: g.id,
    }));
  await interaction.respond(items);
}

// Staff clicks "Put Gift Code" inside a gift card ticket -> opens modal to paste code
async function handlePutGiftCodeButton(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can add the gift card code.',
      flags: EPHEMERAL,
    });
  }

  const saved = (data.giftCardCodes && data.giftCardCodes[interaction.channel.id]) || null;
  const modal = new ModalBuilder()
    .setCustomId('gc_put_code_modal')
    .setTitle('Enter Gift Card Code');

  const codeInput = new TextInputBuilder()
    .setCustomId('gc_code_input')
    .setLabel('Gift Card Code / PIN')
    .setPlaceholder('Paste the Roblox Gift Card code here')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(500);
  if (saved && saved.code) codeInput.setValue(saved.code.slice(0, 500));

  const noteInput = new TextInputBuilder()
    .setCustomId('gc_code_note')
    .setLabel('Instructions / Note (optional)')
    .setPlaceholder('e.g. Redeem at roblox.com/redeem')
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(200);
  if (saved && saved.note) noteInput.setValue(saved.note.slice(0, 200));

  modal.addComponents(
    new ActionRowBuilder().addComponents(codeInput),
    new ActionRowBuilder().addComponents(noteInput)
  );

  return interaction.showModal(modal);
}

// Staff submits gift card code modal -> stores code and notifies customer with Copy button
async function handlePutGiftCodeModal(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can add the gift card code.',
      flags: EPHEMERAL,
    });
  }

  const code = (interaction.fields.getTextInputValue('gc_code_input') || '').trim();
  const note = (interaction.fields.getTextInputValue('gc_code_note') || '').trim();
  if (!code) {
    return interaction.reply({
      content: '⚠️ Please enter a gift card code.',
      flags: EPHEMERAL,
    });
  }

  await interaction.deferReply({ flags: EPHEMERAL });

  if (!data.giftCardCodes || typeof data.giftCardCodes !== 'object') data.giftCardCodes = {};
  data.giftCardCodes[interaction.channel.id] = {
    code,
    note,
    setBy: interaction.user.id,
    setByName: interaction.user.username,
    updatedAt: Date.now(),
  };

  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  if (entry) entry.giftCardCode = code;
  saveData();

  const customerId = (entry && entry.userId) || getCustomerId(interaction.channel);
  const copyRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('gc_copy_code')
      .setLabel('Copy Gift Code')
      .setStyle(ButtonStyle.Success)
  );

  await interaction.channel.send({
    content: customerId ? `<@${customerId}>` : undefined,
    embeds: [
      new EmbedBuilder()
        .setColor(0x00c853)
        .setTitle('🎁  Gift Card Code Ready!')
        .setDescription(
          `${customerId ? `<@${customerId}>, y` : 'Y'}our **Roblox Gift Card code** has been added by ${interaction.user}!\n\n` +
          `Tap **📋 Copy Gift Code** below (or on your order card above) to copy your code cleanly.` +
          (note ? `\n\n📝 **Note:** ${note}` : '')
        )
        .setFooter({ text: 'Redeem at roblox.com/redeem • Keep your code private' })
        .setTimestamp(),
    ],
    components: [copyRow],
    allowedMentions: customerId ? { users: [customerId] } : { parse: [] },
  });

  return interaction.editReply({
    content: '✅ Gift card code saved and customer notified with the **Copy Gift Code** button!',
  });
}

// Customer (or staff) clicks "Copy Gift Code" -> private ephemeral reply with 1-tap copyable code block
async function handleCopyGiftCodeButton(interaction) {
  const customerId = getCustomerId(interaction.channel);
  if (customerId && interaction.user.id !== customerId && !isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only the customer of this ticket or staff can view this gift card code.',
      flags: EPHEMERAL,
    });
  }

  const saved = data.giftCardCodes && data.giftCardCodes[interaction.channel.id];
  const entry = data.queue.find((e) => e.channelId === interaction.channel.id);
  const code = (saved && saved.code) || (entry && entry.giftCardCode) || '';
  const note = (saved && saved.note) || '';

  if (!code) {
    return interaction.reply({
      content: '⏳ Staff has not pasted your gift card code yet. Please wait a moment!',
      flags: EPHEMERAL,
    });
  }

  return interaction.reply({
    content:
      `🎁 **Your Roblox Gift Card Code** *(tap the copy icon on the box below)*:\n` +
      `\`\`\`\n${code}\n\`\`\`` +
      (note ? `📝 **Note:** ${note}\n` : '') +
      `🔗 Redeem at: https://www.roblox.com/redeem`,
    flags: EPHEMERAL,
  });
}

async function handle(interaction) {
  if (interaction.isAutocomplete() && interaction.commandName === 'giftcard') {
    await handleAutocomplete(interaction);
    return true;
  }

  if (interaction.isChatInputCommand() && interaction.commandName === 'giftcard') {
    await runGiftCardCommand(interaction);
    return true;
  }

  if (interaction.isButton()) {
    if (interaction.customId === 'buy_giftcard') {
      await showGiftCardMenu(interaction);
      return true;
    }
    if (interaction.customId === 'gc_put_code') {
      await handlePutGiftCodeButton(interaction);
      return true;
    }
    if (interaction.customId === 'gc_copy_code') {
      await handleCopyGiftCodeButton(interaction);
      return true;
    }
    if (interaction.customId === 'gc_btn_post_pick') {
      if (!isStaff(interaction.member)) {
        await interaction.reply({ content: 'Only staff can post the Roblox Gift Card panel.', flags: EPHEMERAL });
        return true;
      }
      const channelMenu = new ChannelSelectMenuBuilder()
        .setCustomId('gc_select_channel')
        .setPlaceholder('Select the channel where Gift Cards should be posted')
        .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
      await interaction.reply({
        content: '📢 Choose the channel where you want to post the **Roblox Gift Card Shop** panel:',
        components: [new ActionRowBuilder().addComponents(channelMenu)],
        flags: EPHEMERAL,
      });
      return true;
    }
    if (interaction.customId === 'gc_btn_add') {
      if (!isStaff(interaction.member)) {
        await interaction.reply({ content: 'Only staff can manage Roblox Gift Card items.', flags: EPHEMERAL });
        return true;
      }
      await interaction.showModal(buildGiftCardSetupModal(null));
      return true;
    }
    if (interaction.customId === 'gc_btn_edit' || interaction.customId === 'gc_btn_remove') {
      if (!isStaff(interaction.member)) {
        await interaction.reply({ content: 'Only staff can manage Roblox Gift Card items.', flags: EPHEMERAL });
        return true;
      }
      const items = getGiftCards(false);
      if (items.length === 0) {
        await interaction.reply({ content: 'ℹ️ No Roblox Gift Card items exist yet.', flags: EPHEMERAL });
        return true;
      }
      const isEdit = interaction.customId === 'gc_btn_edit';
      const menu = new StringSelectMenuBuilder()
        .setCustomId(isEdit ? 'gc_select_edit' : 'gc_select_remove')
        .setPlaceholder(isEdit ? 'Choose an item to edit' : 'Choose an item to remove')
        .addOptions(
          items.slice(0, 25).map((g) => ({
            label: g.name.slice(0, 100),
            description: `${formatPeso(g.price)} • ${formatStockTag(g)}`.slice(0, 100),
            value: g.id,
          }))
        );
      await interaction.reply({
        content: isEdit ? '✏️ Select the item to edit:' : '🗑️ Select the item to remove:',
        components: [new ActionRowBuilder().addComponents(menu)],
        flags: EPHEMERAL,
      });
      return true;
    }
  }

  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === 'giftcard_pkg') {
      await showGiftCardForm(interaction);
      return true;
    }
    if (interaction.customId === 'gc_select_edit') {
      if (!isStaff(interaction.member)) {
        await interaction.reply({ content: 'Only staff can manage Roblox Gift Card items.', flags: EPHEMERAL });
        return true;
      }
      const item = findGiftCard(interaction.values[0]);
      if (!item) {
        await interaction.reply({ content: 'That item no longer exists.', flags: EPHEMERAL });
        return true;
      }
      await interaction.showModal(buildGiftCardSetupModal(item));
      return true;
    }
    if (interaction.customId === 'gc_select_remove') {
      if (!isStaff(interaction.member)) {
        await interaction.reply({ content: 'Only staff can manage Roblox Gift Card items.', flags: EPHEMERAL });
        return true;
      }
      const removed = removeGiftCard(interaction.values[0]);
      if (removed) await refreshGiftCardPanel().catch(() => {});
      await interaction.update({
        content: removed
          ? `🗑️ Removed **${removed.name}** (${formatPeso(removed.price)}).`
          : 'That item was already removed.',
        components: [],
      });
      return true;
    }
  }

  if (interaction.isChannelSelectMenu() && interaction.customId === 'gc_select_channel') {
    if (!isStaff(interaction.member)) {
      await interaction.reply({ content: 'Only staff can post the Roblox Gift Card panel.', flags: EPHEMERAL });
      return true;
    }
    const targetChannel = interaction.channels.first();
    if (!targetChannel) {
      await interaction.reply({ content: 'Please select a valid text channel.', flags: EPHEMERAL });
      return true;
    }
    await interaction.deferUpdate();
    try {
      await postGiftCardPanel(targetChannel, false);
      await interaction.editReply({
        content: `✅ Posted the **Roblox Gift Card Shop** panel in ${targetChannel}!\n*Any future edits via \`/giftcard\` will update it automatically.*`,
        components: [],
      });
    } catch (err) {
      console.error('Could not post gift card panel:', err);
      await interaction.editReply({
        content: `⚠️ Could not post in ${targetChannel}. Check my permissions there (**Send Messages**, **Embed Links**, **Attach Files**).`,
        components: [],
      });
    }
    return true;
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'gc_put_code_modal') {
      await handlePutGiftCodeModal(interaction);
      return true;
    }
    if (interaction.customId === 'giftcard_item_modal' || interaction.customId.startsWith('giftcard_item_modal:')) {
      await handleGiftCardSetupModal(interaction);
      return true;
    }
    if (interaction.customId.startsWith('giftcard_form:')) {
      await createGiftCardTicket(interaction);
      return true;
    }
  }

  return false;
}

module.exports = { commands, handle, buildGiftCardSetupModal, refreshGiftCardPanel };
