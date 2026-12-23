// Collectible VIP Buyer Card & Verified Vouch Spotlight PNG generators (@napi-rs/canvas + Embed fallback)
const crypto = require('crypto');
const { AttachmentBuilder, EmbedBuilder } = require('discord.js');
const { COLOR, CURRENCY } = require('../config');

// Lazy-load @napi-rs/canvas so native Skia bindings are only loaded into RAM when a card is drawn
let _canvasLoaded = false;
let _canvasPkg = null;
function getCanvasPkg() {
  if (!_canvasLoaded) {
    _canvasLoaded = true;
    try {
      _canvasPkg = require('@napi-rs/canvas');
    } catch {
      _canvasPkg = null;
    }
  }
  return _canvasPkg;
}

function roundRect(ctx, x, y, width, height, radius) {
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
  const str = String(text || '');
  if (ctx.measureText(str).width <= maxWidth) return str;
  let t = str;
  while (t.length > 0 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
  return t + '…';
}

function wrapText(ctx, text, maxWidth, maxLines = 3) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);

  // Truncate last line if overflowed
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = fitText(ctx, lines[maxLines - 1], maxWidth - 10);
  }
  return lines;
}

async function drawCircleAvatar(ctx, url, cx, cy, radius, borderColor, lineWidth = 3) {
  const canvasPkg = getCanvasPkg();
  if (!canvasPkg || !canvasPkg.loadImage || !url) return false;
  try {
    const img = await canvasPkg.loadImage(url);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(img, cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.restore();

    ctx.strokeStyle = borderColor;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates a collectible 860x480 VIP Buyer Card PNG.
 */
async function generateVipBuyerCard({
  userId,
  username,
  displayName,
  avatarUrl,
  robloxAvatarUrl,
  robloxUsername,
  buyerTitle,
  stats,
}) {
  const s = stats || {};
  const rank = s.rank || { name: 'NEWCOMER', accent: '#e63946', accentSoft: '#3a0a10' };
  const totalOrders = Number(s.totalOrders) || 0;
  const totalRobux = Number(s.totalRobux) || 0;
  const totalSpent = Number(s.totalSpent) || 0;
  const fastestText = s.fastestMinutes != null ? `${s.fastestMinutes}m ⚡` : '—';
  const favoriteText = s.favoriteCategory || 'None yet';
  const loyaltyProgress = totalOrders % 5;
  const loyaltyMilestones = Math.floor(totalOrders / 5);
  const serial = crypto
    .createHash('md5')
    .update(String(userId || username || 'rev'))
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();

  const canvasPkg = getCanvasPkg();
  if (canvasPkg && canvasPkg.createCanvas) {
    const { createCanvas, loadImage } = canvasPkg;
    try {
      const W = 860;
      const H = 480;
      const PAD = 34;
      const canvas = createCanvas(W, H);
      const ctx = canvas.getContext('2d');

      const BG = '#0b0b0e';
      const PANEL = '#131318';
      const TILE = '#1a1a22';
      const RED = '#c8102e';
      const WHITE = '#f8fafc';
      const MUTED = '#94a3b8';
      const DIM = '#475569';

      // Base card + subtle gradient
      roundRect(ctx, 0, 0, W, H, 18);
      ctx.fillStyle = BG;
      ctx.fill();

      const grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, 'rgba(200, 16, 46, 0.16)');
      grad.addColorStop(0.55, 'rgba(15, 15, 20, 0)');
      grad.addColorStop(1, 'rgba(245, 158, 11, 0.12)');
      roundRect(ctx, 0, 0, W, H, 18);
      ctx.fillStyle = grad;
      ctx.fill();

      // Diagonal holographic accent stripe
      ctx.save();
      roundRect(ctx, 0, 0, W, H, 18);
      ctx.clip();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
      ctx.beginPath();
      ctx.moveTo(W * 0.56, 0);
      ctx.lineTo(W * 0.72, 0);
      ctx.lineTo(W * 0.44, H);
      ctx.lineTo(W * 0.28, H);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Inner frame with rank border
      roundRect(ctx, 14, 14, W - 28, H - 28, 14);
      ctx.fillStyle = PANEL;
      ctx.fill();
      ctx.strokeStyle = rank.accent;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Top crimson-to-rank accent strip
      ctx.save();
      roundRect(ctx, 14, 14, W - 28, H - 28, 14);
      ctx.clip();
      const topBar = ctx.createLinearGradient(0, 0, W, 0);
      topBar.addColorStop(0, RED);
      topBar.addColorStop(1, rank.accent);
      ctx.fillStyle = topBar;
      ctx.fillRect(14, 14, W - 28, 4);
      ctx.restore();

      // ── Header: Brand + Rank Badge ──
      const headY = 44;
      ctx.beginPath();
      ctx.arc(PAD + 14, headY + 6, 14, 0, Math.PI * 2);
      ctx.fillStyle = RED;
      ctx.fill();
      ctx.font = 'bold 16px sans-serif';
      ctx.fillStyle = WHITE;
      ctx.textAlign = 'center';
      ctx.fillText('R', PAD + 14, headY + 12);
      ctx.textAlign = 'left';

      ctx.font = 'bold 15px sans-serif';
      ctx.fillStyle = WHITE;
      ctx.fillText('REVÉUX', PAD + 36, headY + 3);
      ctx.font = '10px sans-serif';
      ctx.fillStyle = MUTED;
      ctx.fillText('VIP COLLECTOR CARD', PAD + 36, headY + 17);

      // Rank pill (top right)
      ctx.font = 'bold 11px sans-serif';
      const pillW = ctx.measureText(rank.name).width + 28;
      const pillX = W - PAD - pillW;
      roundRect(ctx, pillX, headY - 7, pillW, 26, 13);
      ctx.fillStyle = rank.accentSoft;
      ctx.fill();
      ctx.strokeStyle = rank.accent;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = rank.accent;
      ctx.textAlign = 'center';
      ctx.fillText(rank.name, pillX + pillW / 2, headY + 10);
      ctx.textAlign = 'left';

      // ── Profile Section ──
      const profY = 128;
      const avX = PAD + 48;
      const avY = profY + 12;
      const drewAv = await drawCircleAvatar(ctx, avatarUrl, avX, avY, 46, rank.accent, 3);
      if (!drewAv) {
        ctx.beginPath();
        ctx.arc(avX, avY, 46, 0, Math.PI * 2);
        ctx.fillStyle = TILE;
        ctx.fill();
      }

      // Optional overlapping Roblox headshot badge
      if (robloxAvatarUrl) {
        await drawCircleAvatar(ctx, robloxAvatarUrl, avX + 34, avY + 32, 18, WHITE, 2);
      }

      const infoX = PAD + 114;
      ctx.font = 'bold 26px sans-serif';
      ctx.fillStyle = WHITE;
      ctx.fillText(fitText(ctx, displayName || username || 'Buyer', 460), infoX, profY - 6);

      ctx.font = '13px sans-serif';
      ctx.fillStyle = MUTED;
      const subIdent = robloxUsername
        ? `@${String(username || '').replace(/^@+/, '')}  •  Roblox: @${robloxUsername}`
        : `@${String(username || '').replace(/^@+/, '')}`;
      ctx.fillText(fitText(ctx, subIdent, 470), infoX, profY + 16);

      // AI Buyer Title badge
      const titleLabel = `✦  ${String(buyerTitle || 'Verified Revéux Buyer').toUpperCase()}`;
      ctx.font = 'bold 12px sans-serif';
      const titleW = Math.min(460, ctx.measureText(titleLabel).width + 24);
      roundRect(ctx, infoX, profY + 28, titleW, 26, 7);
      ctx.fillStyle = 'rgba(200, 16, 46, 0.18)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(200, 16, 46, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#fca5a5';
      ctx.fillText(fitText(ctx, titleLabel, titleW - 16), infoX + 12, profY + 45);

      // Total Spent highlight (right side of profile)
      ctx.textAlign = 'right';
      ctx.font = '10px sans-serif';
      ctx.fillStyle = MUTED;
      ctx.fillText('LIFETIME SPENT', W - PAD, profY - 4);
      ctx.font = 'bold 24px sans-serif';
      ctx.fillStyle = rank.accent;
      ctx.fillText(`${CURRENCY}${totalSpent.toLocaleString('en-US')}`, W - PAD, profY + 24);
      ctx.textAlign = 'left';

      // ── 4 Stat Tiles ──
      const tileY = 226;
      const gap = 14;
      const tileW = (W - PAD * 2 - gap * 3) / 4;
      const tileH = 92;

      const tiles = [
        { label: 'COMPLETED ORDERS', value: totalOrders.toLocaleString(), sub: `${loyaltyMilestones} loyalty reward${loyaltyMilestones === 1 ? '' : 's'}` },
        { label: 'ROBUX BOUGHT', value: `${totalRobux.toLocaleString()} R$`, sub: 'Direct & sub-seller' },
        { label: 'FASTEST DELIVERY', value: fastestText, sub: s.expressOrders > 0 ? `${s.expressOrders} express order(s)` : 'Verified speed' },
        { label: 'FAVORITE PICK', value: favoriteText, sub: s.totalTips > 0 ? `${CURRENCY}${s.totalTips} tipped ♥` : 'Revéux Catalog' },
      ];

      tiles.forEach((t, i) => {
        const tx = PAD + i * (tileW + gap);
        roundRect(ctx, tx, tileY, tileW, tileH, 10);
        ctx.fillStyle = TILE;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.font = 'bold 10px sans-serif';
        ctx.fillStyle = MUTED;
        ctx.fillText(t.label, tx + 14, tileY + 24);

        ctx.font = 'bold 20px sans-serif';
        ctx.fillStyle = WHITE;
        ctx.fillText(fitText(ctx, t.value, tileW - 24), tx + 14, tileY + 54);

        ctx.font = '11px sans-serif';
        ctx.fillStyle = DIM;
        ctx.fillText(fitText(ctx, t.sub, tileW - 24), tx + 14, tileY + 75);
      });

      // ── Loyalty Progress Bar ──
      const barBoxY = 342;
      const barBoxH = 68;
      roundRect(ctx, PAD, barBoxY, W - PAD * 2, barBoxH, 10);
      ctx.fillStyle = TILE;
      ctx.fill();

      ctx.font = 'bold 11px sans-serif';
      ctx.fillStyle = WHITE;
      ctx.fillText(`LOYALTY PROGRESS  •  ${loyaltyProgress} / 5 ORDERS TO NEXT REWARD`, PAD + 16, barBoxY + 24);

      ctx.font = '11px sans-serif';
      ctx.fillStyle = rank.accent;
      ctx.textAlign = 'right';
      ctx.fillText(`${5 - loyaltyProgress} left`, W - PAD - 16, barBoxY + 24);
      ctx.textAlign = 'left';

      const trackX = PAD + 16;
      const trackY = barBoxY + 38;
      const trackW = W - PAD * 2 - 32;
      const trackH = 12;
      roundRect(ctx, trackX, trackY, trackW, trackH, 6);
      ctx.fillStyle = '#0d0d12';
      ctx.fill();

      const fillPct = loyaltyProgress / 5;
      if (fillPct > 0) {
        const fillW = Math.max(16, Math.round(trackW * fillPct));
        const barGrad = ctx.createLinearGradient(trackX, 0, trackX + fillW, 0);
        barGrad.addColorStop(0, RED);
        barGrad.addColorStop(1, rank.accent);
        roundRect(ctx, trackX, trackY, fillW, trackH, 6);
        ctx.fillStyle = barGrad;
        ctx.fill();
      }

      // ── Footer ──
      const footY = 442;
      ctx.font = '11px monospace';
      ctx.fillStyle = DIM;
      ctx.fillText(`CARD #REV-VIP-${serial}`, PAD, footY);

      ctx.font = '11px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('Revéux Shop  •  /card to view yours', W - PAD, footY);
      ctx.textAlign = 'left';

      const buffer = canvas.toBuffer('image/png');
      const attachment = new AttachmentBuilder(buffer, { name: `vip-card-${serial}.png` });
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setImage(`attachment://vip-card-${serial}.png`)
        .setFooter({ text: `Revéux VIP Card • ${rank.name} • #REV-VIP-${serial}` })
        .setTimestamp();

      return { attachment, embed };
    } catch (err) {
      console.warn('[buyerCard] VIP card canvas error, using embed fallback:', err.message || err);
    }
  }

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`🎴  Revéux VIP Card — ${displayName || username}`)
    .setThumbnail(avatarUrl || null)
    .setDescription(
      `✦ **Title:** *${buyerTitle || 'Verified Revéux Buyer'}*\n` +
        `🏅 **Rank:** **${rank.name}**\n` +
        `📦 **Orders:** \`${totalOrders}\` • **Robux:** \`${totalRobux.toLocaleString()} R$\` • **Spent:** \`${CURRENCY}${totalSpent.toLocaleString()}\`\n` +
        `⚡ **Fastest Delivery:** \`${fastestText}\` • **Favorite:** \`${favoriteText}\``
    )
    .setFooter({ text: `Loyalty Progress: ${loyaltyProgress}/5 • #REV-VIP-${serial}` })
    .setTimestamp();

  return { attachment: null, embed };
}

/**
 * Generates an 820x360 Verified Vouch Spotlight PNG card for #vouches.
 */
async function generateVouchSpotlightCard({
  orderId = 'REV-XXXX',
  username = 'Customer',
  avatarUrl = null,
  rankName = 'VERIFIED BUYER',
  rankAccent = '#e63946',
  productText = 'Revéux Order',
  rating = 5,
  vouchText = '',
  deliveryMinutes = null,
}) {
  const cleanOrderId = String(orderId || 'REV-XXXX').replace(/[`#]/g, '');
  const cleanRating = Math.min(5, Math.max(1, Number(rating) || 5));

  const canvasPkg = getCanvasPkg();
  if (canvasPkg && canvasPkg.createCanvas) {
    const { createCanvas, loadImage } = canvasPkg;
    try {
      const W = 820;
      const H = 360;
      const PAD = 32;
      const canvas = createCanvas(W, H);
      const ctx = canvas.getContext('2d');

      const BG = '#0c0c10';
      const PANEL = '#14141a';
      const QUOTE_BG = '#1c1519';
      const RED = '#c8102e';
      const GOLD = '#fbbf24';
      const GREEN = '#34d399';
      const GREEN_BG = '#0d2818';
      const WHITE = '#f8fafc';
      const MUTED = '#94a3b8';
      const DIM = '#64748b';

      roundRect(ctx, 0, 0, W, H, 16);
      ctx.fillStyle = BG;
      ctx.fill();

      roundRect(ctx, 12, 12, W - 24, H - 24, 12);
      ctx.fillStyle = PANEL;
      ctx.fill();
      ctx.strokeStyle = 'rgba(200, 16, 46, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Top red bar
      ctx.save();
      roundRect(ctx, 12, 12, W - 24, H - 24, 12);
      ctx.clip();
      ctx.fillStyle = RED;
      ctx.fillRect(12, 12, W - 24, 4);
      ctx.restore();

      // Header row
      const headY = 44;
      ctx.font = 'bold 13px sans-serif';
      ctx.fillStyle = WHITE;
      ctx.fillText('REVÉUX  •  VERIFIED VOUCH', PAD, headY);

      ctx.font = 'bold 11px sans-serif';
      const speedText = deliveryMinutes != null ? `✓ VERIFIED  •  ⚡ ${deliveryMinutes}m` : '✓ VERIFIED ORDER';
      const pillW = ctx.measureText(speedText).width + 24;
      const pillX = W - PAD - pillW;
      roundRect(ctx, pillX, headY - 15, pillW, 24, 12);
      ctx.fillStyle = GREEN_BG;
      ctx.fill();
      ctx.fillStyle = GREEN;
      ctx.textAlign = 'center';
      ctx.fillText(speedText, pillX + pillW / 2, headY + 1);
      ctx.textAlign = 'left';

      // Customer row
      const custY = 98;
      const drewAv = await drawCircleAvatar(ctx, avatarUrl, PAD + 30, custY + 6, 30, rankAccent || RED, 2.5);
      if (!drewAv) {
        ctx.beginPath();
        ctx.arc(PAD + 30, custY + 6, 30, 0, Math.PI * 2);
        ctx.fillStyle = QUOTE_BG;
        ctx.fill();
      }

      ctx.font = 'bold 20px sans-serif';
      ctx.fillStyle = WHITE;
      ctx.fillText(fitText(ctx, `@${String(username).replace(/^@+/, '')}`, 360), PAD + 76, custY + 2);

      ctx.font = 'bold 12px sans-serif';
      ctx.fillStyle = MUTED;
      ctx.fillText(fitText(ctx, `${rankName}  •  ${productText}`, 420), PAD + 76, custY + 23);

      // Stars on right
      ctx.textAlign = 'right';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillStyle = GOLD;
      ctx.fillText('★'.repeat(cleanRating) + '☆'.repeat(5 - cleanRating), W - PAD, custY + 4);
      ctx.font = '11px monospace';
      ctx.fillStyle = DIM;
      ctx.fillText(`#${cleanOrderId}`, W - PAD, custY + 24);
      ctx.textAlign = 'left';

      // Quote panel
      const qY = 154;
      const qH = 142;
      roundRect(ctx, PAD, qY, W - PAD * 2, qH, 10);
      ctx.fillStyle = QUOTE_BG;
      ctx.fill();
      ctx.strokeStyle = 'rgba(200, 16, 46, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Big opening quote mark
      ctx.font = 'bold 34px serif';
      ctx.fillStyle = RED;
      ctx.fillText('“', PAD + 16, qY + 38);

      ctx.font = '17px sans-serif';
      ctx.fillStyle = WHITE;
      const lines = wrapText(ctx, vouchText || 'Fast and smooth transaction!', W - PAD * 2 - 64, 3);
      lines.forEach((line, idx) => {
        ctx.fillText(line, PAD + 44, qY + 46 + idx * 28);
      });

      // Footer
      ctx.font = '11px sans-serif';
      ctx.fillStyle = DIM;
      ctx.fillText('Thank you for trusting Revéux Shop!', PAD, 326);

      ctx.textAlign = 'right';
      ctx.fillText(new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }), W - PAD, 326);
      ctx.textAlign = 'left';

      const buffer = canvas.toBuffer('image/png');
      const fileName = `vouch-${cleanOrderId}.png`;
      return new AttachmentBuilder(buffer, { name: fileName });
    } catch (err) {
      console.warn('[buyerCard] Vouch spotlight canvas error:', err.message || err);
    }
  }

  return null;
}

module.exports = {
  generateVipBuyerCard,
  generateVouchSpotlightCard,
};
