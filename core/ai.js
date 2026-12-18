// Shared AI utilities: LLM ticket handoff summarization + text embeddings + local semantic similarity
const { GEMINI_API_KEY, OPENAI_API_KEY, CURRENCY } = require('../config');

function isLLMAvailable() {
  return Boolean(GEMINI_API_KEY || OPENAI_API_KEY);
}

async function generateTextWithLLM(prompt, { maxTokens = 500, timeout = 20000, temperature = 0.2 } = {}) {
  if (!isLLMAvailable()) return null;

  if (GEMINI_API_KEY) {
    for (const model of ['gemini-2.0-flash', 'gemini-1.5-flash']) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(
          GEMINI_API_KEY
        )}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(timeout),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature, maxOutputTokens: maxTokens },
          }),
        });
        if (res.ok) {
          const json = await res.json();
          const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text && text.trim()) return { text: text.trim(), engine: 'Gemini AI' };
        }
      } catch (err) {
        console.warn(`[ai] Gemini (${model}) text generation failed:`, err.message || err);
      }
    }
  }

  if (OPENAI_API_KEY) {
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${OPENAI_API_KEY}`,
        },
        signal: AbortSignal.timeout(timeout),
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature,
          max_tokens: maxTokens,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (res.ok) {
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content;
        if (text && text.trim()) return { text: text.trim(), engine: 'OpenAI' };
      }
    } catch (err) {
      console.warn('[ai] OpenAI text generation failed:', err.message || err);
    }
  }

  return null;
}

/**
 * Fetches ALL messages from a ticket channel and formats them as a readable transcript.
 * Discord API caps at 100 per fetch, so we page backwards until we have everything.
 * skipMessageId = the main order card message to skip.
 * Returns a string transcript (oldest to newest).
 */
async function fetchFullTicketTranscript(channel, skipMessageId = null) {
  const allMessages = [];
  let lastId = null;

  // Page through the channel in batches of 100 (Discord API max)
  for (let i = 0; i < 20; i++) { // safety cap: 2000 messages max
    const options = { limit: 100 };
    if (lastId) options.before = lastId;
    const batch = await channel.messages.fetch(options).catch(() => null);
    if (!batch || batch.size === 0) break;
    allMessages.push(...batch.values());
    lastId = batch.last()?.id;
    if (batch.size < 100) break; // reached the beginning
  }

  // Sort oldest first
  allMessages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);

  const lines = [];
  for (const m of allMessages) {
    if (skipMessageId && m.id === skipMessageId) continue;

    const parts = [];
    const content = (m.content || '').trim();
    if (content) parts.push(content);

    // Include embed titles, descriptions, and field values so AI sees receipt scans, payment info, etc.
    for (const emb of (m.embeds || [])) {
      if (emb.title) parts.push(`[${emb.title}]`);
      if (emb.description) parts.push(emb.description.slice(0, 300));
      for (const f of (emb.fields || emb.data?.fields || [])) {
        parts.push(`${f.name}: ${f.value}`.slice(0, 200));
      }
    }

    if (m.attachments?.size) parts.push(`[${m.attachments.size} attachment(s)]`);

    const lineText = parts.join(' ').trim();
    if (!lineText) continue;

    const author = m.author.bot ? 'Bot' : `@${m.author.username}`;
    const time = new Date(m.createdTimestamp).toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' });
    lines.push(`[${time}] ${author}: ${lineText.slice(0, 500)}`);
  }

  return lines.join('\n');
}

/**
 * Summarizes a ticket for staff handoff into a crisp 4-line brief:
 * Order, Paid vs Remaining, Current Blocker, Next Action.
 */
async function summarizeTicketHandoff(ctx) {
  const {
    orderId,
    productText,
    price,
    amountPaid,
    paymentCount,
    stage,
    isPaidFlag,
    onHold,
    stickyNote,
    stickyRemind,
    lastReceipt,
    transcriptSnippet,
  } = ctx;

  const total = Number(price) || 0;
  const paid = Number(amountPaid) || 0;
  const remaining = Math.max(0, total - paid);

  if (isLLMAvailable()) {
    const prompt =
      `You are assisting a Discord shop staff member taking over an active order ticket mid-shift.\n` +
      `Produce ONLY a concise 4-line handoff brief using EXACTLY these 4 bold labels:\n` +
      `• **Order:** <order id, product, account>\n` +
      `• **Paid vs Remaining:** <exact amounts paid so far vs remaining or Paid in Full>\n` +
      `• **Current Blocker:** <any hold, underpayment, tamper warning, missing info, or "None">\n` +
      `• **Next Action:** <clear next step for staff>\n\n` +
      `Structured State:\n` +
      `- Order ID: #${orderId}\n` +
      `- Product: ${productText}\n` +
      `- Order Total: ${CURRENCY}${total.toFixed(2)}\n` +
      `- Tracked Paid So Far: ${CURRENCY}${paid.toFixed(2)} (${paymentCount} transfer(s)), Remaining: ${CURRENCY}${remaining.toFixed(2)}\n` +
      `- Ticket Stage: ${stage} | Payment Marked Received: ${isPaidFlag ? 'Yes' : 'No'} | On Hold: ${onHold ? 'Yes' : 'No'}\n` +
      (stickyNote ? `- Staff Sticky Note: ${stickyNote}\n` : '') +
      (stickyRemind ? `- Active Customer Reminder: ${stickyRemind}\n` : '') +
      (lastReceipt
        ? `- Last Receipt Scan: ${lastReceipt.amount || 'Unknown'} (${lastReceipt.provider || 'Unknown'}), Ref: ${
            lastReceipt.refNo || 'None'
          }, Tamper: ${lastReceipt.forensics?.badge || 'Clean'}\n`
        : '') +
      `\nRecent Ticket Messages (oldest to newest):\n${transcriptSnippet || '(No messages)'}`;

    const llm = await generateTextWithLLM(prompt);
    if (llm) return llm;
  }

  // Deterministic fallback when no LLM key is configured
  let paidLine;
  if (isPaidFlag) {
    paidLine = `**${CURRENCY}${total.toFixed(2)}** — Marked Received ✅`;
  } else if (paid > 0 && remaining > 0.01) {
    paidLine = `Paid **${CURRENCY}${paid.toFixed(2)}** / **${CURRENCY}${total.toFixed(2)}** (${paymentCount} transfer${
      paymentCount === 1 ? '' : 's'
    }) — Remaining **${CURRENCY}${remaining.toFixed(2)}** ⏳`;
  } else if (paid > 0) {
    paidLine = `Paid **${CURRENCY}${paid.toFixed(2)}** / **${CURRENCY}${total.toFixed(2)}** (${paymentCount} transfer${
      paymentCount === 1 ? '' : 's'
    }) — Covers total, awaiting staff click`;
  } else {
    paidLine = `**${CURRENCY}0.00** / **${CURRENCY}${total.toFixed(2)}** (Unpaid)`;
  }

  const blockers = [];
  if (onHold) blockers.push('Ticket is ON HOLD');
  if (lastReceipt?.forensics?.riskLevel === 'high') blockers.push('High tampering risk flagged on receipt');
  if (lastReceipt?.isDuplicate) blockers.push('Duplicate receipt warning');
  if (!isPaidFlag && paid > 0 && remaining > 0.01) blockers.push(`Underpaid by ${CURRENCY}${remaining.toFixed(2)}`);
  if (stickyNote) blockers.push(`Note: "${stickyNote}"`);
  if (stickyRemind) blockers.push('Waiting on customer reminder');
  const blockerLine = blockers.length > 0 ? blockers.join(' • ') : 'None';

  let nextAction = 'Review ticket and proceed';
  if (stage === 'completed') nextAction = 'Order completed — close ticket when ready';
  else if (stage === 'sent') nextAction = 'Waiting for customer to vouch/rate (or click Complete Order)';
  else if (!isPaidFlag && paid >= total && total > 0) nextAction = 'Verify receipt in GCash/Maya and click Payment Received';
  else if (!isPaidFlag && paid > 0 && remaining > 0.01) nextAction = `Wait for customer to pay remaining ${CURRENCY}${remaining.toFixed(2)}`;
  else if (!isPaidFlag) nextAction = 'Send payment QR or wait for customer receipt';
  else if (stage === 'open') nextAction = 'Click Processing and prepare delivery';
  else if (stage === 'processing') nextAction = 'Deliver order and click Sent with proof';

  return {
    text:
      `• **Order:** \`#${orderId}\` — ${productText}\n` +
      `• **Paid vs Remaining:** ${paidLine}\n` +
      `• **Current Blocker:** ${blockerLine}\n` +
      `• **Next Action:** ${nextAction}`,
    engine: 'Smart Summary',
  };
}

/**
 * Generates a vector embedding for semantic search (Gemini text-embedding-004 or OpenAI text-embedding-3-small).
 * Returns null if no API key is set (callers gracefully fall back to localSemanticScore).
 */
async function getTextEmbedding(text) {
  const input = String(text || '').slice(0, 6000).trim();
  if (!input) return null;

  if (GEMINI_API_KEY) {
    for (const embModel of ['text-embedding-004', 'gemini-embedding-001']) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${embModel}:embedContent?key=${encodeURIComponent(
          GEMINI_API_KEY
        )}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            model: `models/${embModel}`,
            content: { parts: [{ text: input }] },
          }),
        });
        if (res.ok) {
          const json = await res.json();
          const values = json?.embedding?.values;
          if (Array.isArray(values) && values.length > 0) {
            return { vector: values, model: `gemini:${embModel}` };
          }
        }
      } catch (err) {
        console.warn(`[ai] Gemini embedding (${embModel}) failed:`, err.message || err);
      }
    }
  }

  if (OPENAI_API_KEY) {
    try {
      const res = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${OPENAI_API_KEY}`,
        },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({
          model: 'text-embedding-3-small',
          input,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        const values = json?.data?.[0]?.embedding;
        if (Array.isArray(values) && values.length > 0) {
          return { vector: values, model: 'openai' };
        }
      }
    } catch (err) {
      console.warn('[ai] OpenAI embedding failed:', err.message || err);
    }
  }

  return null;
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

// Local token + character-trigram semantic similarity fallback (works offline with zero API keys)
function localSemanticScore(query, docText) {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9₱.\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const q = norm(query);
  const d = norm(docText);
  if (!q || !d) return 0;

  const stop = new Set(['the', 'and', 'for', 'with', 'who', 'that', 'this', 'was', 'via', 'guy', 'order', 'ticket']);
  const qTokens = q.split(' ').filter((w) => w.length >= 2 && !stop.has(w));
  const dTokens = new Set(d.split(' ').filter((w) => w.length >= 2));

  if (qTokens.length === 0) return d.includes(q) ? 0.8 : 0;

  let tokenHits = 0;
  for (const qt of qTokens) {
    if (dTokens.has(qt)) tokenHits += 1;
    else if (d.includes(qt)) tokenHits += 0.7;
  }
  const tokenScore = tokenHits / qTokens.length;

  const trigrams = (str) => {
    const set = new Set();
    for (let i = 0; i <= str.length - 3; i++) set.add(str.slice(i, i + 3));
    return set;
  };
  const qTri = trigrams(q);
  const dTri = trigrams(d);
  let inter = 0;
  for (const t of qTri) if (dTri.has(t)) inter++;
  const triScore = qTri.size > 0 ? inter / qTri.size : 0;

  return Math.min(0.99, tokenScore * 0.65 + triScore * 0.35);
}

const ALLOWED_COPILOT_ACTIONS = new Set([
  'send_reply',
  'edit_reply',
  'send_balance_reminder',
  'ask_clear_receipt',
  'mark_paid',
  'mark_processing',
  'pin_vouch_reminder',
]);

/**
 * Analyzes an active ticket for /copilot and returns:
 * { situation, suggestedReply, actions: string[], engine: string }
 */
async function analyzeTicketForCopilot(ctx) {
  const {
    orderId,
    productText,
    price,
    amountPaid,
    paymentCount,
    stage,
    isPaidFlag,
    onHold,
    stickyNote,
    stickyRemind,
    lastReceipt,
    transcriptSnippet,
    focus,
  } = ctx;

  const total = Number(price) || 0;
  const paid = Number(amountPaid) || 0;
  const remaining = Math.max(0, total - paid);

  if (isLLMAvailable()) {
    const prompt =
      `You are an AI Copilot for staff running a Discord Robux & game credit shop (Revéux).\n` +
      `Analyze the ticket state and recent messages, then respond with ONLY valid JSON (no markdown fences, no extra text):\n` +
      `{\n` +
      `  "situation": "1-2 concise sentences diagnosing what is happening or blocking the order right now.",\n` +
      `  "suggestedReply": "A short, friendly, natural English/Taglish reply staff can send to the customer right now (under 240 chars).",\n` +
      `  "actions": ["action_id_1", "action_id_2"]\n` +
      `}\n\n` +
      `Allowed action IDs (pick 2 to 4 most relevant):\n` +
      `- "send_reply": Post the suggestedReply directly to the ticket\n` +
      `- "edit_reply": Open a popup to edit suggestedReply before sending\n` +
      `- "send_balance_reminder": Pin a customer reminder for the remaining ${CURRENCY}${remaining.toFixed(2)} balance\n` +
      `- "ask_clear_receipt": Pin a reminder asking for a clearer, uncropped receipt with Ref No. & amount\n` +
      `- "mark_paid": Mark Payment Received on the ticket\n` +
      `- "mark_processing": Mark order as Processing\n` +
      `- "pin_vouch_reminder": Pin a reminder asking the customer to vouch/rate\n\n` +
      `Structured Ticket State:\n` +
      `- Order ID: #${orderId}\n` +
      `- Product: ${productText}\n` +
      `- Order Total: ${CURRENCY}${total.toFixed(2)}\n` +
      `- Tracked Paid So Far: ${CURRENCY}${paid.toFixed(2)} (${paymentCount} transfer(s)), Remaining: ${CURRENCY}${remaining.toFixed(2)}\n` +
      `- Stage: ${stage} | Payment Marked Received: ${isPaidFlag ? 'Yes' : 'No'} | On Hold: ${onHold ? 'Yes' : 'No'}\n` +
      (stickyNote ? `- Staff Sticky Note: ${stickyNote}\n` : '') +
      (stickyRemind ? `- Active Customer Reminder: ${stickyRemind}\n` : '') +
      (lastReceipt
        ? `- Last Receipt Scan: ${lastReceipt.amount || 'Unknown'} (${lastReceipt.provider || 'Unknown'}), Ref: ${
            lastReceipt.refNo || 'None'
          }, Tamper: ${lastReceipt.forensics?.badge || 'Clean'}, Duplicate: ${lastReceipt.isDuplicate ? 'YES' : 'No'}\n`
        : '- Last Receipt Scan: None yet\n') +
      (focus ? `\nStaff Specific Question/Focus: ${focus}\n` : '') +
      `\nRecent Ticket Messages (oldest to newest):\n${transcriptSnippet || '(No messages)'}`;

    const llm = await generateTextWithLLM(prompt);
    if (llm && llm.text) {
      try {
        const cleaned = llm.text
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed.situation === 'string' && parsed.situation.trim()) {
          const validActions = Array.isArray(parsed.actions)
            ? parsed.actions.filter((a) => ALLOWED_COPILOT_ACTIONS.has(a)).slice(0, 4)
            : [];
          if (validActions.length === 0) validActions.push('send_reply', 'edit_reply');
          return {
            situation: parsed.situation.trim().slice(0, 500),
            suggestedReply:
              typeof parsed.suggestedReply === 'string' && parsed.suggestedReply.trim()
                ? parsed.suggestedReply.trim().slice(0, 350)
                : 'Hi! Checking in on your order — please let us know if you need anything.',
            actions: validActions,
            engine: llm.engine,
          };
        }
      } catch (err) {
        console.warn('[ai] Copilot JSON parse failed, using fallback:', err.message || err);
      }
    }
  }

  // Deterministic smart fallback when no LLM key is configured or parse fails
  let situation = `Order #${orderId} (${productText}) is currently in **${stage}** stage.`;
  let suggestedReply = 'Hi! We are reviewing your order now and will update you shortly.';
  let actions = ['send_reply', 'edit_reply'];

  if (lastReceipt?.forensics?.riskLevel === 'high' || lastReceipt?.isDuplicate) {
    situation = lastReceipt?.isDuplicate
      ? `🚨 Receipt flagged as a **duplicate** (Ref: \`${lastReceipt.refNo || 'Unknown'}\`). Verify carefully before marking paid.`
      : `🚨 Receipt flagged for **high tampering risk** (${lastReceipt.forensics?.badge || 'Alert'}). Request a screen recording or clearer uncropped proof.`;
    suggestedReply =
      'Hi! For security verification, could you please send an uncropped screenshot or quick screen recording showing the transaction in your GCash/Maya history?';
    actions = ['ask_clear_receipt', 'send_reply', 'edit_reply'];
  } else if (!isPaidFlag && paid > 0 && remaining > 0.01) {
    situation = `Buyer has paid **${CURRENCY}${paid.toFixed(2)}** out of **${CURRENCY}${total.toFixed(2)}** — still short by **${CURRENCY}${remaining.toFixed(2)}**.`;
    suggestedReply = `Hi! We received ${CURRENCY}${paid.toFixed(2)} so far. Please send the remaining ${CURRENCY}${remaining.toFixed(2)} and upload the receipt so we can proceed!`;
    actions = ['send_balance_reminder', 'send_reply', 'edit_reply'];
  } else if (!isPaidFlag && lastReceipt && (!lastReceipt.amount || !lastReceipt.refNo)) {
    situation = 'A receipt was uploaded, but OCR could not clearly read the amount or reference number.';
    suggestedReply =
      'Hi! Could you please resend a clearer, uncropped receipt screenshot showing the full amount and Reference No.?';
    actions = ['ask_clear_receipt', 'send_reply', 'edit_reply', 'mark_paid'];
  } else if (!isPaidFlag && paid >= total && total > 0) {
    situation = `Tracked payments (**${CURRENCY}${paid.toFixed(2)}**) cover the **${CURRENCY}${total.toFixed(2)}** total. Ready to confirm payment.`;
    suggestedReply = 'Payment confirmed! Moving your order to processing now.';
    actions = ['mark_paid', 'send_reply', 'edit_reply'];
  } else if (!isPaidFlag) {
    situation = `Waiting on customer payment (**${CURRENCY}${total.toFixed(2)}**) or receipt screenshot.`;
    suggestedReply = `Hi! Please send your **${CURRENCY}${total.toFixed(2)}** payment using the QR above and upload the receipt screenshot here when done.`;
    actions = ['ask_clear_receipt', 'send_reply', 'edit_reply'];
  } else if (stage === 'open') {
    situation = 'Payment is already marked received, and the order is ready to move into Processing.';
    suggestedReply = 'Thanks for waiting! We are processing your order now.';
    actions = ['mark_processing', 'send_reply', 'edit_reply'];
  } else if (stage === 'processing') {
    situation = 'Order is currently Processing. Deliver the item and use `/sent` (or the Sent button) with proof.';
    suggestedReply = 'Working on your order right now — will send proof shortly!';
    actions = ['send_reply', 'edit_reply'];
  } else if (stage === 'sent') {
    situation = 'Order has been sent! Waiting for the customer to leave a vouch/rating.';
    suggestedReply = 'Your order has been delivered! Please click a star rating button above to vouch and complete your order ⭐';
    actions = ['pin_vouch_reminder', 'send_reply', 'edit_reply'];
  }

  return {
    situation,
    suggestedReply,
    actions,
    engine: 'Smart Rules',
  };
}

/**
 * Generates a hyped, clean Discord shop announcement for /announce.
 * Returns { title, body, engine }.
 */
async function generateAnnouncement({ topic, rate, stock }) {
  if (isLLMAvailable()) {
    const prompt =
      `You are writing a Discord announcement for a trusted Philippine Robux & Mobile Game credits shop called "Revéux".\n` +
      `Topic / Promo Details: ${topic}\n` +
      `Current Live Shop Context: Rate = ${CURRENCY}${rate} per 100 Robux | Available Stock = ${Number(stock || 0).toLocaleString()} Robux\n\n` +
      `Respond with ONLY valid JSON (no markdown code fences):\n` +
      `{\n` +
      `  "title": "Short punchy headline with 1-2 emojis (max 80 chars)",\n` +
      `  "body": "Clean, hyped Discord announcement with bullet points/emojis, clear call-to-action to open a ticket, max 700 chars."\n` +
      `}`;

    const llm = await generateTextWithLLM(prompt);
    if (llm && llm.text) {
      try {
        const cleaned = llm.text
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed.title === 'string' && typeof parsed.body === 'string') {
          return {
            title: parsed.title.trim().slice(0, 120),
            body: parsed.body.trim().slice(0, 1500),
            engine: llm.engine,
          };
        }
      } catch (err) {
        console.warn('[ai] Announcement JSON parse failed, using fallback:', err.message || err);
      }
    }
  }

  // Smart fallback that builds a proper hyped announcement from the topic
  const topicLower = (topic || '').toLowerCase();
  const isFlashDrop = topicLower.includes('flash') || topicLower.includes('drop') || topicLower.includes('limited');
  const isRestock = topicLower.includes('restock') || topicLower.includes('back in stock') || topicLower.includes('new stock');
  const isRateChange = topicLower.includes('rate') || topicLower.includes('price') || topicLower.includes('discount') || topicLower.includes('sale');

  let title, body;

  if (isFlashDrop) {
    title = `⚡🔥  FLASH DROP — LIMITED TIME ONLY!`;
    body =
      `### ${topic}\n\n` +
      `🕐 **This is a limited-time drop** — once it's gone, it's gone!\n` +
      `💎 **Rate:** ${CURRENCY}${rate} / 100 Robux\n` +
      `📦 **Stock:** ${Number(stock || 0).toLocaleString()} Robux\n\n` +
      `⚡ Don't wait — open a ticket in the buy channel NOW before stock runs out!\n` +
      `> *First come, first served. No reservations.*`;
  } else if (isRestock) {
    title = `📦✨  FRESH RESTOCK IS HERE!`;
    body =
      `### ${topic}\n\n` +
      `We just loaded up with **fresh Robux stock** and we're ready to deliver! 🚀\n\n` +
      `💎 **Rate:** ${CURRENCY}${rate} / 100 Robux\n` +
      `📦 **Available Now:** ${Number(stock || 0).toLocaleString()} Robux\n\n` +
      `🛒 Head to the buy channel and grab yours while stock lasts!\n` +
      `> *Orders are served first come, first served.*`;
  } else if (isRateChange) {
    title = `💰🔥  SPECIAL RATE — DON'T MISS OUT!`;
    body =
      `### ${topic}\n\n` +
      `We've got a **special rate** running right now — save more on your Robux! 💸\n\n` +
      `💎 **Current Rate:** ${CURRENCY}${rate} / 100 Robux\n` +
      `📦 **Stock:** ${Number(stock || 0).toLocaleString()} Robux\n\n` +
      `🛒 Open a ticket now to lock in this rate before it changes!\n` +
      `> *Prices may change anytime — order now to secure yours.*`;
  } else {
    title = `🔥  REVÉUX ANNOUNCEMENT`;
    body =
      `### ${topic}\n\n` +
      `💎 **Current Rate:** ${CURRENCY}${rate} / 100 Robux\n` +
      `📦 **Available Stock:** ${Number(stock || 0).toLocaleString()} Robux\n\n` +
      `🛒 Head to the buy channel and open a ticket now!\n` +
      `> *Fast, trusted, and verified — Revéux Shop*`;
  }

  return { title, body, engine: 'Smart Template' };
}

/**
 * Extracts exact verified shop math from a buyer's question (budget -> Robux/packages, Robux -> PHP & 30% tax).
 * Used both to ground the LLM (preventing math hallucinations) and to power the rule-based fallback.
 */
function simulateSubSellerSplitForRobux(amount, listings = [], fallbackRate = 0) {
  const target = Math.max(0, Math.floor(Number(amount) || 0));
  const active = (listings || []).filter((s) => s.available > 0 && s.customerRate > 0);
  if (target <= 0 || active.length === 0) return null;

  let remaining = target;
  const slices = [];
  for (const s of active) {
    if (remaining <= 0) break;
    const take = Math.min(s.available, remaining);
    if (take <= 0) continue;
    const cost = Math.round(((take * s.customerRate) / 100) * 100) / 100;
    slices.push({
      username: s.username || 'SubSeller',
      amount: take,
      customerRate: s.customerRate,
      cost,
    });
    remaining -= take;
  }

  if (remaining > 0 && fallbackRate > 0) {
    slices.push({
      username: 'Sub-Seller Pool',
      amount: remaining,
      customerRate: fallbackRate,
      cost: Math.round(((remaining * fallbackRate) / 100) * 100) / 100,
    });
    remaining = 0;
  }

  if (remaining > 0 || slices.length === 0) return null;
  const totalPrice = Math.round(slices.reduce((sum, sl) => sum + sl.cost, 0));
  const summary = slices
    .map((sl) => `${sl.amount.toLocaleString()} R$ @ ${CURRENCY}${sl.customerRate}/100 (${sl.username})`)
    .join(' + ');
  return { totalPrice, slices, summary };
}

function simulateSubSellerBudget(budgetPhp, listings = []) {
  let remainingPhp = Number(budgetPhp) || 0;
  const active = (listings || []).filter((s) => s.available > 0 && s.customerRate > 0);
  if (remainingPhp <= 0 || active.length === 0) return null;

  const slices = [];
  for (const s of active) {
    if (remainingPhp <= 0) break;
    const maxAfford = Math.floor((remainingPhp * 100) / s.customerRate);
    const take = Math.min(s.available, maxAfford);
    if (take <= 0) continue;
    const cost = Math.round(((take * s.customerRate) / 100) * 100) / 100;
    slices.push({
      username: s.username || 'SubSeller',
      amount: take,
      customerRate: s.customerRate,
      cost,
    });
    remainingPhp = Math.max(0, Math.round((remainingPhp - cost) * 100) / 100);
  }

  const totalRobux = slices.reduce((sum, sl) => sum + sl.amount, 0);
  if (totalRobux <= 0) return null;
  const totalPrice = Math.round(slices.reduce((sum, sl) => sum + sl.cost, 0));
  const summary = slices
    .map((sl) => `${sl.amount.toLocaleString()} R$ @ ${CURRENCY}${sl.customerRate}/100 (${sl.username})`)
    .join(' + ');
  return { totalRobux, totalPrice, slices, summary };
}

function extractShopMathHints(question, shopContext = {}) {
  const q = String(question || '');
  const rate = Number(shopContext.rate) || 0;
  const totalRobux = Number(shopContext.totalRobux) || 0;
  const shopRobux = Number(shopContext.shopRobux) || 0;
  const shopActive = shopContext.shopStockEnabled !== false && shopRobux > 0 && rate > 0;
  const subListings = Array.isArray(shopContext.subSellerListings) ? shopContext.subSellerListings : [];
  const lowestSubRate = subListings.length > 0 ? subListings[0].customerRate : null;
  const effectiveRate = shopActive ? rate : lowestSubRate || rate;

  const hints = {
    budgetPhp: null,
    budgetRobux: null,
    budgetBreakdown: null,
    requestedRobux: null,
    requestedPricePhp: null,
    requestedBreakdown: null,
    usingSubSellerRates: !shopActive && lowestSubRate != null,
    effectiveRate,
    taxGrossRobux: null,
    matchingGames: [],
    matchingGiftCards: [],
  };

  // Detect budget in pesos (e.g. "₱300", "300 pesos", "php 300", "budget is 300", "300php", "300 petot")
  const budgetMatch =
    q.match(/(?:₱|php|p)\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)/i) ||
    q.match(/([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)\s*(?:pesos?|php|petot)\b/i) ||
    q.match(/\b(?:budget|got|have|with|for)\s+(?:₱|php\s*)?([0-9]+(?:,[0-9]{3})*)\b(?!\s*(?:r\$|rbx|robux|diamonds?|dias|tokens?|cp))/i);

  if (budgetMatch) {
    const val = parseFloat(budgetMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val >= 1 && val <= 1000000) {
      hints.budgetPhp = val;
      if (!shopActive && subListings.length > 0) {
        const subBud = simulateSubSellerBudget(val, subListings);
        if (subBud) {
          hints.budgetRobux = subBud.totalRobux;
          hints.budgetBreakdown = subBud.summary;
        } else if (effectiveRate > 0) {
          hints.budgetRobux = Math.floor((val * 100) / effectiveRate);
        }
      } else if (effectiveRate > 0) {
        hints.budgetRobux = Math.floor((val * 100) / effectiveRate);
      }
      const games = Array.isArray(shopContext.games) ? shopContext.games : [];
      for (const g of games) {
        const affordable = (g.packages || []).filter((p) => Number(p.price) <= val);
        if (affordable.length > 0) {
          const best = affordable.slice().sort((a, b) => b.price - a.price)[0];
          hints.matchingGames.push({ game: g.name, label: best.label, price: best.price });
        }
      }
      const cards = Array.isArray(shopContext.giftCards) ? shopContext.giftCards : [];
      for (const c of cards) {
        if (Number(c.price) <= val) {
          hints.matchingGiftCards.push({ name: c.name, price: c.price });
        }
      }
    }
  }

  // Helper to price a requested Robux amount using live shop / sub-seller split
  const priceRobuxAmount = (amt) => {
    if (shopActive && amt <= shopRobux) {
      return { price: Math.round((amt * rate) / 100), breakdown: null };
    }
    if (shopActive && amt > shopRobux && subListings.length > 0) {
      const overflow = simulateSubSellerSplitForRobux(amt - shopRobux, subListings, rate);
      if (overflow) {
        const shopCost = Math.round((shopRobux * rate) / 100);
        return {
          price: shopCost + overflow.totalPrice,
          breakdown: `${shopRobux.toLocaleString()} R$ @ ${CURRENCY}${rate}/100 (Shop) + ${overflow.summary}`,
        };
      }
    }
    if (!shopActive && subListings.length > 0) {
      const subSplit = simulateSubSellerSplitForRobux(amt, subListings, rate);
      if (subSplit) {
        return { price: subSplit.totalPrice, breakdown: subSplit.summary };
      }
    }
    if (effectiveRate > 0) {
      return { price: Math.round((amt * effectiveRate) / 100), breakdown: null };
    }
    return { price: null, breakdown: null };
  };

  // Detect Robux amount (e.g. "1000 robux", "1k rbx", "500 r$", "2.5k robux")
  const rbxMatch = q.match(/([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)\s*(k)?\s*(?:robux|rbx|r\$)\b/i);
  if (rbxMatch) {
    let amt = parseFloat(rbxMatch[1].replace(/,/g, ''));
    if (rbxMatch[2]) amt *= 1000;
    amt = Math.floor(amt);
    if (Number.isFinite(amt) && amt >= 1 && amt <= 10000000) {
      hints.requestedRobux = amt;
      const priced = priceRobuxAmount(amt);
      hints.requestedPricePhp = priced.price;
      hints.requestedBreakdown = priced.breakdown;
      hints.taxGrossRobux = Math.ceil(amt / 0.7);
    }
  } else if (hints.budgetRobux && hints.budgetRobux > 0) {
    hints.taxGrossRobux = Math.ceil(hints.budgetRobux / 0.7);
  }

  // Detect standalone "tax" number if user didn't write "robux" (e.g. "tax for 500?")
  if (!hints.requestedRobux && /(?:tax|gamepass|gross|30%)/i.test(q)) {
    const numMatch = q.match(/\b([0-9]+(?:,[0-9]{3})*)\b/);
    if (numMatch) {
      const amt = parseInt(numMatch[1].replace(/,/g, ''), 10);
      if (Number.isFinite(amt) && amt >= 10 && amt <= 1000000 && amt !== hints.budgetPhp) {
        hints.requestedRobux = amt;
        const priced = priceRobuxAmount(amt);
        hints.requestedPricePhp = priced.price;
        hints.requestedBreakdown = priced.breakdown;
        hints.taxGrossRobux = Math.ceil(amt / 0.7);
      }
    }
  }

  if (hints.requestedRobux && totalRobux > 0) {
    hints.inStockForRequest = hints.requestedRobux <= totalRobux;
  }

  return hints;
}

function formatCatalogSummary(shopContext = {}) {
  const games = Array.isArray(shopContext.games) ? shopContext.games : [];
  const gameLines = games.map((g) => {
    const pkgs = (g.packages || []);
    if (pkgs.length === 0) return `- ${g.name}: no packages`;
    const minP = Math.min(...pkgs.map((p) => p.price));
    const maxP = Math.max(...pkgs.map((p) => p.price));
    const sample = pkgs
      .slice(0, 8)
      .map((p) => `${p.label} (${CURRENCY}${p.price})`)
      .join(', ');
    return `- ${g.name} (${g.currency}, ${CURRENCY}${minP}–${CURRENCY}${maxP}${g.note ? `; Note: ${g.note}` : ''}): ${sample}${pkgs.length > 8 ? ` (+${pkgs.length - 8} more)` : ''}`;
  });

  const cards = Array.isArray(shopContext.giftCards) ? shopContext.giftCards : [];
  const cardLines =
    cards.length > 0
      ? cards.map((c) => `- ${c.name}: ${CURRENCY}${c.price}${c.stock != null ? ` (${c.stock} left)` : ''}`).join('\n')
      : '- None listed right now';

  return { gameLines: gameLines.join('\n'), cardLines };
}

/**
 * Smart Shop Concierge ("Rev"): answers buyer questions in #ask-rev, /ask, or inside tickets.
 * Returns { reply, suggestedRobuxAmount, recommendedAction, engine }.
 */
async function answerShopConcierge({
  question,
  authorName = 'Customer',
  shopContext = {},
  ticketContext = null,
  history = [],
  persona = 'friendly',
} = {}) {
  const cleanQ = String(question || '').trim();
  const hints = extractShopMathHints(cleanQ, shopContext);
  const rate = Number(shopContext.rate) || 0;
  const totalRobux = Number(shopContext.totalRobux) || 0;
  const shopRobux = Number(shopContext.shopRobux) || 0;
  const shopStockEnabled = shopContext.shopStockEnabled !== false;
  const subRobux = Number(shopContext.subSellerRobux) || 0;
  const subListings = Array.isArray(shopContext.subSellerListings) ? shopContext.subSellerListings : [];
  const subSellerSummary =
    subListings.length > 0
      ? subListings
          .slice(0, 8)
          .map((s) => `${s.username}: ${s.available.toLocaleString()} R$ @ ${CURRENCY}${s.customerRate}/100 R$`)
          .join(' | ')
      : 'None listed';
  const displayRateText =
    shopStockEnabled && shopRobux > 0 && rate > 0
      ? `${CURRENCY}${rate}/100 R$`
      : subListings.length > 0
      ? `from ${CURRENCY}${subListings[0].customerRate}/100 R$ (Sub-Sellers)`
      : rate > 0
      ? `${CURRENCY}${rate}/100 R$`
      : 'Not set';
  const queueCount = Number(shopContext.queueCount) || 0;
  const avgEta = Number(shopContext.avgEta) || 20;
  const expressFee = Number(shopContext.expressFee) || 15;
  const shopOpen = shopContext.shopOpen !== false;
  const flashDrop = shopContext.activeFlashDrop || null;
  const publicPromos = Array.isArray(shopContext.publicPromos) ? shopContext.publicPromos : [];
  const payees = Array.isArray(shopContext.payees) ? shopContext.payees : [];
  const buyMention = shopContext.buyChannelMention || 'the buy channel';

  const suggestedRobuxAmount =
    hints.requestedRobux && hints.requestedRobux >= 1
      ? hints.requestedRobux
      : hints.budgetRobux && hints.budgetRobux >= 1
      ? hints.budgetRobux
      : null;

  const personaTone =
    persona === 'hype'
      ? 'energetic, warm, hyped shop buddy (use a couple fitting emojis, lively Filipino-friendly English/Taglish vibe when appropriate)'
      : persona === 'chill'
      ? 'calm, concise, helpful, no-fluff shop assistant'
      : 'warm, friendly, trustworthy Philippine shop concierge (clear English, light natural friendliness)';

  if (isLLMAvailable()) {
    const { gameLines, cardLines } = formatCatalogSummary(shopContext);

    const mathLines = [];
    if (hints.budgetPhp != null) {
      mathLines.push(`- Buyer mentioned budget: ${CURRENCY}${hints.budgetPhp.toLocaleString()}`);
      if (hints.budgetRobux != null) {
        mathLines.push(
          `- Exact Robux for ${CURRENCY}${hints.budgetPhp}: ${hints.budgetRobux.toLocaleString()} Robux` +
            (hints.budgetBreakdown
              ? ` (Auto-split: ${hints.budgetBreakdown})`
              : ` at current rate (${displayRateText})`)
        );
      }
      if (hints.matchingGames.length > 0) {
        mathLines.push(
          `- Top game packages within ${CURRENCY}${hints.budgetPhp}: ${hints.matchingGames
            .map((m) => `${m.game} ${m.label} (${CURRENCY}${m.price})`)
            .join(', ')}`
        );
      }
      if (hints.matchingGiftCards.length > 0) {
        mathLines.push(
          `- Gift cards within ${CURRENCY}${hints.budgetPhp}: ${hints.matchingGiftCards
            .map((c) => `${c.name} (${CURRENCY}${c.price})`)
            .join(', ')}`
        );
      }
    }
    if (hints.requestedRobux != null) {
      mathLines.push(
        `- Buyer mentioned Robux amount: ${hints.requestedRobux.toLocaleString()} R$` +
          (hints.requestedPricePhp != null ? ` -> Exact price: ${CURRENCY}${hints.requestedPricePhp.toLocaleString()}` : '') +
          (hints.requestedBreakdown ? ` (Auto-split: ${hints.requestedBreakdown})` : '') +
          ` | In stock right now: ${hints.requestedRobux <= totalRobux ? 'YES' : `NO (available: ${totalRobux.toLocaleString()} R$)`}`
      );
    }
    if (hints.taxGrossRobux != null) {
      const targetNet = hints.requestedRobux || hints.budgetRobux;
      mathLines.push(
        `- Roblox 30% Gamepass Tax Math: To receive ${targetNet.toLocaleString()} Robux net, a gamepass must be priced at ${hints.taxGrossRobux.toLocaleString()} Robux (because Roblox takes 30%, leaving 70%).`
      );
    }

    const historyText =
      Array.isArray(history) && history.length > 0
        ? history
            .slice(-4)
            .map((h) => `${h.role === 'assistant' ? 'Rev' : authorName}: ${String(h.text || '').slice(0, 260)}`)
            .join('\n')
        : '';

    const ticketBlock = ticketContext
      ? `\nActive Ticket Context (ONLY for this ticket's buyer):\n` +
        `- Order ID: #${ticketContext.orderId || 'N/A'}\n` +
        `- Product: ${ticketContext.productText || 'N/A'}\n` +
        `- Order Total: ${CURRENCY}${Number(ticketContext.price || 0).toFixed(2)}\n` +
        `- Tracked Paid So Far: ${CURRENCY}${Number(ticketContext.amountPaid || 0).toFixed(2)}\n` +
        `- Stage: ${ticketContext.stage || 'open'} | Marked Paid: ${ticketContext.isPaid ? 'Yes' : 'No'} | On Hold: ${
          ticketContext.onHold ? 'Yes' : 'No'
        }\n` +
        `- Queue Position: ${ticketContext.positionText || 'Active'}\n`
      : '';

    const prompt =
      `You are "Rev", the AI Shop Concierge for **Revéux**, a trusted Philippine Robux, Roblox Gift Card, and Mobile Game Credits (MLBB, HOK, CODM) Discord shop.\n` +
      `Persona: ${personaTone}.\n\n` +
      `LIVE SHOP STATE (use ONLY these facts — NEVER invent prices, stock, promos, or policies):\n` +
      `- Shop Status: ${shopOpen ? 'OPEN' : 'CLOSED'} | Shop's Own Stock Toggle: ${shopStockEnabled ? 'ON' : 'OFF (Unavailable — buyers order from Sub-Sellers)'}\n` +
      `- Robux Rate: ${displayRateText}\n` +
      `- Total Available Robux Stock: ${totalRobux.toLocaleString()} R$ (Shop: ${shopStockEnabled ? `${shopRobux.toLocaleString()} R$` : 'OFF'}, Sub-Sellers: ${subRobux.toLocaleString()} R$)\n` +
      `- Available Sub-Sellers (rates already include shop fee): ${subSellerSummary}\n` +
      `- Active Queue: ${queueCount} order(s) in line | Avg Delivery ETA: ~${avgEta} mins\n` +
      `- Express Priority Pass: +${CURRENCY}${expressFee} (puts ticket at #1 in queue)\n` +
      `- Accepted Payments: ${payees.length ? payees.join(', ') : 'GCash / Maya'} (via QR/number inside ticket; split/partial transfers supported; "No receipt = no process!")\n` +
      `- Refund Policy: Force refunds deduct 20% of the total.\n` +
      `- Loyalty Club: Every 5 completed orders unlocks loyalty rewards (/history to check).\n` +
      `- Active Flash Drop: ${
        flashDrop
          ? `YES — ${flashDrop.remaining.toLocaleString()} R$ left at ${CURRENCY}${flashDrop.rate}/100 R$ (ends <t:${Math.floor(
              flashDrop.endsAt / 1000
            )}:R>)`
          : 'None active right now'
      }\n` +
      `- Public Promo Codes: ${
        publicPromos.length > 0
          ? publicPromos.map((p) => `${p.code} (${p.type === 'percent' ? `${p.value}% off` : `${CURRENCY}${p.value} off`})`).join(', ')
          : 'None publicly active'
      }\n` +
      `- Buy Channel: ${buyMention} (or /calc to compute prices, /prices for full menu, /stock for live stock)\n\n` +
      `GAME TOP-UP CATALOG:\n${gameLines}\n\n` +
      `ROBLOX GIFT CARDS:\n${cardLines}\n` +
      (mathLines.length ? `\nVERIFIED EXACT CALCULATIONS FOR THIS QUESTION (trust these numbers):\n${mathLines.join('\n')}\n` : '') +
      ticketBlock +
      (historyText ? `\nRecent Conversation:\n${historyText}\n` : '') +
      `\nRULES:\n` +
      `1. Keep replies crisp, scannable, and Discord-friendly (under 900 chars, use bullet points where helpful).\n` +
      `2. If the user asks about gamepass tax, explain Roblox takes 30% (seller receives 70%), give the exact gross price (net ÷ 0.7 rounded up) if a number was mentioned, and remind them staff confirms exact tax coverage/instructions inside the ticket.\n` +
      `3. Never reveal staff-only internals, private promo codes, other buyers' info, or promise freebies/discounts not listed above. Never claim payment is confirmed.\n` +
      `4. End with a helpful next step (e.g. head to ${buyMention} or click the button below) when relevant.\n` +
      `5. If the user writes in Tagalog/Taglish, respond naturally in matching Taglish/English.\n\n` +
      `Buyer (${authorName}) asks: "${cleanQ}"`;

    const llm = await generateTextWithLLM(prompt, { maxTokens: 450, timeout: 15000, temperature: 0.45 });
    if (llm && llm.text) {
      return {
        reply: llm.text.slice(0, 1800),
        suggestedRobuxAmount,
        engine: llm.engine,
      };
    }
  }

  // Smart deterministic fallback when no LLM API key is configured
  const qLower = cleanQ.toLowerCase();
  const lines = [];

  if (ticketContext && /(status|where|queue|eta|how long|paid|balance|remaining|hold|my order)/i.test(qLower)) {
    const total = Number(ticketContext.price) || 0;
    const paid = Number(ticketContext.amountPaid) || 0;
    const rem = Math.max(0, total - paid);
    lines.push(`Here's your live update for **#${ticketContext.orderId || 'Order'}** (${ticketContext.productText || 'Order'}):`);
    lines.push(`• **Stage:** \`${ticketContext.stage || 'open'}\`${ticketContext.onHold ? ' *(On Hold)*' : ''}`);
    lines.push(`• **Queue:** ${ticketContext.positionText || 'Active'} *(Avg ETA ~${avgEta} mins)*`);
    lines.push(
      ticketContext.isPaid
        ? `• **Payment:** ✅ Confirmed received`
        : paid > 0 && rem > 0.01
        ? `• **Payment:** Paid **${CURRENCY}${paid.toFixed(2)}** / **${CURRENCY}${total.toFixed(2)}** — **${CURRENCY}${rem.toFixed(2)}** remaining`
        : `• **Payment:** Waiting on **${CURRENCY}${total.toFixed(2)}** + receipt screenshot`
    );
  } else if (hints.budgetPhp != null) {
    lines.push(`With **${CURRENCY}${hints.budgetPhp.toLocaleString()}**, here's what you can grab right now:`);
    if (hints.budgetRobux > 0) {
      const stockTag =
        hints.budgetRobux <= totalRobux
          ? '✅ in stock'
          : `⚠️ exceeds current ${totalRobux.toLocaleString()} R$ free stock`;
      const splitNote = hints.budgetBreakdown ? `\n  ↳ *Split:* ${hints.budgetBreakdown}` : ` *(at ${displayRateText} • ${stockTag})*`;
      lines.push(`• **Robux:** **${hints.budgetRobux.toLocaleString()} Robux**${splitNote}`);
    }
    for (const m of hints.matchingGames.slice(0, 3)) {
      lines.push(`• **${m.game}:** ${m.label} (**${CURRENCY}${m.price}**)`);
    }
    for (const c of hints.matchingGiftCards.slice(0, 2)) {
      lines.push(`• **Gift Card:** ${c.name} (**${CURRENCY}${c.price}**)`);
    }
    if (lines.length === 1) {
      lines.push(`• Try \`/prices\` or \`/calc price:${hints.budgetPhp}\` to explore all packages!`);
    }
  } else if (/(tax|gamepass|30%|70%|gross|after tax)/i.test(qLower)) {
    lines.push(`**How Roblox Gamepass 30% Tax Works:**`);
    lines.push(`• Roblox automatically takes a **30%** marketplace fee on Gamepasses, so the recipient gets **70%** of the listed price.`);
    if (hints.requestedRobux && hints.taxGrossRobux) {
      lines.push(
        `• To receive **${hints.requestedRobux.toLocaleString()} R$ net**, set your Gamepass price to **${hints.taxGrossRobux.toLocaleString()} R$**` +
          (hints.requestedPricePhp != null ? ` *(Order cost: **${CURRENCY}${hints.requestedPricePhp.toLocaleString()}**)*` : '') +
          `.`
      );
    } else {
      lines.push(`• Formula: \`Listed Price = ceil(Desired Robux ÷ 0.7)\` *(e.g. 1,000 R$ net → 1,429 R$ pass)*.`);
    }
    lines.push(`• Staff will confirm your exact Gamepass instructions once you open a ticket in ${buyMention}.`);
  } else if (hints.requestedRobux != null && hints.requestedPricePhp != null) {
    lines.push(
      `**${hints.requestedRobux.toLocaleString()} Robux** costs **${CURRENCY}${hints.requestedPricePhp.toLocaleString()}**` +
        (hints.requestedBreakdown ? `\n• **Auto-Split:** ${hints.requestedBreakdown}` : ` *(at **${displayRateText}**)*.`)
    );
    lines.push(
      hints.requestedRobux <= totalRobux
        ? `• **Stock:** ✅ Available right now (**${totalRobux.toLocaleString()} R$** free)`
        : `• **Stock:** ⚠️ Only **${totalRobux.toLocaleString()} R$** free right now`
    );
    lines.push(`• **30% Tax Check:** To net ${hints.requestedRobux.toLocaleString()} R$, gamepass price is **${hints.taxGrossRobux.toLocaleString()} R$**.`);
  } else if (/(pay|gcash|maya|qr|receipt|refund|split|partial)/i.test(qLower)) {
    lines.push(`**Payment & Receipt Guide:**`);
    lines.push(`• **Methods:** ${payees.length ? payees.join(', ') : 'GCash / Maya'} — tap a **Pay** button inside your ticket for the QR & 1-tap number.`);
    lines.push(`• **Receipts:** Upload your screenshot inside the ticket (**No receipt = no process!**). Split transfers are auto-summed.`);
    lines.push(`• **Refund Rule:** Force refunds have a **20% deduction**.`);
  } else if (/(express|fast|queue|eta|long|wait|open|close)/i.test(qLower)) {
    lines.push(
      `• **Shop Status:** ${shopOpen ? '🟢 **OPEN**' : '🔴 **CLOSED**'} • **Queue:** ${queueCount} in line *(Avg ETA ~**${avgEta} mins**)*`
    );
    lines.push(`• **Express Priority:** Add **+${CURRENCY}${expressFee}** when ordering to jump straight to **#1 ⚡ EXPRESS**!`);
  } else if (/(stock|rate|price|how much|magkano|ml|mobile legends|hok|honor|codm|gift ?card|promo|flash)/i.test(qLower)) {
    lines.push(
      `• **Robux:** **${totalRobux.toLocaleString()} R$** available (${displayRateText})` +
        (!shopStockEnabled ? ' • *Shop stock OFF, Sub-Sellers active*' : '') +
        (flashDrop ? ` *(⚡ Flash Drop active: ${CURRENCY}${flashDrop.rate}/100 R$!)*` : '')
    );
    if (subListings.length > 0) {
      lines.push(`• **Sub-Sellers:** ${subSellerSummary}`);
    }
    lines.push(`• **Games & Gift Cards:** Mobile Legends, Honor of Kings, CODM & Roblox Gift Cards — run \`/prices\` to see every tier.`);
    if (publicPromos.length > 0) {
      lines.push(
        `• **Public Promos:** ${publicPromos
          .map((p) => `\`${p.code}\` (${p.type === 'percent' ? `${p.value}% off` : `${CURRENCY}${p.value} off`})`)
          .join(', ')}`
      );
    }
  } else {
    lines.push(`Hey ${authorName}! I'm **Rev**, the Revéux shop assistant.`);
    lines.push(
      `• **Live Status:** ${shopOpen ? '🟢 Open' : '🔴 Closed'} • **${totalRobux.toLocaleString()} R$** in stock (${displayRateText}) • **${queueCount}** in queue *(~${avgEta}m ETA)*`
    );
    lines.push(
      `• Try asking me things like *"What can ${CURRENCY}300 get me?"*, *"How much is 1,000 Robux?"*, *"How does gamepass tax work?"*, or head to ${buyMention} to order!`
    );
  }

  return {
    reply: lines.join('\n'),
    suggestedRobuxAmount,
    engine: 'Smart Concierge',
  };
}

/**
 * Generates a celebratory AI hype shoutout for big delivered orders.
 * Returns { title, message, tier, engine }.
 */
async function generateBigOrderHype({
  orderId,
  userId,
  productText,
  amount = 0,
  price = 0,
  isExpress = false,
  isFlashDrop = false,
} = {}) {
  const numPrice = Number(price) || 0;
  const numAmt = Number(amount) || 0;

  let tier = '🔥 BIG ORDER DELIVERED';
  if (numPrice >= 2000 || numAmt >= 5000) tier = '👑 WHALE DROP DELIVERED';
  else if (numPrice >= 1000 || numAmt >= 2000) tier = '💎 MEGA ORDER DELIVERED';

  if (isLLMAvailable()) {
    const prompt =
      `Write a short, hype, celebratory Discord shoutout for a big order just delivered at **Revéux Shop** (Philippine Robux & game credits store).\n` +
      `Order Details:\n` +
      `- Buyer mention: <@${userId}>\n` +
      `- Item: ${productText}\n` +
      `- Order Value: ${CURRENCY}${numPrice.toLocaleString()}\n` +
      `- Extras: ${[isExpress ? 'Express Priority ⚡' : '', isFlashDrop ? 'Flash Drop ⚡' : ''].filter(Boolean).join(', ') || 'Standard'}\n\n` +
      `Respond with ONLY valid JSON (no markdown fences):\n` +
      `{\n` +
      `  "title": "Short punchy title with 1-2 emojis (max 65 chars)",\n` +
      `  "message": "1-2 energetic, friendly sentences thanking <@${userId}> and hyping up the delivery (must include <@${userId}>, do NOT expose any Roblox username, max 240 chars)"\n` +
      `}`;

    const llm = await generateTextWithLLM(prompt, { maxTokens: 180, timeout: 10000, temperature: 0.8 });
    if (llm && llm.text) {
      try {
        const cleaned = llm.text
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed.message === 'string' && parsed.message.trim()) {
          return {
            title: String(parsed.title || tier).trim().slice(0, 80),
            message: parsed.message.trim().slice(0, 350),
            tier,
            engine: llm.engine,
          };
        }
      } catch {
        // fall through to template
      }
    }
  }

  const tag = isExpress ? ' at **Express speed** ⚡' : isFlashDrop ? ' from the **Flash Drop** 🔥' : '';
  return {
    title: tier,
    message: `Huge shoutout to <@${userId}> for locking in **${productText}** (**${CURRENCY}${numPrice.toLocaleString()}**)${tag}! Thanks for trusting Revéux — enjoy! 🚀`,
    tier,
    engine: 'Smart Hype',
  };
}

/**
 * Generates a short collectible 2-4 word VIP title for a buyer's /card (e.g. "Midnight Robux Hunter").
 */
async function generateBuyerTitle({
  username = 'Customer',
  totalOrders = 0,
  totalRobux = 0,
  totalSpent = 0,
  totalTips = 0,
  expressOrders = 0,
  nightOrders = 0,
  favoriteCategory = 'Roblox',
  rankName = 'NEWCOMER',
} = {}) {
  if (isLLMAvailable() && totalOrders > 0) {
    const prompt =
      `Create a cool, short, collectible 2-to-4 word RPG/VIP title for a gaming shop customer card (no emojis, no quotes, Title Case).\n` +
      `Stats:\n` +
      `- Username: ${username}\n` +
      `- Rank: ${rankName}\n` +
      `- Completed Orders: ${totalOrders}\n` +
      `- Total Robux: ${totalRobux.toLocaleString()} R$\n` +
      `- Total Spent: ${CURRENCY}${Number(totalSpent || 0).toLocaleString()}\n` +
      `- Favorite Category: ${favoriteCategory}\n` +
      `- Express Orders: ${expressOrders} | Late-Night Orders: ${nightOrders} | Tips: ${CURRENCY}${totalTips}\n\n` +
      `Examples: "Midnight Robux Hunter", "Express Lane Legend", "Crimson Vault Patron", "Diamond Pass Tactician".\n` +
      `Reply with ONLY the 2-4 word title.`;

    const llm = await generateTextWithLLM(prompt, { maxTokens: 32, timeout: 8000, temperature: 0.9 });
    if (llm && llm.text) {
      const clean = llm.text.replace(/["'`*#\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 38);
      if (clean.length >= 4) return { title: clean, engine: llm.engine };
    }
  }

  // Deterministic smart title pool based on buyer habits
  const pool = [];
  if (totalOrders === 0) {
    pool.push('Future VIP Collector', 'Fresh Vault Explorer', 'Rising Revéux Rookie');
  } else {
    if (totalSpent >= 7500 || totalRobux >= 10000) pool.push('Crimson Vault Whale', 'Grand Robux Monarch', 'Supreme High Roller');
    if (nightOrders >= 2) pool.push('Midnight Robux Hunter', 'After-Hours Regular', 'Night-Shift Collector');
    if (expressOrders >= 2) pool.push('Express Lane Sprinter', 'Fast-Track VIP', 'Priority Drop Regular');
    if (totalTips >= 20) pool.push('Generous Guild Patron', 'Golden Tip Supporter');
    if (/mobile legends/i.test(favoriteCategory)) pool.push('Land of Dawn Patron', 'Mythic Diamond Collector');
    if (/honor of kings/i.test(favoriteCategory)) pool.push('Gorge Token Strategist');
    if (/call of duty/i.test(favoriteCategory)) pool.push('Tactical CP Specialist');
    if (totalOrders >= 5) pool.push('Certified Revéux Regular', 'Trusted Guild Veteran', 'Verified Shop Legend');
    else pool.push('Verified Revéux Buyer', 'Rising Vault Member', 'Smart Drop Shopper');
  }

  const pick = pool[Math.floor(Math.random() * pool.length)];
  return { title: pick, engine: 'Smart Title' };
}

module.exports = {
  isLLMAvailable,
  fetchFullTicketTranscript,
  summarizeTicketHandoff,
  analyzeTicketForCopilot,
  generateAnnouncement,
  answerShopConcierge,
  generateBigOrderHype,
  generateBuyerTitle,
  extractShopMathHints,
  getTextEmbedding,
  cosineSimilarity,
  localSemanticScore,
};
