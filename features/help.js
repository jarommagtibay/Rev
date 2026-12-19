// /help -> Interactive Customer Guide with Dropdown Menu by topic (only the user can see it).
// /staffhelp -> Complete cheat sheet of all staff commands and workflow (staff only).
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const { COLOR, CURRENCY, BUY_CHANNEL_ID, SUB_SELLER_CHANNEL_ID, SUB_SELLER_ROLE_ID } = require('../config');
const M = require('../messages');
const {
  data,
  formatPeso,
  getSubSellerStatus,
  setSubSellerStatus,
  getSubSellerRate,
  getSubSellerLedger,
} = require('../core/data');
const { EPHEMERAL, fill, isStaff } = require('../core/helpers');

const STAFF_HELP_CMD = (M.commandNames && M.commandNames.staffhelp) || 'staffhelp';
const SUBSELLER_HELP_CMD = (M.commandNames && M.commandNames.subsellerhelp) || 'subsellerhelp';

function isSubSellerOrStaff(member) {
  if (!member) return false;
  if (isStaff(member)) return true;
  return Boolean(SUB_SELLER_ROLE_ID && member.roles && member.roles.cache.has(SUB_SELLER_ROLE_ID));
}

const commands = [
  new SlashCommandBuilder()
    .setName(M.commandNames.help)
    .setDescription('How to use Reveux and how to order (only you can see it)'),
  new SlashCommandBuilder()
    .setName(STAFF_HELP_CMD)
    .setDescription('Staff only: cheat sheet of all staff commands and ticket workflow'),
  new SlashCommandBuilder()
    .setName(SUBSELLER_HELP_CMD)
    .setDescription('Sub-sellers & staff: easy interactive guide, live stats, and 1-tap controls'),
];

const HELP_CATEGORIES = [
  {
    value: 'overview',
    label: 'Overview & Table of Contents',
    emoji: '📖',
    description: 'Welcome and summary index of all guide topics',
  },
  {
    value: 'how_to_buy',
    label: 'How to Place an Order',
    emoji: '🛒',
    description: 'Step-by-step instructions from ticket to delivery',
  },
  {
    value: 'games',
    label: 'Mobile Games Top-Up',
    emoji: '🎮',
    description: 'Mobile Legends, Honor of Kings & CODM guide',
  },
  {
    value: 'roblox',
    label: 'Roblox Robux Ordering',
    emoji: '🟥',
    description: 'Rates, calculation, avatar preview & delivery',
  },
  {
    value: 'payment',
    label: 'Payment & Receipts',
    emoji: '💳',
    description: 'GCash/Maya payment, receipts, and refund policy',
  },
  {
    value: 'express',
    label: 'Express Priority Pass',
    emoji: '⚡',
    description: 'Skip the waiting line with express delivery (+₱15)',
  },
  {
    value: 'commands',
    label: 'Customer Commands',
    emoji: '💬',
    description: 'Useful commands: /myorder, /history, /calc, /stock',
  },
  {
    value: 'faq',
    label: 'Shop Rules & Good to Know',
    emoji: '📌',
    description: 'Ticket limits, queue info, and staff duty notices',
  },
];

function buildCustomerHelpEmbed(category = 'overview') {
  const buyChannel = BUY_CHANNEL_ID ? `<#${BUY_CHANNEL_ID}>` : 'the buy channel';
  const embed = new EmbedBuilder().setColor(COLOR);

  switch (category) {
    case 'how_to_buy':
      embed
        .setTitle('🛒  Part 1: How to Place an Order')
        .setDescription('Follow these simple steps to place and receive your order smoothly:')
        .addFields(
          {
            name: '1️⃣  Choose What to Buy',
            value: `Go to ${buyChannel} and press the button corresponding to what you want to buy (Roblox or Mobile Games).`,
          },
          {
            name: '2️⃣  Fill Out the Order Form',
            value:
              'Select your desired package or enter the Robux amount, then enter your game IDs or username. You can also apply an optional promo code or express delivery pass.',
          },
          {
            name: '3️⃣  Private Ticket Created',
            value:
              'A private ticket channel opens immediately just for you, displaying your order summary, total price, and live queue position.',
          },
          {
            name: '4️⃣  Pay & Send Receipt',
            value:
              'Staff sends the GCash/Maya QR code and 1-tap copyable number. Once paid, **send your receipt screenshot in the ticket**. *(No receipt = no process!)*',
          },
          {
            name: '5️⃣  Processing & Delivery',
            value:
              'Staff confirms your payment, updates your ticket to Processing, and delivers your item with photo proof.',
          },
          {
            name: '6️⃣  Vouch & Rewards',
            value:
              'Click the **Vouch** button to leave feedback and earn customer loyalty points toward exclusive discounts!',
          }
        )
        .setFooter({ text: 'Part 1 of 7 • Use the dropdown below to explore other topics' });
      break;

    case 'games':
      embed
        .setTitle('🎮  Part 2: Mobile Games Top-Up Guide')
        .setDescription(
          'We provide fast, official ID-based top-ups for Mobile Legends, Honor of Kings, and Call of Duty Mobile:'
        )
        .addFields(
          {
            name: '📱  Mobile Legends: Bang Bang (MLBB)',
            value:
              '• Pick your diamond package or Weekly Diamond Pass directly from the dropdown.\n' +
              '• Fill in your **User ID** and **Zone ID** *(e.g. `12345678 (1234)` found in your MLBB profile)*.',
          },
          {
            name: '👑  Honor of Kings (HOK)',
            value:
              '• Select your Tokens package from the menu.\n' +
              '• Enter your **Player ID** *(copy it from your in-game profile settings)*.',
          },
          {
            name: '🔫  Call of Duty: Mobile (CODM)',
            value:
              '• Select your CP package from the menu.\n' +
              '• Enter your **UID** *(found in your CODM profile tab)*.',
          },
          {
            name: '⚠️  Accuracy Notice',
            value:
              'Always **double-check your IDs** before submitting! Top-ups sent to an incorrect ID provided by the customer cannot be refunded.',
          }
        )
        .setFooter({ text: 'Part 2 of 7 • Use the dropdown below to explore other topics' });
      break;

    case 'roblox':
      embed
        .setTitle('🟥  Part 3: Roblox Robux Ordering')
        .setDescription('Clean, fast, and secure Robux delivered straight to your account:')
        .addFields(
          {
            name: '💎  Stock & Rates',
            value:
              '• View real-time available stock and rate per 100 R$ with `/stock` or on the `#stock` board.\n' +
              '• Use `/calc` to preview the exact PHP price for any custom Robux amount.',
          },
          {
            name: '🛡️  Live Avatar & Profile Verification',
            value:
              'When you type your Roblox username, our bot automatically loads your Roblox Avatar photo and profile link into your ticket. Staff confirms "Is this your avatar?" before sending to prevent typos or wrong accounts!',
          },
          {
            name: '📦  Fulfillment',
            value:
              'Robux is transferred via gamepass, group payout, or private server. Staff provides quick, step-by-step instructions inside your ticket.',
          }
        )
        .setFooter({ text: 'Part 3 of 7 • Use the dropdown below to explore other topics' });
      break;

    case 'payment':
      embed
        .setTitle('💳  Part 4: Payment & Receipts Policy')
        .setDescription('Please review our payment instructions and verification guidelines:')
        .addFields(
          {
            name: '💵  Payment Methods',
            value:
              '• **GCash** & **Maya** accepted.\n' +
              '• Click **Pay to Hixsly** or **Pay to Ysha** in your ticket to receive their QR code and 1-tap mobile copy number.',
          },
          {
            name: '🧾  Receipt Verification (Strict)',
            value:
              '**No receipt = no process!** You must send a clear, full screenshot of your completed transfer in the ticket.',
          },
          {
            name: '🔍  Anti-Fraud Duplicate Detection',
            value:
              'Our system automatically hashes and checks every uploaded payment receipt. Reused or duplicate receipts from past tickets are flagged immediately to staff.',
          },
          {
            name: '⚠️  Force Refund Policy',
            value:
              '**For force refund, 20% of the total will be deducted.** Please be sure of your purchase before paying.',
          }
        )
        .setFooter({ text: 'Part 4 of 7 • Use the dropdown below to explore other topics' });
      break;

    case 'express':
      embed
        .setTitle('⚡  Part 5: Express Priority Pass')
        .setDescription('Need your order immediately? Jump straight to the front of the line!')
        .addFields(
          {
            name: '🚀  How It Works',
            value:
              'When submitting your order in the Buy modal, type **yes** or check the **⚡ Express Delivery (+₱15)** field.',
          },
          {
            name: '🥇  Queue Priority #1',
            value:
              'Your ticket is automatically prioritized ahead of all standard orders and assigned **#1 ⚡ EXPRESS** status.',
          },
          {
            name: '🔔  VIP Staff Notification',
            value:
              'The bot alerts staff with a priority alert: `⚡ VIP EXPRESS ORDER: Handle immediately!` so you get served first.',
          },
          {
            name: '💰  Fee',
            value: 'Only **+₱15** added directly to your ticket payment breakdown.',
          }
        )
        .setFooter({ text: 'Part 5 of 7 • Use the dropdown below to explore other topics' });
      break;

    case 'commands':
      embed
        .setTitle('💬  Part 6: Customer Commands Reference')
        .setDescription('You can use these slash commands anywhere in the server (replies are private to you):')
        .addFields(
          {
            name: '📋  Order & Account Tracking',
            value:
              '• `/myorder` — View your current active order, queue position, and estimated wait time.\n' +
              '• `/history` — View your completed past orders, total spend, and VIP loyalty progress.\n' +
              '• `/find [order] [user] [robloxname]` — Quick-search your order history and receipt details.',
          },
          {
            name: '💎  Stock & Pricing',
            value:
              '• `/stock` — Check current Robux stock level and live rate per 100 R$.\n' +
              '• `/calc [robux] [price]` — Robux price calculator (Robux → PHP or PHP → Robux).\n' +
              '• `/prices [game]` — View the complete price catalog for Robux and all mobile games.',
          },
          {
            name: '📖  Help Center',
            value: '• `/help` — Opens this interactive topic guide anytime.',
          }
        )
        .setFooter({ text: 'Part 6 of 7 • Use the dropdown below to explore other topics' });
      break;

    case 'faq':
      embed
        .setTitle('📌  Part 7: Shop Rules & Good to Know')
        .setDescription('Helpful policies to keep your ordering experience fast and pleasant:')
        .addFields(
          {
            name: '🎫  One Ticket at a Time',
            value:
              'Customers are limited to **1 active ticket** at a time. Finish or close your current ticket before opening another.',
          },
          {
            name: '⏳  Queue & Hold System',
            value:
              'Orders are served in order. If you need to step away, staff can place your ticket on **Hold** and resume when you return without losing your place.',
          },
          {
            name: '🌙  Staff Shift Mode (/duty)',
            value:
              'If staff members are taking a break or off-duty, an **Off-Duty Notice** will appear in new tickets. Your spot is reserved in the queue, and staff will send the payment QR code as soon as they return!',
          },
          {
            name: '🔒  Transcript Archives',
            value:
              'Upon completion, a complete HTML transcript of your ticket is archived for customer safety and order history.',
          }
        )
        .setFooter({ text: 'Part 7 of 7 • Use the dropdown below to explore other topics' });
      break;

    case 'overview':
    default:
      embed
        .setTitle('📖  Revéux Customer Help Center')
        .setDescription(
          `Welcome to **Revéux Shop**! Go to ${buyChannel} to start an order.\n\n` +
          '**Select a topic from the dropdown menu below** to read specific details:\n\n' +
          '• 🛒 **Part 1:** How to Place an Order\n' +
          '• 🎮 **Part 2:** Mobile Games Top-Up (MLBB, HOK, CODM)\n' +
          '• 🟥 **Part 3:** Roblox Robux Ordering & Avatar Preview\n' +
          '• 💳 **Part 4:** Payment & Receipts Policy\n' +
          '• ⚡ **Part 5:** Express Priority Pass (+₱15)\n' +
          '• 💬 **Part 6:** Customer Commands Reference\n' +
          '• 📌 **Part 7:** Shop Rules & Good to Know'
        )
        .setFooter({ text: 'Select any part from the dropdown menu below to view its guide' });
      break;
  }

  return embed;
}

function buildStaffHelpEmbed() {
  const c = M.commandNames;
  const editCmd = c.editorder || 'edit';

  return new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🛡️  Revéux Staff Command & Workflow Cheat Sheet')
    .setDescription(
      'Here is the complete reference of all staff commands and ticket controls so your team never gets confused!'
    )
    .addFields(
      {
        name: '🛒  Shop & Stock Management',
        value:
          '• `/config set [stock] [subseller_stock] [rate] [item] [item_price]` — Set shop/sub-seller Robux stock, rate, or Gift Card items\n' +
          '• `/giftcard <add|edit|price|stock|remove|list|post>` — Manage Roblox Gift Card items (with picture window) & post to any channel\n' +
          `• \`/${c.shop} <open|close> [reason]\` — Open or close the shop (posts banner & pings ping role)\n` +
          `• \`/${c.publicstock}\` — Post or refresh the live public Robux stock board in \`#stock\`\n` +
          `• \`/${c.buy}\` — Post the main Buy panel with game buttons and Roblox in \`#buy\`\n` +
          `• \`/${c.prices} [game] [public:true/false]\` — View price catalog or post it publicly\n` +
          '• `/flashdrop <start|stop|status>` — Launch or manage limited-time flash sales in `#daily-sale`',
      },
      {
        name: '🎫  Inside Tickets: Order Workflow',
        value:
          `• \`/${c.paymentreceived}\` — Mark payment as received *(or click **Payment Received** button)*\n` +
          `• \`/${c.processing}\` — Mark order as processing *(or click **Processing** button)*\n` +
          `• \`/${c.sent} [proof]\` — Mark order sent & attach up to 10 proof photos *(or click **Sent** button)*\n` +
          `• \`/${editCmd}\` — Edit Robux amount or switch game package/price *(or click **Edit Order** button)*\n` +
          `• \`/${c.closeticket}\` — Archives full HTML transcript to \`#ticket-logs\` and deletes channel *(or click **Close Ticket** button)*`,
      },
      {
        name: '⏸️  Queue & Hold Controls',
        value:
          `• \`/${c.hold}\` — Put customer on hold (pauses queue position, renames channel to \`hold-name\`)\n` +
          `• \`/${c.unhold}\` — Resume customer back to their active queue position\n` +
          `• \`/${c.move} <position>\` — Move a ticket manually to a specific position in the queue\n` +
          `• \`/${c.queue}\` — View the list of all active orders in the queue\n` +
          `• \`/${c.next}\` — View who is currently next in line`,
      },
      {
        name: '🔘  Ticket Buttons Quick Guide',
        value:
          `• **Pay to Hixsly / Ysha / Pay with Giyu:** Sends payee's QR code and 1-tap mobile copyable payment number\n` +
          `• **Copy Info:** Modal popup with account/username/game IDs for 1-tap copy on mobile\n` +
          `• **Hold / Resume:** 1-click red button to pause or resume queue position\n` +
          `• **Upgrade to Express:** Lets buyer/staff bump a normal ticket to Express (+₱15)\n` +
          `• **Complete Order:** Finishes order, posts receipt to \`#receipts\`, and records shop stats\n` +
          `• **Close Ticket:** Generates HTML transcript for \`#ticket-logs\` and deletes channel (staff only)`,
      },
      {
        name: '🤝  Shop Stock & Sub-Seller Controls',
        value:
          '• `/config <view|set>` — Update shop stock, sub-seller stock, rate, express fee, low stock & reserved\n' +
          '• `/shopstock <on|off|status>` — Turn shop stock ON or OFF (even when stock > 0)\n' +
          '• `/statschannels <setup|refresh|status|remove>` — Live auto-updating sidebar stat voice channels (all stocks & rates)\n' +
          '• `/subseller [seller] [payout] [note]` — Forward buyer order to sub-seller channel\n' +
          '• `/mystock <view|set|add|remove|rate|roster>` — Sub-seller stock, self-set rate (+₱2 buyer markup) & live roster\n' +
          '• `/subduty <ready|busy|offline|view> [seller]` — Sub-seller availability & staff offline control\n' +
          '• `/payouts <view|rate|default_rate|settle|reset>` & `/mypayout` — Sub-seller rates, unpaid payouts & profit margins',
      },
      {
        name: '🔍  AI, Lookup & Receipt Tools',
        value:
          '• `/concierge <setup|status|post-welcome|test-hype>` & `/ask` — Rev AI Shop Concierge & big-order hype\n' +
          '• `/card [user]` — Collectible VIP Buyer Card PNG\n' +
          '• `/find [order] [user] [robloxname]` — Look up orders, receipts, and customer details\n' +
          '• `/searchlogs <query>` — Search closed ticket transcripts using natural language\n' +
          '• `/handoff [public]` & `/copilot [focus]` — AI ticket handoff summary & 1-click reply copilot\n' +
          '• `/announce <topic> [channel] [ping]` — AI promo/flash drop writer with preview & post\n' +
          '• `/checkreceipt` & `/addpayment <amount> [note]` — Receipt scan details & split payment tracking',
      },
      {
        name: '🛡️  Staff Operations & Moderation',
        value:
          '• `/afk <set|off|status> [reason]` — Step away with auto-reply in tickets\n' +
          '• `/duty <on|off|status> [note]` — Toggle staff on/off duty status\n' +
          '• `/staffstats` — Leaderboard of processed, sent, and completed orders\n' +
          '• `/report [today|week|all]` — Revenue, sales volume, and star rating report\n' +
          '• `/promo <create|delete|list|give>` — Manage or give promo codes in tickets\n' +
          '• `/remind <receipt|vouch|details> [note]` — Pin a customer reminder to bottom\n' +
          '• `/note <text>` — Pin an internal staff note to bottom\n' +
          '• `/blacklist <add|remove|list>` — Block or unblock users from opening tickets',
      }
    )
    .setFooter({ text: 'Staff only cheat sheet • Reveux Shop' })
    .setTimestamp();
}

const SUBSELLER_STATUS_META = {
  ready: { emoji: '🟢', label: 'Ready' },
  busy: { emoji: '🟡', label: 'Busy' },
  offline: { emoji: '🌙', label: 'Offline' },
};

const SUBSELLER_HELP_TOPICS = [
  {
    value: 'quickstart',
    label: 'Quick Start (4 Easy Steps)',
    emoji: '🚀',
    description: 'Simple step-by-step guide from stock to payout',
  },
  {
    value: 'stock_duty',
    label: 'Stock & Availability Status',
    emoji: '📦',
    description: 'How /mystock, /subduty, and targeted pings work',
  },
  {
    value: 'claiming',
    label: 'Claiming, Splits & Delivery',
    emoji: '🧩',
    description: 'Copy Info, Claim, Claim Partial, and Sent buttons',
  },
  {
    value: 'payouts',
    label: 'My Payouts & Earnings',
    emoji: '💰',
    description: 'How supplier rates, pending payouts & settlements work',
  },
];

function buildSubSellerHelpPayload(user, member, topic = 'quickstart') {
  const userId = user.id;
  const staff = isStaff(member);
  const balObj = data.subSellerBalances && data.subSellerBalances[userId];
  const ownStock = balObj ? Math.max(0, Number(balObj.stock) || 0) : 0;
  const st = getSubSellerStatus(userId);
  const stMeta = SUBSELLER_STATUS_META[st.status] || SUBSELLER_STATUS_META.ready;
  const [ledger] = getSubSellerLedger(userId);
  const rateInfo = getSubSellerRate(userId);
  const pendingPayout = ledger ? ledger.pendingPayout : 0;
  const pendingOrders = ledger ? ledger.pendingOrders : 0;
  const rateText =
    rateInfo.ratePer100 != null ? `${CURRENCY}${rateInfo.ratePer100}/100 R$` : 'Not set';
  const subChan = SUB_SELLER_CHANNEL_ID ? `<#${SUB_SELLER_CHANNEL_ID}>` : 'the sub-seller channel';

  const statusBanner =
    `> ${stMeta.emoji} **Status:** \`${stMeta.label}\`  •  📦 **My Stock:** \`${ownStock.toLocaleString()} R$\`\n` +
    `> 💰 **Pending Payout:** \`${formatPeso(pendingPayout)}\` *(${pendingOrders} orders)*  •  🏷️ **Rate:** \`${rateText}\``;

  const embed = new EmbedBuilder().setColor(COLOR).setTimestamp();

  switch (topic) {
    case 'stock_duty':
      embed
        .setTitle('📦  Sub-Seller Guide: Stock & Availability')
        .setDescription(`${statusBanner}\n\nKeep your stock and status updated so the bot only pings you when you're free and have enough Robux!`)
        .addFields(
          {
            name: '📦  Updating Your Stock & Rate (2 Easy Ways)',
            value:
              '• **Easiest (1 Tap):** Tap **Update Stock & Rate** right below (or on the Live Stock Roster) to set both your Robux stock and your rate per 100 R$ in one popup!\n' +
              '• **Commands:** `/mystock set <amount>`, `/mystock rate <rate>` *(shop adds +₱2 for buyers automatically)*, `/mystock add/remove/view`.',
          },
          {
            name: '🟢  Availability Status (No More Spam Pings)',
            value:
              '• **`🟢 Ready`** — You get pinged first and shown to buyers.\n' +
              '• **`🟡 Busy`** — Only pinged if no `Ready` seller has enough stock.\n' +
              '• **`🌙 Offline`** *(Staff only)* — Staff can turn any sub-seller offline (`/subduty offline @seller`) to hide their stock from buyers & pings while away.\n' +
              '• Tap **Switch Status** below or run `/subduty ready|busy [note]`.',
          }
        )
        .setFooter({ text: 'Tip: Use the buttons below so you never have to type commands!' });
      break;

    case 'claiming':
      embed
        .setTitle('🧩  Sub-Seller Guide: Claiming, Splits & Delivery')
        .setDescription(`${statusBanner}\n\nEverything you need to know about the buttons on order cards in ${subChan}:`)
        .addFields(
          {
            name: '1️⃣  Copy Info',
            value: 'Opens a clean mobile-friendly popup with the buyer’s **Username**, **Account Name**, **Robux**, and **Price** so you can tap & copy fast.',
          },
          {
            name: '2️⃣  Claim / Unclaim (Full Order)',
            value: 'Tap **Claim** to lock the order to yourself so nobody else double-sends. Tap **Unclaim** if you need to let someone else take it.',
          },
          {
            name: '3️⃣  Claim Partial (Big Orders Split)',
            value:
              'If an order is bigger than your stock (e.g. `1,500 R$` and you have `1,000 R$`):\n' +
              '• Tap **Claim Partial** and enter `1000` — another seller can claim the remaining `500`!\n' +
              '• Each seller taps **Send My Split** with their own proof screenshot. The buyer’s ticket finishes automatically at 100%.',
          },
          {
            name: '4️⃣  Sent / Send My Split',
            value: 'Attach your delivery proof screenshot(s). The bot **automatically** sends proof to the buyer’s ticket, deducts your `/mystock`, and logs your payout!',
          }
        )
        .setFooter({ text: 'Always double-check the exact @username before sending Robux' });
      break;

    case 'payouts': {
      const recentUnpaid = (ledger?.unsettledEntries || [])
        .slice(-5)
        .reverse()
        .map((p) => {
          const amtText = p.rateMissing ? '*No rate set*' : `**${formatPeso(p.payoutAmount)}**`;
          return `• \`#${p.orderId}\` — ${p.robuxAmount.toLocaleString()} R$ → ${amtText}`;
        });

      embed
        .setTitle('💰  Sub-Seller Guide: Payouts & Earnings')
        .setDescription(`${statusBanner}\n\nEvery time you click **Sent** or **Send My Split**, your payout is calculated and saved automatically.`)
        .addFields(
          {
            name: '📒  How Payouts Work',
            value:
              '• Staff sets your supplier rate per `100 R$` (or a manual payout per order).\n' +
              '• Run `/mypayout` anytime (or tap **My Payouts** below) to see your pending total and history.\n' +
              '• When staff pays you via `/payouts settle`, your pending balance resets to `₱0` and you receive a payout slip DM.',
          },
          {
            name: '🧾  Your Latest Unsettled Orders',
            value: recentUnpaid.length > 0 ? recentUnpaid.join('\n') : '*No unsettled orders right now!*',
          },
          {
            name: '✅  Lifetime Settled',
            value: `**${formatPeso(ledger?.settledPayout || 0)}** across \`${ledger?.settledOrders || 0}\` orders (${(ledger?.settledRobux || 0).toLocaleString()} R$)`,
          }
        )
        .setFooter({ text: 'Run /mypayout for full settlement history' });
      break;
    }

    case 'staff_tools':
      embed
        .setTitle('🛡️  Staff Sub-Seller Controls')
        .setDescription(`${statusBanner}\n\nStaff commands for dispatching, stock roster, rates, and settling payouts:`)
        .addFields(
          {
            name: '📤  Dispatch & Live Roster',
            value:
              '• `/subseller [seller] [payout] [note]` — Forward a ticket to the sub-seller channel\n' +
              '• `/mystock roster` — Post or repost the live auto-updating Sub-Seller Stock Roster\n' +
              '• `/config set subseller_stock:<amt> [subseller:@user]` — Adjust a sub-seller’s stock manually',
          },
          {
            name: '💸  Rates, Offline Control & Settlements',
            value:
              '• `/shopstock <on|off|status>` — Turn shop stock ON or OFF (shows unavailable when OFF)\n' +
              '• `/subduty offline|ready seller:@user` — Turn any sub-seller OFF/ON (hides offline seller from board & buyers)\n' +
              '• `/payouts rate seller:@user rate_per_100:<₱>` — Set a sub-seller’s supplier rate (+₱2 added for buyers)\n' +
              '• `/payouts default_rate rate_per_100:<₱>` — Set fallback supplier rate\n' +
              '• `/payouts view [seller:@user]` — View unpaid balances & shop profit margins\n' +
              '• `/payouts settle` or `/payouts reset` — Clear/reset pending payout to ₱0 when paid',
          }
        )
        .setFooter({ text: 'Staff-only section • Revéux Shop' });
      break;

    case 'quickstart':
    default:
      embed
        .setTitle('🤝  Revéux Sub-Seller Quick Hub')
        .setDescription(
          `${statusBanner}\n\n` +
            `**How it works in 4 easy steps:**\n` +
            `**1.** Tap **Update Stock** below so the bot knows how much Robux you have.\n` +
            `**2.** Keep your status on **🟢 Ready** (tap **Switch Status** when busy or going offline).\n` +
            `**3.** When pinged in ${subChan}, tap **Claim** *(or **Claim Partial** for big orders)* → **Copy Info** → send the Robux.\n` +
            `**4.** Tap **Sent** *(or **Send My Split**)* and upload proof — your stock deducts & your payout logs automatically!`
        )
        .addFields(
          {
            name: '💬  Zero-Command Quick Updates (Type in Sub-Seller Channel!)',
            value:
              '• `500 @ 40` — Set stock to **500 R$** & your rate to **₱40/100** *(buyers pay ₱42)*\n' +
              '• `+300` or `-200` — Add or subtract Robux from your stock\n' +
              '• `stock 500` or `500 r$` — Set exact stock • `@40` — Set rate only\n' +
              '• `ready` / `busy` — Switch status • `mystock` / `mypayout` — Quick check',
          },
          {
            name: '⌨️  Handy Commands (Optional — buttons below do it faster!)',
            value:
              '• `/mystock view|set|add|remove|rate` — Manage your Robux stock & rate\n' +
              '• `/subduty ready|busy` — Set availability status *(staff controls offline)*\n' +
              '• `/mypayout` — View pending payout earnings & settled slips\n' +
              `• \`/${SUBSELLER_HELP_CMD}\` — Re-open this hub anytime`,
          }
        )
        .setFooter({ text: 'Use the dropdown for detailed guides, or tap a quick button below!' });
      break;
  }

  const options = [...SUBSELLER_HELP_TOPICS];
  if (staff) {
    options.push({
      value: 'staff_tools',
      label: 'Staff Sub-Seller Controls',
      emoji: '🛡️',
      description: 'Dispatch, roster, supplier rates & settling payouts',
    });
  }

  const menuRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('subseller_help_select')
      .setPlaceholder('📂 Pick a sub-seller topic...')
      .addOptions(
        options.map((opt) => ({
          label: opt.label,
          value: opt.value,
          description: opt.description,
          emoji: opt.emoji,
          default: opt.value === topic,
        }))
      )
  );

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('subseller_roster_mystock')
      .setLabel('📦 Update Stock & Rate')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`subseller_help_duty:${topic}`)
      .setLabel(`🔄 Status: ${stMeta.emoji} ${stMeta.label}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('subseller_help_payout')
      .setLabel('💰 My Payouts')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`subseller_help_refresh:${topic}`)
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [menuRow, actionRow], flags: EPHEMERAL };
}

async function runSubSellerHelp(interaction, topic = 'quickstart') {
  if (!isSubSellerOrStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only sub-sellers or staff can use `/subsellerhelp`.',
      flags: EPHEMERAL,
    });
  }

  const payload = buildSubSellerHelpPayload(interaction.user, interaction.member, topic);
  if (interaction.isButton() || interaction.isStringSelectMenu()) {
    return interaction.update(payload);
  }
  return interaction.reply(payload);
}

function buildHelpComponents(category = 'overview', isUserStaff = false, isUserSubSeller = false) {
  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId('help_category_select')
    .setPlaceholder('📂 Select a guide topic...')
    .addOptions(
      HELP_CATEGORIES.map((cat) => ({
        label: cat.label,
        value: cat.value,
        description: cat.description,
        emoji: cat.emoji,
        default: cat.value === category,
      }))
    );

  const rows = [new ActionRowBuilder().addComponents(selectMenu)];

  const extraRow = new ActionRowBuilder();
  if (isUserStaff) {
    extraRow.addComponents(
      new ButtonBuilder()
        .setCustomId('view_staff_help')
        .setLabel('View Staff Commands')
        .setStyle(ButtonStyle.Danger)
    );
  }
  if (isUserSubSeller) {
    extraRow.addComponents(
      new ButtonBuilder()
        .setCustomId('view_subseller_help')
        .setLabel('Sub-Seller Hub')
        .setStyle(ButtonStyle.Primary)
    );
  }
  if (extraRow.components.length > 0) {
    rows.push(extraRow);
  }

  return rows;
}

async function runHelp(interaction, category = 'overview') {
  const staff = isStaff(interaction.member);
  const subSeller = isSubSellerOrStaff(interaction.member);
  const embed = buildCustomerHelpEmbed(category);
  const components = buildHelpComponents(category, staff, subSeller);

  const response = { embeds: [embed], components, flags: EPHEMERAL };
  if (interaction.isButton() || interaction.isStringSelectMenu()) {
    return interaction.update(response);
  }
  return interaction.reply(response);
}

async function runStaffHelp(interaction) {
  if (!isStaff(interaction.member)) {
    return interaction.reply({
      content: 'Only staff can view the staff command list.',
      flags: EPHEMERAL,
    });
  }

  const embed = buildStaffHelpEmbed();
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('view_customer_help')
      .setLabel('View Customer Guide')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('view_subseller_help')
      .setLabel('Sub-Seller Hub')
      .setStyle(ButtonStyle.Primary)
  );

  const response = { embeds: [embed], components: [row], flags: EPHEMERAL };
  if (interaction.isButton()) {
    return interaction.update(response);
  }
  return interaction.reply(response);
}

async function handle(interaction) {
  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === M.commandNames.help) {
      await runHelp(interaction, 'overview');
      return true;
    }
    if (interaction.commandName === STAFF_HELP_CMD) {
      await runStaffHelp(interaction);
      return true;
    }
    if (interaction.commandName === SUBSELLER_HELP_CMD) {
      await runSubSellerHelp(interaction, 'quickstart');
      return true;
    }
  }

  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === 'help_category_select') {
      const selected = interaction.values[0] || 'overview';
      await runHelp(interaction, selected);
      return true;
    }
    if (interaction.customId === 'subseller_help_select') {
      const selected = interaction.values[0] || 'quickstart';
      await runSubSellerHelp(interaction, selected);
      return true;
    }
  }

  if (interaction.isButton()) {
    if (interaction.customId === 'view_staff_help') {
      await runStaffHelp(interaction);
      return true;
    }
    if (interaction.customId === 'view_customer_help') {
      await runHelp(interaction, 'overview');
      return true;
    }
    if (interaction.customId === 'view_subseller_help') {
      await runSubSellerHelp(interaction, 'quickstart');
      return true;
    }
    if (interaction.customId === 'open_subseller_help') {
      if (!isSubSellerOrStaff(interaction.member)) {
        await interaction.reply({ content: 'Only sub-sellers or staff can open the Sub-Seller Hub.', flags: EPHEMERAL });
        return true;
      }
      await interaction.reply(buildSubSellerHelpPayload(interaction.user, interaction.member, 'quickstart'));
      return true;
    }
    if (interaction.customId === 'subseller_help_payout') {
      await runSubSellerHelp(interaction, 'payouts');
      return true;
    }
    if (interaction.customId.startsWith('subseller_help_refresh:')) {
      const topic = interaction.customId.split(':')[1] || 'quickstart';
      await runSubSellerHelp(interaction, topic);
      return true;
    }
    if (interaction.customId.startsWith('subseller_help_duty:')) {
      if (!isSubSellerOrStaff(interaction.member)) {
        await interaction.reply({ content: 'Only sub-sellers or staff can toggle status.', flags: EPHEMERAL });
        return true;
      }
      const staffUser = isStaff(interaction.member);
      const topic = interaction.customId.split(':')[1] || 'quickstart';
      const cur = getSubSellerStatus(interaction.user.id).status;
      if (!staffUser && cur === 'offline') {
        await interaction.reply({
          content: '🌙 Your status is currently **Offline** (set by staff). Ask staff to turn you back online with `/subduty ready`.',
          flags: EPHEMERAL,
        });
        return true;
      }
      const order = staffUser ? ['ready', 'busy', 'offline'] : ['ready', 'busy'];
      const next = order[(order.indexOf(cur) + 1) % order.length];
      setSubSellerStatus(interaction.user.id, interaction.user.username, next, '');
      try {
        require('./subseller').refreshSubSellerRoster().catch(() => {});
        require('./stock').postStockBoard().catch(() => {});
      } catch {}
      await runSubSellerHelp(interaction, topic);
      return true;
    }
  }

  return false;
}

module.exports = { commands, handle };
