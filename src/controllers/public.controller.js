// The page a finder sees after scanning a pet's QR tag : no sign in , plain HTML.
// GET /public/pets/:qrId -> photo , name , details , lost banner , buttons to contact the owner

const pool = require('../config/db');
const { isPetPhotoPath } = require('../utils/uploads');

// texts of the page , picked from the finder's browser language (Accept-Language)
const TEXTS = {
  en: {
    lang: 'en',
    lost: "I'm lost! Please contact my owner",
    owner: 'My owner',
    contact: 'Contact my owner',
    call: 'Call',
    whatsapp: 'WhatsApp',
    email: 'Email',
    noContact: 'My owner has not shared a contact. Please bring me to the nearest vet or animal shelter so they can scan me.',
    notFoundTitle: 'Pet not found',
    notFound: 'This QR tag is not linked to a pet any more.',
    footer: 'Smart Pet Care pet tag',
    species: { dog: 'Dog', cat: 'Cat', rabbit: 'Rabbit', hamster: 'Hamster', other: 'Pet' },
    gender: { male: 'Male', female: 'Female' },
    years: (n) => `${n} ${n === 1 ? 'yr' : 'yrs'}`,
    months: (n) => `${n} ${n === 1 ? 'mo' : 'mos'}`,
    whatsappText: (name) => `Hi, I found your pet ${name}.`,
  },
  zh: {
    lang: 'zh',
    lost: '我走丢了！请联系我的主人',
    owner: '我的主人',
    contact: '联系我的主人',
    call: '打电话',
    whatsapp: 'WhatsApp',
    email: '电子邮件',
    noContact: '我的主人没有公开联系方式。请把我带到最近的兽医诊所或动物收容所扫描我的标签。',
    notFoundTitle: '找不到宠物',
    notFound: '这个二维码已不再关联任何宠物。',
    footer: '智能宠物护理 宠物牌',
    species: { dog: '狗', cat: '猫', rabbit: '兔子', hamster: '仓鼠', other: '宠物' },
    gender: { male: '公', female: '母' },
    years: (n) => `${n}岁`,
    months: (n) => `${n}个月`,
    whatsappText: (name) => `您好，我找到了您的宠物 ${name}。`,
  },
  ms: {
    lang: 'ms',
    lost: 'Saya sesat! Sila hubungi pemilik saya',
    owner: 'Pemilik saya',
    contact: 'Hubungi pemilik saya',
    call: 'Panggil',
    whatsapp: 'WhatsApp',
    email: 'E-mel',
    noContact: 'Pemilik saya tidak berkongsi butiran hubungan. Sila bawa saya ke klinik haiwan atau pusat perlindungan haiwan terdekat untuk mengimbas tag saya.',
    notFoundTitle: 'Haiwan tidak dijumpai',
    notFound: 'Tag QR ini tidak lagi dipautkan kepada mana-mana haiwan.',
    footer: 'Tag haiwan Smart Pet Care',
    species: { dog: 'Anjing', cat: 'Kucing', rabbit: 'Arnab', hamster: 'Hamster', other: 'Haiwan' },
    gender: { male: 'Jantan', female: 'Betina' },
    years: (n) => `${n} thn`,
    months: (n) => `${n} bln`,
    whatsappText: (name) => `Hai, saya jumpa haiwan anda ${name}.`,
  },
};

// first supported language in Accept-Language , exp : "zh-CN,zh;q=0.9,en;q=0.8" -> zh
function pickTexts(req) {
  const header = req.get('accept-language') || '';
  for (const part of header.split(',')) {
    const code = part.trim().slice(0, 2).toLowerCase();
    if (TEXTS[code]) return TEXTS[code];
  }
  return TEXTS.en;
}

// never put user text into the page without this
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// '2023-08-14' -> "2 yrs 3 mos" (same idea as the app's ageText)
function ageText(dob, t) {
  if (!dob) return null;
  const birth = new Date(`${dob}T00:00:00Z`);
  const now = new Date();
  let months = (now.getUTCFullYear() - birth.getUTCFullYear()) * 12 + now.getUTCMonth() - birth.getUTCMonth();
  if (now.getUTCDate() < birth.getUTCDate()) months -= 1;
  if (months < 1) return null;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [years ? t.years(years) : null, rest ? t.months(rest) : null].filter(Boolean).join(' ');
}

// only http(s) urls or our own uploaded files may become an <img src> (photo_url comes from the app)
// 'uploads/pets/x.jpg' -> '/uploads/pets/x.jpg' , served by this same server
function safeImageUrl(url) {
  if (isPetPhotoPath(url)) return `/${url}`;
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
}

// the owner's buttons : the channels picked in Edit profile > Contact preferences (call + email by default)
// the phone in international digits for tel: / wa.me , exp : 012-345 6789 -> 60123456789
// numbers saved without a country code are Malaysian
const DEFAULT_CONTACT_CHANNELS = ['call', 'email'];

function internationalDigits(phone) {
  const raw = (phone || '').trim();
  let digits = raw.replace(/[^\d]/g, '');
  if (!digits) return '';
  if (raw.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0')) return `60${digits.slice(1)}`;
  return digits;
}

function contactButtons(owner, petName, t) {
  const digits = internationalDigits(owner.phone);
  const channels = owner.contact_channels && owner.contact_channels.length
    ? owner.contact_channels
    : DEFAULT_CONTACT_CHANNELS;
  const buttons = [];
  for (const channel of channels) {
    if (channel === 'call' && digits) buttons.push({ href: `tel:+${digits}`, label: t.call, cls: 'call' });
    if (channel === 'whatsapp' && digits) {
      const text = encodeURIComponent(t.whatsappText(petName));
      buttons.push({ href: `https://wa.me/${digits}?text=${text}`, label: t.whatsapp, cls: 'whatsapp' });
    }
    if (channel === 'email' && owner.email) {
      buttons.push({ href: `mailto:${encodeURIComponent(owner.email)}`, label: t.email, cls: 'email' });
    }
  }
  return buttons;
}

function page(t, title, body) {
  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>
  :root { --primary: #3d3dd8; --bg: #f7f7f9; --card: #fff; --text: #111; --muted: #666; --lost: #e53935; }
  @media (prefers-color-scheme: dark) {
    :root { --primary: #6c6cf5; --bg: #121317; --card: #1e1f24; --text: #ececf0; --muted: #a0a0a8; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Noto Sans SC", sans-serif;
         background: var(--bg); color: var(--text); }
  main { max-width: 440px; margin: 0 auto; padding: 16px; }
  .lost { background: var(--lost); color: #fff; border-radius: 16px; padding: 16px; margin-bottom: 16px; text-align: center; }
  .lost strong { display: block; font-size: 20px; }
  .lost p { margin: 8px 0 0; white-space: pre-wrap; }
  .card { background: var(--card); border-radius: 20px; padding: 24px 20px; text-align: center; box-shadow: 0 2px 10px rgba(0,0,0,.06); }
  .photo { width: 160px; height: 160px; border-radius: 50%; object-fit: cover; background: rgba(61,61,216,.1); }
  .paw { width: 160px; height: 160px; border-radius: 50%; margin: 0 auto; display: flex; align-items: center; justify-content: center;
         font-size: 72px; background: rgba(61,61,216,.1); }
  h1 { margin: 16px 0 4px; font-size: 28px; }
  .details { color: var(--muted); margin: 0; }
  h2 { font-size: 16px; margin: 24px 0 12px; }
  .owner { color: var(--muted); margin: 0 0 12px; }
  .buttons { display: grid; gap: 10px; }
  .buttons a { display: block; padding: 14px; border-radius: 14px; text-decoration: none; font-weight: 600; font-size: 17px;
               color: #fff; background: var(--primary); }
  .buttons a.whatsapp { background: #25d366; }
  .buttons a.email { background: var(--card); color: var(--primary); border: 1.5px solid var(--primary); }
  .note { color: var(--muted); }
  footer { text-align: center; color: var(--muted); font-size: 12px; margin: 24px 0 8px; }
</style>
</head>
<body><main>${body}<footer>${escapeHtml(t.footer)}</footer></main></body>
</html>`;
}

// GET /public/pets/:qrId
async function showPetPage(req, res) {
  const t = pickTexts(req);
  // lost mode / contact changes must show right away
  res.set('Cache-Control', 'no-store');

  const qrId = String(req.params.qrId || '');
  try {
    const { rows } = await pool.query(
      `SELECT p.name, p.species, p.breed, p.gender, to_char(p.dob, 'YYYY-MM-DD') AS dob, p.photo_url,
              p.lost, p.lost_message,
              u.name AS owner_name, u.phone, u.email, u.contact_channels
         FROM pets p
         JOIN users u ON u.id = p.user_id
        WHERE p.qr_id = $1`,
      [qrId],
    );

    if (rows.length === 0) {
      return res
        .status(404)
        .type('html')
        .send(page(t, t.notFoundTitle, `<div class="card"><h1>${escapeHtml(t.notFoundTitle)}</h1><p class="note">${escapeHtml(t.notFound)}</p></div>`));
    }

    const pet = rows[0];
    const details = [
      t.species[pet.species] || t.species.other,
      pet.breed,
      t.gender[pet.gender],
      ageText(pet.dob, t),
    ].filter(Boolean);
    const photo = safeImageUrl(pet.photo_url);
    // first name only , the finder does not need the full name
    const ownerFirstName = (pet.owner_name || '').trim().split(/\s+/)[0];

    const buttons = contactButtons(pet, pet.name, t);
    const contact = `<h2>${escapeHtml(t.contact)}</h2>
        ${ownerFirstName ? `<p class="owner">${escapeHtml(t.owner)}: ${escapeHtml(ownerFirstName)}</p>` : ''}
        ${buttons.length
          ? `<div class="buttons">${buttons
              .map((b) => `<a class="${b.cls}" href="${escapeHtml(b.href)}">${escapeHtml(b.label)}</a>`)
              .join('')}</div>`
          : `<p class="note">${escapeHtml(t.noContact)}</p>`}`;

    const body = `
      ${pet.lost
        ? `<div class="lost"><strong>${escapeHtml(t.lost)}</strong>${pet.lost_message ? `<p>${escapeHtml(pet.lost_message)}</p>` : ''}</div>`
        : ''}
      <div class="card">
        ${photo ? `<img class="photo" src="${escapeHtml(photo)}" alt="">` : '<div class="paw">🐾</div>'}
        <h1>${escapeHtml(pet.name)}</h1>
        <p class="details">${escapeHtml(details.join(' · '))}</p>
        ${contact}
      </div>`;
    return res.status(200).type('html').send(page(t, pet.name, body));
  } catch (err) {
    console.error('showPetPage failed:', err);
    return res.status(500).type('html').send(page(t, 'Error', '<div class="card"><h1>:(</h1></div>'));
  }
}

module.exports = { showPetPage };
