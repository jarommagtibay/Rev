// Live rotating Discord Bot Status / Presence (Member List)
// Shows real-time shop open/closed status, shop stock & rate, sub-seller total stock,
// ALL active rates (shop + every online sub-seller +₱2 rate), and completed orders.
const { ActivityType, Events } = require('discord.js');
const client = require('./client');
const { data, formatPeso, getSubSellerListings } = require('./data');
const { availableStock, availableSubSellerStock } = require('./queue');

const ROTATE_INTERVAL_MS = 30 * 1000; // Rotate slide every 30 seconds
const MIN_UPDATE_GAP_MS = 5 * 1000; // Prevent gateway spam on rapid edits

let slideIndex = 0;
let lastAppliedAt = 0;
let rotateTimer = null;
let pendingTimer = null;

function clampStatusText(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= 128) return clean;
  return `${clean.slice(0, 125)}...`;
}

function formatRatesList(rates, maxLen = 45) {
  const parts = [];
  for (let i = 0; i < rates.length; i += 1) {
    const token = `₱${formatPeso(rates[i])}`;
    const remaining = rates.length - i - 1;
    const candidate = [...parts, token].join(', ') + (remaining > 0 ? ` +${remaining}` : '');
    if (candidate.length > maxLen && parts.length > 0) {
      return `${parts.join(', ')} +${rates.length - i}`;
    }
    parts.push(token);
  }
  return parts.join(', ');
}

function buildPresenceSlides() {
  const listings = getSubSellerListings(null);
  const availShop = availableStock();
  const availSub = availableSubSellerStock();
  const shopOn = data.shopStockEnabled !== false;
  const shopRate = Number(data.rate) || 0;
  const uniqueSubRates = [
    ...new Set(
      listings
        .map((l) => Number(l.customerRate))
        .filter((r) => Number.isFinite(r) && r > 0)
    ),
  ].sort((a, b) => a - b);

  const slides = [];

  // Slide 1: Shop Open/Closed + Shop Stock & Rate
  if (!data.shopOpen) {
    slides.push('🔴 Shop: CLOSED • Check back soon!');
  } else if (!shopOn) {
    slides.push(
      availSub > 0
        ? `🟢 OPEN • Shop Stock: OFF | Sub: ${availSub.toLocaleString()} R$`
        : '🟢 OPEN • Shop Stock: OFF'
    );
  } else if (shopRate > 0) {
    slides.push(`🟢 OPEN • Shop: ${availShop.toLocaleString()} R$ (₱${formatPeso(shopRate)}/100)`);
  } else {
    slides.push(`🟢 OPEN • Shop: ${availShop.toLocaleString()} R$`);
  }

  // Slide 2: Sub-Seller Stock + All Sub-Seller Rates (or Shop Rate if no sub-sellers)
  if (availSub > 0 || uniqueSubRates.length > 0) {
    const ratesPart = uniqueSubRates.length > 0 ? ` • ${formatRatesList(uniqueSubRates, 50)}` : '';
    slides.push(`🤝 Sub-Sellers: ${availSub.toLocaleString()} R$${ratesPart}`);
  } else if (shopOn && shopRate > 0) {
    slides.push(`💰 Rate: ₱${formatPeso(shopRate)}/100 • ${availShop.toLocaleString()} R$ Free`);
  }

  // Slide 3: Combined All Active Rates when both Shop & Sub-Sellers are active
  if (shopOn && shopRate > 0 && uniqueSubRates.length > 0) {
    slides.push(`💰 All Rates: Shop ₱${formatPeso(shopRate)} | Sub ${formatRatesList(uniqueSubRates, 55)}`);
  }

  // Slide 4: Orders & Queue
  const totalOrders = Number(data.totalOrders) || 0;
  const queueLen = Array.isArray(data.queue) ? data.queue.length : 0;
  if (queueLen > 0) {
    slides.push(`⭐ ${totalOrders.toLocaleString()} Orders Done • ${queueLen} in Queue`);
  } else {
    slides.push(`⭐ ${totalOrders.toLocaleString()} Orders Done • /stock & /buy`);
  }

  return slides.map(clampStatusText);
}

function resolveBotStatus() {
  if (!data.shopOpen) return 'dnd'; // ⛔ Red dot when shop is closed
  if (data.shopStockEnabled === false) return 'idle'; // 🌙 Yellow dot when shop stock is OFF (sub-sellers only)
  return 'online'; // 🟢 Green dot when shop is open
}

function applyPresenceNow(advance = false) {
  if (!client.isReady() || !client.user) return;
  const slides = buildPresenceSlides();
  if (slides.length === 0) return;

  if (advance) {
    slideIndex = (slideIndex + 1) % slides.length;
  } else if (slideIndex >= slides.length) {
    slideIndex = 0;
  }

  const text = slides[slideIndex];
  const status = resolveBotStatus();

  try {
    client.user.setPresence({
      status,
      activities: [
        {
          name: text,
          type: ActivityType.Custom,
          state: text,
        },
      ],
    });
    lastAppliedAt = Date.now();
  } catch (err) {
    console.error('Could not update bot presence:', err.message || err);
  }
}

function refreshBotPresence({ resetSlide = false } = {}) {
  if (!client.isReady() || !client.user) return;
  if (resetSlide) slideIndex = 0;

  const elapsed = Date.now() - lastAppliedAt;
  if (elapsed >= MIN_UPDATE_GAP_MS) {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    applyPresenceNow(false);
    return;
  }

  if (!pendingTimer) {
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      applyPresenceNow(false);
    }, MIN_UPDATE_GAP_MS - elapsed + 250);
  }
}

function startBotPresence() {
  applyPresenceNow(false);
  if (rotateTimer) return;
  rotateTimer = setInterval(() => {
    applyPresenceNow(true);
  }, ROTATE_INTERVAL_MS);
}

client.once(Events.ClientReady, () => {
  setTimeout(() => {
    startBotPresence();
  }, 3000);
});

module.exports = {
  refreshBotPresence,
  startBotPresence,
};
