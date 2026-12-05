// Vercel serverless function: photo of a Taiwanese Mahjong hand -> tiles, sets and suggested scoring patterns.
const ALLOW = ['https://kirillauq.github.io', 'https://claude.ai'];

const PATTERNS = `nohon (No Honors), mkong (Melded Kong, count), ckong (Concealed Kong, count), single (Single Wait), closed (Closed Wait),
p2/p3/p4/p5 (2/3/4/5 Concealed Pungs), noflhon (No Flower or Honor tiles), allchowfh (All Chows with Flowers or Honors),
straight (Pure Straight 1-9 one suit), l3w (Little Three Winds), half (Half Flush), allpung (All Pungs), allchow (All Chows, non-honor pair, no flowers),
l3d (Little Three Dragons), b3w (Big Three Winds), l4w (Little Four Winds), b3d (Big Three Dragons), 7p (Seven Pairs and a Pung),
b4w (Big Four Winds), full (Full Flush), allfl (All Flowers)`;

const PROMPT = `You are scoring a Taiwanese Mahjong (16-tile) winning hand from a photo.

How to read the tiles (look carefully at each tile one by one):
- You get TWO images: the same photo, and a copy rotated 180 degrees. Tiles that are upside down in one are upright in the other. Read every tile in whichever copy shows it upright, and cross-check with the other.
- For Characters, read the blue number carefully on the upright copy. Three Characters tiles in a group with DIFFERENT numerals are a Chow, not a Pung; only call it a Pung if all three numerals are clearly identical.
- Dots: count the circles exactly (1-9). Circle colours (red/green/blue) vary and do NOT change the number. Layouts: 5 = four corners + centre; 6 = two columns of three (or 2 + 4); 7 = three diagonal + four in a square; 8 = two columns of four; 9 = 3x3 grid.
- Bamboo: count the green sticks. The 1 Bamboo is a BIRD (peacock/sparrow), not a stick.
- Characters: a red 萬 plus a number character, which on many sets is BLUE. Numbers: 一 1, 二 2, 三 3, 四 4, 五 or 伍 5, 六 6, 七 7, 八 8, 九 9. Upside down, 八 looks like a V and 七 like a cross with a hook.
- Winds: 東 East, 南 South, 西 West, 北 North (usually dark blue/black, no 萬).
- Dragons: 中 Red, 發 Green, and the WHITE Dragon, which is an EMPTY BLUE RECTANGULAR FRAME (sometimes blank). A blue frame tile is always White Dragon.
- Flowers/Seasons: flower pictures or 梅蘭菊竹 / 春夏秋冬 with a small number 1-4.

How to group them:
- Players usually lay sets out as separate groups with gaps between them. Use the physical groups you see.
- A winning hand is 5 sets (Chow = 3 consecutive numbers in ONE suit; Pung = 3 identical; Kong = 4 identical) + 1 pair, or Seven Pairs and a Pung. Check your reading: if a group doesn't form a valid set, re-read its tiles.
- Face-down tiles in a group of four are a concealed Kong. Melded vs concealed usually can't be told from a photo: use null.

Report sets using these exact tile names: "<n> Dots", "<n> Bamboo", "<n> Characters", "East Wind", "South Wind", "West Wind", "North Wind", "Red Dragon", "Green Dragon", "White Dragon". In each set, list its tiles in the tiles field like "7 Characters, 8 Characters, 9 Characters".

Call the report_hand tool exactly once. Do not answer in plain text.`;

const TOOL = {
  name: 'report_hand',
  description: 'Report the tiles, sets and scoring patterns seen in the photo.',
  input_schema: {
    type: 'object',
    properties: {
      tiles: { type: 'array', items: { type: 'string' }, description: 'Every tile seen, e.g. "5 Dots", "Red Dragon"' },
      flowers: { type: 'integer', description: 'Number of Flower/Season tiles' },
      sets: { type: 'array', items: { type: 'object', properties: {
        type: { type: 'string', enum: ['Chow', 'Pung', 'Kong', 'Pair'] },
        tiles: { type: 'string', description: 'Comma-separated tile names, e.g. "4 Bamboo, 5 Bamboo, 6 Bamboo"' },
        melded: { type: ['boolean', 'null'] } }, required: ['type', 'tiles'] } },
      valueHonors: { type: 'integer', description: 'Dragon Pungs/Kongs (plus obvious seat/round wind pungs)' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      notes: { type: 'string' }
    },
    required: ['tiles', 'flowers', 'sets', 'valueHonors', 'confidence', 'notes']
  }
};


// ---- deterministic pattern detection from the sets ----
function parseTile(t) {
  t = t.trim(); let m = t.match(/^(\d)\s*(Dots|Bamboo|Characters)/i);
  if (m) return { suit: m[2][0].toUpperCase() + m[2].slice(1).toLowerCase(), n: +m[1] };
  m = t.match(/(East|South|West|North)/i); if (m) return { suit: 'Wind', n: m[1] };
  m = t.match(/(Red|Green|White)/i); if (m) return { suit: 'Dragon', n: m[1] };
  return null;
}
function analyse(out) {
  const sets = (out.sets || []).map(s => ({ ...s, t: String(s.tiles).split(',').map(parseTile).filter(Boolean) }));
  const p = {}, all = sets.flatMap(s => s.t);
  const honor = x => x.suit === 'Wind' || x.suit === 'Dragon';
  const trip = sets.filter(s => s.type === 'Pung' || s.type === 'Kong');
  const chows = sets.filter(s => s.type === 'Chow'), pair = sets.find(s => s.type === 'Pair');
  const suits = new Set(all.filter(x => !honor(x)).map(x => x.suit));
  const hasHonor = all.some(honor);
  if (!hasHonor) p[(out.flowers || 0) === 0 ? 'noflhon' : 'nohon'] = 1;
  if (suits.size === 1 && !hasHonor) p.full = 1; else if (suits.size === 1 && hasHonor) p.half = 1;
  if (sets.length >= 6 && trip.length === 0 && chows.length === 5) {
    if (pair && pair.t[0] && !honor(pair.t[0]) && !(out.flowers > 0)) p.allchow = 1; else p.allchowfh = 1;
  }
  if (sets.length >= 6 && chows.length === 0 && trip.length === 5) p.allpung = 1;
  for (const suit of suits) { const starts = new Set(chows.filter(c => c.t[0] && c.t[0].suit === suit).map(c => Math.min(...c.t.map(x => x.n)))); if (starts.has(1) && starts.has(4) && starts.has(7)) p.straight = 1; }
  const wT = trip.filter(s => s.t[0] && s.t[0].suit === 'Wind').length, dT = trip.filter(s => s.t[0] && s.t[0].suit === 'Dragon').length;
  const pW = pair && pair.t[0] && pair.t[0].suit === 'Wind', pD = pair && pair.t[0] && pair.t[0].suit === 'Dragon';
  if (wT === 4) p.b4w = 1; else if (wT === 3 && pW) p.l4w = 1; else if (wT === 3) p.b3w = 1; else if (wT === 2 && pW) p.l3w = 1;
  if (dT === 3) p.b3d = 1; else if (dT === 2 && pD) p.l3d = 1;
  const kongs = sets.filter(s => s.type === 'Kong');
  const ck = kongs.filter(s => s.melded === false).length, mk = kongs.filter(s => s.melded === true).length;
  if (ck) p.ckong = ck; if (mk) p.mkong = mk;
  out.patterns = p; out.valueHonors = dT; out.tileCount = all.length;
  return out;
}

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (ALLOW.some(o => origin.startsWith(o)) || origin.endsWith('.claudeusercontent.com')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  let body = req.body || {};
  if (req.method === 'GET' && req.query && req.query.test) {
    const img = await fetch('https://raw.githubusercontent.com/KirillAuq/kirillauq/main/mahjong/test-hand.jpg');
    const img2 = await fetch('https://raw.githubusercontent.com/KirillAuq/kirillauq/main/mahjong/test-hand-rot.jpg');
    const b64 = async u => Buffer.from(await (await fetch(u)).arrayBuffer()).toString('base64');
    const base = 'https://raw.githubusercontent.com/KirillAuq/kirillauq/main/mahjong/';
    body = { image: Buffer.from(await img.arrayBuffer()).toString('base64'), image2: Buffer.from(await img2.arrayBuffer()).toString('base64'), mediaType: 'image/jpeg',
      crops: req.query.test === '2' ? await Promise.all([0, 1, 2, 3].map(i => b64(base + 'test-crop-' + i + '.jpg'))) : [] };
  } else if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'Server is missing ANTHROPIC_API_KEY' });

  const { image, image2, crops = [], mediaType } = body;
  if (!image || image.length > 4_000_000) return res.status(400).json({ error: 'Missing or too-large image' });

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: process.env.MODEL || 'claude-sonnet-5-5',
        max_tokens: 16000,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'high' },
        tools: [TOOL],
        messages: [{ role: 'user', content: [
          { type: 'text', text: 'Photo:' },
          { type: 'image', source: { type: 'base64', media_type: mediaType || 'image/jpeg', data: image } },
          ...(image2 ? [{ type: 'text', text: 'Same photo rotated 180 degrees:' }, { type: 'image', source: { type: 'base64', media_type: mediaType || 'image/jpeg', data: image2 } }] : []),
          ...(crops.length ? [{ type: 'text', text: 'Zoomed-in, overlapping crops of the rotated photo (top-left, top-right, bottom-left, bottom-right). Use these to read small numerals and count dots precisely. Tiles near the edges appear in more than one crop: do not double count; the full photo shows how many tiles there are.' }] : []),
          ...crops.slice(0, 4).map(c => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: c } })),
          { type: 'text', text: PROMPT }
        ] }]
      })
    });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: j.error?.message || 'Model error' });
    const use = (j.content || []).find(c => c.type === 'tool_use');
    if (!use) {
      const text = (j.content || []).map(c => c.text || '').join('');
      const m = text.match(/\{[\s\S]*\}/);
      try { if (m) return res.status(200).json(analyse(JSON.parse(m[0]))); } catch {}
      return res.status(502).json({ error: 'Could not read the hand' });
    }
    return res.status(200).json(analyse(use.input));
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
}
